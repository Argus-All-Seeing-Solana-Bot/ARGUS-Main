// Side panel UI. Renders the state the service worker stored for the active tab.
// All API data is inserted with textContent; only the constant icon strings below are parsed as markup.
import type { Candidate, Evidence, LookupResult, ProviderStatus, Verdict } from '../../shared/types.ts';
import type { TabState } from './controller.ts';
import { formatFindings } from './findings.ts';
import { shortMint, statusIdFromUrl } from '../../shared/solana.ts';
import { X_ORIGINS } from './xorigins.ts';

const API = __ARGUS_API__;

// ---------------------------------------------------------------------------
// tiny DOM helpers
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.append(k);
  return el;
}
const ICONS = {
  check: '<path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="2"/>',
  x: '<path d="M4 4l16 16M20 4L4 20" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  globe: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" fill="none" stroke="currentColor" stroke-width="2"/>',
  send: '<path d="M21 3L3 10.5l7 2.5 2.5 7L21 3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/>',
  ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  warn: '<path d="M12 3l10 18H2L12 3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v5M12 18h.01" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  split: '<circle cx="6" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="18" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="19" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 9v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V9M12 14v2" fill="none" stroke="currentColor" stroke-width="2"/>',
  search: '<circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-4-4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  clock: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7v5l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v6M12 7.5h.01" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  chev: '<path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
} as const;
function icon(name: keyof typeof ICONS, cls = ''): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  svg.innerHTML = ICONS[name]; // constant, never network data
  return svg;
}
const logoImg = (cls: string) => h('img', { class: cls, src: 'icons/logo.png', alt: '' });

const app = document.getElementById('app')!;
const actions = document.getElementById('actions')!;
const toastEl = document.getElementById('toast')!;
let currentTabId: number | null = null;

