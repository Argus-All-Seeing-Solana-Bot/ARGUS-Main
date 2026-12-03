import { RECEIPT_CANDLE_MS, RECEIPT_CLOSE_LAG_MS, RECEIPT_WINDOW_MS } from '../../shared/call-receipt.ts';
import type { CallReceiptHistory, InlineHistory, InlineToken } from '../../shared/types.ts';
import { callReceiptView } from './call-receipt.ts';
import { h } from './hud-elements.ts';
import { chartDate, formatPriceChange, pricePlot, usdPrice } from './price-plot.ts';

const LAST_REFRESH = RECEIPT_WINDOW_MS + RECEIPT_CLOSE_LAG_MS + RECEIPT_CANDLE_MS;

function chart(history: InlineHistory, postedAt: number, receipt: CallReceiptHistory | undefined) {
  const points = receipt?.points ?? history.points;
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || last.time < first.time) return null;

  const from = first.time === last.time ? first.time - 30_000 : first.time;
  const end = first.time === last.time ? last.time + 30_000 : last.time;
  const to = receipt ? Math.max(end, postedAt) : end;
  const { canvas, position, timeAt, drawn } = pricePlot(points, from, to, receipt ? RECEIPT_CLOSE_LAG_MS : undefined);
  if (!drawn) return null;

  const hasPostMarker = postedAt >= first.time && postedAt <= (receipt ? to : last.time);
  const plot = h('div', { class: 'plot' }, canvas);
  if (hasPostMarker) {
    plot.style.setProperty('--post-marker', position(postedAt));
    plot.append(
      h('span', { class: 'post-line', 'aria-hidden': 'true' }),
      h('span', { class: 'post-label', title: `Post published ${chartDate.format(postedAt)}` }, 'Post published'),
    );
  }

  const cursor = h('span', { class: 'cursor', hidden: '', 'aria-hidden': 'true' });
  const price = h('strong', {}, usdPrice.format(last.priceUsd));
  const date = h('span', {}, 'Price in USD');
  const setCursor = (point: InlineHistory['points'][number] | null) => {
    price.textContent = usdPrice.format((point ?? last).priceUsd);
    date.textContent = point ? chartDate.format(point.time) : 'Price in USD';
    cursor.hidden = !point;
    if (point) cursor.style.left = position(point.time);
  };
  plot.append(cursor);
  plot.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const bounds = plot.getBoundingClientRect();
    if (!bounds.width) return;
    const time = timeAt((event.clientX - bounds.left) / bounds.width);
    const nearest = points.reduce(
      (best, point) => (Math.abs(point.time - time) < Math.abs(best.time - time) ? point : best),
      first,
    );
    setCursor(receipt && Math.abs(nearest.time - time) > RECEIPT_CANDLE_MS ? null : nearest);
  });
  plot.addEventListener('pointerleave', () => setCursor(null));

  const note =
    receipt || history.sincePostPct != null
      ? null
      : hasPostMarker
        ? 'A reliable since-post return is unavailable.'
        : 'The post falls outside available price history.';
  return h(
    'figure',
    {
      class: 'history',
      'aria-label': `USD price history from ${chartDate.format(first.time)} to ${chartDate.format(last.time)}${hasPostMarker ? `, post published ${chartDate.format(postedAt)}` : ''}`,
    },
    h('figcaption', {}, date, price),
    plot,
    h(
      'div',
      { class: 'axis' },
      chartDate.format(first.time),
      first !== last ? h('span', {}, chartDate.format(last.time)) : null,
    ),
    note ? h('p', { class: 'empty' }, note) : null,
  );
}

interface HistoryViewOptions {
  token: InlineToken;
  tokenLabel: string;
  postedAt: number | null;
  postUrl: string | null;
  isVisible: () => boolean;
  loadHistory: (mint: string, postedAt: number, includeReceipt: boolean) => Promise<InlineHistory | null>;
}

