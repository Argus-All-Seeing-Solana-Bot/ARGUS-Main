import { QUOTE_MINTS } from '../../shared/solana.ts';
import { launchDate } from '../../shared/launch-time.ts';
import { nonnegativeNumber } from './metrics.ts';
import type { DsPair } from './providers.ts';

export function memeSide(pair: DsPair): string | null {
  if (!QUOTE_MINTS.has(pair.baseToken.address)) return pair.baseToken.address;
  if (!QUOTE_MINTS.has(pair.quoteToken.address)) return pair.quoteToken.address;
  return null;
}

export function pairToken(pair: DsPair, mint: string) {
  if (pair.baseToken.address === mint) return pair.baseToken;
  if (pair.quoteToken.address === mint) return pair.quoteToken;
  return undefined;
}

export function pairInfoLinks(pair: DsPair, mint: string): string[] {
  if (pair.baseToken.address !== mint) return [];
  return [...(pair.info?.socials ?? []), ...(pair.info?.websites ?? [])].flatMap((link) =>
    typeof link?.url === 'string' ? [link.url] : [],
  );
}

export function preferredPair(pairs: DsPair[], mint: string): DsPair | undefined {
  return pairs.reduce<DsPair | undefined>((best, pair) => {
    if (!pairToken(pair, mint)) return best;
    if (!best) return pair;
    const base = pair.baseToken.address === mint;
    const bestBase = best.baseToken.address === mint;
    if (base !== bestBase) return base ? pair : best;
    return (nonnegativeNumber(pair.liquidity?.usd) ?? 0) > (nonnegativeNumber(best.liquidity?.usd) ?? 0) ? pair : best;
  }, undefined);
}

export function pairPriceUsd(pair: DsPair, mint: string): number | null {
  return pair.baseToken.address === mint && typeof pair.priceUsd === 'string' && pair.priceUsd.trim()
    ? nonnegativeNumber(Number(pair.priceUsd))
    : null;
}

export function pairCreatedAt(pair: DsPair): string | null {
  return launchDate(pair.pairCreatedAt);
}

export function groupPairs(
  pairs: DsPair[],
  mints: string[],
  target = new Map<string, DsPair[]>(),
): Map<string, DsPair[]> {
  const wanted = new Set(mints);
  for (const pair of pairs) {
    for (const { address } of [pair.baseToken, pair.quoteToken]) {
      if (!wanted.has(address)) continue;
      const seen = target.get(address) ?? [];
      if (!seen.some((candidate) => candidate.pairAddress === pair.pairAddress)) seen.push(pair);
      target.set(address, seen);
    }
  }
  return target;
}
