import type { HolderProfile, InlineHistory, KolTokenActivity, LookupResult, Verdict } from '../../shared/types.ts';
import { statusIdFromUrl } from '../../shared/solana.ts';
import { xPostTime } from '../../shared/x-post.ts';
import { argusMark } from './argus-mark.ts';
import type { TabState } from './controller.ts';
import { action, disclosure, external, h, icon, type IconName } from './hud-elements.ts';
import { postPreview, resultEvidence } from './evidence-view.ts';
import { grantLookupAccess, LOOKUP_ACCESS_KEY, lookupAccessGranted, revokeLookupAccess } from './lookup-access.ts';
import { isSavedCallKey, saveCall } from './saved-calls.ts';
import { savedCallsView } from './saved-calls-view.ts';
import { mountTide } from './tide-background.ts';
import { tokenCard } from './token-card.ts';
import { grantedXOrigins, INLINE_PREVIEWS_KEY } from './xorigins.ts';

const API = __ARGUS_API__;
const app = document.getElementById('app')!;
const nav = document.getElementById('navigation')!;
const toastEl = document.getElementById('toast')!;
const apiStatus = document.getElementById('api-status')!;
document.querySelector('.brand')!.prepend(argusMark());
nav.hidden = true;

const PAGES = [
  { id: 'matches', label: 'Matches', icon: 'scan' },
  { id: 'evidence', label: 'Evidence', icon: 'evidence' },
  { id: 'saved', label: 'Saved', icon: 'clock' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
] as const;
type Page = (typeof PAGES)[number]['id'];

let page: Page = 'matches';
let state: TabState | undefined;
let currentTabId: number | null = null;
let tabRevision = 0;
let openPost = false;
let inpageOn = false;
let permissionRevision = 0;
let lookupAccess: 'checking' | 'required' | 'granted' = 'checking';
let accessRevision = 0;
let changingAccess = false;
let inlinePreviewsOn = false;
let shortcut = '';
let saveButtons = new AbortController();

const tabs = PAGES.map(({ id, label, icon: glyph }) => {
  const button = h(
    'button',
    { type: 'button', class: 'nav-item', 'aria-controls': 'app', 'data-page': id },
    h('span', { class: 'nav-icon' }, icon(glyph)),
    h('span', {}, label),
  );
  button.addEventListener('click', () => visit(id));
  return button;
});
nav.append(...tabs);

function visit(next: Page, mint?: string) {
  if (page === next && !mint) return;
  page = next;
  render();
  app.scrollTop = 0;
  if (mint) {
    const evidence = app.querySelector<HTMLElement>(`[data-evidence-mint="${CSS.escape(mint)}"]`);
    evidence?.focus({ preventScroll: true });
    evidence?.scrollIntoView({ block: 'nearest' });
  }
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, error = false) {
  toastEl.replaceChildren(icon(error ? 'warn' : 'check'), text);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1900);
}

async function copy(text: string, label: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const input = h('textarea', { class: 'clipboard-fallback', tabindex: '-1', 'aria-label': label }, text);
    const focus = document.activeElement;
    document.body.append(input);
    try {
      input.select();
      if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
    } catch {
      toast('Could not copy to clipboard', true);
      return false;
    } finally {
      input.remove();
      if (focus instanceof HTMLElement) focus.focus({ preventScroll: true });
    }
  }
  toast(`${label} copied`);
  return true;
}

function primary(label: string, glyph: IconName, run: () => void) {
  const button = action(label, glyph, run, 'primary-button');
  button.append(label);
  return button;
}

function message(iconName: IconName, title: string, subtitle: string, className = '', button?: HTMLElement) {
  return h(
    'section',
    { class: `message-card ${className}` },
    h('span', { class: 'message-icon' }, icon(iconName)),
    h('h2', {}, title),
    subtitle ? h('p', {}, subtitle) : null,
    button,
  );
}

function retryButton() {
  return primary('Try again', 'refresh', () => void relookup());
}

