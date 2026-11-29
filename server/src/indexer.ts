// Builds the token + artwork index keyed by mint address.
import type { Deps } from './lookup.ts';
import { memeSide } from './lookup.ts';
import type { Classified, DsPair } from './providers.ts';
import { ProviderError } from './http.ts';
import { readOnchainMetadata, fetchOffchainMetadata, metaplexPda, type OffchainMetadata } from './metadata.ts';
import { fetchImageBytes } from './media.ts';
import { hashImage, ImageRejected } from './imaging.ts';
import { cleanSymbol, isSolanaAddressFormat } from '../../shared/solana.ts';
import type { DasAsset } from './providers.ts';
import type { Store } from './db.ts';
import type { ImageHashes } from './imaging.ts';

/** Store a hashed artwork the same way for the indexer and live discovery. */
export function saveArtwork(store: Store, mint: string, source: string, url: string, h: ImageHashes) {
  store.upsertArtwork({
    mint, source, url, status: h.lowDetail ? 'low_detail' : 'hashed', error: null, width: h.width, height: h.height,
    exact_sha: h.exact, phash_full: h.phashFull, dhash_full: h.dhashFull, phash_center: h.phashCenter, dhash_center: h.dhashCenter,
    low_detail: h.lowDetail ? 1 : 0, thumb: h.thumb, fetched_at: new Date().toISOString(),
  });
}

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

