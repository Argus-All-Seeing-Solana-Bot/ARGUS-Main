import type { InlineHistory, InlinePreviewResult, InlineToken } from '../../shared/types.ts';
import { argusMark } from './argus-mark.ts';
import { h, icon } from './hud-elements.ts';
import { INLINE_CARD_STYLE } from './inline-card-style.ts';
import { inlineHistoryView } from './inline-history-view.ts';
import { money, mountTokenPreview, tokenLabel, type TokenPreviewLoaders } from './token-preview.ts';

interface InlineCardOptions extends TokenPreviewLoaders {
  postUrl: string | null;
  isVisible: () => boolean;
  loadHistory: (mint: string, postedAt: number, includeReceipt: boolean) => Promise<InlineHistory | null>;
  openPanel: () => void;
  retryPreview: () => void;
}

const matchLabel = {
  contract: 'Contract',
  account: 'Account + ticker',
  ticker: 'Ticker match',
} as const;

function tokenView(
  token: InlineToken,
  match: InlinePreviewResult['match'],
  postedAt: number | null,
  options: InlineCardOptions,
  copyStatus: HTMLElement,
) {
  const source = match === 'contract' ? options.postUrl : null;
  const history = inlineHistoryView({
    token,
    tokenLabel: tokenLabel(token),
    postedAt,
    postUrl: source,
    isVisible: options.isVisible,
    loadHistory: options.loadHistory,
  });
  const preview = mountTokenPreview(
    {
      token,
      history,
      sourceLabel: match ? matchLabel[match] : undefined,
      post: source && postedAt != null ? { url: source, postedAt } : undefined,
      loadHolders: options.loadHolders,
      loadKols: options.loadKols,
    },
    copyStatus,
  );
  return { ...preview, pause: history.pause };
}

function previewNotice({ status, reason }: InlinePreviewResult, options: InlineCardOptions) {
  const retryable = status === 'unverified';
  const excluded = {
    liquidity: 'Below $1,000 liquidity',
    origin: 'Outside pump.fun coverage',
    risk: 'Failed token risk checks',
  };
  const text =
    status === 'filtered'
      ? reason
        ? excluded[reason]
        : 'Token excluded by filters'
      : retryable
        ? 'Token checks unavailable'
        : 'No token match for this address';
  const action = h('button', { type: 'button', class: 'quiet' }, retryable ? 'Retry' : 'Open ARGUS');
  action.addEventListener('click', retryable ? options.retryPreview : options.openPanel);
  return h('div', { class: 'notice', role: 'status' }, argusMark(), h('span', {}, text), action);
}

function chooseToken(tokens: InlineToken[], uncertain: boolean, select: (token: InlineToken) => void) {
  const label = uncertain
    ? tokens.length === 1
      ? 'Review possible match'
      : `${tokens.length} possible matches`
    : `${tokens.length} contracts in this post`;
  const choices = h('div', { class: 'choices' });
  const picker = h('details', { class: 'picker' }, h('summary', {}, argusMark(), label, icon('chevron')), choices);
  for (const token of tokens) {
    const mint = `${token.mint.slice(0, 5)}…${token.mint.slice(-4)}`;
    const button = h(
      'button',
      { type: 'button', class: 'choice', 'aria-label': `View ${tokenLabel(token)} ${mint}` },
      h('strong', { title: token.name ?? tokenLabel(token) }, tokenLabel(token)),
      h('code', { title: token.mint }, mint),
      token.liquidityUsd == null ? null : h('span', { class: 'secondary-stat' }, `${money(token.liquidityUsd)} liq.`),
    );
    button.addEventListener('click', () => {
      picker.open = false;
      select(token);
    });
    choices.append(button);
  }
  return picker;
}

export function mountInlineCard(host: HTMLElement, postedAt: number | null, options: InlineCardOptions) {
  const root = host.attachShadow({ mode: __ARGUS_TEST__ ? 'open' : 'closed' });
  const style = h('style', {}, INLINE_CARD_STYLE);
  const content = h('div', { class: 'preview' });
  const copyStatus = h('p', { class: 'copy-status', role: 'status' });
  const card = h('section', { class: 'inline-card', 'aria-label': 'ARGUS token preview' }, content, copyStatus);
  root.append(style, card);
  const stop = (event: Event) => event.stopPropagation();
  for (const name of ['click', 'pointerdown', 'mousedown'] as const) card.addEventListener(name, stop);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') stop(event);
  });

  let active: ReturnType<typeof tokenView> | null = null;
  function clearStatus() {
    copyStatus.textContent = '';
    copyStatus.classList.remove('copy-error');
  }

  function show(result: InlinePreviewResult) {
    active?.dispose();
    active = null;
    clearStatus();
    content.replaceChildren();
    if (!result.tokens.length) {
      content.append(previewNotice(result, options));
      return;
    }
    const selected = h('div', { class: 'selected-token' });
    const uncertain = result.status === 'ambiguous';
    const select = (token: InlineToken) => {
      active?.dispose();
      clearStatus();
      active = tokenView(token, result.match, postedAt, options, copyStatus);
      selected.replaceChildren(active.node);
    };
    content.append(selected);
    if (!uncertain) select(result.tokens[0]!);
    if (uncertain || result.tokens.length > 1) {
      const picker = chooseToken(result.tokens, uncertain, (token) => {
        select(token);
        active?.loadVisible();
        active?.node.querySelector<HTMLButtonElement>('.strip')?.focus({ preventScroll: true });
      });
      content.prepend(picker);
    }
  }
  return {
    show,
    loadVisibleChart: () => active?.loadVisible(),
    pause: () => active?.pause(),
    dispose: () => active?.dispose(),
  };
}
