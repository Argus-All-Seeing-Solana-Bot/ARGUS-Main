// Turns an extracted post into evidence-labelled candidates.
import type {
  AddressFinding, Candidate, Evidence, EvidenceScope, ExtractedSection, LookupRequest, LookupResult,
  MarketContext, PostImageReport, ProviderName, ProviderStatus, Tier, Verdict,
} from '../../shared/types.ts';
import { ADDRESS_IN_POST, ADDRESS_IN_QUOTE, NO_RELIABLE_MATCH } from '../../shared/types.ts';
import { cleanSymbol, findAddressesInText, findCashtags, parseTokenLink, QUOTE_MINTS, shortMint, type TokenLink } from '../../shared/solana.ts';
import type { Config } from './config.ts';
import type { Store } from './db.ts';
import { ProviderError, type Http } from './http.ts';
import type { Classified, DexScreener, DsPair, SolanaRpc } from './providers.ts';
import { hashImage, ImageRejected, type ImageHashes } from './imaging.ts';
import { matchArtwork } from './matcher.ts';
import { fetchImageBytes, postImageUrl } from './media.ts';
import { categorizeLinks, imageUrlsOf, liveLinks, loadProfiles, pool, thumbFor, type Profile } from './enrich.ts';
import { discoverRelated } from './discover.ts';
import { syncPostLinksFromWatcher } from './watcher.ts';

export interface Deps {
  cfg: Config;
  store: Store;
  http: Http;
  rpc: SolanaRpc;
  ds: DexScreener;
}

const TIER_RANK: Record<Tier, number> = { strong: 0, moderate: 1, weak: 2 };
const KIND_RANK: Record<Evidence['kind'], number> = { explicit_address: 0, token_link: 1, linked_post: 2, same_artwork: 3, similar_artwork: 4, ticker_text: 5 };

export interface LookupOptions {
  /** Use tokens whose own metadata links this post (default on). Off in the image-matching evaluation, whose ground truth is exactly that link. */
  linkedPosts?: boolean;
  /** Search beyond the index for related tokens (default on). */
  liveDiscovery?: boolean;
  /** Fetch token images and Helius details for the result (default on). */
  enrich?: boolean;
}

class Providers {
  private readonly s = new Map<ProviderName, ProviderStatus>();
  ok(p: ProviderName, message = 'Responded') {
    if (!this.s.has(p)) this.s.set(p, { provider: p, state: 'ok', message });
  }
  fail(p: ProviderName, e: unknown, partial = false) {
    const msg = e instanceof ProviderError ? e.message : (e as Error).message;
    const prev = this.s.get(p);
    if (prev?.state === 'unavailable') return;
    this.s.set(p, { provider: p, state: partial ? 'degraded' : 'unavailable', message: msg });
  }
  list(): ProviderStatus[] {
    const all: ProviderName[] = ['solana_rpc', 'dexscreener', 'post_images', 'link_resolver', 'token_metadata', 'launch_watcher'];
    return all.map((p) => this.s.get(p) ?? { provider: p, state: 'not_needed', message: 'Not needed for this post' });
  }
  /** Did a provider that can produce evidence fail? (Enrichment failures only lose details.) */
  anyDown(): boolean {
    return [...this.s.values()].some((x) => x.provider !== 'token_metadata' && x.provider !== 'launch_watcher' && x.state !== 'ok' && x.state !== 'not_needed');
  }
}

interface Pending {
  mint: string;
  evidence: Evidence[];
}

