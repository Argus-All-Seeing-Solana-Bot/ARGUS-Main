import { RECEIPT_CANDLE_MS, RECEIPT_CLOSE_LAG_MS, RECEIPT_WINDOW_MS } from '../../shared/call-receipt.ts';
import type { CallReceiptHistory, InlineHistory } from '../../shared/types.ts';

export const RECEIPT_PERIOD = { period: '1m', duration: RECEIPT_CANDLE_MS } as const;
const LOOKBACK = RECEIPT_WINDOW_MS + RECEIPT_CLOSE_LAG_MS + RECEIPT_CANDLE_MS;

type PricePoint = InlineHistory['points'][number];

export function receiptFitsRecentSeries(postedAt: number, from: number) {
  return postedAt - LOOKBACK >= from;
}

export function historicalReceiptWindow(postedAt: number) {
  const { duration } = RECEIPT_PERIOD;
  const minute = Math.floor(postedAt / duration) * duration;
  const from = minute - LOOKBACK;
  const to = minute + RECEIPT_WINDOW_MS;
  return { from, to, amount: (to - from) / duration };
}

function nearbyClose(points: PricePoint[], target: number) {
  return points.findLast(({ time }) => time <= target && time >= target - RECEIPT_CLOSE_LAG_MS);
}

function returnPct(start: PricePoint, end: PricePoint) {
  const change = (end.priceUsd / start.priceUsd - 1) * 100;
  return Number.isFinite(change) ? change : null;
}

export function buildCallReceipt(points: PricePoint[], postedAt: number, now: number): CallReceiptHistory | null {
  if (postedAt > now) return null;
  const post = nearbyClose(points, postedAt);
  if (!post) return null;
  const start = postedAt - RECEIPT_WINDOW_MS;
  const fullBefore = nearbyClose(points, start);
  const before = fullBefore ?? points.find(({ time }) => time >= start && time < post.time);
  const beforePct = before ? returnPct(before, post) : null;

  const end = postedAt + RECEIPT_WINDOW_MS;
  const complete = end <= now;
  const last = nearbyClose(points, Math.min(now, end));
  const after = last && last.time > postedAt ? last : null;
  const afterPct = after ? returnPct(post, after) : null;
  if (complete && afterPct === null) return null;

  const asOf = after && afterPct !== null ? after.time : post.time;
  const firstTime = before?.time ?? post.time;
  return {
    points: points.filter(({ time }) => time >= firstTime && time <= asOf),
    beforePct,
    ...(before && !fullBefore && beforePct !== null ? { beforeFrom: before.time } : {}),
    afterPct,
    asOf,
    complete,
  };
}
