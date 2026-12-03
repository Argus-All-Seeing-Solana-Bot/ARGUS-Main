import type { MetricSource, TokenMetric, TokenMetrics } from '../../shared/types.ts';
import { launchDate } from '../../shared/launch-time.ts';
import type { DsPair } from './providers.ts';

export function finiteDecimal(value: unknown): number | null {
  if (typeof value === 'string' && value.length <= 64 && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    value = Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function nonnegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveNumber(value: unknown): number | null {
  const parsed = nonnegativeNumber(value);
  return parsed === 0 ? null : parsed;
}

function reportedMarketCap(value: unknown, diluted: unknown): number | null {
  const cap = positiveNumber(value);
  return cap === positiveNumber(diluted) ? null : cap;
}

function metric<T>(value: T | null, source: MetricSource, fetchedAt?: string): TokenMetric<T> | null {
  return value === null ? null : { value, source, ...(fetchedAt ? { fetchedAt } : {}) };
}

export function fallbackMetrics(
  mint: string,
  pair: DsPair | undefined,
  watcherCreatedAt: number | null | undefined,
): TokenMetrics {
  const basePair = pair?.baseToken.address === mint ? pair : undefined;
  return {
    marketCapUsd: metric(reportedMarketCap(basePair?.marketCap, basePair?.fdv), 'dexscreener'),
    holders: null,
    volume24hUsd: metric(nonnegativeNumber(basePair?.volume?.h24), 'dexscreener'),
    createdAt: metric(launchDate(watcherCreatedAt), 'launch_watcher'),
  };
}

export function mergeMetrics(fallback: TokenMetrics, live: TokenMetrics): TokenMetrics {
  return {
    marketCapUsd: freshestMarketCap(fallback.marketCapUsd, live.marketCapUsd),
    holders: live.holders ?? fallback.holders,
    volume24hUsd: live.volume24hUsd ?? fallback.volume24hUsd,
    createdAt: live.createdAt ?? fallback.createdAt,
  };
}

function freshestMarketCap(prior: TokenMetric<number> | null, next: TokenMetric<number> | null) {
  if (prior?.source === next?.source && prior?.fetchedAt && next?.fetchedAt && prior.fetchedAt > next.fetchedAt)
    return prior;
  return next ?? prior;
}

function mobulaMarketCap(data: Record<string, unknown>): number | null {
  const priceUsd = positiveNumber(data.priceUSD);
  const circulatingSupply = positiveNumber(data.circulatingSupply);
  const calculated = priceUsd !== null && circulatingSupply !== null ? priceUsd * circulatingSupply : null;
  return positiveNumber(calculated) ?? reportedMarketCap(data.marketCapUSD, data.marketCapDilutedUSD);
}

export function mobulaMetrics(data: Record<string, unknown>, fetchedAt: string): TokenMetrics {
  const holders = nonnegativeNumber(data.holdersCount);
  return {
    marketCapUsd: metric(mobulaMarketCap(data), 'mobula', fetchedAt),
    holders: metric(holders !== null && Number.isSafeInteger(holders) ? holders : null, 'mobula', fetchedAt),
    volume24hUsd: metric(nonnegativeNumber(data.volume24hUSD), 'mobula', fetchedAt),
    createdAt: metric(launchDate(data.createdAt), 'mobula', fetchedAt),
  };
}