// ---------------------------------------------------------------------------
// formatting
const usd = (n: number | null | undefined) =>
  n == null ? '—' : n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${n.toFixed(0)}`;
function age(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = (Date.now() - Date.parse(iso)) / 86_400_000;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))}h ago`;
  if (d < 60) return `${Math.round(d)}d ago`;
  if (d < 730) return `${Math.round(d / 30)}mo ago`;
  return `${(d / 365).toFixed(1)}y ago`;
}
const compact = (n: number | null) => (n == null ? '—' : n >= 1e12 ? `${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n.toLocaleString());
const day = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : '—');
function safeHttps(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// clipboard + toast
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string) {
  toastEl.replaceChildren(icon('check'), text);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1600);
}
async function copy(text: string, what: string, btn?: HTMLElement) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', {}, text);
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(`${what} copied`);
  if (btn) {
    btn.classList.add('copied');
    btn.replaceChildren(icon('check'));
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.replaceChildren(icon('copy'));
    }, 1400);
  }
}

// ---------------------------------------------------------------------------
// components
const EVIDENCE_NAME: Record<Evidence['kind'], string> = {
  explicit_address: 'Explicit address',
  token_link: 'Token link',
  linked_post: 'Links this post',
  same_artwork: 'Same artwork',
  similar_artwork: 'Similar artwork',
  ticker_text: 'Ticker text',
};
const PROVIDER_NAME: Record<ProviderStatus['provider'], string> = {
  solana_rpc: 'Solana RPC',
  dexscreener: 'DEX Screener',
  post_images: 'X images',
  link_resolver: 't.co links',
  token_metadata: 'Helius',
  launch_watcher: 'Launch watcher',
};
const VERDICT: Record<Verdict, { title: string; icon: keyof typeof ICONS }> = {
  match: { title: 'Match found', icon: 'check' },
  conflict: { title: 'Conflicting evidence', icon: 'warn' },
  ambiguous: { title: 'Several tokens are tied to this post', icon: 'split' },
  no_reliable_match: { title: 'No reliable match', icon: 'search' },
  incomplete: { title: 'Search incomplete', icon: 'cloud' },
};

function verdictCard(cls: string, title: string, text: string, ic: keyof typeof ICONS): HTMLElement {
  return h(
    'section',
    { class: `verdict ${cls} fade-in`, id: 'verdict' },
    h('div', { class: 'icon' }, icon(ic)),
    h('div', { class: 'body' }, h('div', { class: 'title' }, title), h('p', { class: 'headline' }, text)),
  );
}

function evidenceRow(e: Evidence): HTMLElement {
  return h(
    'li',
    { class: `ev k-${e.kind}` },
    h('span', { class: 'dot' }),
    h('div', {}, h('div', { class: 'kind' }, EVIDENCE_NAME[e.kind]), h('div', { class: 'label' }, e.label), e.detail ? h('span', { class: 'detail' }, e.detail) : null),
  );
}

function stat(k: string, v: string): HTMLElement {
  return h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v));
}

function candidateCard(c: Candidate, rank: number | null): HTMLElement {
  const copyBtn = h('button', { class: 'icon-btn', title: 'Copy mint address', 'aria-label': 'Copy mint address' }, icon('copy'));
  copyBtn.addEventListener('click', () => copy(c.mint, 'Mint address', copyBtn));
  const src = safeHttps(c.sourceUrl);
  const initial = (c.symbol ?? c.name ?? '?').slice(0, 1).toUpperCase();
  const avatar = c.artworkThumb?.startsWith('data:image/') ? h('img', { class: 'avatar', src: c.artworkThumb, alt: '' }) : h('div', { class: 'avatar placeholder' }, initial);
  const badges: Child[] = [
    c.program ? h('span', { class: 'badge' }, c.program === 'token-2022' ? 'Token-2022' : 'SPL Token') : null,
    c.verifiedMint ? h('span', { class: 'badge ok' }, icon('check'), 'Mint verified') : h('span', { class: 'badge warn' }, icon('warn'), 'Unverified'),
  ];
  // On-chain authorities: a live mint or freeze authority lets someone mint more or freeze holders.
  const mintOk = c.mintAuthority === 'renounced';
  const freezeOk = c.freezeAuthority === 'renounced';
  const auth: Child[] = [
    c.mintAuthority ? h('span', { class: `auth ${mintOk ? 'ok' : 'warn'}`, title: mintOk ? 'No one can mint more of this token.' : 'Someone can still mint more of this token.' }, icon(mintOk ? 'lock' : 'warn'), mintOk ? 'Mint renounced' : 'Mint authority active') : null,
    c.freezeAuthority ? h('span', { class: `auth ${freezeOk ? 'ok' : 'warn'}`, title: freezeOk ? 'No one can freeze holders’ tokens.' : 'Someone can freeze holders’ tokens.' }, icon(freezeOk ? 'lock' : 'warn'), freezeOk ? 'No freeze' : 'Freeze authority active') : null,
  ];
  const linkIcon = { x: 'x', telegram: 'send', website: 'globe', other: 'globe' } as const;
  const links = c.links
    .map((l) => ({ l, url: safeHttps(l.url) }))
    .filter((x) => x.url)
    .map(({ l, url }) => h('a', { class: `link-chip k-${l.kind}`, href: url!, target: '_blank', rel: 'noopener noreferrer', title: url! }, icon(linkIcon[l.kind]), l.label));
  return h(
    'article',
    { class: `card tier-${c.tier} fade-in`, 'data-mint': c.mint },
    rank ? h('span', { class: 'rank' }, `#${rank}`) : null,
    h(
      'div',
      { class: 'card-head' },
      avatar,
      h('div', { class: 'who' }, h('div', { class: 'name' }, c.name ?? 'Unnamed token', c.symbol ? h('span', { class: 'ticker' }, `$${c.symbol}`) : null), h('div', { class: 'badges' }, ...badges)),
    ),
    c.description ? h('p', { class: 'desc' }, c.description) : null,
    links.length ? h('div', { class: 'links' }, ...links) : null,
    h('div', { class: 'mint-field' }, h('code', { class: 'mint' }, c.mint.slice(0, Math.ceil(c.mint.length / 2)), h('wbr'), c.mint.slice(Math.ceil(c.mint.length / 2))), copyBtn),
    h('ul', { class: 'evidence' }, ...c.evidence.map(evidenceRow)),
    c.market
      ? h('div', { class: 'stats' }, stat('Liquidity', usd(c.market.liquidityUsd)), stat('FDV', usd(c.market.fdv)), stat('Pair age', age(c.market.pairCreatedAt)))
      : c.supply != null || c.priceUsd != null
        ? h('div', { class: 'stats' }, stat('Supply', compact(c.supply)), stat('Price', c.priceUsd != null ? `$${c.priceUsd.toPrecision(3)}` : '—'), stat('Market', c.priceUsd != null && c.supply != null ? usd(c.priceUsd * c.supply) : '—'))
        : null,
    auth.some(Boolean) ? h('div', { class: 'auths' }, ...auth) : null,
    h(
      'div',
      { class: 'card-foot' },
      h('span', {}, c.market ? `${c.market.dexId}${c.market.quoteSymbol ? ` · ${c.market.quoteSymbol} pair` : ''}` : 'No trading pair found'),
      src ? h('a', { class: 'ext source', href: src, target: '_blank', rel: 'noopener noreferrer' }, c.sourceLabel, icon('ext')) : null,
    ),
  );
}

