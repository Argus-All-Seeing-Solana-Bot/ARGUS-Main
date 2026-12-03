import { RECEIPT_CANDLE_MS, RECEIPT_CLOSE_LAG_MS } from '../../shared/call-receipt.ts';
import type { ProfileToken } from '../../shared/profile-tokens.ts';
import { shortMint } from '../../shared/solana.ts';
import type { InlineHistory } from '../../shared/types.ts';
import { argusMark } from './argus-mark.ts';
import { h } from './hud-elements.ts';
import { INLINE_CARD_STYLE } from './inline-card-style.ts';
import { chartDate, pricePlot, usdPrice } from './price-plot.ts';
import type { ProfileTokenViewOptions } from './profile-token-inpage.ts';
import { mountTokenPreview, tokenLabel } from './token-preview.ts';

type LoadHistory = ProfileTokenViewOptions['loadHistory'];

const PROFILE_TOKENS_STYLE = `
  .profile-tokens { display: grid; gap: 8px; padding: 8px 0 4px; }
  .profile-token-heading { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 15px; }
  .profile-token-heading svg { flex: 0 0 17px; height: 15px; }
  .profile-token-source { font: 400 11px/1.35 var(--mono); color: var(--muted); overflow-wrap: anywhere; }
  .profile-token-content { display: grid; gap: 6px; min-width: 0; }
  .profile-token-select { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  .profile-token-select select {
    min-width: 0;
    max-width: 100%;
    min-height: 28px;
    padding: 3px 6px;
    border: 1px solid var(--edge);
    border-radius: 6px;
    color: var(--text);
    background: var(--bg);
    font: inherit;
  }
  .profile-token-select select:focus-visible { outline: 1.5px solid var(--accent); outline-offset: 2px; }
  .profile-token-status { padding: 6px 9px; color: var(--muted); font: 400 12px/1.4 var(--sans); }
  .profile-token-retry { margin-inline-start: 4px; }
`;

function message(text: string, retry?: () => void) {
  const action = retry ? h('button', { type: 'button', class: 'quiet profile-token-retry' }, 'Retry') : null;
  if (retry && action) action.addEventListener('click', retry);
  return h('div', { class: 'profile-token-status' }, h('span', { role: 'status' }, text), action);
}

function recentPriceChart(points: InlineHistory['points']) {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || last.time < first.time) return null;
  const padding = first.time === last.time ? RECEIPT_CANDLE_MS / 2 : 0;
  const from = first.time - padding;
  const to = last.time + padding;
  const { canvas, drawn } = pricePlot(points, from, to, RECEIPT_CLOSE_LAG_MS);
  if (!drawn) return null;
  const price = usdPrice.format(last.priceUsd);
  const range =
    first === last ? chartDate.format(last.time) : `${chartDate.format(first.time)} to ${chartDate.format(last.time)}`;
  return h(
    'figure',
    { class: 'history', 'aria-label': `Recent USD price history, ${range}. Last close ${price}.` },
    h('figcaption', {}, h('span', {}, 'Recent price (USD)'), h('strong', { title: 'Last completed candle' }, price)),
    h('div', { class: 'plot' }, canvas),
    h(
      'div',
      { class: 'axis' },
      chartDate.format(first.time),
      first === last ? null : h('span', {}, chartDate.format(last.time)),
    ),
  );
}

function recentPriceView(mint: string, loadHistory: LoadHistory) {
  const chartSlot = h('div', { class: 'chart-slot' });
  let loading = false;
  let loaded = false;
  let disposed = false;

  async function loadVisible() {
    if (disposed || loading || loaded) return;
    loading = true;
    chartSlot.replaceChildren(message('Loading recent prices…'));
    try {
      const history = await loadHistory(mint);
      if (disposed) return;
      if (!history) throw new Error('Price history unavailable');
      chartSlot.replaceChildren(recentPriceChart(history.points) ?? message('No recent price history.'));
      loaded = true;
    } catch {
      if (!disposed) chartSlot.replaceChildren(message('Could not load recent prices.', loadVisible));
    } finally {
      loading = false;
    }
  }

  return {
    chartSlot,
    loadVisible: () => void loadVisible(),
    dispose() {
      disposed = true;
    },
  };
}

function tokenPicker(tokens: ProfileToken[], select: (token: ProfileToken) => void) {
  const picker = h(
    'select',
    { 'aria-label': 'Choose profile token' },
    ...tokens.map((token) => h('option', { value: token.mint }, `${tokenLabel(token)} · ${shortMint(token.mint)}`)),
  );
  picker.addEventListener('change', () => {
    const token = tokens.find(({ mint }) => mint === picker.value);
    if (token) select(token);
  });
  return h('label', { class: 'profile-token-select' }, `${tokens.length} matches`, picker);
}

export function profileTokenView({ handle, load, loadHistory, loadHolders, loadKols }: ProfileTokenViewOptions) {
  const copyStatus = h('p', { class: 'copy-status', role: 'status' });
  const content = h('div', { class: 'profile-token-content' });
  const node = h(
    'section',
    { class: 'inline-card profile-tokens', 'aria-label': 'Argus profile tokens' },
    h('style', {}, INLINE_CARD_STYLE, PROFILE_TOKENS_STYLE),
    h('h2', { class: 'profile-token-heading' }, argusMark(), `Tokens for @${handle}`),
    content,
    copyStatus,
  );
  let active: ReturnType<typeof mountTokenPreview> | undefined;
  let disposed = false;
  let scanning = false;

  function showTokens(tokens: ProfileToken[]) {
    const match = h('p', { class: 'profile-token-source' });
    const selected = h('div', { class: 'selected-token' });
    const select = (token: ProfileToken) => {
      if (disposed) return;
      active?.dispose();
      copyStatus.textContent = '';
      copyStatus.classList.remove('copy-error');
      match.textContent =
        token.source === 'bio'
          ? 'Contract or token link from this profile’s bio or website.'
          : 'The token listing links to this X profile.';
      active = mountTokenPreview(
        { token, history: recentPriceView(token.mint, loadHistory), expanded: true, loadHolders, loadKols },
        copyStatus,
      );
      selected.replaceChildren(active.node);
      active.loadVisible();
    };
    content.replaceChildren(...(tokens.length > 1 ? [tokenPicker(tokens, select)] : []), match, selected);
    select(tokens[0]!);
  }

  async function scan() {
    if (disposed || scanning) return;
    scanning = true;
    content.replaceChildren(message('Checking this profile for tokens…'));
    try {
      const result = await load();
      if (disposed) return;
      if (!result || result.status === 'unverified') throw new Error('Profile lookup unavailable');
      if (result.tokens.length) showTokens(result.tokens);
      else if (result.status === 'filtered')
        content.replaceChildren(message('Profile tokens did not pass Argus filters.'));
      else content.replaceChildren(message('No verified tokens found for this profile.'));
    } catch {
      if (!disposed) content.replaceChildren(message('Could not check this profile for tokens.', scan));
    } finally {
      scanning = false;
    }
  }

  void scan();
  return {
    node,
    dispose() {
      disposed = true;
      active?.dispose();
    },
  };
}