export async function indexMints(mintsIn: string[], deps: Deps, opts: IndexOptions): Promise<IndexSummary> {
  const log = opts.log ?? (() => {});
  const { store, rpc, ds } = deps;
  const sum: IndexSummary = { requested: 0, indexed: 0, skipped: 0, failed: 0, notMint: 0, artworksHashed: 0, artworksFailed: 0 };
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
      for (const p of await ds.tokenPairs(realMints.slice(i, i + 30), opts.signal, 600_000)) {
        const m = memeSide(p);
        if (m) pairs.set(m, [...(pairs.get(m) ?? []), p]);
      }
    } catch (e) {
      log(`DEX Screener batch failed: ${(e as Error).message}`);
    }
  }

  // Metaplex metadata accounts for classic SPL mints, 100 per RPC call.
  const metaplex = new Map<string, Buffer | null>();
  const needPda = realMints.filter((m) => !classes.get(m)?.token2022Metadata);
  try {
    const pdas = needPda.map((m) => metaplexPda(m));
    const raw = await rpc.getMultipleBase64(pdas, opts.signal);
    needPda.forEach((m, i) => metaplex.set(m, raw.get(pdas[i]!) ?? null));
  } catch (e) {
    log(`Metaplex batch read failed, falling back to per-mint reads: ${(e as Error).message}`);
  }

  // Helius DAS (when the RPC supports it): Cloudflare-cached image URLs and descriptions.
  let das = new Map<string, DasAsset>();
  try {
    das = await rpc.getAssets(realMints, opts.signal);
  } catch (e) {
    log(`DAS unavailable, using metadata URIs for artwork: ${(e as Error).message}`);
  }

  const queue = [...todo];
  const worker = async () => {
    for (;;) {
      const mint = queue.shift();
      if (!mint) return;
      try {
        const r = await indexOne(mint, classes.get(mint), pairs.get(mint) ?? [], deps, opts, metaplex.has(mint) ? metaplex.get(mint)! : undefined, das.get(mint));
        if (r === 'not_mint') sum.notMint++;
        else sum.indexed++;
        if (r !== 'not_mint') {
          sum.artworksHashed += r.hashed;
          sum.artworksFailed += r.failed;
          log(`ok   ${mint} ${r.label} (${r.hashed} artwork hashed${r.failed ? `, ${r.failed} failed` : ''})`);
        } else log(`skip ${mint}: ${classes.get(mint)?.classification ?? 'unknown'}, not a mint`);
      } catch (e) {
        sum.failed++;
        log(`fail ${mint}: ${(e as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 3 }, worker));
  store.finishRun(runId, { indexed: sum.indexed, skipped: sum.skipped + sum.notMint, failed: sum.failed });
  return sum;
}

async function indexOne(
  mint: string,
  c: Classified | undefined,
  pairs: DsPair[],
  deps: Deps,
  opts: IndexOptions,
  prefetchedMetaplex?: Buffer | null,
  dasAsset?: DasAsset,
): Promise<'not_mint' | { hashed: number; failed: number; label: string }> {
  const { store, rpc, cfg } = deps;
  if (!c || c.classification !== 'mint') {
    store.upsertToken({
      mint, program: null, name: null, symbol: null, decimals: null, metadata_uri: null, metadata_source: null,
      index_status: 'not_mint', index_error: c ? `Address is ${c.classification}` : 'Not classified', discovered_via: opts.discoveredVia,
    });
    return 'not_mint';
  }
  let md = { name: null as string | null, symbol: null as string | null, uri: null as string | null, source: null as 'token-2022' | 'metaplex' | null };
  try {
    md = await readOnchainMetadata(rpc, mint, c, opts.signal, prefetchedMetaplex);
  } catch (e) {
    opts.log?.(`  metadata read failed for ${mint}: ${(e as Error).message}`);
  }
  const best = [...pairs].sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
  const dsTok = best ? (best.baseToken.address === mint ? best.baseToken : best.quoteToken) : undefined;

  store.upsertToken({
    mint,
    program: c.program ?? null,
    name: md.name || dsTok?.name || null,
    symbol: cleanSymbol(md.symbol || dsTok?.symbol),
    decimals: c.decimals ?? null,
    metadata_uri: md.uri,
    metadata_source: md.source,
    index_status: 'ok',
    index_error: null,
    discovered_via: opts.discoveredVia,
  });
  const nowIso = new Date().toISOString();
  for (const p of pairs) {
    const m = memeSide(p);
    if (!m) continue;
    const quote = p.baseToken.address === m ? p.quoteToken : p.baseToken;
    store.upsertPair({
      pair_address: p.pairAddress, mint: m, quote_mint: quote.address, quote_symbol: quote.symbol ?? null, dex_id: p.dexId, url: p.url,
      price_usd: p.priceUsd ? Number(p.priceUsd) : null, liquidity_usd: p.liquidity?.usd ?? null, fdv: p.fdv ?? null,
      pair_created_at: p.pairCreatedAt ? new Date(p.pairCreatedAt).toISOString() : null, refreshed_at: nowIso,
    });
  }

  const links = pairs.flatMap((p) => [...(p.info?.socials ?? []).map((s) => s.url), ...(p.info?.websites ?? []).map((w) => w.url)]);
  let offchain: Promise<OffchainMetadata> | null = null;
  const getOffchain = () => (offchain ??= fetchOffchainMetadata(deps.http, md.uri!, cfg.metadataHosts, opts.signal));
  const sources: { source: string; url: () => Promise<string | null> }[] = [];
  // Prefer the Helius CDN copy of the metadata image; fall back to the metadata JSON's image.
  if (dasAsset?.cdnImage) {
    sources.push({ source: 'onchain-metadata', url: async () => dasAsset.cdnImage });
    if (md.uri) void getOffchain().catch(() => null); // still collect its links
  } else if (md.uri) sources.push({ source: 'onchain-metadata', url: async () => (await getOffchain()).image });
  store.setDescription(mint, dasAsset?.description ?? null);
  const icon = pairs.map((p) => p.info?.imageUrl).find(Boolean);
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
      saveArtwork(store, mint, s.source, url, h);
      hashed++;
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      failed++;
      const msg = e instanceof ImageRejected || e instanceof ProviderError ? e.message : `Unexpected: ${(e as Error).message}`;
      store.upsertArtwork({
        mint, source: s.source, url: url ?? md.uri ?? '', status: 'failed', error: msg, width: null, height: null, exact_sha: null,
        phash_full: null, dhash_full: null, phash_center: null, dhash_center: null, low_detail: 0, thumb: null, fetched_at: new Date().toISOString(),
      });
    }
  }
  if (offchain) links.push(...(await (offchain as Promise<OffchainMetadata>).catch(() => ({ links: [] as string[] }))).links);
  store.setSocialLinks(mint, links.filter((l) => typeof l === 'string'));
  const sym = cleanSymbol(md.symbol || dsTok?.symbol);
  return { hashed, failed, label: sym ? `$${sym}` : '(no symbol)' };
}

/** Candidate discovery: Solana mints from DEX Screener search results and latest profiles. */
export async function discoverMints(deps: Deps, opts: { searches: string[]; latest: boolean; limit: number }): Promise<string[]> {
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
