import sharp from 'sharp';
import type { Http, HttpRequest, HttpResponse } from '../server/src/http.ts';
import { ProviderError, hostAllowed } from '../server/src/http.ts';
import { loadConfig } from '../server/src/config.ts';
import { Store } from '../server/src/db.ts';
import { DexScreener, SolanaRpc, type ParsedAccount, type DsPair } from '../server/src/providers.ts';
import type { Deps } from '../server/src/lookup.ts';
import { Mobula } from '../server/src/mobula.ts';
import { hashImage, nodeImageProcessor } from '../server/src/imaging.ts';
import { SPL_TOKEN_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, WSOL_MINT } from '../shared/solana.ts';
import type { ExtractedPost } from '../shared/types.ts';

type Handler = (req: HttpRequest) => HttpResponse | Promise<HttpResponse>;

export function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** In-memory provider layer: RPC accounts, DEX Screener pairs and image bytes, plus failure switches. */
export class FakeHttp implements Http {
  accounts = new Map<string, ParsedAccount | null>();
  rawAccounts = new Map<string, ParsedAccount>();
  pairs: DsPair[] = [];
  images = new Map<string, Buffer>();
  rpcDown = false;
  dasUnsupported = false;
  /** Raw DAS assets by mint, as Helius returns them. */
  assets = new Map<string, unknown>();
  dsDown = false;
  calls: string[] = [];
  extra: Handler | null = null;

  async request(req: HttpRequest): Promise<HttpResponse> {
    const host = new URL(req.url).hostname;
    if (!hostAllowed(host, req.allowHosts))
      throw new ProviderError(req.provider, 'blocked_host', `Host ${host} is not on the allowlist`);
    this.calls.push(`${req.provider} ${req.url}`);
    const json = (v: unknown, status = 200): HttpResponse => ({
      status,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(v)),
      finalUrl: req.url,
    });
    if (req.provider === 'solana_rpc') {
      if (this.rpcDown) return json({ error: 'down' }, 503);
      const body = JSON.parse(req.body!);
      if (body.method === 'getAssetBatch') {
        if (this.dasUnsupported)
          return json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } });
        return json({
          jsonrpc: '2.0',
          id: 1,
          result: (body.params.ids as string[]).map((id) => this.assets.get(id) ?? null),
        });
      }
      const [addrs, cfg] = body.params as [string[] | string, { encoding: string }];
      const list = Array.isArray(addrs) ? addrs : [addrs];
      const value = list.map((a) => (this.accounts.has(a) ? this.accounts.get(a) : null));
      if (cfg.encoding === 'base64') {
        return json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            value: Array.isArray(addrs)
              ? addrs.map((address) => this.rawAccounts.get(address) ?? null)
              : (this.rawAccounts.get(addrs) ?? null),
          },
        });
      }
      return json({ jsonrpc: '2.0', id: 1, result: { value } });
    }
    if (req.provider === 'dexscreener') {
      if (this.dsDown) return json({}, 503);
      const u = new URL(req.url);
      const lc = (s: string) => s.toLowerCase();
      let m;
      if ((m = u.pathname.match(/^\/tokens\/v1\/solana\/(.+)$/))) {
        const want = m[1]!.split(',').map(lc);
        return json(
          this.pairs.filter((p) => want.includes(lc(p.baseToken.address)) || want.includes(lc(p.quoteToken.address))),
        );
      }
      if ((m = u.pathname.match(/^\/latest\/dex\/pairs\/solana\/(.+)$/))) {
        const p = this.pairs.find((x) => lc(x.pairAddress) === lc(m![1]!));
        return json({ pairs: p ? [p] : null });
      }
      if (u.pathname === '/latest/dex/search') {
        const q = lc(u.searchParams.get('q') ?? '');
        return json({
          pairs: this.pairs.filter((p) => lc(p.baseToken.symbol) === q || lc(p.baseToken.name).includes(q)),
        });
      }
      return json({}, 404);
    }
    if (this.extra) return this.extra(req);
    const img = this.images.get(req.url);
    if (img) return { status: 200, headers: { 'content-type': 'image/png' }, body: img, finalUrl: req.url };
    return { status: 404, headers: {}, body: Buffer.alloc(0), finalUrl: req.url };
  }

  mint(addr: string, opts: { program?: 'spl-token' | 'token-2022'; name?: string; symbol?: string } = {}) {
    const program = opts.program ?? 'spl-token';
    this.accounts.set(addr, {
      owner: program === 'spl-token' ? SPL_TOKEN_PROGRAM : TOKEN_2022_PROGRAM,
      executable: false,
      lamports: 1,
      data: {
        program,
        parsed: {
          type: 'mint',
          info: {
            decimals: 6,
            supply: '1000000000000000',
            mintAuthority: null,
            freezeAuthority: null,
            extensions:
              program === 'token-2022' && opts.name
                ? [{ extension: 'tokenMetadata', state: { name: opts.name, symbol: opts.symbol ?? '', uri: '' } }]
                : undefined,
          },
        },
      },
    });
  }
  /** A DAS asset with an image served from the Helius CDN (bytes registered in images). */
  asset(
    mint: string,
    o: { name?: string; symbol?: string; description?: string; image?: string; jsonUri?: string } = {},
  ) {
    this.assets.set(mint, {
      id: mint,
      content: {
        json_uri: o.jsonUri,
        files: o.image ? [{ uri: o.image, cdn_uri: o.image, mime: 'image/png' }] : [],
        metadata: { name: o.name, symbol: o.symbol, description: o.description },
        links: { image: o.image },
      },
      token_info: { supply: 1_000_000_000_000_000, decimals: 6 },
    });
  }
  wallet(addr: string) {
    this.accounts.set(addr, { owner: SYSTEM_PROGRAM, executable: false, lamports: 1, data: ['', 'base64'] });
  }
  pool(addr: string, mint: string, symbol: string, dexProgram = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C') {
    this.accounts.set(addr, { owner: dexProgram, executable: false, lamports: 1, data: ['', 'base64'] });
    this.pair(addr, mint, symbol);
  }
  pair(pairAddress: string, mint: string, symbol: string, liquidity = 10_000) {
    this.pairs.push({
      chainId: 'solana',
      dexId: 'raydium',
      url: `https://dexscreener.com/solana/${pairAddress.toLowerCase()}`,
      pairAddress,
      baseToken: { address: mint, name: `${symbol} token`, symbol },
      quoteToken: { address: WSOL_MINT, name: 'Wrapped SOL', symbol: 'SOL' },
      priceUsd: '0.01',
      liquidity: { usd: liquidity },
      fdv: 1_000_000,
      pairCreatedAt: Date.parse('2026-01-01'),
    });
  }
}