export async function lookup(req: LookupRequest, deps: Deps, signal?: AbortSignal, opts: LookupOptions = {}): Promise<LookupResult> {
  const useLinks = opts.linkedPosts !== false;
  const timings: Record<string, number> = {};
  let tMark = Date.now();
  const mark = (name: string) => {
    timings[name] = Date.now() - tMark;
    tMark = Date.now();
  };
  const t0 = Date.now();
  const { store, rpc, ds } = deps;
  const post = req.post;
  const providers = new Providers();
  const notes: string[] = [];
  const addresses: AddressFinding[] = [];
  const pending = new Map<string, Pending>();
  const add = (mint: string, ev: Evidence) => {
    const p = pending.get(mint) ?? { mint, evidence: [] };
    if (!p.evidence.some((e) => e.kind === ev.kind && e.scope === ev.scope && e.imageIndex === ev.imageIndex)) p.evidence.push(ev);
    pending.set(mint, p);
  };

  const sections: { scope: EvidenceScope; s: ExtractedSection }[] = [{ scope: 'post', s: post }];
  if (post.quoted) sections.push({ scope: 'quoted', s: post.quoted });

  // ---- 1. Links (resolve t.co only when the visible text is not enough) ----
  type LinkHit = { scope: EvidenceScope; link: TokenLink };
  const linkHits: LinkHit[] = [];
  for (const { scope, s } of sections) {
    for (const l of s.links.slice(0, 20)) {
      let tl = parseTokenLink(l.display) ?? parseTokenLink(l.href);
      if (!tl && /^https:\/\/t\.co\//.test(l.href) && mightBeTokenSite(l.display)) {
        try {
          const target = await resolveShortLink(deps, l.href, signal);
          providers.ok('link_resolver');
          if (target) tl = parseTokenLink(target);
        } catch (e) {
          providers.fail('link_resolver', e, true);
        }
      }
      if (tl && !linkHits.some((h) => h.scope === scope && h.link.address === tl!.address)) linkHits.push({ scope, link: tl });
    }
  }

  // DEX Screener URLs lowercase the address; base58 is case-sensitive, so ask DEX Screener for the real one.
  for (let i = linkHits.length - 1; i >= 0; i--) {
    const h = linkHits[i]!;
    if (h.link.canonical) continue;
    const lower = h.link.address;
    let resolved: TokenLink | null = null;
    try {
      const p = await ds.pair(lower, signal);
      if (p && p.pairAddress.toLowerCase() === lower) resolved = { ...h.link, address: p.pairAddress, role: 'pair', canonical: true };
      else {
        const hit = (await ds.tokenPairs([lower], signal)).flatMap((x) => [x.baseToken, x.quoteToken]).find((t) => t.address.toLowerCase() === lower);
        if (hit) resolved = { ...h.link, address: hit.address, role: 'token', canonical: true };
      }
      providers.ok('dexscreener');
    } catch (e) {
      if (signal?.aborted) throw e;
      providers.fail('dexscreener', e, true);
    }
    if (resolved && !linkHits.some((o) => o !== h && o.scope === h.scope && o.link.address === resolved.address)) linkHits[i] = { scope: h.scope, link: resolved };
    else {
      linkHits.splice(i, 1);
      if (!resolved)
        addresses.push({ address: lower, scope: h.scope, origin: 'link', linkUrl: h.link.url, classification: 'unverified', message: 'DEX Screener link could not be resolved to a pair or token.' });
    }
  }

  mark('links');
  // ---- 2. Addresses written in the text ----
  type TextHit = { scope: EvidenceScope; address: string };
  const textHits: TextHit[] = [];
  for (const { scope, s } of sections) {
    for (const a of findAddressesInText(s.text)) {
      if (linkHits.some((h) => h.scope === scope && h.link.address === a.value)) continue; // reported as a link
      if (!a.valid) {
        addresses.push({ address: a.value, scope, origin: 'text', classification: a.kind === 'evm' ? 'not_solana' : 'invalid', message: a.reason ?? 'Not a valid Solana address.' });
        continue;
      }
      if (!textHits.some((h) => h.scope === scope && h.address === a.value)) textHits.push({ scope, address: a.value });
    }
  }

  // ---- 3. Classify every address on chain ----
  const toClassify = [...new Set([...textHits.map((h) => h.address), ...linkHits.map((h) => h.link.address)])];
  let classes = new Map<string, Classified>();
  if (toClassify.length) {
    try {
      classes = await rpc.classify(toClassify, signal);
      providers.ok('solana_rpc');
    } catch (e) {
      if (signal?.aborted) throw e;
      providers.fail('solana_rpc', e);
      // Fall back to what the index verified earlier.
      for (const a of toClassify) {
        const t = store.getToken(a);
        if (t?.index_status === 'ok') classes.set(a, { classification: 'mint', program: (t.program as 'spl-token' | 'token-2022') ?? undefined });
      }
      notes.push('Solana RPC was unavailable; addresses already in the index were treated as mints verified at index time.');
    }
  }

  const pairToMint = async (addr: string): Promise<{ mint: string; pair: DsPair } | null> => {
    const known = store.getPair(addr);
    if (known) return { mint: known.mint, pair: pairRowToDs(known) };
    try {
      const p = await ds.pair(addr, signal);
      providers.ok('dexscreener');
      if (!p) return null;
      const mint = memeSide(p);
      return mint ? { mint, pair: p } : null;
    } catch (e) {
      if (signal?.aborted) throw e;
      providers.fail('dexscreener', e, true);
      return null;
    }
  };

  for (const h of textHits) {
    const c = classes.get(h.address);
    const base = { address: h.address, scope: h.scope, origin: 'text' as const };
    if (!c) {
      addresses.push({ ...base, classification: 'unverified', message: 'Could not verify: Solana RPC unavailable.' });
      continue;
    }
    switch (c.classification) {
      case 'mint':
        addresses.push({ ...base, classification: 'mint', program: c.program, message: `Token mint (${c.program === 'token-2022' ? 'Token-2022' : 'SPL Token'}).` });
        add(h.address, {
          kind: 'explicit_address', scope: h.scope, tier: h.scope === 'post' ? 'strong' : 'moderate',
          label: h.scope === 'post' ? ADDRESS_IN_POST : ADDRESS_IN_QUOTE,
        });
        break;
      case 'pool': {
        const r = await pairToMint(h.address);
        addresses.push({ ...base, classification: 'pool', resolvedMint: r?.mint, message: r ? `Pool account (${c.ownerLabel}) trading ${shortMint(r.mint)}; not a mint.` : `Pool account (${c.ownerLabel}); not a mint.` });
        if (r) add(r.mint, { kind: 'explicit_address', scope: h.scope, tier: h.scope === 'post' ? 'strong' : 'moderate', label: `A pool address for this token appears in the ${h.scope === 'post' ? 'post' : 'quoted post'}.`, detail: `Pool ${shortMint(h.address)} (${c.ownerLabel}) resolved via DEX Screener.` });
        break;
      }
      case 'wallet':
        addresses.push({ ...base, classification: 'wallet', message: 'Wallet (system account), not a token.' });
        break;
      case 'token_account':
        addresses.push({ ...base, classification: 'token_account', resolvedMint: c.mint, message: `Token account holding ${c.mint ? shortMint(c.mint) : 'a token'}; not a mint.` });
        break;
      case 'program':
        addresses.push({ ...base, classification: 'program', message: 'Executable program, not a token.' });
        break;
      case 'not_found':
        addresses.push({ ...base, classification: 'not_found', message: 'No account exists at this address (typo, or an unused address).' });
        break;
      default: {
        const r = await pairToMint(h.address);
        addresses.push({ ...base, classification: r ? 'pool' : 'other_account', resolvedMint: r?.mint, message: r ? `DEX Screener lists this as a pair for ${shortMint(r.mint)}.` : `Account owned by ${c.ownerLabel ?? 'another program'}; not a mint.` });
        if (r) add(r.mint, { kind: 'explicit_address', scope: h.scope, tier: h.scope === 'post' ? 'strong' : 'moderate', label: `A pair address for this token appears in the ${h.scope === 'post' ? 'post' : 'quoted post'}.` });
      }
    }
  }

  for (const { scope, link } of linkHits) {
    const c = classes.get(link.address);
    const base = { address: link.address, scope, origin: 'link' as const, linkUrl: link.url };
    const tier: Tier = scope === 'post' ? 'strong' : 'moderate';
    const where = scope === 'post' ? 'this post' : 'the quoted post';
    if (c?.classification === 'mint') {
      addresses.push({ ...base, classification: 'mint', program: c.program, message: `${link.site} link to a token mint.` });
      add(link.address, { kind: 'token_link', scope, tier, label: `${link.site} token link in ${where}.`, url: link.url });
      continue;
    }
    if (c && ['wallet', 'not_found', 'program', 'token_account'].includes(c.classification) && link.role === 'token') {
      addresses.push({ ...base, classification: c.classification, message: `${link.site} link, but the address is not a mint (${c.classification.replace('_', ' ')}).` });
      continue;
    }
    // Pair links, or links whose role RPC could not settle.
    const r = await pairToMint(link.address);
    if (r) {
      addresses.push({ ...base, classification: 'pool', resolvedMint: r.mint, message: `${link.site} pair link; the pair trades ${shortMint(r.mint)}.` });
      add(r.mint, { kind: 'token_link', scope, tier, label: `${link.site} pair link in ${where}; the pair trades this token.`, url: link.url, detail: `Pair ${shortMint(link.address)} on ${r.pair.dexId}.` });
    } else if (!c) {
      addresses.push({ ...base, classification: 'unverified', message: `${link.site} link could not be resolved (providers unavailable).` });
    } else {
      addresses.push({ ...base, classification: c.classification, message: `${link.site} link; address is not a known mint or pair.` });
    }
  }

  mark('addresses');
  // ---- 4. Images ----
  const images: PostImageReport[] = [];
  const postHashes: { index: number; scope: EvidenceScope; hash: ImageHashes }[] = [];
  const index = store.hashedArtworks();
  let imgIdx = 0;
  for (const { scope, s } of sections) {
    for (const im of s.images.slice(0, deps.cfg.maxPostImages)) {
      const i = imgIdx++;
      const url = postImageUrl(im.src);
      if (!url) {
        images.push({ index: i, scope, state: 'skipped', message: 'Image host is not supported.', thumb: null });
        continue;
      }
      try {
        const cacheKey = `posthash:${url}`;
        let h = store.cacheGet<ImageHashes>(cacheKey);
        if (!h) {
          const bytes = await fetchImageBytes(deps.http, url, 'post_images', deps.cfg.postImageHosts, deps.cfg.maxImageBytes, signal);
          h = await hashImage(bytes, { maxPixels: deps.cfg.maxImagePixels });
          store.cacheSet(cacheKey, h, 86_400_000); // X media URLs are immutable
        }
        providers.ok('post_images');
        postHashes.push({ index: i, scope, hash: h });
        images.push({ index: i, scope, state: h.lowDetail ? 'low_detail' : 'hashed', message: h.lowDetail ? 'Too little detail for similarity matching; exact match only.' : `Hashed ${h.width}×${h.height}.`, thumb: h.thumb });
        for (const m of matchArtwork(h, index)) {
          const shared = m.kind === 'same' ? 'Same artwork' : 'Similar artwork';
          add(m.artwork.mint, {
            kind: m.kind === 'same' ? 'same_artwork' : 'similar_artwork',
            scope,
            tier: scope === 'post' ? 'moderate' : 'weak',
            label: `${shared} as this token's ${artworkSourceLabel(m.artwork.source)}${scope === 'quoted' ? ' (image is in the quoted post)' : ''}.`,
            detail: m.kind === 'same' ? 'Pixel-identical after normalisation.' : `Perceptual distance ${m.phashDistance}/64 (gradient ${m.dhashDistance}/64).`,
            distance: m.phashDistance,
            imageIndex: i,
            artworkSource: m.artwork.source,
          });
        }
      } catch (e) {
        if (signal?.aborted) throw e;
        const rejected = e instanceof ImageRejected || (e instanceof ProviderError && (e.kind === 'too_large' || e.kind === 'blocked_host' || e.kind === 'bad_content'));
        if (!rejected) providers.fail('post_images', e, true);
        images.push({ index: i, scope, state: 'failed', message: (e as Error).message, thumb: null });
      }
    }
  }

  mark('images');
  // ---- 5. Ticker text (weak leads only) ----
  const tickerLeads = new Map<string, Pending>();
  const cashtags = new Map<string, EvidenceScope>();
  for (const { scope, s } of sections) for (const t of new Set([...s.cashtags.map((c) => c.toUpperCase()), ...findCashtags(s.text)])) if (!cashtags.has(t)) cashtags.set(t, scope);
  for (const [tag, scope] of [...cashtags].slice(0, 5)) {
    const seen = new Set<string>();
    for (const t of store.tokensBySymbol(tag)) seen.add(t.mint);
    try {
      for (const p of await ds.search(tag, signal)) {
        const m = memeSide(p);
        if (m && cleanSymbol(symbolOf(p, m))?.toUpperCase() === tag) seen.add(m);
      }
      providers.ok('dexscreener');
    } catch (e) {
      if (signal?.aborted) throw e;
      providers.fail('dexscreener', e, true);
    }
    for (const mint of seen) {
      const ev: Evidence = { kind: 'ticker_text', scope, tier: 'weak', label: `$${tag} appears in the ${scope === 'post' ? 'post' : 'quoted post'}, and this token uses that ticker.`, detail: seen.size > 1 ? `${seen.size} tokens share this ticker.` : undefined };
      if (pending.has(mint)) add(mint, ev);
      else {
        const p = tickerLeads.get(mint) ?? { mint, evidence: [] };
        p.evidence.push(ev);
        tickerLeads.set(mint, p);
      }
    }
  }

  mark('tickers');
  // ---- 6. Tokens that link this post in their own metadata ----
  if (useLinks) {
    // New launches the always-on watcher recorded (Mobula stream + each token's metadata).
    if (deps.cfg.watcherUrl) {
      try {
        const n = await syncPostLinksFromWatcher([post.postId, ...(post.quoted?.postId ? [post.quoted.postId] : [])], deps, signal);
        providers.ok('launch_watcher', n ? `${n} recorded launch(es) link this post` : 'No recorded launch links this post');
      } catch (e) {
        if (signal?.aborted) throw e;
        providers.fail('launch_watcher', e, true);
        notes.push('The launch watcher did not answer, so tokens launched recently may be missing.');
      }
    }
    for (const { mint, url } of store.tokensLinkingPost(post.postId))
      add(mint, { kind: 'linked_post', scope: 'post', tier: 'moderate', label: 'This token links to this post in its own metadata or DEX Screener profile.', detail: 'That is the token’s claim, not the post author’s endorsement.', url });
    if (post.quoted?.postId)
      for (const { mint, url } of store.tokensLinkingPost(post.quoted.postId))
        add(mint, { kind: 'linked_post', scope: 'quoted', tier: 'weak', label: 'This token links to the quoted post in its own metadata.', url });
  }

  mark('linked');
  // ---- 7 + 8. Live discovery beyond the index, in parallel with enriching what was already found ----
  const enrichMints = async (mints: string[], pairsByMint: Map<string, DsPair[]>, profiles: Map<string, Profile>, withThumbsAndLinks: boolean) => {
    if (!mints.length) return;
    const pairsP = ds.tokenPairs(mints.slice(0, 60), signal).then(
      (ps) => {
        for (const p of ps) {
          const m = memeSide(p);
          if (m) pairsByMint.set(m, [...(pairsByMint.get(m) ?? []), p]);
        }
        providers.ok('dexscreener');
      },
      (e) => {
        if (signal?.aborted) throw e;
        providers.fail('dexscreener', e, true);
        if (!notes.some((n) => n.startsWith('Market context'))) notes.push('Market context is missing because DEX Screener did not respond.');
      },
    );
    if (opts.enrich === false) return void (await pairsP);
    const profP = (async () => {
      const r = await loadProfiles(mints, deps, signal);
      for (const [k, v] of r.profiles) profiles.set(k, v);
      if (r.dasError) providers.fail('token_metadata', new Error(r.dasError), true);
      else providers.ok('token_metadata', 'Helius DAS responded');
      if (!withThumbsAndLinks) return;
      // Images and social links, within a fixed budget.
      const budget = AbortSignal.any([AbortSignal.timeout(4000), ...(signal ? [signal] : [])]);
      const needThumb = mints.filter((m) => !store.artworksFor(m).some((a) => a.thumb) && imageUrlsOf(profiles.get(m)).length).slice(0, 16);
      const needLinks = mints.filter((m) => pending.has(m) && !profiles.get(m)?.links.length && profiles.get(m)?.das?.jsonUri).slice(0, 8);
      await Promise.all([
        pool(needThumb, 6, async (m) => {
          const t = await thumbFor(m, imageUrlsOf(profiles.get(m)), deps, budget);
          if (t) profiles.get(m)!.thumb = t;
        }),
        pool(needLinks, 4, async (m) => {
          const md = await liveLinks(m, profiles.get(m)!.das!.jsonUri!, deps, budget).catch(() => null);
          if (md) profiles.get(m)!.links = md.links;
        }),
      ]);
    })();
    await Promise.all([pairsP, profP]);
  };

  for (const m of pending.keys()) tickerLeads.delete(m);
  const pairsByMint = new Map<string, DsPair[]>();
  let profiles = new Map<string, Profile>();
  const firstWave = [...pending.keys(), ...[...tickerLeads.keys()].slice(0, 15)];

  let discovery: LookupResult['discovery'] = null;
  const discoveryP =
    opts.liveDiscovery === false
      ? Promise.resolve(null)
      : discoverRelated(
          {
            postId: post.postId,
            quotedPostId: post.quoted?.postId ?? null,
            texts: sections.map(({ scope, s }) => ({ scope, text: s.text, cashtags: [...new Set([...s.cashtags, ...findCashtags(s.text)])] })),
            images: postHashes,
            exclude: new Set(firstWave),
            checkLinks: useLinks,
          },
          deps,
          signal,
        ).catch((e) => {
          if (signal?.aborted) throw e;
          notes.push(`Live search beyond the index did not finish (${(e as Error).message}).`);
          discovery = { ran: false, queries: [], checked: 0, found: 0, added: 0 };
          return null;
        });
  const [d] = await Promise.all([discoveryP, enrichMints(firstWave, pairsByMint, profiles, true)]);
  mark('discovery+enrich');
  if (d) {
    for (const f of d.found) for (const e of f.evidence) add(f.mint, e);
    for (const f of d.found) tickerLeads.delete(f.mint);
    discovery = { ran: true, queries: d.queries, checked: d.checked, found: d.found.length, added: d.added };
    if (d.added) store.invalidate();
    // Tokens found live were saved with their artwork thumbnail and links; fetch only market context and DAS (cached).
    await enrichMints(d.found.map((f) => f.mint).filter((m) => !firstWave.includes(m)), pairsByMint, profiles, false);
  }
  const allMints = [...new Set([...pending.keys(), ...tickerLeads.keys()])];
  mark('enrich');
  const build = (p: Pending): Candidate => buildCandidate(p, deps, classes, pairsByMint.get(p.mint) ?? [], profiles.get(p.mint));
  const candidates = [...pending.values()].map(build);
  // Corroboration: a cashtag in the post that equals a candidate's own ticker.
  for (const c of candidates) {
    const scope = c.symbol ? cashtags.get(c.symbol.toUpperCase()) : undefined;
    if (scope && !c.evidence.some((e) => e.kind === 'ticker_text'))
      c.evidence.push({ kind: 'ticker_text', scope, tier: 'weak', label: `$${c.symbol} also appears in the ${scope === 'post' ? 'post' : 'quoted post'}.`, detail: 'Tickers are not unique; this only corroborates other evidence.' });
  }
  candidates.sort(rankCandidates);
  const weakLeads = [...tickerLeads.values()].map(build).sort(rankCandidates).slice(0, 10);
  if (tickerLeads.size > weakLeads.length) notes.push(`${tickerLeads.size - weakLeads.length} more tokens share the ticker; showing the 10 with most liquidity.`);

  // ---- 9. Verdict ----
  const { verdict, headline, conflicts } = decide(candidates, providers.anyDown(), images);
  if (candidates.some((c) => c.evidence.some((e) => e.kind === 'same_artwork' || e.kind === 'similar_artwork')))
    notes.push('Matching artwork shows that a token uses this image. It does not show which token the artist endorsed, and an earlier pair does not either.');

  if (process.env.ARGUS_TIMING) console.error(`[timing] post ${post.postId}: ${Object.entries(timings).map(([k, v]) => `${k}=${v}ms`).join(' ')} total=${Date.now() - t0}ms`);
  return {
    postId: post.postId,
    status: providers.anyDown() ? 'partial' : 'complete',
    verdict,
    headline,
    candidates,
    weakLeads,
    addresses,
    conflicts,
    images,
    providers: providers.list(),
    coverage: store.coverage(),
    notes,
    discovery,
    elapsedMs: Date.now() - t0,
    generatedAt: new Date().toISOString(),
  };
}