function panel(title: string, count: number | null, ...kids: Child[]): HTMLDetailsElement {
  return h(
    'details',
    { class: 'panel fade-in' },
    h('summary', {}, icon('chev', 'chev'), title, count != null ? h('span', { class: 'count' }, String(count)) : null),
    h('div', { class: 'inner' }, ...kids),
  );
}

function postPreview(s: TabState): HTMLElement | null {
  if (!s.post) return null;
  const p = s.post;
  const chips = [`${p.images.length} image${p.images.length === 1 ? '' : 's'}`, `${p.links.length} link${p.links.length === 1 ? '' : 's'}`];
  if (p.quoted) chips.push('quotes a post');
  return h(
    'section',
    { class: 'post fade-in' },
    h('div', { class: 'meta' }, h('span', { class: 'handle' }, `@${p.author ?? 'unknown'}`), h('div', { class: 'chip-row' }, ...chips.map((c) => h('span', { class: 'mini-chip' }, c)))),
    p.text ? h('p', { class: 'text' }, p.text) : h('p', { class: 'text muted' }, 'No text, image only.'),
    p.quoted ? h('div', { class: 'quote' }, h('b', {}, `Quoted @${p.quoted.author ?? 'unknown'}: `), p.quoted.text.slice(0, 180) || '(image only)') : null,
  );
}

function metaBlock(r: LookupResult): HTMLElement {
  const c = r.coverage;
  const providers = r.providers.filter((p) => p.state !== 'not_needed');
  return h(
    'section',
    { class: 'meta-block fade-in' },
    h('div', { class: 'providers' }, ...providers.map((p) => h('span', { class: `prov ${p.state}`, title: p.message }, h('span', { class: 'dot' }), p.state === 'ok' ? PROVIDER_NAME[p.provider] : `${PROVIDER_NAME[p.provider]}: ${p.state}`))),
    r.discovery?.ran
      ? h(
          'p',
          { class: 'coverage' },
          h('b', {}, 'Live search: '),
          `checked ${r.discovery.checked} tokens beyond the index${r.discovery.queries.length ? ` for “${r.discovery.queries.join('”, “')}”` : ''}; ${r.discovery.found} tied to this post.${r.discovery.added ? ` ${r.discovery.added} added to the index.` : ''}`,
        )
      : null,
    h(
      'p',
      { class: 'coverage' },
      'Searched ',
      h('b', {}, `${c.tokens.toLocaleString()} indexed tokens`),
      ` (${c.tokensWithArtwork.toLocaleString()} with artwork, ${c.artworks.toLocaleString()} images${c.newestRefresh ? `, refreshed ${day(c.oldestRefresh)} to ${day(c.newestRefresh)}` : ''}). `,
      c.tokens ? 'Tokens outside the index can only be found by address, link or ticker.' : 'The index is empty, so only addresses and links can match.',
    ),
  );
}