export function inlineHistoryView({
  token,
  tokenLabel,
  postedAt,
  postUrl,
  isVisible,
  loadHistory,
}: HistoryViewOptions) {
  const changeValue = h('span');
  const changeLabel = h('span', { class: 'return-label' }, ' since post');
  const change = h('span', { class: 'return', hidden: '' }, changeValue, changeLabel);
  const chartSlot = h('div', { class: 'chart-slot' });
  const unavailable = postUrl
    ? h('p', { class: 'empty', hidden: '' }, 'Call receipt unavailable for this price history.')
    : null;
  let figure: HTMLElement | null = null;
  let receiptView: ReturnType<typeof callReceiptView> | null = null;
  let receipt: CallReceiptHistory | undefined;
  let attempted = false;
  let loading = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextRefreshAt = 0;
  let retryMissingReceipt = false;

  function pause() {
    if (timer != null) clearTimeout(timer);
    timer = null;
  }

  function schedule() {
    if (disposed || loading || timer != null || postedAt == null || !isVisible()) return;
    if (receipt ? receipt.complete : !retryMissingReceipt) return;
    if (nextRefreshAt > postedAt + LAST_REFRESH || Date.now() >= postedAt + LAST_REFRESH) return;
    timer = setTimeout(
      () => {
        timer = null;
        if (isVisible()) void load(true);
      },
      Math.max(0, nextRefreshAt - Date.now()),
    );
  }

  function render(data: InlineHistory, postTime: number) {
    const next = postUrl ? data.receipt : undefined;
    if (receipt && (!next || next.asOf < receipt.asOf)) return;
    const graph = chart(data, postTime, next);
    if (!graph) throw new Error('Price history unavailable');
    if (figure) figure.replaceWith(graph);
    else chartSlot.replaceChildren(...(unavailable ? [graph, unavailable] : [graph]));
    figure = graph;
    if (unavailable) unavailable.hidden = Boolean(next);
    if (next && postUrl) {
      receipt = next;
      if (receiptView) receiptView.update(next);
      else {
        receiptView = callReceiptView({ receipt: next, postedAt: postTime, token, postUrl, tokenLabel });
        chartSlot.append(receiptView.node);
      }
    }
    const value = next ? next.afterPct : data.sincePostPct;
    change.hidden = value == null;
    if (value == null) return;
    changeValue.textContent = formatPriceChange(value);
    changeLabel.textContent = next?.complete ? ' 1h after post' : ' since post';
    change.dataset.direction = value < 0 ? 'down' : value > 0 ? 'up' : 'flat';
    const baseline = next ? postTime : data.baselineAt;
    const latest = next?.asOf ?? data.points.at(-1)?.time;
    change.title =
      baseline != null && latest != null
        ? `Price change from ${chartDate.format(baseline)} to ${chartDate.format(latest)}`
        : 'Price change since the post';
  }

  async function load(refresh = false) {
    if (disposed || loading || (!refresh && attempted)) return;
    attempted = true;
    if (postedAt == null) {
      chartSlot.replaceChildren(h('p', { class: 'empty' }, 'Post time unavailable.'));
      return;
    }
    loading = true;
    if (refresh) retryMissingReceipt = false;
    if (!figure)
      chartSlot.replaceChildren(h('p', { class: 'empty pending', role: 'status' }, 'Loading price history…'));
    try {
      const data = await loadHistory(token.mint, postedAt, postUrl !== null);
      if (disposed) return;
      if (!data) throw new Error('Price history unavailable');
      render(data, postedAt);
      if (!refresh && !receipt && postUrl && Date.now() < postedAt + RECEIPT_WINDOW_MS) {
        retryMissingReceipt = true;
      }
    } catch {
      if (!disposed && !figure) {
        const retry = h('button', { type: 'button', class: 'quiet' }, 'Retry');
        retry.addEventListener('click', () => void load(true));
        chartSlot.replaceChildren(h('p', { class: 'empty', role: 'status' }, 'Price history unavailable.', retry));
      }
    } finally {
      loading = false;
      nextRefreshAt = Date.now() + RECEIPT_CANDLE_MS;
      schedule();
    }
  }

  return {
    change,
    chartSlot,
    loadVisible: () => {
      if (attempted) schedule();
      else void load();
    },
    pause,
    dispose: () => {
      disposed = true;
      pause();
    },
  };
}