function decide(cands: Candidate[], degraded: boolean, images: PostImageReport[]): { verdict: Verdict; headline: string; conflicts: string[] } {
  const conflicts: string[] = [];
  const named = cands.filter((c) => c.evidence.some((e) => e.scope === 'post' && (e.kind === 'explicit_address' || e.kind === 'token_link')));
  const art = cands.filter((c) => c.evidence.some((e) => e.scope === 'post' && (e.kind === 'same_artwork' || e.kind === 'similar_artwork')));
  const quotedNamed = cands.filter((c) => c.evidence.some((e) => e.scope === 'quoted' && (e.kind === 'explicit_address' || e.kind === 'token_link')));
  const linked = cands.filter((c) => c.evidence.some((e) => e.scope === 'post' && e.kind === 'linked_post'));
  const tag = (c: Candidate) => (c.symbol ? `$${c.symbol}` : shortMint(c.mint));
  const linkedOthers = linked.filter((c) => !named.includes(c));
  if (named.length >= 1 && linkedOthers.length)
    conflicts.push(`Also tied to this post: ${linkedOthers.length === 1 ? 'another token links' : `${linkedOthers.length} other tokens link`} to it in their own metadata (${linkedOthers.slice(0, 5).map(tag).join(', ')}). Check the token the post names.`);

  if (named.length > 1) conflicts.push(`The post names ${named.length} different tokens: ${named.map(tag).join(', ')}.`);
  const artOthers = art.filter((c) => !named.includes(c));
  if (named.length >= 1 && artOthers.length)
    conflicts.push(`The post names ${named.map(tag).join(', ')}, but its image matches ${artOthers.length === 1 ? 'a different token' : `${artOthers.length} other tokens`}: ${artOthers.slice(0, 5).map(tag).join(', ')}${artOthers.length > 5 ? '…' : ''}.`);
  if (quotedNamed.length && named.length && quotedNamed.some((q) => !named.includes(q)))
    conflicts.push(`The quoted post names ${quotedNamed.map(tag).join(', ')}, which differs from what the post names.`);

  // A quoted post naming something else is worth showing, but it does not override what the post itself names.
  const blocking = conflicts.filter((c) => !c.startsWith('The quoted post') && !c.startsWith('Also tied'));
  if (named.length === 1 && !blocking.length) {
    const ev = named[0]!.evidence.find((e) => e.scope === 'post' && (e.kind === 'explicit_address' || e.kind === 'token_link'))!;
    return { verdict: 'match', headline: `${tag(named[0]!)}: ${ev.label}`, conflicts };
  }
  if (named.length) return { verdict: 'conflict', headline: 'Conflicting evidence: review every candidate below.', conflicts };

  const related = [...new Set([...linked, ...art])];
  if (related.length === 1) {
    const c = related[0]!;
    const same = c.evidence.some((e) => e.kind === 'same_artwork');
    const isArt = art.includes(c);
    const isLinked = linked.includes(c);
    const what = isLinked && isArt ? 'links to this post in its own metadata and uses its image' : isLinked ? 'links to this post in its own metadata' : same ? 'uses the same artwork as this image' : 'uses artwork resembling this image';
    return { verdict: 'match', headline: `${tag(c)} ${what}. That ties the token to the post; it is not proof the post endorses it.`, conflicts };
  }
  if (related.length > 1) {
    const parts = [linked.length ? `${linked.length} link to it in their metadata` : '', art.length ? `${art.length} use its image` : ''].filter(Boolean).join(', ');
    return { verdict: 'ambiguous', headline: `${related.length} tokens are tied to this post (${parts}). Argus cannot tell which one, if any, the post means.`, conflicts };
  }
  if (quotedNamed.length) return { verdict: 'match', headline: `The quoted post names ${quotedNamed.map(tag).join(', ')}. The post itself names no token.`, conflicts };

  if (degraded) {
    const failedImgs = images.filter((i) => i.state === 'failed').length;
    return { verdict: 'incomplete', headline: `Search incomplete: a provider failed${failedImgs ? ` and ${failedImgs} image(s) could not be checked` : ''}. Nothing was found in what could be checked.`, conflicts };
  }
  return { verdict: 'no_reliable_match', headline: NO_RELIABLE_MATCH, conflicts };
}