// ---------------------------------------------------------------------------
// screens
// ---------------------------------------------------------------------------
// guide: how to check a post, and the opt-in in-page button
let inpageOn = false;
let shortcut = '';
async function refreshEnv() {
  inpageOn = await chrome.permissions.contains({ origins: [X_ORIGINS[0]!] });
  try {
    shortcut = (await chrome.commands.getAll()).find((c) => c.name === '_execute_action')?.shortcut ?? '';
  } catch {
    shortcut = '';
  }
}

function inpageCard(): HTMLElement {
  const btn = h('button', { class: inpageOn ? 'switch on' : 'switch', role: 'switch', 'aria-checked': String(inpageOn), 'aria-label': 'Argus button on posts', id: 'inpage-switch' }, h('span', { class: 'knob' }));
  btn.addEventListener('click', async () => {
    try {
      if (inpageOn) {
        if (await chrome.permissions.remove({ origins: X_ORIGINS })) toast('Argus button removed');
      } else {
        // Chrome often cannot show its permission prompt from a side panel, so ask from a tab.
        await chrome.tabs.create({ url: chrome.runtime.getURL('enable.html') });
      }
    } catch (e) {
      app.prepend(h('section', { class: 'callout fade-in' }, `Could not change the setting: ${(e as Error).message}`));
    }
  });
  return h(
    'section',
    { class: `feature${inpageOn ? ' active' : ''} fade-in` },
    h('div', { class: 'feature-icon' }, logoImg('mini')),
    h(
      'div',
      { class: 'feature-body' },
      h('div', { class: 'feature-title' }, 'Argus button on posts', inpageOn ? h('span', { class: 'pill-on' }, 'On') : null),
      h('p', {}, inpageOn ? 'Click the Argus eye in any post’s action row, right on your timeline.' : 'Adds an Argus eye to every post’s action row. Chrome asks once to let Argus access x.com; it reads a post only when you click its button.'),
    ),
    btn,
  );
}

function methods(): HTMLElement {
  const kbd = (k: string) => h('kbd', {}, k);
  const keys = shortcut ? shortcut.replace(/⌥|Alt/g, ' ⌥ ').replace(/⇧|Shift/g, ' ⇧ ').replace(/\+/g, ' ').trim().split(/\s+/) : [];
  return h(
    'ol',
    { class: 'steps fade-in' },
    h('li', {}, h('span', { class: 'n' }, '1'), h('div', {}, h('b', {}, 'Open a post'), h('span', { class: 'sub' }, ' then click the Argus icon in the toolbar'), keys.length ? h('span', { class: 'sub' }, ' or press ', ...keys.map(kbd)) : null)),
    h('li', {}, h('span', { class: 'n' }, '2'), h('div', {}, h('b', {}, 'Right-click a post'), h('span', { class: 'sub' }, ' (its image or timestamp) and choose “Check this post with Argus”'))),
  );
}

function screenGuide(title: string, sub: string) {
  app.append(
    h('section', { class: 'hero-empty fade-in' }, logoImg('orb'), h('h1', {}, title), h('p', {}, sub)),
    inpageCard(),
    h('div', { class: 'section-title' }, h('span', {}, 'Other ways to check a post')),
    methods(),
  );
}

function screenEmpty() {
  screenGuide('See which token a post means', 'Argus checks the addresses, token links and images in an X post against Solana, and shows the evidence for every match.');
}

async function maybeOfferCheck(tabId: number) {
  // With x.com access we can see the tab's URL and offer a one-click check on a post page.
  if (!inpageOn) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url || !statusIdFromUrl(tab.url) || currentTabId !== tabId || app.dataset.phase !== 'empty') return;
  const go = h('button', { class: 'btn', id: 'check-post' }, icon('eye'), 'Check this post');
  go.addEventListener('click', () => relookup());
  actions.replaceChildren(h('div', { class: 'action-bar' }, go));
}

