import { createHash } from 'node:crypto';
import { pool } from '../../shared/pool.ts';
import type { Evidence, EvidenceScope, TokenMetrics } from '../../shared/types.ts';
import { cleanSymbol } from '../../shared/solana.ts';
import type { ArtworkRow, TokenRow } from './store-types.ts';
import { discoveryQueries, normalizeSearchText, postTimeMs, type DiscoveryText } from './discovery-queries.ts';
import { fetchFirstImage, imageUrlsOf, liveLinks, loadProfiles, type Profile } from './enrich.ts';
import { addEvidence, artworkEvidence, linkedEvidence, linkedPostScope } from './evidence.ts';
import { artworkRecord, ImageRejected, type ImageHashes } from './image-processing.ts';
import { readTokens } from './read-tokens.ts';
import type { Deps } from './lookup.ts';
import { matchArtwork } from './matcher.ts';
import { launchDate } from '../../shared/launch-time.ts';
import { nonnegativeNumber } from './metrics.ts';
import type { MobulaToken } from './mobula.ts';
import { memeSide, pairInfoLinks, pairToken, preferredPair } from './pairs.ts';
import type { DsPair } from './providers.ts';

export interface DiscoveryInput {
  postId: string;
  quotedPostId: string | null;
  texts: DiscoveryText[];
  images: { index: number; scope: EvidenceScope; hash: ImageHashes }[];
  coveredArtwork: Set<string>;
  searchResults: Map<string, DsPair[]>;
  checkLinks: boolean;
}

interface DiscoveryOutput {
  found: { mint: string; evidence: Evidence[] }[];
  queries: string[];
  checked: number;
  added: number;
  partial: boolean;
  dexFailures: number;
  mobulaQueries: number;
  mobulaFailures: number;
  metrics: Map<string, TokenMetrics>;
}

interface SearchHit {
  mint: string;
  pairs: Map<string, DsPair>;
  links: Set<string>;
  relevance: number;
  firstQuery: number;
  known: TokenRow | undefined;
  mobula?: MobulaToken;
  metadataLinks?: string[];
}

const MAX_CANDIDATES = 24;
const MAX_ARTWORK = 12;
const HOUR = 3_600_000;

function relevance(token: { name: string | null; symbol: string | null } | undefined, query: string): number {
  const name = normalizeSearchText(token?.name ?? '');
  const symbol = normalizeSearchText(token?.symbol ?? '');
  if (name === query) return 3;
  if (symbol === query) return 2;
  if (name.includes(' ') && ` ${query} `.includes(` ${name} `)) return 2;
  return query.length > 3 && ` ${name} `.includes(` ${query} `) ? 1 : 0;
}

function hitFor(hits: Map<string, SearchHit>, mint: string, queryIndex: number): SearchHit {
  const current = hits.get(mint);
  if (current) {
    current.firstQuery = Math.min(current.firstQuery, queryIndex);
    return current;
  }
  const hit = {
    mint,
    pairs: new Map<string, DsPair>(),
    links: new Set<string>(),
    relevance: 0,
    firstQuery: queryIndex,
    known: undefined,
  };
  hits.set(mint, hit);
  return hit;
}

function addSearchHits(hits: Map<string, SearchHit>, pairs: DsPair[], query: string, queryIndex: number): void {
  for (const pair of pairs) {
    const mint = memeSide(pair);
    if (!mint) continue;
    const hit = hitFor(hits, mint, queryIndex);
    hit.pairs.set(pair.pairAddress, pair);
    hit.relevance = Math.max(hit.relevance, relevance(pairToken(pair, mint), query));
    for (const link of pairInfoLinks(pair, mint)) hit.links.add(link);
  }
}

function addMobulaHits(hits: Map<string, SearchHit>, tokens: MobulaToken[], query: string, queryIndex: number): void {
  for (const token of tokens) {
    const hit = hitFor(hits, token.mint, queryIndex);
    hit.mobula ??= token;
    hit.relevance = Math.max(hit.relevance, relevance(token, query));
    for (const link of token.links) hit.links.add(link);
  }
}

function mobulaTerms(queries: string[]): string[] {
  const first = queries[0];
  if (!first) return [];
  const phrase = queries.find((q) => q !== first && q.includes(' '));
  return [...new Set([first, phrase ?? queries[1]].filter((q): q is string => Boolean(q)))];
}

function claimRank(hit: SearchHit, input: DiscoveryInput): number {
  if (!input.checkLinks) return 0;
  let rank = 0;
  for (const link of hit.links) {
    const scope = linkedPostScope(link, input.postId, input.quotedPostId);
    if (scope === 'post') return 2;
    if (scope === 'quoted') rank = 1;
  }
  return rank;
}

