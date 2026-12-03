import { cleanSymbol, isSolanaAddressFormat, MAX_INLINE_ADDRESSES, QUOTE_MINTS } from '../../shared/solana.ts';
import type { InlinePreviewRequest, InlinePreviewResult, InlineToken } from '../../shared/types.ts';
import { accountTickerEvidence, focalAccount } from './account-ticker.ts';
import { tokenSocialLinks } from './store-types.ts';
import {
  inlineIdentity,
  inspectInlineMarkets,
  resolveInlineReferences,
  snapshotInlineMarkets,
} from './inline-tokens.ts';
import type { Deps } from './lookup.ts';
import { nonnegativeNumber } from './metrics.ts';
import { memeSide, pairInfoLinks, pairToken } from './pairs.ts';

const MAX_TICKERS = 3;
const CANDIDATE_LIMIT = 18;
const DISPLAY_LIMIT = 6;
const CACHE_LIMIT = 256;
const PREVIEW_TIMEOUT_MS = 10_500;
const DISCOVERY_TIMEOUT_MS = 2_500;
const CACHE_MS = 18_000;

type Reference = InlinePreviewRequest['references'][number];
type PreviewMatch = NonNullable<InlinePreviewResult['match']>;
type CachedPreview = { expiresAt: number; result: InlinePreviewResult };
type Identity = Pick<InlineToken, 'name' | 'symbol'>;

interface TickerCandidate {
  mint: string;
  tags: Set<string>;
  links: Set<string>;
  label: Identity;
  liquidity: number;
}

const caches = new WeakMap<Deps, Map<string, CachedPreview>>();

function normalizedReferences(references: Reference[]): Reference[] {
  const found = new Map<string, Reference>();
  for (const reference of references) {
    const { address, role, canonical } = reference;
    if (canonical ? !isSolanaAddressFormat(address) : !/^[1-9a-z]{32,44}$/.test(address)) continue;
    const key = `${address}:${canonical}`;
    const prior = found.get(key);
    found.set(key, { address, role: prior && prior.role !== role ? 'either' : role, canonical });
    if (found.size >= MAX_INLINE_ADDRESSES) break;
  }
  return [...found.values()];
}

function result(status: InlinePreviewResult['status'], match: PreviewMatch | null, tokens: InlineToken[] = []) {
  return { status, tokens, match } satisfies InlinePreviewResult;
}

async function fromReferences(references: Reference[], deps: Deps, signal: AbortSignal) {
  const { mints, classifications, unverified } = await resolveInlineReferences(references, deps, signal);
  if (!mints.length) return result(unverified ? 'unverified' : 'no_match', 'contract');
  const markets = await inspectInlineMarkets(mints, deps, signal, classifications);
  const tokens = await snapshotInlineMarkets(markets.visible, markets, deps, signal);
  if (tokens.length) return result('matched', 'contract', tokens);
  const excluded = markets.screening?.report.excluded;
  if (unverified || excluded?.unverified) return result('unverified', 'contract');
  const filtered = result('filtered', 'contract');
  if (!excluded) return filtered;
  const mobulaRejections = markets.visible.length;
  const proven = { ...excluded, risk: excluded.risk + mobulaRejections };
  const reason = (['liquidity', 'origin', 'risk'] as const).find((cause) => proven[cause] === mints.length);
  return reason ? { ...filtered, reason } : filtered;
}

function hasAccount(candidate: TickerCandidate, author: string | null) {
  return Boolean(author && accountTickerEvidence(author, [...candidate.tags][0]!, [...candidate.links]));
}

