// Builds the token + artwork index keyed by mint address.
import type { Store } from './db.ts';
import type { Deps } from './lookup.ts';
import { groupPairs, memeSide, pairCreatedAt, pairInfoLinks, pairPriceUsd, pairToken, preferredPair } from './pairs.ts';
import { nonnegativeNumber } from './metrics.ts';
import type { Classified, DasAsset, DsPair } from './providers.ts';
import { ProviderError } from './live-http.ts';
import { readOnchainMetadata, fetchOffchainMetadata, metaplexPda } from './metadata.ts';
import { fetchImageBytes } from './media.ts';
import { artworkRecord, hashImage, ImageRejected } from './imaging.ts';
import { cleanSymbol, isSolanaAddressFormat } from '../../shared/solana.ts';
import { pool } from '../../shared/pool.ts';

export interface IndexOptions {
  /** Skip mints refreshed more recently than this (ms). 0 = always refresh. */
  maxAgeMs: number;
  discoveredVia: string;
  concurrency?: number;
  log?: (line: string) => void;
  signal?: AbortSignal;
}

export interface IndexSummary {
  requested: number;
  indexed: number;
  skipped: number;
  failed: number;
  notMint: number;
  artworksHashed: number;
  artworksFailed: number;
}

export async function indexMints(mintsIn: string[], deps: Deps<Store>, opts: IndexOptions): Promise<IndexSummary> {
  const log = opts.log ?? (() => {});
  const { store, rpc, ds } = deps;
  const sum: IndexSummary = {
    requested: 0,
    indexed: 0,
    skipped: 0,
    failed: 0,
    notMint: 0,
    artworksHashed: 0,
    artworksFailed: 0,
  };
  const mints = [...new Set(mintsIn.map((m) => m.trim()).filter(Boolean))];
  sum.requested = mints.length;
  const runId = store.startRun(opts.discoveredVia, mints.length);

  const invalid = mints.filter((m) => !isSolanaAddressFormat(m));
  for (const m of invalid) log(`skip ${m}: not a Solana address`);
  sum.failed += invalid.length;

  const now = Date.now();
  const todo = mints.filter((m) => {
    if (!isSolanaAddressFormat(m)) return false;
    const t = store.getToken(m);
    if (t && opts.maxAgeMs > 0 && now - Date.parse(t.refreshed_at) < opts.maxAgeMs) {
      sum.skipped++;
      return false;
    }
    return true;
  });

  // Batch the cheap calls up front.
  const classes = new Map<string, Classified>();
  for (let i = 0; i < todo.length; i += 100) {
    const r = await rpc.classify(todo.slice(i, i + 100), opts.signal);
    for (const [k, v] of r) classes.set(k, v);
  }
  const pairs = new Map<string, DsPair[]>();
  const realMints = todo.filter((m) => classes.get(m)?.classification === 'mint');
  for (let i = 0; i < realMints.length; i += 30) {
    try {
      const batch = realMints.slice(i, i + 30);
      const listed = groupPairs(await ds.tokenPairs(batch, opts.signal, 600_000), batch);
      for (const mint of batch) pairs.set(mint, listed.get(mint) ?? []);
    } catch (e) {
      opts.signal?.throwIfAborted();
      log(`DEX Screener batch failed: ${(e as Error).message}`);
    }
  }

  // Metaplex metadata accounts for classic SPL mints, 100 per RPC call.
  const metaplex = new Map<string, Buffer | null>();
  const needPda = realMints.filter((m) => !classes.get(m)?.token2022Metadata);
  try {
    const pdas = await Promise.all(needPda.map(metaplexPda));
    const raw = await rpc.getMultipleBase64(pdas, opts.signal);
    needPda.forEach((m, i) => metaplex.set(m, raw.get(pdas[i]!) ?? null));
  } catch (e) {
    opts.signal?.throwIfAborted();
    log(`Metaplex batch read failed, falling back to per-mint reads: ${(e as Error).message}`);
  }

  // Helius DAS (when the RPC supports it): Cloudflare-cached image URLs and descriptions.
  let das = new Map<string, DasAsset>();
  try {
    das = await rpc.getAssets(realMints, opts.signal);
  } catch (e) {
    opts.signal?.throwIfAborted();
    log(`DAS unavailable, using metadata URIs for artwork: ${(e as Error).message}`);
  }

  await pool(todo, opts.concurrency ?? 3, async (mint) => {
    opts.signal?.throwIfAborted();
    try {
      const r = await indexOne(
        mint,
        classes.get(mint),
        pairs.get(mint),
        deps,
        opts,
        now,
        metaplex.get(mint),
        das.get(mint),
      );
      if (r === 'not_mint') sum.notMint++;
      else sum.indexed++;
      if (r !== 'not_mint') {
        sum.artworksHashed += r.hashed;
        sum.artworksFailed += r.failed;
        log(`ok   ${mint} ${r.label} (${r.hashed} artwork hashed${r.failed ? `, ${r.failed} failed` : ''})`);
      } else log(`skip ${mint}: ${classes.get(mint)?.classification ?? 'unknown'}, not a mint`);
    } catch (e) {
      opts.signal?.throwIfAborted();
      sum.failed++;
      log(`fail ${mint}: ${(e as Error).message}`);
    }
  });
  store.finishRun(runId, { indexed: sum.indexed, skipped: sum.skipped + sum.notMint, failed: sum.failed });
  return sum;
}

