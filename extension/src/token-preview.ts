import type { HolderProfile, InlineToken, KolTokenActivity } from '../../shared/types.ts';
import { argusMark } from './argus-mark.ts';
import { brandMark } from './brand-marks.ts';
import { holderView } from './holder-view.ts';
import { external, h, icon } from './hud-elements.ts';
import { kolView } from './kol-view.ts';
import { saveCallButton } from './saved-call-button.ts';
import { saveCall } from './saved-calls.ts';
import { addressLine, age, dollars, holderCount } from './token-display.ts';
import { tradeLinks } from './trade-links.ts';

export interface TokenPreviewLoaders {
  loadHolders: (mint: string) => Promise<HolderProfile | null>;
  loadKols: (mint: string) => Promise<KolTokenActivity | null>;
}

interface TokenPreviewOptions extends TokenPreviewLoaders {
  token: InlineToken;
  history: {
    chartSlot: HTMLElement;
    change?: HTMLElement;
    loadVisible(): void;
    dispose(): void;
  };
  sourceLabel?: string;
  post?: { postedAt: number; url: string };
  expanded?: boolean;
}

export const money = (value: number | null) => (value == null ? '—' : dollars(value));

export function tokenLabel(token: Pick<InlineToken, 'name' | 'symbol' | 'mint'>) {
  return token.symbol ? `$${token.symbol}` : (token.name ?? `${token.mint.slice(0, 5)}…${token.mint.slice(-4)}`);
}

function figures(token: InlineToken) {
  const stat = (label: string, value: string) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
  return h(
    'dl',
    { class: 'figures' },
    stat('Market cap', money(token.marketCapUsd)),
    stat('Liquidity', money(token.liquidityUsd)),
    stat('24h volume', money(token.volume24hUsd)),
    stat('Holders', token.holders == null ? '—' : holderCount(token.holders)),
    stat('Token age', token.createdAt ? age(token.createdAt) : '—'),
  );
}

function destinations(token: InlineToken) {
  const market = token.pairAddress ? { pairAddress: token.pairAddress, baseMint: token.mint } : null;
  return h(
    'div',
    { class: 'destinations', role: 'group', 'aria-label': 'Trade links' },
    ...tradeLinks(token.mint, market).map(({ id, name, href }) => {
      const mark = brandMark(id);
      const path = mark.getAttribute('src');
      mark.loading = 'lazy';
      if (path) mark.src = chrome.runtime.getURL(path);
      return external(href, { 'aria-label': `Open on ${name}` }, mark, name, icon('trade'));
    }),
  );
}

async function copyMint(value: string, status: HTMLElement, signal: AbortSignal) {
  status.classList.remove('copy-error');
  try {
    await navigator.clipboard.writeText(value);
    if (signal.aborted) return false;
    status.textContent = 'Contract address copied.';
    return true;
  } catch {
    if (!signal.aborted) {
      status.textContent = 'Could not copy the address.';
      status.classList.add('copy-error');
    }
    return false;
  }
}

function saveInlineCall(
  token: InlineToken,
  postUrl: string,
  postedAt: number,
  status: HTMLElement,
  signal: AbortSignal,
) {
  const action = saveCallButton(
    async () => {
      status.classList.remove('copy-error');
      try {
        await saveCall({ mint: token.mint, name: token.name, symbol: token.symbol, postUrl, postedAt });
        if (!signal.aborted) status.textContent = 'Call saved.';
        return true;
      } catch {
        if (!signal.aborted) {
          status.textContent = 'Could not save this call.';
          status.classList.add('copy-error');
        }
        return false;
      }
    },
    { mint: token.mint, postUrl, signal },
  );
  action.classList.add('quiet');
  return h('div', { class: 'call-actions' }, action);
}

export function mountTokenPreview(
  { token, history, sourceLabel, post, expanded = false, loadHolders, loadKols }: TokenPreviewOptions,
  copyStatus: HTMLElement,
) {
  const controls = new AbortController();
  const body = h('div', { class: 'body', id: 'argus-token-details', hidden: '' });
  const trigger = h(
    'button',
    {
      class: 'strip',
      type: 'button',
      'aria-label': `${tokenLabel(token)} token preview`,
      'aria-expanded': 'false',
      'aria-controls': body.id,
      ...(sourceLabel ? { title: sourceLabel } : {}),
    },
    argusMark(),
    h('strong', { class: 'token-label', title: token.name ?? tokenLabel(token) }, tokenLabel(token)),
    token.marketCapUsd != null ? h('span', { class: 'key-stat' }, `${money(token.marketCapUsd)} cap`) : null,
    token.liquidityUsd != null
      ? h(
          'span',
          { class: token.marketCapUsd == null ? 'key-stat' : 'secondary-stat' },
          `${money(token.liquidityUsd)} liq.`,
        )
      : null,
    history.change,
    sourceLabel ? h('span', { class: 'match-source' }, sourceLabel) : null,
    icon('chevron'),
  );
  const node = h('article', { class: 'token' }, trigger, history.chartSlot, body);

  function showDetails(expanded: boolean) {
    body.hidden = !expanded;
    trigger.setAttribute('aria-expanded', String(expanded));
    node.classList.toggle('expanded', expanded);
    if (expanded && !body.childElementCount) {
      if (token.name && token.symbol && token.name.toUpperCase() !== token.symbol.toUpperCase()) {
        body.append(h('p', { class: 'token-name' }, token.name));
      }
      body.append(
        figures(token),
        addressLine(token.mint, (value) => copyMint(value, copyStatus, controls.signal)),
        destinations(token),
      );
      if (post) body.append(saveInlineCall(token, post.url, post.postedAt, copyStatus, controls.signal));
      body.append(kolView(token.mint, loadKols, post?.postedAt ?? null), holderView(token.mint, loadHolders));
    }
  }
  trigger.addEventListener(
    'click',
    () => {
      showDetails(body.hidden);
      if (!body.hidden) history.loadVisible();
    },
    { signal: controls.signal },
  );
  if (expanded) showDetails(true);
  return {
    node,
    loadVisible: history.loadVisible,
    dispose() {
      controls.abort();
      history.dispose();
    },
  };
}
