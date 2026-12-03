import type { ProfileToken, ProfileTokensRequest, ProfileTokensResult } from '../../shared/profile-tokens.ts';
import { isSolanaAddressFormat, MAX_INLINE_ADDRESSES, QUOTE_MINTS } from '../../shared/solana.ts';
import { linkedXProfileHandle } from '../../shared/x-profile.ts';
import { inspectInlineMarkets, resolveInlineReferences, snapshotInlineMarkets } from './inline-tokens.ts';
import type { Deps } from './lookup.ts';

const LOOKUP_TIMEOUT_MS = 10_500;
const DISCOVERY_TIMEOUT_MS = 2_500;
const LINKED_LIMIT = 12;

function isCandidate(mint: string) {
  return isSolanaAddressFormat(mint) && !QUOTE_MINTS.has(mint);
}

async function recentlyLinkedMints(handle: string, deps: Deps, signal: AbortSignal) {
  const discovery = AbortSignal.any([signal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
  const profiles = await deps.ds.latestProfiles(discovery);
  discovery.throwIfAborted();
  const mints = new Set<string>();
  for (const profile of profiles) {
    if (profile?.chainId !== 'solana' || typeof profile.tokenAddress !== 'string' || !isCandidate(profile.tokenAddress))
      continue;
    if (
      Array.isArray(profile.links) &&
      profile.links.some((link) => typeof link?.url === 'string' && linkedXProfileHandle(link.url) === handle)
    ) {
      mints.add(profile.tokenAddress);
      if (mints.size > LINKED_LIMIT) break;
    }
  }
  return [...mints];
}

export async function loadProfileTokens(
  request: ProfileTokensRequest,
  deps: Deps,
  outer?: AbortSignal,
): Promise<ProfileTokensResult> {
  outer?.throwIfAborted();
  const budget = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const signal = outer ? AbortSignal.any([outer, budget]) : budget;
  const handle = request.handle.toLowerCase();
  try {
    const indexed = await deps.store.tokensLinkingProfile(handle, LINKED_LIMIT + MAX_INLINE_ADDRESSES + 1);
    const [referenced, discovered] = await Promise.all([
      request.references.length ? resolveInlineReferences(request.references, deps, signal) : null,
      indexed.length ? indexed : recentlyLinkedMints(handle, deps, signal).catch(() => null),
    ]);
    const direct = new Set(referenced?.mints.filter(isCandidate));
    const incomplete = Boolean(referenced?.unverified || discovered === null);
    const linked = (discovered ?? []).filter((mint) => !direct.has(mint) && isCandidate(mint));
    signal.throwIfAborted();
    const candidates = [...direct, ...linked.slice(0, LINKED_LIMIT)];
    if (!candidates.length) return { tokens: [], status: incomplete ? 'unverified' : 'no_match' };

    const checkedDirect = referenced
      ? new Map([...referenced.classifications].filter(([mint]) => direct.has(mint)))
      : undefined;
    const market = await inspectInlineMarkets(candidates, deps, signal, checkedDirect);
    const tokens = (await snapshotInlineMarkets(market.visible, market, deps, signal))
      .slice(0, MAX_INLINE_ADDRESSES)
      .map<ProfileToken>((token) => ({ ...token, source: direct.has(token.mint) ? 'bio' : 'linked' }));
    signal.throwIfAborted();
    if (tokens.length) return { tokens, status: 'matched' };
    if (incomplete || linked.length > LINKED_LIMIT || market.screening?.report.excluded.unverified)
      return { tokens, status: 'unverified' };
    return {
      tokens,
      status: candidates.some((mint) => market.classifications.get(mint)?.classification === 'mint')
        ? 'filtered'
        : 'no_match',
    };
  } catch {
    outer?.throwIfAborted();
    return { tokens: [], status: 'unverified' };
  }
}