async function indexOne(
  mint: string,
  c: Classified | undefined,
  listedPairs: DsPair[] | undefined,
  deps: Deps<Store>,
  opts: IndexOptions,
  observedAt: number,
  prefetchedMetaplex?: Buffer | null,
  dasAsset?: DasAsset,
): Promise<'not_mint' | { hashed: number; failed: number; label: string }> {
  const { store, rpc, cfg } = deps;
  const pairs = listedPairs ?? [];
  if (!c || c.classification !== 'mint') {
    store.upsertToken({
      mint,
      program: null,
      name: null,
      symbol: null,
      decimals: null,
      metadata_uri: null,
      metadata_source: null,
      index_status: 'not_mint',
      index_error: c ? `Address is ${c.classification}` : 'Not classified',
      discovered_via: opts.discoveredVia,
    });
    return 'not_mint';
  }
  const md = await readOnchainMetadata(rpc, mint, c, opts.signal, prefetchedMetaplex).catch((e) => {
    opts.signal?.throwIfAborted();
    opts.log?.(`  metadata read failed for ${mint}: ${(e as Error).message}`);
    return null;
  });
  const best = preferredPair(pairs, mint);
  const dsTok = best ? pairToken(best, mint) : undefined;
  const prior = md ? null : store.getToken(mint);
  const symbol = cleanSymbol(md?.symbol || dsTok?.symbol);

  store.upsertToken({
    mint,
    program: c.program ?? null,
    name: md?.name || dsTok?.name || null,
    symbol,
    decimals: c.decimals ?? null,
    metadata_uri: md ? md.uri : (prior?.metadata_uri ?? null),
    metadata_source: md ? md.source : (prior?.metadata_source ?? null),
    index_status: 'ok',
    index_error: null,
    discovered_via: opts.discoveredVia,
  });
  const nowIso = new Date().toISOString();
  for (const p of pairs) {
    const m = memeSide(p);
    if (m !== mint) continue;
    const quote = p.baseToken.address === m ? p.quoteToken : p.baseToken;
    store.upsertPair({
      pair_address: p.pairAddress,
      mint: m,
      quote_mint: quote.address,
      quote_symbol: quote.symbol ?? null,
      dex_id: p.dexId,
      url: p.url,
      price_usd: pairPriceUsd(p, mint),
      liquidity_usd: nonnegativeNumber(p.liquidity?.usd),
      fdv: p.baseToken.address === mint ? nonnegativeNumber(p.fdv) : null,
      pair_created_at: pairCreatedAt(p),
      refreshed_at: nowIso,
    });
  }

  const uri = md?.uri;
  const metadata = uri
    ? fetchOffchainMetadata(deps.http, uri, cfg.metadataHosts, opts.signal).then(
        (document) => ({ document, error: null }),
        (error: unknown) => ({ document: null, error }),
      )
    : Promise.resolve({ document: null, error: null });
  const sources: { source: string; url: () => Promise<string | null> }[] = [];
  if (dasAsset?.cdnImage || uri) {
    sources.push({
      source: 'onchain-metadata',
      async url() {
        if (dasAsset?.cdnImage) return dasAsset.cdnImage;
        const { document, error } = await metadata;
        if (error) throw error;
        return document?.image ?? null;
      },
    });
  }
  store.setDescription(mint, dasAsset?.description ?? null);
  const icon = pairs.find((p) => p.baseToken.address === mint && p.info?.imageUrl)?.info?.imageUrl;
  if (icon) sources.push({ source: 'dexscreener-icon', url: async () => icon });

  let hashed = 0;
  let failed = 0;
  for (const s of sources) {
    let url: string | null = null;
    try {
      url = await s.url();
      if (!url) throw new ProviderError('metadata', 'bad_content', 'Metadata has no image field');
      const bytes = await fetchImageBytes(deps.http, url, 'artwork', cfg.artworkHosts, cfg.maxImageBytes, opts.signal);
      const h = await hashImage(bytes, { maxPixels: cfg.maxImagePixels });
      store.upsertArtwork(artworkRecord(mint, s.source, url, h));
      hashed++;
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      failed++;
      const msg =
        e instanceof ImageRejected || e instanceof ProviderError ? e.message : `Unexpected: ${(e as Error).message}`;
      store.recordArtworkFailure(
        {
          mint,
          source: s.source,
          url: url ?? uri ?? '',
          status: 'failed',
          error: msg,
          width: null,
          height: null,
          exact_sha: null,
          phash_full: null,
          dhash_full: null,
          phash_center: null,
          dhash_center: null,
          low_detail: 0,
          thumb: null,
          fetched_at: new Date().toISOString(),
        },
        isTransient(e),
      );
    }
  }
  const { document, error } = await metadata;
  opts.signal?.throwIfAborted();
  store.refreshSocialLinks(
    mint,
    {
      ...(listedPairs && { dexscreener: listedPairs.flatMap((p) => pairInfoLinks(p, mint)) }),
      ...(md && !error && { metadata: document?.links ?? [] }),
      ...(dasAsset && { das: dasAsset.externalUrl ? [dasAsset.externalUrl] : [] }),
    },
    observedAt,
  );
  return { hashed, failed, label: symbol ? `$${symbol}` : '(no symbol)' };
}

function isTransient(error: unknown): boolean {
  if (!(error instanceof ProviderError)) return false;
  if (error.kind === 'http') return error.status === 408 || (error.status ?? 0) >= 500;
  return ['network', 'timeout', 'rate_limited', 'no_fixture'].includes(error.kind);
}

/** Candidate discovery: Solana mints from DEX Screener search results and latest profiles. */
export async function discoverMints(
  deps: Deps<Store>,
  opts: { searches: string[]; latest: boolean; limit: number },
): Promise<string[]> {
  const out = new Set<string>();
  for (const q of opts.searches) {
    for (const p of await deps.ds.search(q)) {
      const m = memeSide(p);
      if (m) out.add(m);
      if (out.size >= opts.limit) return [...out];
    }
  }
  if (opts.latest) {
    for (const p of await deps.ds.latestProfiles()) {
      if (p.chainId === 'solana' && isSolanaAddressFormat(p.tokenAddress)) out.add(p.tokenAddress);
      if (out.size >= opts.limit) break;
    }
  }
  return [...out].slice(0, opts.limit);
}
