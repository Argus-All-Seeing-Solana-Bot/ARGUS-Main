import { pool } from '../../shared/pool.ts';
// Turns an extracted post into evidence-labelled candidates.
import type {
  Candidate,
  Evidence,
  EvidenceScope,
  LookupRequest,
  LookupResult,
  PostImageReport,
} from '../../shared/types.ts';
import { cleanSymbol, findCashtags } from '../../shared/solana.ts';
import type { Config } from './config.ts';
import type { StoreBackend } from './store-types.ts';
import { readTokens } from './read-tokens.ts';
import type { Http } from './live-http.ts';
import type { DexScreener, DsPair, SolanaRpc } from './providers.ts';
import type { ImageHashes, ImageProcessor } from './image-processing.ts';
import { matchArtwork } from './matcher.ts';
import { imageUrlsOf, liveLinks, loadProfiles, thumbFor, type Profile } from './enrich.ts';
import { discoverRelated } from './discover.ts';
import { normalizeSearchText } from './discovery-queries.ts';
import { syncPostLinksFromWatcher } from './watcher.ts';
import { mergeMetrics } from './metrics.ts';
import type { Mobula } from './mobula.ts';
import {
  addEvidence,
  artworkEvidence,
  compareEvidence,
  isArtwork,
  isNamed,
  linkedEvidence,
  linkedPostScope,
  rankCandidates,
  type PendingEvidence,
} from './evidence.ts';
import { groupPairs, memeSide, pairToken } from './pairs.ts';
import type { Section } from './post-links.ts';
import { collectAddressEvidence } from './address-evidence.ts';
import { ProviderHealth } from './provider-status.ts';
import { scanPostImages } from './post-images.ts';
import { buildCandidate, candidateLinks } from './candidate.ts';
import { decide } from './verdict.ts';
import { screenTokenMarkets, SCREEN_MARKET_CACHE, SCREEN_MARKET_TTL } from './token-screening.ts';
import { accountTickerEvidence, focalAccount } from './account-ticker.ts';

export interface Deps<S extends StoreBackend = StoreBackend> {
  cfg: Config;
  store: S;
  http: Http;
  images: ImageProcessor;
  rpc: SolanaRpc;
  ds: DexScreener;
  mobula?: Mobula;
}

export interface LookupOptions {
  /** Use tokens whose own metadata links this post (default on). Off in the image-matching evaluation, whose ground truth is exactly that link. */
  linkedPosts?: boolean;
  /** Search beyond the index for related tokens (default on). */
  liveDiscovery?: boolean;
  /** Fetch token images and Helius details for the result (default on). */
  enrich?: boolean;
}

