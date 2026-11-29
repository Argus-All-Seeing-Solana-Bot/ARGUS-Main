// Service worker: owns the toolbar click, the context-menu item and the
// per-tab lookup lifecycle. Page access comes only from activeTab, which Chrome
// grants for the tab when the user clicks the action or the menu item.
import { ApiError, createController, type TabState } from './controller.ts';
import { extractPostFromPage, findPostIdForImage } from './extract.ts';
import { X_ORIGINS, INPAGE_SCRIPT_ID } from './xorigins.ts';
import { statusIdFromUrl } from '../../shared/solana.ts';
import type { ExtractResult, ExtractedPost, LookupResult } from '../../shared/types.ts';

const API = __ARGUS_API__;
const MENU_ID = 'argus-lookup';
const key = (tabId: number) => `tab:${tabId}`;

const controller = createController({
  async extract(tabId, postId, anyPage) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: extractPostFromPage, args: [postId, 4000, anyPage] });
    if (!r) throw new Error('no result from page');
    return r.result as ExtractResult;
  },
  async currentUrl(tabId) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => location.href });
    return String(r?.result ?? '');
  },
  async callApi(post: ExtractedPost, signal: AbortSignal): Promise<LookupResult> {
    let res: Response;
    try {
      res = await fetch(`${API}/v1/lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ post }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new ApiError('api_unreachable', `The Argus API is not reachable at ${API}. Start it with "npm run api" and try again.`);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new ApiError('api_error', `The Argus API returned an error (${res.status}${body.error ? `: ${body.error}` : ''}).`);
    }
    return (await res.json()) as LookupResult;
  },
  save: (s: TabState) => chrome.storage.session.set({ [key(s.tabId)]: s }),
  clear: (tabId: number) => chrome.storage.session.remove(key(tabId)),
  newId: () => crypto.randomUUID(),
  now: () => Date.now(),
});

function begin(tab: chrome.tabs.Tab | undefined, trigger: TabState['trigger'], postId?: string) {
  if (tab?.id == null) return;
  // Must run synchronously inside the user gesture.
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  void controller.start(tab.id, tab.url ?? '', trigger, postId);
}

// Toolbar icon, and its keyboard shortcut (manifest "commands": _execute_action).
chrome.action.onClicked.addListener((tab) => begin(tab, 'toolbar'));

// Right-click works on any x.com page: on a post's status page, or on a post's
// timestamp link or image anywhere else (timeline, search, profiles).
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || tab?.id == null) return;
  const onPost = statusIdFromUrl(tab.url ?? '');
  const fromLink = info.linkUrl ? statusIdFromUrl(info.linkUrl) : null;
  if (fromLink && fromLink !== onPost) return begin(tab, 'context_menu', fromLink);
  if (!onPost && info.srcUrl) {
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
    const tabId = tab.id;
    chrome.scripting
      .executeScript({ target: { tabId }, func: findPostIdForImage, args: [info.srcUrl] })
      .then(([r]) => controller.start(tabId, tab.url ?? '', 'context_menu', (r?.result as string | null) ?? undefined))
      .catch(() => controller.start(tabId, tab.url ?? '', 'context_menu'));
    return;
  }
  begin(tab, 'context_menu');
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Check this post with Argus',
      contexts: ['page', 'image', 'link', 'selection'],
      documentUrlPatterns: ['https://x.com/*', 'https://twitter.com/*'],
    });
  });
  void syncInpage();
});
chrome.runtime.onStartup.addListener(() => void syncInpage());

// The in-page Argus button is opt-in: its script is registered only while the user
// has granted the optional x.com permission from the panel.
async function syncInpage() {
  const granted: string[] = [];
  for (const o of X_ORIGINS) if (await chrome.permissions.contains({ origins: [o] })) granted.push(o);
  const current = (await chrome.scripting.getRegisteredContentScripts({ ids: [INPAGE_SCRIPT_ID] }))[0];
  const same = current && JSON.stringify([...(current.matches ?? [])].sort()) === JSON.stringify([...granted].sort());
  if (same) return;
  if (current) await chrome.scripting.unregisterContentScripts({ ids: [INPAGE_SCRIPT_ID] });
  if (!granted.length) return;
  await chrome.scripting.registerContentScripts([{ id: INPAGE_SCRIPT_ID, matches: granted, js: ['inpage.js'], runAt: 'document_idle', persistAcrossSessions: true }]);
  for (const t of await chrome.tabs.query({ url: granted }))
    if (t.id != null) chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['inpage.js'] }).catch(() => {});
}
chrome.permissions.onAdded.addListener(() => void syncInpage());
chrome.permissions.onRemoved.addListener(() => void syncInpage());

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url) void controller.onNavigated(tabId, info.url);
});
chrome.tabs.onRemoved.addListener((tabId) => void controller.onRemoved(tabId));

// The panel asks for a re-run on the tab it is showing. This only works while
// the activeTab grant from the last click is still valid (same page).
chrome.runtime.onMessage.addListener((msg: { type?: string; tabId?: number; postId?: string }, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  // The in-page Argus button under a post.
  if (msg.type === 'inpage-lookup' && sender.tab?.id != null && typeof msg.postId === 'string' && /^\d{1,25}$/.test(msg.postId)) {
    const tab = sender.tab;
    chrome.sidePanel.open({ tabId: tab.id! }).catch(() => {});
    controller.start(tab.id!, tab.url ?? '', 'inpage', msg.postId).then((s) => reply({ ok: s.phase !== 'error', phase: s.phase }));
    return true;
  }
  if (msg.type === 'sync-inpage') {
    syncInpage().then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (msg.type === 'relookup' && typeof msg.tabId === 'number') {
    const tabId = msg.tabId;
    chrome.scripting
      .executeScript({ target: { tabId }, func: () => location.href })
      .then(([r]) => controller.start(tabId, String(r?.result ?? ''), 'panel'))
      .then(() => reply({ ok: true }))
      .catch(() => reply({ ok: false, message: 'Argus no longer has access to this tab. Click the Argus toolbar icon on the post.' }));
    return true;
  }
});

// Test hook, compiled out of the shipped build: lets the Chrome smoke test start
// a lookup without a real toolbar click, which automation cannot perform.
if (__ARGUS_TEST__) {
  (globalThis as unknown as { argusTestStart: (tabId: number, url: string) => Promise<TabState> }).argusTestStart = (tabId, url) =>
    controller.start(tabId, url, 'toolbar');
}
