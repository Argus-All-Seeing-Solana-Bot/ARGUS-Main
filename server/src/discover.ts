// Live discovery beyond the index. Search DEX Screener with the post's tickers
// and short phrases, then check each new candidate the same way indexed tokens
// are checked: its artwork against the post's images, and its own links against
// the post's URL. Discovery only proposes candidates; evidence decides. Every
// token checked is saved to the index, so the index grows with use.
import type { Deps } from './lookup.ts';
import { memeSide } from './lookup.ts';
import type { Evidence, EvidenceScope } from '../../shared/types.ts';
import type { DsPair } from './providers.ts';
import { postIdOfLink } from './db.ts';
import { hashImage, type ImageHashes } from './imaging.ts';
import { matchArtwork } from './matcher.ts';
import { fetchFirstImage, imageUrlsOf, liveLinks, loadProfiles, pool } from './enrich.ts';
import { saveArtwork } from './indexer.ts';
import { cleanSymbol } from '../../shared/solana.ts';

export interface DiscoveryInput {
  postId: string;
  quotedPostId: string | null;
  texts: { scope: EvidenceScope; text: string; cashtags: string[] }[];
  images: { index: number; scope: EvidenceScope; hash: ImageHashes }[];
  /** Mints already found by other steps. */
  exclude: Set<string>;
  /** Check candidates' own links against the post (off in the image-only evaluation). */
  checkLinks: boolean;
}

export interface DiscoveryOutput {
  found: { mint: string; evidence: Evidence[] }[];
  queries: string[];
  checked: number;
  added: number;
}

const MAX_CANDIDATES = 24;
const MAX_IMAGE_FETCHES = 12;

// Common English words that never make a useful token search.
const STOP = new Set(
  ('a an the and or but if then so of to in on at by for with from as is are was were be been being am do does did done have has had ' +
    'i me my we us our you your he him his she her it its they them their this that these those there here what which who whom whose ' +
    'when where why how all any both each few more most other some such no nor not only own same than too very can will just should ' +
    'now new also apparently really literally actually still even ever never always again about into over after before up down out off ' +
    'like get got go going gonna make made say said says see seen look looking know think thought want need let lets im its dont cant ' +
    'wont thats whats today yesterday tomorrow time day days year people guys everyone someone something nothing thing things way lot ' +
    'kids calling called call one two three first last next back big little good great best much many well yes yeah lol lmao gm gn')
    .split(/\s+/),
);

/**
 * Search terms from a post, best first:
 *   1. quoted words or phrases ("sigma", “The Lord of the Watts”), which is how people name a coin's narrative;
 *   2. cashtags and hashtags;
 *   3. a short first line (up to six words) as a whole phrase;
 *   4. distinctive single words (capitalised or long, not common English).
 */