export async function lookup(
  req: LookupRequest,
  deps: Deps,
  signal?: AbortSignal,
  opts: LookupOptions = {},
): Promise<LookupResult> {
  const useLinks = opts.linkedPosts !== false;
  const timings: Record<string, number> = {};
  let tMark = Date.now();
  const mark = (name: string) => {
    timings[name] = Date.now() - tMark;
    tMark = Date.now();
  };
  const t0 = Date.now();
  const { store, ds } = deps;
  const post = req.post;
  const author = useLinks ? focalAccount(post) : null;
  const providers = new ProviderHealth();
  const pending = new Map<string, PendingEvidence>();
  const add = (mint: string, ev: Evidence) => {
    const p = pending.get(mint) ?? { mint, evidence: [] };
    addEvidence(p.evidence, ev);
    pending.set(mint, p);
  };

  const sections: Section[] = [{ scope: 'post', s: post }];
  if (post.quoted) sections.push({ scope: 'quoted', s: post.quoted });
  const texts = sections.map(({ scope, s }) => ({
    scope,
    text: s.text,
    cashtags: [
      ...new Set([
        ...s.cashtags.filter((tag) => /^[A-Za-z][A-Za-z0-9_]{0,14}$/.test(tag)).map((tag) => tag.toUpperCase()),
        ...findCashtags(s.text),
      ]),
    ],
  }));
  const cashtags = new Map<string, EvidenceScope>();
  for (const { scope, cashtags: tags } of texts)
    for (const tag of tags) if (!cashtags.has(tag)) cashtags.set(tag, scope);
  const wantedTags = [...cashtags].slice(0, 5);
  const tickerWork = Promise.allSettled(wantedTags.map(([tag]) => ds.search(tag, signal)));
  const postIds = [post.postId, ...(post.quoted?.postId ? [post.quoted.postId] : [])];
  const watcherMatch =
    useLinks && deps.cfg.watcherUrl && deps.cfg.watcherToken
      ? syncPostLinksFromWatcher(postIds, deps, signal).catch(() => ({ count: 0, incomplete: true }))
      : null;

  const imageWork = scanPostImages(sections, deps, signal);
  const { addresses, classes, notes } = await collectAddressEvidence(sections, deps, providers, add, signal);
  const namedMints = new Set(
    [...pending.values()]
      .filter(({ evidence }) => evidence.some((e) => e.scope === 'post' && isNamed(e)))
      .map(({ mint }) => mint),
  );
  mark('addresses');
  const unresolvedAddress = addresses.some(
    (finding) =>
      finding.scope === 'post' &&
      (finding.classification === 'unverified' || (finding.classification === 'pool' && !finding.resolvedMint)),
  );
  const missingAddress = addresses.some(
    (finding) => finding.scope === 'post' && finding.classification === 'not_found',
  );
  const pairsByMint = new Map<string, DsPair[]>();
  const profiles = new Map<string, Profile>();
  const enrichMints = async (mints: string[], withThumbsAndLinks: boolean) => {
    if (!mints.length) return;
    const pairsP = ds
      .tokenPairs(
        mints.slice(0, 60),
        signal,
        deps.cfg.screenTokens ? SCREEN_MARKET_TTL : undefined,
        deps.cfg.screenTokens ? SCREEN_MARKET_CACHE : undefined,
      )
      .then(
        (ps) => {
          groupPairs(ps, mints, pairsByMint);
          providers.ok('dexscreener');
        },
        (e) => {
          if (signal?.aborted) throw e;
          if (!notes.some((n) => n.startsWith('Market context')))
            notes.push('Market context is missing because DEX Screener did not respond.');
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
      const budget = AbortSignal.any([AbortSignal.timeout(2200), ...(signal ? [signal] : [])]);
      const withImages = mints.filter((mint) => imageUrlsOf(profiles.get(mint)).length);
      const existingThumbs = await Promise.all(withImages.map((mint) => store.artworkThumb(mint)));
      const needThumb = withImages.filter((_, i) => !existingThumbs[i]).slice(0, 16);
      const needLinks = mints
        .filter((m) => pending.has(m) && !profiles.get(m)?.links.length && profiles.get(m)?.das?.jsonUri)
        .slice(0, 8);
      await Promise.all([
        pool(needThumb, 2, async (m) => {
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

  const directWave =
    namedMints.size && (wantedTags.length || sections.some(({ s }) => s.images.length)) ? [...namedMints] : [];
  const prestarted = new Set(directWave);
  const directEnrichment = enrichMints(directWave, true).catch((error) => {
    if (!signal?.aborted) providers.fail('token_metadata', error, true);
  });
  const images: PostImageReport[] = [];
  const postHashes: { index: number; scope: EvidenceScope; hash: ImageHashes }[] = [];
  const scanned = await imageWork;
  signal?.throwIfAborted();
  const index = scanned.some((image) => image.hash) ? await store.hashedArtworks() : [];
  for (const { report, hash, providerFailed } of scanned) {
    images.push(report);
    if (providerFailed) providers.fail('post_images', new Error(report.message), true);
    if (!hash) continue;
    providers.ok('post_images');
    postHashes.push({ index: report.index, scope: report.scope, hash });
    for (const match of matchArtwork(hash, index))
      add(match.artwork.mint, artworkEvidence(match, report.scope, report.index));
  }

  mark('images');
  // ---- 5. Ticker text (weak leads only) ----
  const tickerLeads = new Map<string, PendingEvidence>();
  const focalTickers = new Map<string, string>();
  const searchResults = new Map<string, DsPair[]>();
  const [tickerSearches, indexedTickers] = await Promise.all([
    tickerWork,
    Promise.all(wantedTags.map(([tag]) => store.tokensBySymbol(tag))),
  ]);
  signal?.throwIfAborted();
  for (const [i, [tag, scope]] of wantedTags.entries()) {
    const seen = new Set(indexedTickers[i]!.map((t) => t.mint));
    const search = tickerSearches[i]!;
    if (search.status === 'fulfilled') {
      const pairs = search.value;
      searchResults.set(normalizeSearchText(tag), pairs);
      for (const p of pairs) {
        const m = memeSide(p);
        if (m && cleanSymbol(pairToken(p, m)?.symbol)?.toUpperCase() === tag) seen.add(m);
      }
      providers.ok('dexscreener');
    } else {
      providers.fail('dexscreener', search.reason, true);
    }
    for (const mint of seen) {
      if (author && scope === 'post' && (!namedMints.size || namedMints.has(mint)) && !focalTickers.has(mint))
        focalTickers.set(mint, tag);
      const ev: Evidence = {
        kind: 'ticker_text',
        scope,
        tier: 'weak',
        label: `$${tag} appears in the ${scope === 'post' ? 'post' : 'quoted post'}, and this token uses that ticker.`,
        detail: seen.size > 1 ? `${seen.size} tokens share this ticker.` : undefined,
      };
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
    if (watcherMatch) {
      const { count, incomplete } = await watcherMatch;
      signal?.throwIfAborted();
      if (incomplete)
        providers.fail(
          'launch_watcher',
          new Error('Some launch watcher data is unavailable. Recent tokens may be missing.'),
          true,
        );
      else
        providers.ok(
          'launch_watcher',
          count
            ? `${count} recorded ${count === 1 ? 'launch links' : 'launches link'} to the checked posts`
            : 'No recorded launch links to the checked posts',
        );
    }
    for (const { mint, url } of await store.tokensLinkingPost(post.postId)) add(mint, linkedEvidence('post', url));
    if (post.quoted?.postId)
      for (const { mint, url } of await store.tokensLinkingPost(post.quoted.postId))
        add(mint, linkedEvidence('quoted', url));
  }

  mark('linked');
  // ---- 7 + 8. Live discovery beyond the index, in parallel with enriching what was already found ----
  for (const m of pending.keys()) tickerLeads.delete(m);
  const searchClaims = new Map<string, Evidence>();
  if (author && focalTickers.size) {
    const resultsByMint = groupPairs([...searchResults.values()].flat(), [...focalTickers.keys()]);
    const tickers = [...focalTickers];
    const rows = await readTokens(
      store,
      tickers.map(([mint]) => mint),
    );
    for (const [mint, tag] of tickers) {
      const links = candidateLinks(mint, resultsByMint.get(mint) ?? [], undefined, rows.get(mint));
      const claim = accountTickerEvidence(author, tag, links);
      if (claim) searchClaims.set(mint, claim);
    }
  }
  const tickerMintsToCheck = [...new Set([...searchClaims.keys(), ...tickerLeads.keys()])]
    .filter((mint) => tickerLeads.has(mint))
    .slice(0, 15);
  const firstWave = [...pending.keys(), ...tickerMintsToCheck];

  let discovery: LookupResult['discovery'] = null;
  const discoveryP =
    opts.liveDiscovery === false ||
    unresolvedAddress ||
    [...namedMints].some((mint) => classes.get(mint)?.classification === 'mint')
      ? Promise.resolve(null)
      : discoverRelated(
          {
            postId: post.postId,
            quotedPostId: post.quoted?.postId ?? null,
            texts,
            images: postHashes,
            coveredArtwork: new Set(index.map((art) => art.mint)),
            searchResults,
            checkLinks: useLinks,
          },
          deps,
          signal,
        ).catch((e) => {
          if (signal?.aborted) throw e;
          providers.fail('live_discovery', new Error('Live token search did not finish.'), true);
          discovery = { ran: false, queries: [], checked: 0, found: 0, added: 0 };
          return null;
        });
  const mobula = opts.enrich === false ? undefined : deps.mobula;
  const earlyMints =
    mobula && !deps.cfg.screenTokens
      ? [...pending.values()]
          .map((p) => ({ mint: p.mint, evidence: p.evidence.toSorted(compareEvidence)[0]! }))
          .sort((a, b) => compareEvidence(a.evidence, b.evidence))
          .slice(0, 10)
          .map(({ mint }) => mint)
      : [];
  const [d, , earlyMetrics] = await Promise.all([
    discoveryP,
    Promise.all([
      directEnrichment,
      enrichMints(
        firstWave.filter((mint) => !prestarted.has(mint)),
        true,
      ),
    ]),
    earlyMints.length ? mobula?.loadMetrics(earlyMints, signal) : undefined,
  ]);
  mark('discovery+enrich');
  if (d) {
    for (const f of d.found) for (const e of f.evidence) add(f.mint, e);
    for (const f of d.found) tickerLeads.delete(f.mint);
    discovery = {
      ran: d.queries.length > 0,
      queries: d.queries,
      checked: d.checked,
      found: d.found.length,
      added: d.added,
    };
    if (d.queries.length) {
      if (d.dexFailures)
        providers.fail('dexscreener', new Error('Some DEX Screener token searches did not finish.'), true);
      else providers.ok('dexscreener');
    }
    if (d.partial)
      providers.fail(
        'live_discovery',
        new Error('Some token profiles or images could not be checked during live search.'),
        true,
      );
    if (d.mobulaQueries) {
      if (d.mobulaFailures) providers.fail('mobula_search', new Error('Some Mobula searches did not finish.'), true);
      else providers.ok('mobula_search', 'Mobula token search responded');
    }
    // Tokens found live were saved with their artwork thumbnail and links; fetch only market context and DAS (cached).
    await enrichMints(
      d.found.map((f) => f.mint).filter((m) => !firstWave.includes(m)),
      false,
    );
  }
  mark('enrich');
  const accountClaims = new Set<string>();
  const mints = [...new Set([...pending.keys(), ...tickerLeads.keys()])];
  const rows = await readTokens(store, mints);
  if (useLinks) {
    for (const mint of mints) {
      const profile = profiles.get(mint);
      const cls = classes.get(mint) ?? profile?.cls;
      const tok = rows.get(mint);
      if (cls ? cls.classification !== 'mint' : tok?.index_status !== 'ok' || !tok.program) continue;
      const links = candidateLinks(mint, pairsByMint.get(mint) ?? [], profile, tok);
      for (const url of links) {
        const scope = linkedPostScope(url, post.postId, post.quoted?.postId ?? null);
        if (!scope) continue;
        add(mint, linkedEvidence(scope, url));
        tickerLeads.delete(mint);
      }
      const tag = focalTickers.get(mint);
      if (author && tag && (pending.has(mint) || tickerMintsToCheck.includes(mint))) {
        const evidence = searchClaims.get(mint) ?? accountTickerEvidence(author, tag, links);
        if (evidence) {
          accountClaims.add(mint);
          add(mint, evidence);
          tickerLeads.delete(mint);
        }
      }
    }
  }
  const screened = deps.cfg.screenTokens
    ? await screenTokenMarkets(
        [...pending.keys(), ...tickerMintsToCheck],
        (mint) => classes.get(mint) ?? profiles.get(mint)?.cls ?? undefined,
        pairsByMint,
        deps,
        signal,
        namedMints,
      )
    : undefined;
  if (screened?.report.excluded.unverified)
    providers.fail('token_screening', new Error('Some token or liquidity checks could not be verified.'), true);
  const build = async (entries: Iterable<PendingEvidence>): Promise<Candidate[]> => {
    const candidates = await Promise.all(
      [...entries].map(async (p) => {
        const eligible = screened?.accepted.get(p.mint);
        if (screened && !eligible) return null;
        const pairs = screened ? (eligible?.pair ? [eligible.pair] : []) : (pairsByMint.get(p.mint) ?? []);
        const candidate = await buildCandidate(
          p,
          store,
          rows.get(p.mint),
          classes.get(p.mint),
          pairs,
          profiles.get(p.mint),
          !screened,
        );
        if (eligible) {
          candidate.screenedLiquidityUsd = eligible.liquidityUsd;
          if (candidate.market) candidate.market.liquidityUsd = eligible.liquidityUsd;
        }
        return candidate;
      }),
    );
    return candidates.filter((candidate) => candidate !== null);
  };
  const [primary, leads] = await Promise.all([build(pending.values()), build(tickerLeads.values())]);
  let candidates = primary;
  // Corroboration: a cashtag in the post that equals a candidate's own ticker.
  for (const c of candidates) {
    const scope = c.symbol ? cashtags.get(c.symbol.toUpperCase()) : undefined;
    if (scope && !c.evidence.some((e) => e.kind === 'ticker_text'))
      c.evidence.push({
        kind: 'ticker_text',
        scope,
        tier: 'weak',
        label: `$${c.symbol} also appears in the ${scope === 'post' ? 'post' : 'quoted post'}.`,
        detail: 'Tickers are not unique; this only corroborates other evidence.',
      });
  }
  candidates.sort(rankCandidates);
  const orderedLeads = leads.sort(rankCandidates);
  let weakLeads = orderedLeads.slice(0, 10);
  if (orderedLeads.length > weakLeads.length)
    notes.push(`${orderedLeads.length - weakLeads.length} more qualifying tokens share the ticker.`);

  const displayed = [...candidates, ...weakLeads];
  for (const c of displayed) {
    const searched = screened ? undefined : d?.metrics.get(c.mint);
    if (searched) c.metrics = mergeMetrics(c.metrics, searched);
  }
  if (mobula && displayed.length) {
    const lateMints = displayed.flatMap((c) => (earlyMints.includes(c.mint) ? [] : [c.mint]));
    const lateMetrics = lateMints.length ? await mobula.loadMetrics(lateMints, signal, Boolean(screened)) : undefined;
    for (const c of displayed) {
      const live = earlyMetrics?.byMint.get(c.mint) ?? lateMetrics?.byMint.get(c.mint);
      if (live) c.metrics = mergeMetrics(c.metrics, live);
    }
    if (screened && lateMetrics?.riskMints.size) {
      screened.report.excluded.risk += lateMetrics.riskMints.size;
      for (const mint of lateMetrics.riskMints) accountClaims.delete(mint);
      candidates = candidates.filter((candidate) => !lateMetrics.riskMints.has(candidate.mint));
      weakLeads = weakLeads.filter((candidate) => !lateMetrics.riskMints.has(candidate.mint));
    }
    const failed = (earlyMetrics?.failed ?? 0) + (lateMetrics?.failed ?? 0);
    if (failed)
      providers.fail(
        'token_metrics',
        new Error(
          `Mobula metrics could not be refreshed for ${failed} displayed ${failed === 1 ? 'token' : 'tokens'}.`,
        ),
        true,
      );
    else providers.ok('token_metrics', 'Mobula token details checked');
  }
  mark('metrics');

  // ---- 9. Verdict ----
  const partial = providers.anyDown();
  const claimCount = screened
    ? [...accountClaims].filter((mint) => screened.accepted.has(mint) || screened.exclusions.get(mint) === 'unverified')
        .length
    : accountClaims.size;
  const resolvedDirect = candidates.some(({ mint }) => namedMints.has(mint));
  const directCheck = resolvedDirect
    ? undefined
    : unresolvedAddress || [...namedMints].some((mint) => screened?.exclusions.get(mint) === 'unverified')
      ? 'unverified'
      : namedMints.size
        ? 'filtered'
        : missingAddress
          ? 'not_found'
          : undefined;
  const { verdict, headline, conflicts } = decide(
    directCheck ? [] : candidates,
    directCheck ? directCheck === 'unverified' : partial,
    images,
    claimCount,
  );
  if (candidates.some((c) => c.evidence.some(isArtwork)))
    notes.push(
      'Matching artwork shows that a token uses this image. It does not show which token the artist endorsed, and an earlier pair does not either.',
    );

  if (process.env.ARGUS_TIMING)
    console.error(
      `[timing] post ${post.postId}: ${Object.entries(timings)
        .map(([k, v]) => `${k}=${v}ms`)
        .join(' ')} total=${Date.now() - t0}ms`,
    );
  return {
    postId: post.postId,
    status: partial ? 'partial' : 'complete',
    verdict,
    headline,
    candidates,
    ...(namedMints.size ? { directMints: [...namedMints] } : {}),
    ...(directCheck ? { directCheck } : {}),
    weakLeads,
    addresses,
    conflicts,
    images,
    providers: providers.list(),
    coverage: await store.coverage(),
    notes,
    ...(screened ? { screening: screened.report } : {}),
    discovery,
    elapsedMs: Date.now() - t0,
    generatedAt: new Date().toISOString(),
  };
}
