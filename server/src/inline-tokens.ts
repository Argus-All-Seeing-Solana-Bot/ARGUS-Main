import { cleanSymbol, isSolanaAddressFormat, MAX_INLINE_ADDRESSES } from '../../shared/solana.ts';
import type { InlinePreviewRequest, InlineToken } from '../../shared/types.ts';
import type { Deps } from './lookup.ts';
import { fallbackMetrics, mergeMetrics, nonnegativeNumber } from './metrics.ts';
import { groupPairs, pairToken, preferredPair } from './pairs.ts';
import type { Classified, DsPair } from './providers.ts';
import { readTokens } from './read-tokens.ts';
import { canonicalReference, isPoolAccount, resolvePairMint } from './token-reference.ts';
import { screenTokenMarkets, SCREEN_MARKET_CACHE, SCREEN_MARKET_TTL } from './token-screening.ts';

type Reference = InlinePreviewRequest['references'][number];

export async function resolveInlineReferences(references: Reference[], deps: Deps, signal?: AbortSignal) {
  let unverified = false;
  const checkReference = async <T>(resolve: () => Promise<T | null>) => {
    try {
      const match = await resolve();
      if (match === null) unverified = true;
      return match;
    } catch {
      signal?.throwIfAborted();
      unverified = true;
      return null;
    }
  };

  const canonical = (
    await Promise.all(references.map((input) => checkReference(() => canonicalReference(input, deps, signal))))
  ).filter((input) => input !== null);
  const classifications = await deps.rpc.classify(
    canonical.map(({ reference }) => reference.address),
    signal,
  );
  const resolved = await Promise.all(
    canonical.map(async ({ reference: input, pair }) => {
      const info = classifications.get(input.address);
      if (input.role !== 'pair' && info?.classification === 'mint') return input.address;
      if (input.role === 'token' || !isPoolAccount(info)) return null;
      const market = await checkReference(() => resolvePairMint(input.address, deps, signal, pair));
      return market?.mint ?? null;
    }),
  );
  const unique = [...new Set(resolved.filter((mint) => mint !== null))];
  const unchecked = unique.filter((mint) => !classifications.has(mint));
  if (unchecked.length) {
    for (const [mint, info] of await deps.rpc.classify(unchecked, signal)) classifications.set(mint, info);
  }
  return {
    mints: unique.filter((mint) => classifications.get(mint)?.classification === 'mint'),
    classifications,
    unverified,
  };
}

export async function inspectInlineMarkets(
  mints: string[],
  deps: Deps,
  signal?: AbortSignal,
  checked?: Map<string, Classified>,
) {
  const unchecked = checked ? mints.filter((mint) => !checked.has(mint)) : mints;
  const [additional, pairs, indexed] = await Promise.all([
    unchecked.length ? deps.rpc.classify(unchecked, signal) : new Map<string, Classified>(),
    deps.ds.tokenPairs(mints.toSorted(), signal, SCREEN_MARKET_TTL, SCREEN_MARKET_CACHE).catch(() => []),
    readTokens(deps.store, mints),
  ]);
  signal?.throwIfAborted();
  const classifications = checked ? new Map([...checked, ...additional]) : additional;
  const byMint = groupPairs(pairs, mints);
  const known = mints.filter((mint) => classifications.get(mint)?.classification === 'mint');
  const direct = checked ? known.filter((mint) => checked.has(mint)) : [];
  const screening = deps.cfg.screenTokens
    ? await screenTokenMarkets(known, (mint) => classifications.get(mint), byMint, deps, signal, direct)
    : null;
  const visible = screening ? known.filter((mint) => screening.accepted.has(mint)) : known;
  return { visible, byMint, classifications, screening, indexed };
}

type Markets = Awaited<ReturnType<typeof inspectInlineMarkets>>;
type Identity = Pick<InlineToken, 'name' | 'symbol'>;

function firstLabel(...labels: unknown[]): string | null {
  for (const label of labels) {
    if (typeof label === 'string' && label.trim()) return label.trim().slice(0, 120);
  }
  return null;
}

export function inlineIdentity(mint: string, markets: Markets, fallback?: Identity): Identity {
  const indexed = markets.indexed.get(mint);
  const mintIdentity = markets.classifications.get(mint)?.token2022Metadata;
  const primary = markets.screening?.accepted.get(mint)?.pair ?? preferredPair(markets.byMint.get(mint) ?? [], mint);
  const listed = primary ? pairToken(primary, mint) : undefined;
  return {
    name: firstLabel(mintIdentity?.name, listed?.name, indexed?.name, fallback?.name),
    symbol: cleanSymbol(firstLabel(mintIdentity?.symbol, listed?.symbol, indexed?.symbol, fallback?.symbol)),
  };
}

export async function snapshotInlineMarkets(
  mints: string[],
  markets: Markets,
  deps: Deps,
  signal?: AbortSignal,
  identities?: ReadonlyMap<string, Identity>,
) {
  if (!mints.length) return [];
  const live = await deps.mobula?.loadMetrics(mints, signal, Boolean(markets.screening));
  signal?.throwIfAborted();

  return mints.flatMap((mint): InlineToken[] => {
    if (markets.screening && live?.riskMints.has(mint)) return [];
    const eligible = markets.screening?.accepted.get(mint);
    const base = markets.byMint.get(mint) ?? [];
    const pair: DsPair | undefined = eligible ? eligible.pair : preferredPair(base, mint);
    const token = markets.indexed.get(mint);
    const fallback = fallbackMetrics(mint, pair, token?.launch_created_at);
    const details = live?.byMint.get(mint);
    const metrics = details ? mergeMetrics(fallback, details) : fallback;
    return [
      {
        mint,
        ...inlineIdentity(mint, markets, identities?.get(mint)),
        pairAddress: pair?.pairAddress ?? null,
        marketCapUsd: metrics.marketCapUsd?.value ?? null,
        liquidityUsd: eligible?.liquidityUsd ?? nonnegativeNumber(pair?.liquidity?.usd),
        volume24hUsd: details?.volume24hUsd?.value ?? null,
        holders: metrics.holders?.value ?? null,
        createdAt: metrics.createdAt?.value ?? null,
      },
    ];
  });
}

export async function loadInlineTokens(addresses: string[], deps: Deps, signal?: AbortSignal): Promise<InlineToken[]> {
  signal?.throwIfAborted();
  const unique = [...new Set(addresses.filter(isSolanaAddressFormat))].slice(0, MAX_INLINE_ADDRESSES);
  if (!unique.length) return [];
  const refs = unique.map((address): Reference => ({
    address,
    role: 'either',
    canonical: true,
  }));
  const { mints, classifications } = await resolveInlineReferences(refs, deps, signal);
  if (!mints.length) return [];
  const markets = await inspectInlineMarkets(mints, deps, signal, classifications);
  return snapshotInlineMarkets(markets.visible, markets, deps, signal);
}
