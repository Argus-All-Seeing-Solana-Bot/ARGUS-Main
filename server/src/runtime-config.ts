import { TOKEN_METADATA_HOSTS } from '../../shared/hosts.ts';

export interface Config {
  root: string;
  host: string;
  port: number;
  apiMaxActiveRequests: number;
  dbPath: string;
  rpcUrl: string;
  rpcRps: number;
  dexscreenerBase: string;
  dexscreenerRpm: number;
  mobulaApiKey: string;
  mobulaRps: number;
  screenTokens: boolean;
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
  kolDirectoryUrl: string;
  kolDirectoryToken: string;
  kolAvatarHosts: string[];
}

export function loadRuntimeConfig(
  variables: Readonly<Record<string, unknown>>,
  paths: { root: string; resolvePath: (path: string) => string } = { root: '', resolvePath: (path) => path },
  overrides: Partial<Config> = {},
): Config {
  const value = (key: string) => (typeof variables[key] === 'string' ? variables[key] : undefined);
  const env = (key: string, fallback: string) => value(key)?.trim() || fallback;
  const num = (key: string, fallback: number) => {
    const parsed = Number(value(key));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  const list = (key: string) =>
    (value(key) ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  const rpcUrl = env('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com');
  return {
    root: paths.root,
    host: env('ARGUS_HOST', '127.0.0.1'),
    port: num('ARGUS_PORT', 8787),
    apiMaxActiveRequests: Math.max(1, Math.floor(num('ARGUS_MAX_ACTIVE_REQUESTS', 16))),
    dbPath: paths.resolvePath(env('ARGUS_DB', 'data/argus.sqlite')),
    rpcUrl,
    rpcRps: num('SOLANA_RPC_RPS', 4),
    dexscreenerBase: env('DEXSCREENER_BASE', 'https://api.dexscreener.com'),
    dexscreenerRpm: num('DEXSCREENER_RPM', 240),
    mobulaApiKey: env('MOBULA_API_KEY', ''),
    mobulaRps: num('MOBULA_RPS', 8),
    screenTokens: true,
    httpMode: env('ARGUS_HTTP_MODE', 'live'),
    fixtureDir: paths.resolvePath(env('ARGUS_FIXTURE_DIR', 'fixtures/http')),
    allowedOrigins: list('ARGUS_ALLOWED_ORIGINS'),
    postImageHosts: ['pbs.twimg.com'],
    artworkHosts: [
      'cdn.dexscreener.com',
      'dd.dexscreener.com',
      'cdn.helius-rpc.com',
      'metadata.mobula.io',
      'pbs.twimg.com',
      ...TOKEN_METADATA_HOSTS,
      ...list('ARGUS_EXTRA_ARTWORK_HOSTS'),
    ],
    metadataHosts: [...TOKEN_METADATA_HOSTS, ...list('ARGUS_EXTRA_ARTWORK_HOSTS')],
    maxImageBytes: num('ARGUS_MAX_IMAGE_BYTES', 8_000_000),
    maxImagePixels: num('ARGUS_MAX_IMAGE_PIXELS', 40_000_000),
    maxPostImages: 4,
    watcherUrl: env('ARGUS_WATCHER_URL', ''),
    watcherToken: env('ARGUS_WATCHER_TOKEN', ''),
    kolDirectoryUrl: env('ARGUS_KOL_DIRECTORY_URL', ''),
    kolDirectoryToken: env('ARGUS_KOL_DIRECTORY_TOKEN', ''),
    kolAvatarHosts: ['pbs.twimg.com', ...list('ARGUS_KOL_AVATAR_HOSTS').map((host) => host.toLowerCase())],
    ...overrides,
  };
}

export function rpcHost(cfg: Config): string {
  return new URL(cfg.rpcUrl).hostname;
}
