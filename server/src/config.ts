import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
if (existsSync(resolve(ROOT, '.env')) && !process.env.ARGUS_SKIP_DOTENV) process.loadEnvFile(resolve(ROOT, '.env'));

const env = (k: string, d: string) => process.env[k]?.trim() || d;
const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
const list = (k: string) => (process.env[k] ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export interface Config {
  root: string;
  host: string;
  port: number;
  dbPath: string;
  rpcUrl: string;
  rpcRps: number;
  dexscreenerBase: string;
  dexscreenerRpm: number;
  httpMode: string;
  fixtureDir: string;
  allowedOrigins: string[];
  postImageHosts: string[];
  artworkHosts: string[];
  metadataHosts: string[];
  maxImageBytes: number;
  maxImagePixels: number;
  maxPostImages: number;
  /** Argus launch watcher (Cloudflare Worker), optional. */
  watcherUrl: string;
  watcherToken: string;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const rpcUrl = env('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com');
  const ipfsLike = [
    'ipfs.io', '*.ipfs.io', 'cf-ipfs.com', '*.cf-ipfs.com', 'gateway.pinata.cloud', '*.mypinata.cloud',
    'arweave.net', '*.arweave.net', 'gateway.irys.xyz', '*.irys.xyz', 'nftstorage.link', '*.nftstorage.link',
    'dweb.link', '*.dweb.link', 'ipfs.filebase.io', 'gateway.lighthouse.storage', 'metadata.j7tracker.com',
    'ipfs.pump.fun', 'pump.mypinata.cloud', 'cdn.pump.fun', 'files.pump.fun', 'storage.googleapis.com',
    'w3s.link', '*.w3s.link', '4everland.io', '*.4everland.io',
    // Launchpad metadata hosts seen repeatedly while indexing (2026-11 runs). Anything else needs ARGUS_EXTRA_ARTWORK_HOSTS.
    'j7m.io', 'metadata.j7tracker.io', 'meta.uxento.io', 'edge.uxento.io', 'ipfs2.extraction.live', 'm.rapidlaunch.io', 'i.degencdn.com',
    'axiom-sol-v2.sfo3.cdn.digitaloceanspaces.com', 'gmgn.ai',
    // Some tokens use an X image as their artwork.
    'pbs.twimg.com',
  ];
  return {
    root: ROOT,
    host: env('ARGUS_HOST', '127.0.0.1'),
    port: num('ARGUS_PORT', 8787),
    dbPath: resolve(ROOT, env('ARGUS_DB', 'data/argus.sqlite')),
    rpcUrl,
    rpcRps: num('SOLANA_RPC_RPS', 4),
    dexscreenerBase: env('DEXSCREENER_BASE', 'https://api.dexscreener.com'),
    dexscreenerRpm: num('DEXSCREENER_RPM', 240),
    httpMode: env('ARGUS_HTTP_MODE', 'live'),
    fixtureDir: resolve(ROOT, env('ARGUS_FIXTURE_DIR', 'fixtures/http')),
    allowedOrigins: list('ARGUS_ALLOWED_ORIGINS'),
    postImageHosts: ['pbs.twimg.com'],
    artworkHosts: ['cdn.dexscreener.com', 'dd.dexscreener.com', 'cdn.helius-rpc.com', ...ipfsLike, ...list('ARGUS_EXTRA_ARTWORK_HOSTS')],
    metadataHosts: [...ipfsLike, ...list('ARGUS_EXTRA_ARTWORK_HOSTS')],
    maxImageBytes: num('ARGUS_MAX_IMAGE_BYTES', 8_000_000),
    maxImagePixels: num('ARGUS_MAX_IMAGE_PIXELS', 40_000_000),
    maxPostImages: 4,
    watcherUrl: env('ARGUS_WATCHER_URL', ''),
    watcherToken: env('ARGUS_WATCHER_TOKEN', ''),
    ...overrides,
  };
}

export function rpcHost(cfg: Config): string {
  return new URL(cfg.rpcUrl).hostname;
}
