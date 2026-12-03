import type { Candidate, Evidence, EvidenceScope, Tier } from '../../shared/types.ts';
import { claimedStatusId } from '../../shared/solana.ts';
import type { ArtworkMatch } from './matcher.ts';

const TIER_ORDER: Record<Tier, number> = { strong: 0, moderate: 1, weak: 2 };
const KIND_ORDER: Record<Evidence['kind'], number> = {
  explicit_address: 0,
  token_link: 1,
  linked_post: 2,
  account_ticker: 3,
  same_artwork: 4,
  similar_artwork: 5,
  ticker_text: 6,
};

export interface PendingEvidence {
  mint: string;
  evidence: Evidence[];
}

const scopeOrder = (e: Evidence) => (e.scope === 'post' ? 0 : 1);
export const isArtwork = (e: Evidence) => e.kind === 'same_artwork' || e.kind === 'similar_artwork';
export const isNamed = (e: Evidence) => e.kind === 'explicit_address' || e.kind === 'token_link';

export function compareEvidence(a: Evidence, b: Evidence): number {
  return (
    TIER_ORDER[a.tier] - TIER_ORDER[b.tier] ||
    scopeOrder(a) - scopeOrder(b) ||
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    (a.distance ?? 99) - (b.distance ?? 99)
  );
}

export function addEvidence(evidence: Evidence[], next: Evidence): void {
  const duplicate = evidence.findIndex(
    (e) =>
      e.scope === next.scope &&
      e.imageIndex === next.imageIndex &&
      (e.kind === next.kind || (isArtwork(e) && isArtwork(next))),
  );
  if (duplicate === -1) evidence.push(next);
  else if (compareEvidence(next, evidence[duplicate]!) < 0) evidence[duplicate] = next;
}

export function linkedEvidence(scope: EvidenceScope, url: string): Evidence {
  return {
    kind: 'linked_post',
    scope,
    tier: scope === 'post' ? 'moderate' : 'weak',
    url,
    label:
      scope === 'post'
        ? 'This token links to this post in its own metadata or DEX Screener profile.'
        : 'This token links to the quoted post in its own metadata or DEX Screener profile.',
    detail: 'This link was supplied by the token project.',
  };
}

export function linkedPostScope(url: string, postId: string, quoteId: string | null): EvidenceScope | null {
  const id = claimedStatusId(url);
  if (!id) return null;
  if (id === postId) return 'post';
  return id === quoteId ? 'quoted' : null;
}

const ARTWORK_SOURCE: Record<string, string> = {
  'onchain-metadata': 'on-chain metadata image',
  'dexscreener-icon': 'DEX Screener icon',
  'dexscreener-header': 'DEX Screener banner',
  'launch-watcher': 'launch artwork',
  mobula: 'Mobula artwork',
};

export function artworkEvidence(match: ArtworkMatch, scope: EvidenceScope, imageIndex: number): Evidence {
  const source = ARTWORK_SOURCE[match.artwork.source] ?? match.artwork.source;
  const overlap = match.variant.startsWith('crop:')
    ? 'Part of the image resembles'
    : `${match.kind === 'same' ? 'Same' : 'Similar'} artwork as`;
  return {
    kind: match.kind === 'same' ? 'same_artwork' : 'similar_artwork',
    scope,
    tier: scope === 'post' ? 'moderate' : 'weak',
    imageIndex,
    label: `${overlap} this token’s ${source}${scope === 'quoted' ? ' (image is in the quoted post)' : ''}.`,
    detail:
      match.kind === 'same'
        ? 'Pixel-identical after normalisation.'
        : `Perceptual distance ${match.phashDistance}/64 (gradient ${match.dhashDistance}/64).`,
    distance: match.phashDistance,
    artworkSource: match.artwork.source,
  };
}

function independentSignals(evidence: Evidence[]): number {
  return new Set(
    evidence
      .filter((e) => e.kind !== 'ticker_text')
      .map((e) => (isNamed(e) ? 'named' : isArtwork(e) ? 'artwork' : e.kind)),
  ).size;
}

function matchDistance(evidence: Evidence[]): number {
  return Math.min(...evidence.filter(isArtwork).map((e) => e.distance ?? 99), 99);
}

export function rankCandidates(a: Candidate, b: Candidate): number {
  const first = (c: Candidate) => c.evidence.find((e) => e.kind !== 'ticker_text') ?? c.evidence[0]!;
  const aa = first(a),
    bb = first(b);
  const aScope = a.evidence.filter((e) => e.scope === aa.scope);
  const bScope = b.evidence.filter((e) => e.scope === bb.scope);
  const nameOrder = Number(isNamed(bb)) - Number(isNamed(aa));
  return (
    TIER_ORDER[aa.tier] - TIER_ORDER[bb.tier] ||
    scopeOrder(aa) - scopeOrder(bb) ||
    nameOrder ||
    independentSignals(bScope) - independentSignals(aScope) ||
    KIND_ORDER[aa.kind] - KIND_ORDER[bb.kind] ||
    matchDistance(aScope) - matchDistance(bScope) ||
    Number(bScope.some((e) => e.kind === 'ticker_text')) - Number(aScope.some((e) => e.kind === 'ticker_text')) ||
    Number(b.verifiedMint) - Number(a.verifiedMint) ||
    (b.market?.liquidityUsd ?? 0) - (a.market?.liquidityUsd ?? 0) ||
    a.mint.localeCompare(b.mint, 'en')
  );
}