export function testDeps(http: FakeHttp, overrides: Partial<ReturnType<typeof loadConfig>> = {}): Deps<Store> {
  const cfg = loadConfig({
    dbPath: ':memory:',
    rpcUrl: 'https://rpc.test',
    dexscreenerBase: 'https://api.dexscreener.test',
    httpMode: 'live',
    watcherUrl: '',
    watcherToken: '',
    kolDirectoryUrl: '',
    kolDirectoryToken: '',
    mobulaApiKey: '',
    screenTokens: false,
    ...overrides,
  });
  const store = new Store(':memory:');
  return {
    cfg,
    store,
    http,
    images: nodeImageProcessor,
    rpc: new SolanaRpc(http, cfg.rpcUrl, 1000, store),
    ds: new DexScreener(http, cfg.dexscreenerBase, 60_000, store),
    mobula: cfg.mobulaApiKey ? new Mobula(http, store, cfg.mobulaApiKey, cfg.mobulaRps) : undefined,
  };
}

export function post(p: Partial<ExtractedPost> & { text?: string }): ExtractedPost {
  return {
    postId: '1',
    url: 'https://x.com/a/status/1',
    author: 'a',
    text: '',
    links: [],
    images: [],
    cashtags: [],
    quoted: null,
    ...p,
  };
}

/** A deterministic synthetic "token logo": coloured shapes and a label. */
export async function logo(seed: number, size = 400): Promise<Buffer> {
  const hue = (seed * 67) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
    <rect width="100" height="100" fill="hsl(${hue},70%,55%)"/>
    <circle cx="${30 + (seed % 5) * 8}" cy="${35 + (seed % 3) * 10}" r="${18 + (seed % 4) * 3}" fill="hsl(${(hue + 150) % 360},80%,40%)"/>
    <rect x="${50 - (seed % 6) * 4}" y="${55 + (seed % 2) * 5}" width="${30 + (seed % 7) * 2}" height="22" rx="4" fill="hsl(${(hue + 60) % 360},60%,85%)"/>
    <polygon points="${10 + (seed % 9)},90 ${45 + (seed % 11)},${60 - (seed % 13)} 80,95" fill="hsl(${(hue + 240) % 360},70%,30%)"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Index an artwork for a mint directly (bypassing the network) as the indexer would store it. */
export async function indexArtwork(
  deps: Deps<Store>,
  mint: string,
  symbol: string,
  bytes: Buffer,
  source = 'dexscreener-icon',
) {
  deps.store.upsertToken({
    mint,
    program: 'spl-token',
    name: `${symbol} token`,
    symbol,
    decimals: 6,
    metadata_uri: null,
    metadata_source: null,
    index_status: 'ok',
    index_error: null,
    discovered_via: 'test',
  });
  const h = await hashImage(bytes, { maxPixels: 40_000_000 });
  deps.store.upsertArtwork({
    mint,
    source,
    url: `https://cdn.dexscreener.com/${mint}.png`,
    status: h.lowDetail ? 'low_detail' : 'hashed',
    error: null,
    width: h.width,
    height: h.height,
    exact_sha: h.exact,
    phash_full: h.phashFull,
    dhash_full: h.dhashFull,
    phash_center: h.phashCenter,
    dhash_center: h.dhashCenter,
    low_detail: h.lowDetail ? 1 : 0,
    thumb: h.thumb,
    fetched_at: new Date().toISOString(),
  });
}

// Valid, distinct 32-byte addresses for tests.
export const A = {
  mint1: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  mint2: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  mint3: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  mint4: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
  mint5: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump',
  wallet: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1',
  pool: 'EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx',
  pair2: 'D6NdKrKNQPmRZCCnG1GqXtF7MMoHB7qR6GU5TkG59Qz1',
  missing: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
};