function rankCandidates(a: Candidate, b: Candidate): number {
  const t = TIER_RANK[a.tier] - TIER_RANK[b.tier];
  if (t) return t;
  const ka = Math.min(...a.evidence.map((e) => KIND_RANK[e.kind]));
  const kb = Math.min(...b.evidence.map((e) => KIND_RANK[e.kind]));
  if (ka !== kb) return ka - kb;
  const na = new Set(a.evidence.filter((e) => e.kind !== 'ticker_text').map((e) => e.kind)).size;
  const nb = new Set(b.evidence.filter((e) => e.kind !== 'ticker_text').map((e) => e.kind)).size;
  if (na !== nb) return nb - na;
  const da = Math.min(...a.evidence.map((e) => e.distance ?? 99));
  const db = Math.min(...b.evidence.map((e) => e.distance ?? 99));
  if (da !== db) return da - db;
  // Ties: more liquidity first. Display order only; it says nothing about endorsement.
  return (b.market?.liquidityUsd ?? 0) - (a.market?.liquidityUsd ?? 0);
}

function buildCandidate(p: Pending, deps: Deps, classes: Map<string, Classified>, pairs: DsPair[], prof?: Profile): Candidate {
  const tok = deps.store.getToken(p.mint);
  const c = classes.get(p.mint) ?? prof?.cls ?? undefined;
  const das = prof?.das ?? null;
  const best = [...pairs].sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
  const stored = best ? undefined : deps.store.bestPair(p.mint);
  const market: MarketContext | null = best
    ? {
        pairAddress: best.pairAddress, pairUrl: best.url, dexId: best.dexId,
        quoteSymbol: (best.baseToken.address === p.mint ? best.quoteToken : best.baseToken).symbol ?? null,
        priceUsd: best.priceUsd ? Number(best.priceUsd) : null, liquidityUsd: best.liquidity?.usd ?? null, fdv: best.fdv ?? null,
        pairCreatedAt: best.pairCreatedAt ? new Date(best.pairCreatedAt).toISOString() : null, fetchedAt: new Date().toISOString(),
      }
    : stored
      ? {
          pairAddress: stored.pair_address, pairUrl: stored.url ?? `https://dexscreener.com/solana/${stored.pair_address}`, dexId: stored.dex_id ?? '',
          quoteSymbol: stored.quote_symbol, priceUsd: stored.price_usd, liquidityUsd: stored.liquidity_usd, fdv: stored.fdv,
          pairCreatedAt: stored.pair_created_at, fetchedAt: stored.refreshed_at,
        }
      : null;
  const dsTok = best ? (best.baseToken.address === p.mint ? best.baseToken : best.quoteToken) : undefined;
  const art = deps.store.artworksFor(p.mint).find((a) => a.thumb);
  const evidence = [...p.evidence].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || KIND_RANK[a.kind] - KIND_RANK[b.kind]);
  const verified = c?.classification === 'mint' || tok?.index_status === 'ok';
  return {
    mint: p.mint,
    program: (c?.program ?? (tok?.program as Candidate['program']) ?? null) || null,
    name: tok?.name ?? das?.name ?? dsTok?.name ?? c?.token2022Metadata?.name ?? null,
    symbol: cleanSymbol(tok?.symbol ?? das?.symbol ?? dsTok?.symbol ?? c?.token2022Metadata?.symbol),
    verifiedMint: verified,
    tier: evidence[0]?.tier ?? 'weak',
    evidence,
    sourceUrl: market?.pairUrl ?? `https://solscan.io/token/${p.mint}`,
    sourceLabel: market ? 'DEX Screener' : 'Solscan',
    market,
    artworkThumb: art?.thumb ?? prof?.thumb ?? null,
    indexed: !!tok && tok.index_status === 'ok',
    description: das?.description ?? tok?.description ?? null,
    links: categorizeLinks([...(prof?.links ?? (tok?.social_links ? (JSON.parse(tok.social_links) as string[]) : [])), ...(das?.externalUrl ? [das.externalUrl] : [])]),
    mintAuthority: c?.classification === 'mint' && c.mintAuthority !== undefined ? (c.mintAuthority ? 'active' : 'renounced') : null,
    freezeAuthority: c?.classification === 'mint' && c.freezeAuthority !== undefined ? (c.freezeAuthority ? 'active' : 'renounced') : null,
    supply: c?.supply ?? das?.supply ?? null,
    priceUsd: market?.priceUsd ?? das?.priceUsd ?? null,
  };
}