function screenBusy(s: TabState) {
  const reading = s.phase === 'extracting';
  const step = (label: string, state: 'done' | 'active' | '') => h('li', { class: state }, h('span', { class: 'tick' }, state === 'done' ? icon('check') : ''), label);
  app.append(
    h(
      'section',
      { class: 'scan fade-in' },
      h('div', { class: 'orb' }, logoImg('logo'), h('span', { class: 'ring' })),
      h(
        'ul',
        { class: 'progress' },
        step('Reading the post', reading ? 'active' : 'done'),
        step('Verifying addresses and links on Solana', reading ? '' : 'active'),
        step('Matching images against indexed artwork', reading ? '' : 'active'),
      ),
    ),
    postPreview(s) ?? '',
    h('div', { class: 'skeleton' }),
  );
}

function screenResult(s: TabState, r: LookupResult) {
  const v = VERDICT[r.verdict];
  app.append(postPreview(s) ?? '', verdictCard(`v-${r.verdict}`, v.title, r.headline, v.icon));
  if (r.conflicts.length) app.append(h('section', { class: 'callout fade-in' }, h('ul', {}, ...r.conflicts.map((c) => h('li', {}, c)))));
  if (r.candidates.length)
    app.append(
      h(
        'section',
        {},
        h('div', { class: 'section-title' }, h('span', {}, r.candidates.length === 1 ? 'Candidate' : `Candidates · ${r.candidates.length}`), h('span', {}, 'by evidence')),
        ...r.candidates.map((c, i) => candidateCard(c, r.candidates.length > 1 ? i + 1 : null)),
      ),
    );
  if (r.weakLeads.length)
    app.append(
      h(
        'div',
        { class: 'weak' },
        panel('Ticker-only leads (not matches)', r.weakLeads.length, h('p', { class: 'muted' }, 'These tokens use a ticker written in the post. Anyone can reuse a ticker, so this alone identifies nothing.'), ...r.weakLeads.map((c) => candidateCard(c, null))),
      ),
    );
  if (r.addresses.length)
    app.append(
      panel(
        'Addresses and links found',
        r.addresses.length,
        h('ul', { class: 'rows' }, ...r.addresses.map((a) => h('li', { class: ['mint', 'pool'].includes(a.classification) ? '' : a.classification === 'wallet' ? '' : 'bad' }, h('code', {}, shortMint(a.address)), `${a.scope === 'quoted' ? 'Quoted post · ' : ''}${a.message}`))),
      ),
    );
  if (r.images.length)
    app.append(
      panel(
        'Images checked',
        r.images.length,
        h('div', { class: 'gallery' }, ...r.images.map((im) => h('figure', { class: im.state }, im.thumb?.startsWith('data:image/') ? h('img', { src: im.thumb, alt: '' }) : h('div', { class: 'ph' }, icon('warn')), h('figcaption', {}, `${im.scope === 'quoted' ? 'Quoted · ' : ''}${im.message}`)))),
      ),
    );
  const findings = formatFindings(r);
  const count = h('span', { class: `char-count${findings.length > 280 ? ' over' : ''}` }, `${findings.length}/280`);
  app.append(panel('Preview of copied findings', null, h('pre', { class: 'preview' }, findings), h('div', { class: 'char-count' }, count, findings.length > 280 ? ' · longer than a standard X reply' : ' · fits in an X reply')));
  for (const n of r.notes) app.append(h('p', { class: 'note fade-in' }, icon('info'), n));
  app.append(metaBlock(r));

  const copyBtn = h('button', { class: 'btn', id: 'copy-findings' }, icon('copy'), 'Copy findings');
  copyBtn.addEventListener('click', () => copy(findings, 'Findings'));
  const again = h('button', { class: 'btn secondary', title: 'Look up again', 'aria-label': 'Look up again' }, icon('refresh'));
  again.addEventListener('click', () => relookup());
  actions.replaceChildren(h('div', { class: 'action-bar' }, copyBtn, again));
}

