import type { InlineHistory } from '../../shared/types.ts';
import { buildCallReceipt, historicalReceiptWindow, receiptFitsRecentSeries, RECEIPT_PERIOD } from './call-receipt.ts';
import type { Deps } from './lookup.ts';
import { nonnegativeNumber } from './metrics.ts';
import { waitForTask } from './request-task.ts';

const MINUTE = RECEIPT_PERIOD.duration;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MAX_POINTS = 180;
const FRESH_PERIOD = { period: '15s', duration: 15_000 } as const;
const PERIODS = [
  RECEIPT_PERIOD,
  { period: '5m', duration: 5 * MINUTE },
  { period: '15m', duration: 15 * MINUTE },
  { period: '1h', duration: HOUR },
  { period: '4h', duration: 4 * HOUR },
  { period: '1d', duration: DAY },
] as const;

type PricePoint = InlineHistory['points'][number];
type Period = (typeof PERIODS)[number] | typeof FRESH_PERIOD;
type HistoryWindow = { from: number; to: number; amount: number; key: string; ttl: number };
const flights = new WeakMap<Deps, Map<string, Promise<PricePoint[]>>>();
const unavailable: InlineHistory = { points: [], baselineAt: null, sincePostPct: null };

export function closedPricePoints(
  rows: unknown[],
  from: number,
  to: number,
  duration: number,
  limit = MAX_POINTS,
): PricePoint[] {
  const prices = new Map<number, number>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !('t' in row) || !('c' in row)) continue;
    const { t, c } = row;
    const price = nonnegativeNumber(c);
    // Mobula timestamps the start of each candle. Its close belongs at the end.
    if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < from || t + duration > to || !price) continue;
    prices.set(t + duration, price);
  }
  return [...prices]
    .sort(([a], [b]) => a - b)
    .slice(-limit)
    .map(([time, priceUsd]) => ({ time, priceUsd }));
}

async function readSeries(mint: string, period: Period, window: HistoryWindow, deps: Deps): Promise<PricePoint[]> {
  const { key, from, to, amount, ttl } = window;
  const cached = await deps.store.cacheGet<PricePoint[]>(key);
  if (cached) return Promise.resolve(cached);
  const pending = flights.get(deps) ?? new Map<string, Promise<PricePoint[]>>();
  flights.set(deps, pending);
  const existing = pending.get(key);
  if (existing) return existing;
  const signal = AbortSignal.timeout(4_000);
  const request = deps
    .mobula!.history(mint, { period: period.period, from, to, amount }, signal)
    .then(async (candles) => {
      const points = closedPricePoints(candles, from, to, period.duration, amount);
      await deps.store.cacheSet(key, points, points.length ? ttl : 10_000);
      return points;
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

function readRecentSeries(mint: string, period: Period, now: number, deps: Deps) {
  return readSeries(
    mint,
    period,
    {
      key: `inline:history:v1:${mint}:${period.period}`,
      from: now - MAX_POINTS * period.duration,
      to: now,
      amount: MAX_POINTS,
      ttl: period === FRESH_PERIOD ? 12_000 : 60_000,
    },
    deps,
  );
}

async function readHistoricalReceiptSeries(mint: string, postedAt: number, deps: Deps) {
  const window = historicalReceiptWindow(postedAt);
  return readSeries(
    mint,
    RECEIPT_PERIOD,
    { ...window, key: `inline:receipt:v1:${mint}:${window.from}`, ttl: HOUR },
    deps,
  );
}

async function loadChartSeries(
  mint: string,
  postedAt: number,
  now: number,
  receiptOnRecentSeries: boolean,
  deps: Deps,
  signal: AbortSignal,
) {
  const standard = PERIODS.find(({ duration }) => now - postedAt < (MAX_POINTS - 10) * duration) ?? PERIODS.at(-1)!;
  let interval: Period = receiptOnRecentSeries ? RECEIPT_PERIOD : now - postedAt < 2 * MINUTE ? FRESH_PERIOD : standard;
  let points = await waitForTask(readRecentSeries(mint, interval, now, deps), signal);
  if (!points.length && interval === FRESH_PERIOD) {
    interval = standard;
    points = await waitForTask(readRecentSeries(mint, interval, now, deps), signal);
  }
  return { points, duration: interval.duration };
}

function summarizeChart(prices: PricePoint[], postedAt: number, now: number, duration: number): InlineHistory {
  const from = Math.min(postedAt - 5 * duration, now - HOUR);
  const points = prices.filter(({ time }) => time >= from);
  const baseline = points.findLast(({ time }) => time <= postedAt);
  const latest = points.at(-1);
  if (!baseline || !latest || latest.time <= postedAt || postedAt - baseline.time > 2 * duration) {
    return { points, baselineAt: null, sincePostPct: null };
  }
  const sincePostPct = (latest.priceUsd / baseline.priceUsd - 1) * 100;
  return Number.isFinite(sincePostPct)
    ? { points, baselineAt: baseline.time, sincePostPct }
    : { points, baselineAt: null, sincePostPct: null };
}

export async function loadRecentTokenHistory(
  mint: string,
  deps: Deps,
  signal?: AbortSignal,
): Promise<Pick<InlineHistory, 'points'>> {
  signal?.throwIfAborted();
  if (!deps.mobula) return { points: [] };

  const now = Date.now();
  const prices = await waitForTask(readRecentSeries(mint, RECEIPT_PERIOD, now, deps), signal).catch(() => []);
  signal?.throwIfAborted();
  return { points: prices.filter(({ time }) => time >= now - HOUR && time <= now) };
}

export async function loadInlineHistory(
  mint: string,
  postedAt: number,
  deps: Deps,
  outer?: AbortSignal,
  includeReceipt = false,
): Promise<InlineHistory> {
  outer?.throwIfAborted();
  if (!deps.mobula) return unavailable;

  const now = Date.now();
  const wantsReceipt = includeReceipt && postedAt <= now;
  const reuseRecent = wantsReceipt && receiptFitsRecentSeries(postedAt, now - MAX_POINTS * RECEIPT_PERIOD.duration);
  const budget = AbortSignal.timeout(4_500);
  const signal = outer ? AbortSignal.any([outer, budget]) : budget;
  const [chart, historicalPoints] = await Promise.all([
    loadChartSeries(mint, postedAt, now, reuseRecent, deps, signal).catch(() => null),
    wantsReceipt && !reuseRecent
      ? waitForTask(readHistoricalReceiptSeries(mint, postedAt, deps), signal).catch(() => null)
      : null,
  ]);
  outer?.throwIfAborted();
  const plotted = chart ? summarizeChart(chart.points, postedAt, now, chart.duration) : unavailable;
  if (!wantsReceipt) return plotted;

  const prices = reuseRecent ? chart?.points : historicalPoints;
  const receipt = prices ? buildCallReceipt(prices, postedAt, now) : null;
  if (!receipt) return plotted;
  return { ...plotted, points: plotted.points.length ? plotted.points : receipt.points, receipt };
}