/** The non-quote side of a pair (the memecoin), or null when both or neither are quote assets. */
export function memeSide(p: DsPair): string | null {
  const b = p.baseToken.address;
  const q = p.quoteToken.address;
  if (!QUOTE_MINTS.has(b)) return b;
  if (!QUOTE_MINTS.has(q)) return q;
  return null;
}
function symbolOf(p: DsPair, mint: string): string | undefined {
  return p.baseToken.address === mint ? p.baseToken.symbol : p.quoteToken.symbol;
}

function pairRowToDs(r: { pair_address: string; mint: string; quote_mint: string | null; quote_symbol: string | null; dex_id: string | null; url: string | null }): DsPair {
  return {
    chainId: 'solana', dexId: r.dex_id ?? '', url: r.url ?? '', pairAddress: r.pair_address,
    baseToken: { address: r.mint, name: '', symbol: '' }, quoteToken: { address: r.quote_mint ?? '', name: '', symbol: r.quote_symbol ?? '' },
  };
}

function artworkSourceLabel(s: string): string {
  switch (s) {
    case 'onchain-metadata':
      return 'on-chain metadata image';
    case 'dexscreener-icon':
      return 'DEX Screener icon';
    case 'dexscreener-header':
      return 'DEX Screener banner';
    default:
      return s;
  }
}

const TOKEN_SITES = /(dexscreener|pump\.fun|birdeye|solscan|jup\.ag|raydium|gmgn|geckoterminal|dextools|photon|axiom|bullx|moonshot|bonk\.fun|solana\.fm|explorer\.solana)/i;
function mightBeTokenSite(display: string): boolean {
  return TOKEN_SITES.test(display);
}

async function resolveShortLink(deps: Deps, href: string, signal?: AbortSignal): Promise<string | null> {
  const key = `tco:${href}`;
  const hit = deps.store.cacheGet<string | null>(key);
  if (hit !== undefined) return hit;
  const res = await deps.http.request({ url: href, provider: 'link_resolver', maxBytes: 64_000, timeoutMs: 6_000, allowHosts: ['t.co'], noFollow: true, signal });
  const loc = res.status >= 300 && res.status < 400 ? (res.headers.location ?? null) : null;
  deps.store.cacheSet(key, loc, 7 * 86_400_000);
  return loc && isHttpUrl(loc) ? loc : null;
}

function isHttpUrl(s: string): boolean {
  return /^https?:\/\//.test(s);
}