const MATCH_STATUS: Record<Verdict, { label: string; icon: IconName }> = {
  match: { label: 'Token matches', icon: 'check' },
  conflict: { label: 'Conflicting evidence', icon: 'warn' },
  ambiguous: { label: 'Several possible matches', icon: 'warn' },
  no_reliable_match: { label: 'No reliable match', icon: 'search' },
  incomplete: { label: 'Search incomplete', icon: 'cloud' },
};

function resultToolbar(result: LookupResult, count: number) {
  const refresh = action('Look up again', 'refresh', () => void relookup());
  const heading = count ? 'Token matches' : 'Scan result';
  const headingAttrs = {
    class: 'view-title',
    ...(result.verdict === 'match' && (result.status === 'complete' || result.directMints?.length) && count
      ? { id: 'verdict' }
      : {}),
  };
  return h(
    'div',
    { class: 'view-heading' },
    h(
      'div',
      { class: 'view-title-group' },
      h('h1', headingAttrs, heading),
      count ? h('span', { class: 'match-count' }, String(count)) : null,
    ),
    h('div', { class: 'toolbar' }, refresh),
  );
}

function matchStatus(result: LookupResult, count: number) {
  const status = MATCH_STATUS[result.verdict];
  const cls = `v-${result.verdict}`;
  if (!count) {
    if (result.directCheck) {
      const notices = {
        unverified: ['Contract checks unavailable', 'ARGUS found a reference and could not verify its market.'],
        filtered: ['Contract found', 'The named token did not pass the launch, liquidity, or risk filters.'],
        not_found: ['Address found', 'No token was verified for the address in this post.'],
      } as const;
      const [heading, description] = notices[result.directCheck];
      const card = message(
        status.icon,
        heading,
        description,
        cls,
        result.directCheck === 'unverified' ? retryButton() : undefined,
      );
      card.id = 'verdict';
      return card;
    }
    const screen =
      result.verdict === 'no_reliable_match' &&
      result.screening &&
      Object.values(result.screening.excluded).some((count) => count > 0)
        ? result.screening
        : undefined;
    const card = message(
      status.icon,
      screen ? 'No eligible matches' : status.label,
      result.verdict === 'incomplete'
        ? 'Some sources could not be checked.'
        : screen
          ? `Matches must be pump.fun launches with at least $${screen.minLiquidityUsd.toLocaleString('en-US')} in liquidity and pass the risk checks.`
          : 'No token had enough evidence to match this post.',
      cls,
      result.verdict === 'incomplete' ? retryButton() : undefined,
    );
    card.id = 'verdict';
    return card;
  }
  const references = result.directMints?.length ?? 0;
  const label =
    references > 1 && count < references
      ? `${references} contracts in post · ${count} eligible`
      : result.verdict === 'match'
        ? result.status === 'partial' && !result.directMints?.length
          ? 'Some sources could not be checked'
          : null
        : result.directMints && count > 1
          ? 'Multiple contracts in post'
          : status.label;
  if (!label) return null;
  const detail = h('button', { type: 'button', class: 'text-button' }, 'Evidence');
  detail.addEventListener('click', () => visit('evidence'));
  return h(
    'div',
    { id: 'verdict', class: `result-status ${cls}`, role: 'status' },
    icon(result.verdict === 'match' ? 'cloud' : status.icon),
    label,
    h('span', { class: 'grow' }),
    detail,
  );
}

async function loadTokenActivity<T>(resource: 'holders' | 'kols', mint: string): Promise<T | null> {
  if (!(await lookupAccessGranted())) return null;
  const response = await fetch(`${API}/v1/${resource}?mint=${encodeURIComponent(mint)}`, {
    signal: AbortSignal.timeout(resource === 'kols' ? 14_000 : 10_000),
  });
  return response.ok ? ((await response.json()) as T) : null;
}

const activityLoaders = {
  holders: (mint: string) => loadTokenActivity<HolderProfile>('holders', mint),
  kols: (mint: string) => loadTokenActivity<KolTokenActivity>('kols', mint),
};

