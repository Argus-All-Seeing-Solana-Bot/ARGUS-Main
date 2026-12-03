// Service worker for explicit post lookups and opt-in inline previews.
import { ApiError, createController, type TabState } from './controller.ts';
import { extractPostFromPage, findPostIdForImage } from './extract.ts';
import { inpageOrigin, registerInlineMessages } from './inline-messages.ts';
import { lookupAccessGranted } from './lookup-access.ts';
import { grantedXOrigins, X_ORIGINS, INPAGE_ORIGINS_KEY, INPAGE_SCRIPT_ID, INLINE_PREVIEWS_KEY } from './xorigins.ts';
import { statusIdFromUrl } from '../../shared/solana.ts';
import type { ExtractResult, ExtractedPost, LookupResult } from '../../shared/types.ts';

const API = __ARGUS_API__;
const MENU_ID = 'argus-lookup';
const key = (tabId: number) => `tab:${tabId}`;

async function extract(tabId: number, postId: string, anyPage: boolean): Promise<ExtractResult> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: extractPostFromPage,
    args: [postId, 4000, anyPage],
  });
  if (!result) throw new Error('no result from page');
  return result.result as ExtractResult;
}

async function callApi(post: ExtractedPost, signal: AbortSignal): Promise<LookupResult> {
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
    throw new ApiError(
      'api_unreachable',
      __ARGUS_HOSTED__
        ? 'The Argus service is unavailable. Try again shortly.'
        : `The Argus API is not reachable at ${API}. Start it with "npm run api" and try again.`,
    );
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(
      'api_error',
      `The Argus API returned an error (${res.status}${body.error ? `: ${body.error}` : ''}).`,
    );
  }
  return (await res.json()) as LookupResult;
}

const controller = createController({
  extract,
  async currentUrl(tabId) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => location.href });
    return String(r?.result ?? '');
  },
  callApi,
  read: async (tabId) => (await chrome.storage.session.get(key(tabId)))[key(tabId)] as TabState | undefined,
  save: (s: TabState) => chrome.storage.session.set({ [key(s.tabId)]: s }),
  clear: (tabId: number) => chrome.storage.session.remove(key(tabId)),
  newId: () => crypto.randomUUID(),
  now: () => Date.now(),
});
registerInlineMessages(API);

async function lookupTab(tabId: number, url: string, trigger: TabState['trigger'], postId?: string) {
  if (!(await lookupAccessGranted())) return null;
  return controller.start(tabId, url, trigger, postId);
}

function begin(tab: chrome.tabs.Tab | undefined, trigger: TabState['trigger'], postId?: string) {
  if (tab?.id == null) return;
  // Must run synchronously inside the user gesture.
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  void lookupTab(tab.id, tab.url ?? '', trigger, postId).catch(() => {});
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
    const url = tab.url ?? '';
    const image = info.srcUrl;
    void lookupAccessGranted()
      .then(async (allowed) => {
        if (!allowed) return;
        const results = await chrome.scripting
          .executeScript({ target: { tabId }, func: findPostIdForImage, args: [image] })
          .catch(() => []);
        await lookupTab(tabId, url, 'context_menu', (results[0]?.result as string | null) ?? undefined);
      })
      .catch(() => {});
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
  void syncInpage().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => void syncInpage().catch(() => {}));

// The in-page Argus button is opt-in: its script is registered only while the user
// has granted the optional x.com permission from the panel.
async function applyInpage() {
  const granted = await grantedXOrigins((query) => chrome.permissions.contains(query));
  await chrome.storage.local.set({ [INPAGE_ORIGINS_KEY]: granted });
  const current = (await chrome.scripting.getRegisteredContentScripts({ ids: [INPAGE_SCRIPT_ID] }))[0];
  const same = current && JSON.stringify([...(current.matches ?? [])].sort()) === JSON.stringify([...granted].sort());
  if (same) return;
  if (current) await chrome.scripting.unregisterContentScripts({ ids: [INPAGE_SCRIPT_ID] });
  if (!granted.length) return;
  await chrome.scripting.registerContentScripts([
    { id: INPAGE_SCRIPT_ID, matches: granted, js: ['inpage.js'], runAt: 'document_idle', persistAcrossSessions: true },
  ]);
  for (const t of await chrome.tabs.query({ url: granted }))
    if (t.id != null) chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['inpage.js'] }).catch(() => {});
}