export function discoveryQueries(texts: DiscoveryInput['texts']): string[] {
  const out: string[] = [];
  const push = (q: string) => {
    const t = q.replace(/\s+/g, ' ').trim();
    if (t.length >= 3 && t.length <= 40 && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  const stripUrls = (s: string) => s.replace(/https?:\/\/\S+/g, ' ');
  for (const t of texts) {
    const text = stripUrls(t.text);
    for (const m of text.matchAll(/[“"‘'«]([^“”"‘’'«»\n]{2,40})[”"’'»]/g)) {
      const inner = m[1]!.trim();
      if (inner.split(/\s+/).length <= 5) push(inner);
    }
  }
  for (const t of texts) for (const c of t.cashtags.slice(0, 3)) push(c);
  for (const t of texts) for (const m of stripUrls(t.text).matchAll(/(?<![\p{L}\p{N}_])#([\p{L}][\p{L}\p{N}_]{2,30})/gu)) push(m[1]!);
  const clean = (s: string) => stripUrls(s).replace(/[@#$][\p{L}\p{N}_]+/gu, ' ').replace(/[^\p{L}\p{N}\s'’-]/gu, ' ').replace(/\s+/g, ' ').trim();
  for (const t of texts) {
    const first = clean(t.text.split('\n').find((l) => clean(l)) ?? '');
    const words = first.split(' ').filter(Boolean);
    if (words.length >= 1 && words.length <= 6) push(first);
  }
  const scored: { w: string; score: number }[] = [];
  for (const t of texts) {
    const words = clean(t.text).split(' ').filter(Boolean);
    words.forEach((w, i) => {
      const lw = w.toLowerCase().replace(/['’]s$/, '');
      if (lw.length < 3 || STOP.has(lw) || /^\d+$/.test(lw)) return;
      const capital = /^\p{Lu}/u.test(w) && i > 0;
      const allCaps = /^\p{Lu}{3,}$/u.test(w);
      scored.push({ w: w.replace(/['’]s$/, ''), score: (capital || allCaps ? 2 : 0) + Math.min(lw.length, 10) / 10 });
    });
  }
  for (const { w } of scored.sort((a, b) => b.score - a.score).slice(0, 3)) push(w);
  return out.slice(0, 5);
}

/** When an X post was made, from the timestamp in its snowflake ID (ms). */
export function postTimeMs(postId: string): number | null {
  try {
    const ms = Number(BigInt(postId) >> 22n) + 1288834974657;
    return ms > 1.2e12 && ms < 4e12 ? ms : null;
  } catch {
    return null;
  }
}

export async function discoverRelated(input: DiscoveryInput, deps: Deps, outer?: AbortSignal, budgetMs = 5500): Promise<DiscoveryOutput> {
  const signal = AbortSignal.any([AbortSignal.timeout(budgetMs), ...(outer ? [outer] : [])]);
  const queries = discoveryQueries(input.texts);
  const out: DiscoveryOutput = { found: [], queries, checked: 0, added: 0 };
  if (!queries.length) return out;

  // 1. Candidates from search, skipping what the index already covers.
  const pairs = new Map<string, DsPair[]>();
  for (const q of queries) {
    let res: DsPair[] = [];
    try {
      res = await deps.ds.search(q, signal);
    } catch {
      if (signal.aborted) return out;
      continue;
    }
    for (const p of res) {
      const m = memeSide(p);
      if (!m || input.exclude.has(m)) continue;
      const known = deps.store.getToken(m);
      if (known?.index_status === 'ok' && deps.store.artworksFor(m).some((a) => a.status !== 'failed')) continue; // already searched via the index
      pairs.set(m, [...(pairs.get(m) ?? []), p]);
    }
  }
  // A token that links a post is launched after it, so check launches from around the post's time first;
  // then the rest by liquidity. (Popular words like "sigma" match dozens of older coins.)
  const postTime = postTimeMs(input.postId);
  const created = (m: string) => Math.min(...pairs.get(m)!.map((p) => p.pairCreatedAt ?? Infinity));
  const liq = (m: string) => Math.max(...pairs.get(m)!.map((p) => p.liquidity?.usd ?? 0));
  const afterPost = (m: string) => postTime !== null && created(m) >= postTime - 2 * 3_600_000;
  const mints = [...pairs.keys()]
    .sort((a, b) => {
      const fa = afterPost(a), fb = afterPost(b);
      if (fa !== fb) return fa ? -1 : 1;
      if (fa && fb) return created(a) - created(b); // closest to the post first
      return liq(b) - liq(a);
    })
    .slice(0, MAX_CANDIDATES);
  if (!mints.length || signal.aborted) return out;

  // 2. Helius DAS + mint accounts, batched.
  const { profiles } = await loadProfiles(mints, deps, signal);
  const verified = mints.filter((m) => profiles.get(m)?.cls?.classification === 'mint');
  out.checked = verified.length;
  const evidence = new Map<string, Evidence[]>();
  const add = (m: string, e: Evidence) => evidence.set(m, [...(evidence.get(m) ?? []), e]);

  // 3. Their own links: DEX Screener socials (free, already fetched) and metadata JSON.
  const linksOf = new Map<string, string[]>();
  for (const m of verified) linksOf.set(m, pairs.get(m)!.flatMap((p) => [...(p.info?.socials ?? []).map((s) => s.url), ...(p.info?.websites ?? []).map((w) => w.url)]));
  // 4. Their artwork against the post's images.
  const hashes = new Map<string, { url: string; h: ImageHashes }>();
  const withImage = verified.filter((m) => imageUrlsOf(profiles.get(m)).length).slice(0, MAX_IMAGE_FETCHES);
  const linksP = input.checkLinks
    ? pool(verified.filter((m) => profiles.get(m)?.das?.jsonUri), 6, async (m) => {
        if (signal.aborted) return;
        const md = await liveLinks(m, profiles.get(m)!.das!.jsonUri!, deps, signal, 3000).catch(() => null);
        if (md) linksOf.set(m, [...linksOf.get(m)!, ...md.links]);
      })
    : Promise.resolve();
  const imagesP = !input.images.length ? Promise.resolve() : pool(withImage, 6, async (m) => {
      if (signal.aborted) return;
      const urls = imageUrlsOf(profiles.get(m));
      const bytes = await fetchFirstImage(urls, deps, signal, 3000);
      if (!bytes) return;
      try {
        hashes.set(m, { url: urls[0]!, h: await hashImage(bytes, { maxPixels: deps.cfg.maxImagePixels }) });
      } catch {
        /* undecodable artwork: skipped */
      }
    });
  await Promise.all([linksP, imagesP]);

  for (const m of verified) {
    if (input.checkLinks)
      for (const l of linksOf.get(m) ?? []) {
        const id = postIdOfLink(l);
        if (id && id === input.postId) add(m, { kind: 'linked_post', scope: 'post', tier: 'moderate', label: 'This token links to this post in its own metadata or DEX Screener profile.', detail: 'Found by live search; that is the token’s claim, not the post author’s endorsement.', url: l });
        else if (id && id === input.quotedPostId) add(m, { kind: 'linked_post', scope: 'quoted', tier: 'weak', label: 'This token links to the quoted post in its own metadata.', url: l });
      }
    const art = hashes.get(m);
    if (art)
      for (const img of input.images) {
        const row = { id: 0, mint: m, source: 'onchain-metadata', url: art.url, status: 'hashed', error: null, width: art.h.width, height: art.h.height, exact_sha: art.h.exact, phash_full: art.h.phashFull, dhash_full: art.h.dhashFull, phash_center: art.h.phashCenter, dhash_center: art.h.dhashCenter, low_detail: art.h.lowDetail ? 1 : 0, thumb: null, fetched_at: '' };
        const hit = matchArtwork(img.hash, [row])[0];
        if (!hit) continue;
        add(m, {
          kind: hit.kind === 'same' ? 'same_artwork' : 'similar_artwork',
          scope: img.scope,
          tier: img.scope === 'post' ? 'moderate' : 'weak',
          label: `${hit.kind === 'same' ? 'Same' : 'Similar'} artwork as this token's image (found by live search)${img.scope === 'quoted' ? ', image in the quoted post' : ''}.`,
          detail: hit.kind === 'same' ? 'Pixel-identical after normalisation.' : `Perceptual distance ${hit.phashDistance}/64 (gradient ${hit.dhashDistance}/64).`,
          distance: hit.phashDistance,
          imageIndex: img.index,
          artworkSource: 'onchain-metadata',
        });
      }
  }

  // 5. Remember everything checked, so the next lookup finds it in the index.
  for (const m of verified) {
    const p = profiles.get(m)!;
    const ds = pairs.get(m)![0]!;
    const dsTok = ds.baseToken.address === m ? ds.baseToken : ds.quoteToken;
    deps.store.upsertToken({
      mint: m, program: p.cls?.program ?? null, name: p.das?.name ?? dsTok.name ?? null, symbol: cleanSymbol(p.das?.symbol ?? dsTok.symbol),
      decimals: p.cls?.decimals ?? null, metadata_uri: p.das?.jsonUri ?? null, metadata_source: p.das ? 'das' : null,
      index_status: 'ok', index_error: null, discovered_via: 'live-discovery',
    });
    deps.store.setSocialLinks(m, linksOf.get(m) ?? []);
    deps.store.setDescription(m, p.das?.description ?? null);
    const art = hashes.get(m);
    if (art) saveArtwork(deps.store, m, 'onchain-metadata', art.url, art.h);
    out.added++;
  }
  out.found = [...evidence].map(([mint, ev]) => ({ mint, evidence: ev }));
  return out;
}