function render(s: TabState | undefined) {
  app.replaceChildren();
  actions.replaceChildren();
  app.dataset.phase = s?.phase ?? 'empty';
  if (!s) return screenEmpty();
  switch (s.phase) {
    case 'unsupported':
      return screenGuide('Pick a post to check', 'Argus checks one post at a time. On the timeline, use the Argus button under a post, or right-click it.');
    case 'extracting':
    case 'searching':
      return screenBusy(s);
    case 'stale':
      app.append(verdictCard('v-stale', 'Results discarded', s.message ?? '', 'clock'));
      return;
    case 'error': {
      const titles: Record<string, string> = { api_unreachable: 'Argus API is offline', api_error: 'The lookup failed', permission: 'Access needed', extract: 'Post not readable' };
      app.append(verdictCard(`v-error err-${s.errorKind}`, titles[s.errorKind ?? ''] ?? 'Something went wrong', s.message ?? '', s.errorKind === 'api_unreachable' ? 'cloud' : 'warn'), postPreview(s) ?? '');
      const again = h('button', { class: 'btn secondary wide' }, icon('refresh'), 'Try again');
      again.addEventListener('click', () => relookup());
      actions.replaceChildren(h('div', { class: 'action-bar' }, again));
      return;
    }
    case 'done':
      if (s.result && s.result.postId === s.postId) screenResult(s, s.result);
      return;
  }
}

// ---------------------------------------------------------------------------
// wiring
async function relookup() {
  if (currentTabId == null) return;
  const r = (await chrome.runtime.sendMessage({ type: 'relookup', tabId: currentTabId })) as { ok: boolean; message?: string } | undefined;
  if (r && !r.ok) app.prepend(h('section', { class: 'callout fade-in' }, r.message ?? 'Could not re-run.'));
}

async function showTab(tabId: number | null) {
  currentTabId = tabId;
  if (tabId == null) return render(undefined);
  const k = `tab:${tabId}`;
  const got = await chrome.storage.session.get(k);
  if (currentTabId !== tabId) return;
  render(got[k] as TabState | undefined);
  if (!got[k]) void maybeOfferCheck(tabId);
}

async function pingApi() {
  const pill = document.getElementById('api-status')!;
  const label = pill.querySelector('.label')!;
  try {
    const res = await fetch(`${API}/v1/health`, { signal: AbortSignal.timeout(3000) });
    const ok = res.ok;
    pill.className = `status-pill ${ok ? 'online' : 'offline'}`;
    label.textContent = ok ? 'Online' : 'API error';
  } catch {
    pill.className = 'status-pill offline';
    label.textContent = 'API offline';
  }
}

async function init() {
  await refreshEnv();
  // The test build opens the panel as a normal page pinned to a tab via ?tab=<id>.
  const pinned = Number(new URLSearchParams(location.search).get('tab'));
  if (Number.isInteger(pinned) && pinned > 0) {
    await showTab(pinned);
  } else {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await showTab(tab?.id ?? null);
    chrome.tabs.onActivated.addListener((info) => void showTab(info.tabId));
  }
  // Re-render when x.com access is granted (from the enable tab) or removed.
  const onPerm = async () => {
    const was = inpageOn;
    await refreshEnv();
    if (was !== inpageOn) {
      if (inpageOn) toast('Argus button added to posts');
      void showTab(currentTabId);
    }
  };
  chrome.permissions.onAdded.addListener(() => void onPerm());
  chrome.permissions.onRemoved.addListener(() => void onPerm());
  chrome.storage.session.onChanged.addListener((changes) => {
    if (currentTabId == null) return;
    const c = changes[`tab:${currentTabId}`];
    if (c) render(c.newValue as TabState | undefined);
  });
  void pingApi();
  setInterval(pingApi, 30_000);
}
void init();