async function tickerCandidates(tags: string[], deps: Deps, signal: AbortSignal) {
  const discovery = AbortSignal.any([signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
  const sources = await Promise.all(
    tags.map(async (tag) => {
      const [dex, mobula] = await Promise.allSettled([
        deps.ds.search(tag, discovery),
        deps.mobula?.search(tag, discovery),
      ]);
      return { tag, dex, mobula };
    }),
  );
  signal.throwIfAborted();

  const found = new Map<string, TickerCandidate>();
  function add(tag: string, mint: string, label: Identity, links: string[], liquidity = 0) {
    if (!isSolanaAddressFormat(mint) || QUOTE_MINTS.has(mint)) return;
    if (cleanSymbol(label.symbol)?.toUpperCase() !== tag) return;
    const prior = found.get(mint) ?? {
      mint,
      tags: new Set<string>(),
      links: new Set<string>(),
      label,
      liquidity: 0,
    };
    prior.tags.add(tag);
    for (const link of links) prior.links.add(link);
    if (liquidity > prior.liquidity) {
      prior.liquidity = liquidity;
      prior.label = label;
    }
    found.set(mint, prior);
  }

  for (const { tag, dex, mobula } of sources) {
    for (const token of await deps.store.tokensBySymbol(tag)) {
      add(tag, token.mint, token, tokenSocialLinks(token));
    }
    if (dex.status === 'fulfilled') {
      for (const pair of dex.value) {
        const mint = memeSide(pair);
        const token = mint ? pairToken(pair, mint) : null;
        if (mint && token)
          add(tag, mint, token, pairInfoLinks(pair, mint), nonnegativeNumber(pair.liquidity?.usd) ?? 0);
      }
    }
    if (mobula.status === 'fulfilled') {
      for (const token of mobula.value ?? []) add(tag, token.mint, token, token.links, token.liquidity);
    }
  }

  const unavailable = sources.some(
    ({ dex, mobula }) => dex.status === 'rejected' && (mobula.status === 'rejected' || mobula.value === undefined),
  );
  return { found, unavailable };
}

async function fromTickers(tags: string[], author: string | null, deps: Deps, signal: AbortSignal) {
  const { found, unavailable } = await tickerCandidates(tags, deps, signal);
  if (!found.size) return result(unavailable ? 'unverified' : 'no_match', 'ticker');

  const knownAccounts = new Set(
    [...found.values()].filter((candidate) => hasAccount(candidate, author)).map(({ mint }) => mint),
  );
  const ordered = [...found.values()]
    .filter(({ mint }) => !knownAccounts.size || knownAccounts.has(mint))
    .sort((a, b) => b.liquidity - a.liquidity);
  const checked = ordered.slice(0, CANDIDATE_LIMIT);
  const markets = await inspectInlineMarkets(
    checked.map(({ mint }) => mint),
    deps,
    signal,
  );
  const verified = new Set(markets.visible);
  const unresolved = (mint: string) => markets.screening?.exclusions.get(mint) === 'unverified';

  for (const candidate of checked) {
    for (const pair of markets.byMint.get(candidate.mint) ?? []) {
      for (const link of pairInfoLinks(pair, candidate.mint)) candidate.links.add(link);
    }
    if (hasAccount(candidate, author)) knownAccounts.add(candidate.mint);
  }

  const match = knownAccounts.size ? 'account' : 'ticker';
  const relevant = checked.filter(({ mint }) => !knownAccounts.size || knownAccounts.has(mint));
  const visible = relevant.filter(({ mint, label, tags }) => {
    if (!verified.has(mint)) return false;
    const symbol = inlineIdentity(mint, markets, label).symbol?.toUpperCase();
    return Boolean(symbol && tags.has(symbol));
  });
  const uncertain =
    relevant.some(({ mint }) => unresolved(mint)) ||
    (match === 'ticker' ? unavailable || ordered.length > checked.length : knownAccounts.size > relevant.length) ||
    visible.length > DISPLAY_LIMIT;
  const identities = new Map(visible.map(({ mint, label }) => [mint, label]));
  const tokens = await snapshotInlineMarkets(
    visible.slice(0, DISPLAY_LIMIT).map(({ mint }) => mint),
    markets,
    deps,
    signal,
    identities,
  );
  if (!tokens.length) return result(uncertain ? 'unverified' : 'filtered', match);
  const { screening } = markets;
  const outsideCompetition =
    screening &&
    relevant.some(
      ({ mint }) =>
        screening.exclusions.get(mint) === 'origin' &&
        markets.byMint
          .get(mint)
          ?.some(
            (pair) =>
              pair.baseToken.address === mint &&
              (nonnegativeNumber(pair.liquidity?.usd) ?? 0) >= screening.report.minLiquidityUsd,
          ),
    );
  return result(tokens.length > 1 || uncertain || outsideCompetition ? 'ambiguous' : 'matched', match, tokens);
}

export async function loadInlinePreview(
  request: InlinePreviewRequest,
  deps: Deps,
  outer?: AbortSignal,
): Promise<InlinePreviewResult> {
  outer?.throwIfAborted();
  const references = normalizedReferences(request.references);
  const tags = [...new Set(request.cashtags.map((tag) => cleanSymbol(tag)?.toUpperCase()))]
    .filter((tag): tag is string => Boolean(tag && /^[A-Z][A-Z0-9_]{0,14}$/.test(tag)))
    .slice(0, MAX_TICKERS);
  if (!references.length && !tags.length) return result('no_match', null);

  const author = references.length || !request.post ? null : focalAccount(request.post);
  const key = references.length ? JSON.stringify(references) : JSON.stringify([author?.toLowerCase(), tags]);
  const cache = caches.get(deps) ?? new Map<string, CachedPreview>();
  caches.set(deps, cache);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.result;

  const budget = AbortSignal.timeout(PREVIEW_TIMEOUT_MS);
  const signal = outer ? AbortSignal.any([outer, budget]) : budget;
  try {
    const preview = references.length
      ? await fromReferences(references, deps, signal)
      : await fromTickers(tags, author, deps, signal);
    signal.throwIfAborted();
    if (preview.status !== 'unverified') {
      cache.delete(key);
      cache.set(key, { expiresAt: Date.now() + CACHE_MS, result: preview });
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    }
    return preview;
  } catch {
    outer?.throwIfAborted();
    return result('unverified', references.length ? 'contract' : 'ticker');
  }
}