const saved = savedCallsView({
  async loadHistory({ mint, postedAt }) {
    if (!(await lookupAccessGranted())) return null;
    const response = await fetch(`${API}/v1/inline/history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mint, postedAt }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? ((await response.json()) as InlineHistory) : null;
  },
  showMessage: toast,
});

function renderMatches() {
  const result = lookupResult();
  if (result) {
    const direct = new Set(result.directMints ?? []);
    const post = state?.post;
    const postedAt = post?.postId === result.postId ? xPostTime(result.postId) : null;
    const card = (token: LookupResult['candidates'][number], featured: boolean) => {
      const { mint, name, symbol } = token;
      const signal = saveButtons.signal;
      const directCall =
        token.verifiedMint && direct.has(mint) && post && postedAt != null
          ? {
              postedAt,
              postUrl: post.url,
              signal,
              async save() {
                try {
                  await saveCall({ mint, name, symbol, postedAt, postUrl: post.url });
                  if (!signal.aborted) toast('Call saved');
                  return true;
                } catch {
                  if (!signal.aborted) toast('Could not save call', true);
                  return false;
                }
              },
            }
          : undefined;
      return tokenCard(token, featured, copy, (address) => visit('evidence', address), activityLoaders, directCall);
    };
    const statedContract = direct.size || result.directCheck;
    const primary = statedContract ? result.candidates.filter(({ mint }) => direct.has(mint)) : result.candidates;
    const related = statedContract ? result.candidates.filter(({ mint }) => !direct.has(mint)) : [];
    app.append(
      resultToolbar(result, primary.length),
      matchStatus(result, primary.length) ?? '',
      ...primary.map((token, index) => card(token, index === 0 && result.verdict === 'match')),
    );
    if (related.length)
      app.append(disclosure(`Related evidence (${related.length})`, ...related.map((token) => card(token, false))));
    if (result.weakLeads.length)
      app.append(
        disclosure(
          `Ticker-only leads (${result.weakLeads.length})`,
          h('p', { class: 'muted' }, 'These tokens share a ticker with the post.'),
          ...result.weakLeads.map((token) => card(token, false)),
        ),
      );
    const source = postPreview(state?.post);
    if (source)
      app.append(h('section', { class: 'source-section' }, h('h2', { class: 'source-title' }, 'Source post'), source));
    return;
  }
  switch (state?.phase) {
    case 'extracting':
    case 'searching':
      app.append(
        h('h1', { class: 'view-title' }, 'Matches'),
        h(
          'section',
          { class: 'message-card loading', role: 'status' },
          h('span', { class: 'argus-loader' }, argusMark(true)),
          h('h2', {}, state.phase === 'extracting' ? 'Reading post' : 'Finding tokens'),
        ),
        postPreview(state.post) ?? '',
      );
      return;
    case 'stale':
      app.append(
        message(
          'clock',
          'Results discarded',
          'Check the post now open on X.',
          'v-stale',
          openPost ? checkButton() : undefined,
        ),
      );
      return;
    case 'error': {
      const titles = {
        api_unreachable: 'Argus API is offline',
        api_error: 'The lookup failed',
        permission: 'Post access needed',
        extract: 'Post not readable',
      } as const;
      app.append(
        message(
          state.errorKind === 'api_unreachable' ? 'cloud' : 'warn',
          state.errorKind ? titles[state.errorKind] : 'Something went wrong',
          state.errorKind === 'api_unreachable'
            ? __ARGUS_HOSTED__
              ? 'Try again when the Argus service is reachable.'
              : 'Start the local API, then try again.'
            : (state.message ?? ''),
          'v-error',
          retryButton(),
        ),
      );
      return;
    }
    default: {
      app.append(startGuide());
      if (!openPost) app.append(inpageSetting());
    }
  }
}

function startGuide() {
  const nextStep = openPost
    ? checkButton()
    : external('https://x.com/home', { class: 'primary-button' }, 'Open X', icon('trade'));
  const hint = inpageOn
    ? 'Tap the ARGUS eye under the post you want to check.'
    : 'Open the post, then click ARGUS in the Chrome toolbar.';

  return h(
    'section',
    { class: 'message-card guide', 'aria-labelledby': 'guide-title' },
    h('span', { class: 'message-icon' }, icon('scan')),
    h('h1', { class: 'view-title', id: 'guide-title' }, 'Check an X post'),
    h('p', {}, 'Find related Solana tokens and see why they match.'),
    nextStep,
    openPost ? null : h('p', { class: 'guide-hint' }, hint),
  );
}

function checkButton() {
  const button = primary('Check this post', 'eye', () => void relookup());
  button.id = 'check-post';
  return button;
}

function lookupResult() {
  return state?.phase === 'done' && state.result?.postId === state.postId ? state.result : null;
}

function switchSetting(
  id: string,
  label: string,
  hint: string,
  glyph: IconName,
  checked: boolean,
  toggle: () => void | Promise<void>,
  disabled = false,
) {
  const button = h(
    'button',
    {
      type: 'button',
      id,
      class: 'switch',
      role: 'switch',
      'aria-label': label,
      'aria-checked': String(checked),
      ...(disabled ? { disabled: '' } : {}),
    },
    h('span', { class: 'knob' }),
  );
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await toggle();
    } finally {
      button.disabled = disabled;
    }
  });
  return h(
    'section',
    { class: 'setting' },
    h('span', { class: 'setting-icon' }, icon(glyph)),
    h('div', { class: 'grow' }, h('strong', {}, label), h('p', {}, hint)),
    button,
  );
}

function inpageSetting() {
  return switchSetting(
    'inpage-switch',
    'Argus buttons on X',
    'Check X posts and profile links with the Argus API.',
    'eye',
    inpageOn,
    async () => {
      try {
        if (inpageOn) {
          const origins = await grantedXOrigins((query) => chrome.permissions.contains(query));
          if (origins.length && !(await chrome.permissions.remove({ origins }))) {
            toast('Could not remove X access', true);
          }
        } else {
          await chrome.tabs.create({ url: chrome.runtime.getURL('enable.html') });
        }
      } catch {
        toast('Could not change X access', true);
      }
    },
  );
}

function inlineSetting() {
  return switchSetting(
    'inline-previews-switch',
    'Inline token previews',
    inpageOn
      ? 'Automatically send contracts and cashtags in visible X posts to the Argus API.'
      : 'Enable the Argus button to use previews.',
    'scan',
    inpageOn && inlinePreviewsOn,
    () =>
      chrome.storage.local
        .set({ [INLINE_PREVIEWS_KEY]: !inlinePreviewsOn })
        .catch(() => toast('Could not save previews', true)),
    !inpageOn,
  );
}

function renderSettings() {
  const apiOnline = apiStatus.dataset.state;
  const refresh = action('Check connection', 'refresh', () => void pingApi());
  const editShortcut = action('Edit shortcut', 'external', () => {
    void chrome.tabs
      .create({ url: 'chrome://extensions/shortcuts' })
      .catch(() => toast('Could not open shortcuts', true));
  });
  app.append(
    h('h1', { class: 'view-title' }, 'Settings'),
    inpageSetting(),
    inlineSetting(),
    h(
      'section',
      { class: 'setting' },
      h('span', { class: 'setting-icon' }, icon('server')),
      h(
        'div',
        { class: 'grow' },
        h('strong', {}, 'Argus API'),
        h('p', { id: 'api-setting-status' }, connectionText(apiOnline)),
      ),
      refresh,
    ),
    h(
      'section',
      { class: 'setting' },
      h('span', { class: 'setting-icon' }, icon('keyboard')),
      h(
        'div',
        { class: 'grow' },
        h('strong', {}, 'Keyboard shortcut'),
        shortcut ? h('p', {}, h('kbd', {}, shortcut)) : null,
      ),
      editShortcut,
    ),
  );
  if (__ARGUS_HOSTED__) {
    const turnOff = h('button', { type: 'button', class: 'text-button' }, 'Turn off lookups');
    turnOff.disabled = changingAccess;
    turnOff.addEventListener('click', () => void changeLookupAccess(false, turnOff));
    app.append(
      h(
        'section',
        { class: 'setting' },
        h('span', { class: 'setting-icon' }, icon('shield')),
        h('div', { class: 'grow' }, h('strong', {}, 'Hosted lookups'), h('p', {}, 'Argus service access is enabled.')),
        turnOff,
      ),
    );
  }
}

function renderLookupConsent() {
  if (lookupAccess === 'checking') {
    app.append(h('p', { class: 'muted', role: 'status' }, 'Checking lookup access…'));
    return;
  }
  const enable = primary('Enable lookups', 'shield', () => void changeLookupAccess(true, enable));
  enable.disabled = changingAccess;
  app.append(
    h(
      'section',
      { class: 'message-card guide', 'aria-labelledby': 'lookup-access-title' },
      h('h1', { id: 'lookup-access-title', class: 'view-title' }, 'Enable Argus lookups'),
      h(
        'p',
        {},
        'Checks send the selected X post’s text, links and image URLs or the profile’s handle and token references to the Argus service. Argus queries market and blockchain providers to verify token matches.',
      ),
      h(
        'p',
        {},
        'If you turn on inline previews, Argus automatically sends recognized contracts, cashtags and post links from visible posts on X.',
      ),
      h('p', {}, 'Your saved calls and preferences stay in Chrome.'),
      enable,
    ),
  );
}

async function changeLookupAccess(enable: boolean, button: HTMLButtonElement) {
  if (changingAccess) return;
  changingAccess = true;
  button.disabled = true;
  try {
    await (enable ? grantLookupAccess() : revokeLookupAccess());
  } catch {
    toast('Could not update lookup access', true);
  } finally {
    changingAccess = false;
    button.disabled = false;
    await refreshLookupAccess();
  }
}

async function refreshLookupAccess() {
  const revision = ++accessRevision;
  const granted = await lookupAccessGranted().catch(() => false);
  if (revision !== accessRevision) return;
  const prior = lookupAccess;
  lookupAccess = granted ? 'granted' : 'required';
  render();
  if (lookupAccess === prior) return;
  if (granted) {
    apiStatus.querySelector('.label')!.textContent = 'Connecting';
    void pingApi();
  } else {
    delete apiStatus.dataset.state;
    apiStatus.querySelector('.label')!.textContent = 'Lookups off';
  }
}

function render() {
  const allowed = lookupAccess === 'granted';
  nav.hidden = !allowed;
  if (allowed && page === 'saved' && saved.node.parentElement === app) return;
  saveButtons.abort();
  saveButtons = new AbortController();
  app.replaceChildren();
  document.body.dataset.view = allowed ? page : 'access';
  app.dataset.phase = state?.phase ?? 'empty';
  for (const button of tabs) {
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  if (!allowed) return renderLookupConsent();
  if (page === 'settings') return renderSettings();
  if (page === 'saved') {
    app.append(saved.node);
    void saved.refresh();
    return;
  }
  if (page === 'matches') return renderMatches();
  const result = lookupResult();
  if (result) {
    app.append(...resultEvidence(result, state?.post, copy).filter((section) => section !== null));
  } else {
    app.append(
      h('h1', { class: 'view-title' }, 'Evidence'),
      message(
        'evidence',
        'No evidence yet',
        'Check an X post to see what links it to a token.',
        '',
        primary('Go to Matches', 'eye', () => visit('matches')),
      ),
    );
  }
}

async function relookup() {
  const tabId = currentTabId;
  if (tabId == null) return;
  try {
    const result = (await chrome.runtime.sendMessage({ type: 'relookup', tabId })) as
      { ok: boolean; message?: string } | undefined;
    if (currentTabId === tabId && !result?.ok) toast(result?.message ?? 'Could not check this post', true);
  } catch {
    if (currentTabId === tabId) toast('Could not check this post', true);
  }
}

async function refreshOpenPost(tabId: number, revision: number) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tabId !== currentTabId || revision !== tabRevision) return;
  const onPost = tab?.url ? Boolean(statusIdFromUrl(tab.url)) : false;
  if (openPost === onPost) return;
  openPost = onPost;
  if (page === 'matches' && (!state || state.phase === 'unsupported' || state.phase === 'stale')) render();
}

async function showTab(tabId: number | null) {
  if (currentTabId !== tabId) {
    currentTabId = tabId;
    openPost = false;
    state = undefined;
    if (page !== 'saved') app.scrollTop = 0;
    render();
  }
  const revision = ++tabRevision;
  if (tabId == null) return;
  const key = `tab:${tabId}`;
  await chrome.runtime.sendMessage({ type: 'reconcile-tab', tabId }).catch(() => {});
  const values = await chrome.storage.session.get(key).catch(() => ({}) as Record<string, unknown>);
  if (revision === tabRevision) {
    state = values[key] as TabState | undefined;
    render();
  }
  void refreshOpenPost(tabId, tabRevision);
}

function connectionText(connection: string | undefined) {
  return connection === 'online' ? 'Connected' : connection === 'offline' ? 'Offline' : 'Connecting';
}

let healthRevision = 0;
async function pingApi() {
  if (lookupAccess !== 'granted') return;
  const revision = ++healthRevision;
  let online = false;
  try {
    online = (await fetch(`${API}/v1/health`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    online = false;
  }
  if (revision !== healthRevision || lookupAccess !== 'granted') return;
  apiStatus.dataset.state = online ? 'online' : 'offline';
  const label = connectionText(apiStatus.dataset.state);
  const headerLabel = apiStatus.querySelector('.label')!;
  if (headerLabel.textContent !== label) headerLabel.textContent = label;
  const setting = document.getElementById('api-setting-status');
  if (setting) setting.textContent = label;
}

async function refreshPermissions(announce = true) {
  const revision = ++permissionRevision;
  const origins = await grantedXOrigins((query) => chrome.permissions.contains(query)).catch(() => null);
  if (!origins || revision !== permissionRevision) return;
  const next = origins.length > 0;
  if (inpageOn === next) return;
  inpageOn = next;
  if (announce) toast(inpageOn ? 'Argus buttons added to X' : 'Argus buttons removed');
  render();
  if (currentTabId != null) void refreshOpenPost(currentTabId, tabRevision);
}

async function init() {
  const tide = document.querySelector<HTMLCanvasElement>('#tide-background');
  const stopTide = tide ? mountTide(tide) : undefined;
  if (stopTide)
    window.addEventListener('pagehide', (event) => {
      if (!event.persisted) stopTide();
    });
  chrome.permissions.onAdded.addListener(() => void refreshPermissions());
  chrome.permissions.onRemoved.addListener(() => void refreshPermissions());
  await refreshPermissions(false);
  let inlineChanged = false;
  chrome.storage.local.onChanged.addListener((changes) => {
    if (LOOKUP_ACCESS_KEY in changes) void refreshLookupAccess();
    if (page === 'saved' && Object.keys(changes).some(isSavedCallKey)) void saved.refresh();
    if (!(INLINE_PREVIEWS_KEY in changes)) return;
    inlineChanged = true;
    inlinePreviewsOn = changes[INLINE_PREVIEWS_KEY]?.newValue === true;
    document
      .getElementById('inline-previews-switch')
      ?.setAttribute('aria-checked', String(inpageOn && inlinePreviewsOn));
  });
  void refreshLookupAccess();
  const preferences = await chrome.storage.local.get(INLINE_PREVIEWS_KEY).catch(() => ({}));
  if (!inlineChanged) inlinePreviewsOn = (preferences as Record<string, unknown>)[INLINE_PREVIEWS_KEY] === true;
  shortcut =
    (await chrome.commands.getAll().catch(() => [])).find((command) => command.name === '_execute_action')?.shortcut ??
    '';
  const pinned = __ARGUS_TEST__ ? Number(new URLSearchParams(location.search).get('tab')) : 0;
  chrome.storage.session.onChanged.addListener((changes) => {
    if (currentTabId == null) return;
    const changed = changes[`tab:${currentTabId}`];
    if (!changed) return;
    ++tabRevision;
    state = changed.newValue as TabState | undefined;
    if (page !== 'settings') render();
  });
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (tabId !== currentTabId || !info.url) return;
    ++tabRevision;
    void refreshOpenPost(tabId, tabRevision);
  });
  render();
  if (Number.isInteger(pinned) && pinned > 0) {
    await showTab(pinned);
  } else {
    chrome.tabs.onActivated.addListener((info) => void showTab(info.tabId));
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    if (!tabRevision) await showTab(tab?.id ?? null);
  }
  setInterval(pingApi, 30_000);
}

void init();