function lookupPriority(hits: SearchHit[], input: DiscoveryInput): SearchHit[] {
  const time = postTimeMs(input.postId);
  const scored = hits.flatMap((hit) => {
    const claim = claimRank(hit, input);
    const needsArtwork = input.images.length > 0 && !input.coveredArtwork.has(hit.mint);
    const needsLinks = input.checkLinks && (hit.known?.index_status !== 'ok' || !hit.known.social_links);
    if (hit.known?.index_status === 'ok' && !claim && !needsArtwork && !needsLinks) return [];
    const pairs = [...hit.pairs.values()];
    const dates = pairs.flatMap((p) => {
      const date = launchDate(p.pairCreatedAt);
      return date && p.baseToken.address === hit.mint ? [Date.parse(date)] : [];
    });
    const createdAt = hit.mobula?.metrics.createdAt?.value;
    const firstSeen = createdAt ? Date.parse(createdAt) : dates.length ? Math.min(...dates) : null;
    const delta = time && firstSeen ? firstSeen - time : null;
    const nearPost = delta !== null && delta >= -2 * HOUR && delta <= 7 * 24 * HOUR;
    if (!claim && !hit.relevance && !nearPost) return [];
    const liquidity = hit.mobula?.liquidity || nonnegativeNumber(preferredPair(pairs, hit.mint)?.liquidity?.usd) || 0;
    return [{ hit, claim, nearPost: Number(nearPost), distance: nearPost ? Math.abs(delta) : 0, liquidity }];
  });
  return scored
    .sort(
      (a, b) =>
        b.claim - a.claim ||
        b.hit.relevance - a.hit.relevance ||
        b.nearPost - a.nearPost ||
        a.distance - b.distance ||
        a.hit.firstQuery - b.hit.firstQuery ||
        b.liquidity - a.liquidity ||
        a.hit.mint.localeCompare(b.hit.mint, 'en'),
    )
    .slice(0, MAX_CANDIDATES)
    .map(({ hit }) => hit);
}

async function readArtwork(
  hit: SearchHit,
  profile: Profile,
  deps: Deps,
  signal: AbortSignal,
): Promise<ArtworkRow | null> {
  const metadataImages = imageUrlsOf(profile);
  const icon = [...hit.pairs.values()].find((p) => p.baseToken.address === hit.mint && p.info?.imageUrl)?.info
    ?.imageUrl;
  const urls = [...new Set([...metadataImages, icon, hit.mobula?.logo].filter((url): url is string => !!url))];
  if (!urls.length) return null;
  const marker = `discovery-art-miss:${hit.mint}:${createHash('sha256').update(JSON.stringify(urls)).digest('hex')}`;
  if (await deps.store.cacheGet(marker)) return null;
  const image = await fetchFirstImage(urls, deps, signal, 2_000);
  if (!image) {
    if (!signal.aborted) await deps.store.cacheSet(marker, true, 120_000);
    return null;
  }
  try {
    const hash = await deps.images.hash(image.bytes, { maxPixels: deps.cfg.maxImagePixels }, signal);
    const source =
      image.url === profile.launchLogo
        ? 'launch-watcher'
        : metadataImages.includes(image.url)
          ? 'onchain-metadata'
          : image.url === icon
            ? 'dexscreener-icon'
            : 'mobula';
    return { id: 0, ...artworkRecord(hit.mint, source, image.url, hash) };
  } catch (error) {
    if (signal.aborted) return null;
    if (!(error instanceof ImageRejected)) throw error;
    await deps.store.cacheSet(marker, true, 120_000);
    return null;
  }
}

async function saveHit(
  hit: SearchHit,
  profile: Profile,
  art: ArtworkRow | undefined,
  deps: Deps,
  observedAt: number,
): Promise<boolean> {
  const { mint, known } = hit;
  const pair = preferredPair([...hit.pairs.values()], mint);
  const token = pair ? pairToken(pair, mint) : undefined;
  const { das, cls } = profile;
  const added = known?.index_status !== 'ok';
  if (added || !known?.program) {
    await deps.store.upsertToken({
      mint,
      program: cls?.program ?? null,
      name: das?.name ?? hit.mobula?.name ?? token?.name ?? null,
      symbol: cleanSymbol(das?.symbol ?? hit.mobula?.symbol ?? token?.symbol),
      decimals: cls?.decimals ?? null,
      metadata_uri: das?.jsonUri ?? null,
      metadata_source: das ? 'das' : null,
      index_status: 'ok',
      index_error: null,
      discovered_via: 'live-discovery',
    });
    await deps.store.setDescription(mint, das?.description ?? null);
  }
  const pairLinks = [...hit.pairs.values()].flatMap((listed) => pairInfoLinks(listed, mint));
  await deps.store.refreshSocialLinks(
    mint,
    {
      ...(pairLinks.length > 0 && { 'dexscreener-search': pairLinks }),
      ...(hit.mobula && { mobula: hit.mobula.links }),
      ...(hit.metadataLinks && { 'metadata-search': hit.metadataLinks }),
      ...(das && { das: das.externalUrl ? [das.externalUrl] : [] }),
    },
    observedAt,
  );
  if (art) await deps.store.upsertArtwork(art);
  return added;
}