let inpageSync = Promise.resolve();
function syncInpage() {
  inpageSync = inpageSync.catch(() => {}).then(applyInpage);
  return inpageSync;
}

chrome.permissions.onAdded.addListener(() => void syncInpage().catch(() => {}));
chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (origins?.some((origin) => X_ORIGINS.includes(origin)))
    void chrome.storage.local.remove(INLINE_PREVIEWS_KEY).catch(() => {});
  void syncInpage().catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url !== undefined || (info.status === 'loading' && tab.url === undefined)) {
    void controller.onNavigated(tabId, info.url ?? '').catch(() => {});
  }
});
chrome.tabs.onRemoved.addListener((tabId) => void controller.onRemoved(tabId).catch(() => {}));

function onExtensionPage(sender: chrome.runtime.MessageSender, name: string) {
  const url = sender.url?.split(/[?#]/, 1)[0];
  return url === chrome.runtime.getURL(name);
}

// The panel asks for a re-run on the tab it is showing. This only works while
// the activeTab grant from the last click is still valid (same page).
chrome.runtime.onMessage.addListener((msg: { type?: string; tabId?: number; postId?: string }, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  // The in-page Argus button under a post.
  const origin = msg.type === 'inpage-lookup' ? inpageOrigin(sender) : null;
  if (origin && sender.tab?.id != null && typeof msg.postId === 'string' && /^\d{1,25}$/.test(msg.postId)) {
    const tab = sender.tab;
    chrome.sidePanel.open({ tabId: tab.id! }).catch(() => {});
    const postId = msg.postId;
    chrome.permissions
      .contains({ origins: [origin] })
      .then((allowed) => (allowed ? lookupTab(tab.id!, tab.url ?? '', 'inpage', postId) : null))
      .then((s) => reply({ ok: Boolean(s && s.phase !== 'error'), phase: s?.phase }))
      .catch(() => reply({ ok: false }));
    return true;
  }
  if (msg.type === 'sync-inpage' && onExtensionPage(sender, 'enable.html')) {
    syncInpage().then(
      () => reply({ ok: true }),
      () => reply({ ok: false }),
    );
    return true;
  }
  if (msg.type === 'reconcile-tab' && onExtensionPage(sender, 'sidepanel.html') && typeof msg.tabId === 'number') {
    const tabId = msg.tabId;
    chrome.tabs
      .get(tabId)
      .then((tab) => controller.onNavigated(tabId, tab.url ?? ''))
      .then(
        () => reply({ ok: true }),
        () => reply({ ok: false }),
      );
    return true;
  }
  if (msg.type === 'relookup' && onExtensionPage(sender, 'sidepanel.html') && typeof msg.tabId === 'number') {
    const tabId = msg.tabId;
    lookupAccessGranted()
      .then(async (allowed) => {
        if (!allowed) return null;
        const [[r], stored] = await Promise.all([
          chrome.scripting.executeScript({ target: { tabId }, func: () => location.href }),
          chrome.storage.session.get(key(tabId)),
        ]);
        const url = String(r?.result ?? '');
        const previous = stored[key(tabId)] as TabState | undefined;
        const postedHere =
          previous?.url === url && (previous.phase === 'done' || previous.phase === 'error') ? previous.postId : null;
        return lookupTab(tabId, url, 'panel', postedHere ?? undefined);
      })
      .then((state) => reply({ ok: Boolean(state) }))
      .catch(() =>
        reply({
          ok: false,
          message: 'Argus no longer has access to this tab. Click the Argus toolbar icon on the post.',
        }),
      );
    return true;
  }
});

// Test hook, compiled out of the shipped build: lets the Chrome smoke test start
// a lookup without a real toolbar click, which automation cannot perform.
if (__ARGUS_TEST__) {
  (globalThis as unknown as { argusTestStart: (tabId: number, url: string) => Promise<TabState> }).argusTestStart = (
    tabId,
    url,
  ) => controller.start(tabId, url, 'toolbar');
}