export async function discoverRelated(
  input: DiscoveryInput,
  deps: Deps,
  outer?: AbortSignal,
  budgetMs = 5_500,
): Promise<DiscoveryOutput> {
  const observedAt = Date.now();
  const budget = AbortSignal.timeout(budgetMs);
  const signal = outer ? AbortSignal.any([outer, budget]) : budget;
  const queries = discoveryQueries(input.texts);
  const terms = deps.mobula ? mobulaTerms(queries) : [];
  const out: DiscoveryOutput = {
    found: [],
    queries,
    checked: 0,
    added: 0,
    partial: false,
    dexFailures: 0,
    mobulaQueries: terms.length,
    mobulaFailures: 0,
    metrics: new Map(),
  };
  const results: DsPair[][] = [];
  const mobulaResults: MobulaToken[][] = [];
  await Promise.all([
    pool(
      queries.map((query, index) => ({ query, index })),
      3,
      async ({ query, index }) => {
        try {
          const existing = input.searchResults.get(normalizeSearchText(query));
          results[index] = existing ?? (await deps.ds.search(query, signal));
        } catch {
          out.dexFailures++;
        }
      },
    ),
    pool(
      terms.map((term, index) => ({ term, index })),
      2,
      async ({ term, index }) => {
        try {
          mobulaResults[index] = await deps.mobula!.search(term, signal);
        } catch {
          out.mobulaFailures++;
        }
      },
    ),
  ]);
  outer?.throwIfAborted();
  const hits = new Map<string, SearchHit>();
  queries.forEach((query, i) => addSearchHits(hits, results[i] ?? [], normalizeSearchText(query), i));
  terms.forEach((term, i) =>
    addMobulaHits(hits, mobulaResults[i] ?? [], normalizeSearchText(term), queries.indexOf(term)),
  );
  const indexed = await readTokens(deps.store, [...hits.keys()]);
  for (const hit of hits.values()) {
    hit.known = indexed.get(hit.mint);
    if (hit.mobula) out.metrics.set(hit.mint, hit.mobula.metrics);
  }
  const selected = lookupPriority([...hits.values()], input);
  out.partial ||= budget.aborted;
  if (!selected.length || signal.aborted) return out;

  const { profiles, classificationError, dasError } = await loadProfiles(
    selected.map((h) => h.mint),
    deps,
    signal,
  );
  const verified = selected.filter((hit) => {
    const cls = profiles.get(hit.mint)?.cls;
    return cls ? cls.classification === 'mint' : hit.known?.index_status === 'ok' && Boolean(hit.known.program);
  });
  out.partial ||= Boolean(classificationError);
  out.checked = verified.length;

  const artworks = new Map<string, ArtworkRow>();
  const needArtwork = input.images.length
    ? verified.filter((h) => !input.coveredArtwork.has(h.mint)).slice(0, MAX_ARTWORK)
    : [];
  if (
    dasError &&
    needArtwork.some(
      (hit) =>
        !hit.mobula?.logo && ![...hit.pairs.values()].some((p) => p.baseToken.address === hit.mint && p.info?.imageUrl),
    )
  )
    out.partial = true;
  if (input.checkLinks)
    for (const hit of verified) {
      const link = profiles.get(hit.mint)?.das?.externalUrl;
      if (link) hit.links.add(link);
    }
  const needLinks = input.checkLinks
    ? verified.filter((h) => !claimRank(h, input) && profiles.get(h.mint)?.das?.jsonUri).slice(0, 12)
    : [];
  await Promise.all([
    pool(needArtwork, 2, async (hit) => {
      try {
        const art = await readArtwork(hit, profiles.get(hit.mint)!, deps, signal);
        if (art) artworks.set(hit.mint, art);
      } catch {
        out.partial = true;
      }
    }),
    pool(needLinks, 6, async (hit) => {
      if (signal.aborted) return;
      const profile = profiles.get(hit.mint)!;
      const metadata = await liveLinks(hit.mint, profile.das!.jsonUri!, deps, signal, 2_500).catch(() => null);
      if (metadata) {
        hit.metadataLinks = metadata.links;
        for (const link of metadata.links) hit.links.add(link);
      }
    }),
  ]);
  outer?.throwIfAborted();
  out.partial ||= budget.aborted;
  for (const hit of verified) {
    const { mint } = hit;
    const profile = profiles.get(mint)!;
    const art = artworks.get(mint);
    const evidence: Evidence[] = [];
    if (input.checkLinks) {
      for (const link of hit.links) {
        const scope = linkedPostScope(link, input.postId, input.quotedPostId);
        if (scope) addEvidence(evidence, linkedEvidence(scope, link));
      }
    }
    if (art) {
      for (const { hash, scope, index } of input.images) {
        const match = matchArtwork(hash, [art])[0];
        if (match) addEvidence(evidence, artworkEvidence(match, scope, index));
      }
    }
    if (evidence.length) out.found.push({ mint, evidence });
    if (await saveHit(hit, profile, art, deps, observedAt)) out.added++;
  }
  return out;
}
