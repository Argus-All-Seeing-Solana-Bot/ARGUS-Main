import type { Http, HttpResponse } from './http.ts';
import { ProviderError } from './http.ts';
import { RateLimiter, RateLimitWait, retryAfterMs } from './ratelimit.ts';

/**
 * Normalise an X media URL to a bounded rendition. Returns null for anything
 * that is not attached post media (avatars, emoji, card images, other hosts).
 */
export function postImageUrl(src: string): string | null {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'pbs.twimg.com') return null;
  if (!/^\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(u.pathname)) return null;
  if (u.pathname.startsWith('/media/')) {
    const m = u.pathname.match(/^\/media\/([A-Za-z0-9_-]+)(?:\.(jpg|jpeg|png|webp))?$/);
    if (!m) return null;
    const fmt = u.searchParams.get('format') ?? m[2] ?? 'jpg';
    // "large" is capped at 2048 px on the long side; PNG uploads keep their pixels.
    return `https://pbs.twimg.com/media/${m[1]}?format=${encodeURIComponent(fmt === 'jpeg' ? 'jpg' : fmt)}&name=large`;
  }
  return `https://pbs.twimg.com${u.pathname}`;
}

// Polite per-host limits for artwork/metadata hosts (IPFS gateways rate-limit hard).
const hostLimiters = new Map<string, RateLimiter>();
function limiterFor(host: string): RateLimiter {
  let l = hostLimiters.get(host);
  if (!l) {
    const rps = host === 'pbs.twimg.com' || host.endsWith('dexscreener.com') ? 8 : host === 'cdn.helius-rpc.com' ? 6 : isGateway(host) ? 1 : 3;
    l = new RateLimiter(host, rps, Math.ceil(rps));
    hostLimiters.set(host, l);
  }
  return l;
}

// Order measured 2026-11-30: the first three serve server requests; the rest mostly answer 429.
const DEFAULT_GATEWAYS = ['pump.mypinata.cloud', 'ipfs.filebase.io', '4everland.io', 'gateway.pinata.cloud', 'dweb.link', 'w3s.link', 'ipfs.io'];
function isGateway(host: string): boolean {
  return gateways().includes(host) || /\.ipfs\./.test(host);
}
function gateways(): string[] {
  const env = (process.env.ARGUS_IPFS_GATEWAYS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return env.length ? env : DEFAULT_GATEWAYS;
}

/** For IPFS-addressed URLs, the same content on each configured gateway. Otherwise just the URL. */
export function ipfsAlternatives(url: string): string[] {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return [url];
  }
  let cidPath: string | null = null;
  const pathMatch = u.pathname.match(/^\/ipfs\/(.+)$/);
  const sub = u.hostname.match(/^([a-z0-9]{46,}|baf[a-z0-9]{50,})\.ipfs\./i);
  if (pathMatch) cidPath = pathMatch[1]!;
  else if (sub) cidPath = `${sub[1]}${u.pathname === '/' ? '' : u.pathname}`;
  if (!cidPath) return [url];
  // Spread load: start at a gateway chosen by the CID, and try the original last when it is a busy public gateway.
  // Spread load across the working gateways (chosen by the CID), keep the slow ones as a last resort.
  const gws = gateways();
  const good = gws.slice(0, 3);
  let h = 0;
  for (const ch of cidPath) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const rotated = [...good.slice(h % good.length), ...good.slice(0, h % good.length), ...gws.slice(3)];
  const alts = rotated.map((g) => `https://${g}/ipfs/${cidPath}`).filter((a) => a !== url);
  const busy = ['ipfs.io', 'dweb.link', 'w3s.link', 'nftstorage.link'].some((b) => u.hostname === b || u.hostname.endsWith(`.${b}`));
  return busy ? [...alts, url] : [url, ...alts];
}

async function getOnce(http: Http, url: string, provider: string, allowHosts: readonly string[], maxBytes: number, signal?: AbortSignal, maxWaitMs = 8_000): Promise<HttpResponse> {
  const host = new URL(url).hostname;
  const lim = limiterFor(host);
  try {
    await lim.acquire(maxWaitMs, signal);
  } catch (e) {
    if (e instanceof RateLimitWait) throw new ProviderError(provider, 'rate_limited', e.message);
    throw e;
  }
  const res = await http.request({ url, provider, maxBytes, timeoutMs: 12_000, allowHosts, signal, maxRedirects: 3 });
  if (res.status === 429) {
    lim.pause(retryAfterMs(res.headers['retry-after'], 10_000));
    throw new ProviderError(provider, 'rate_limited', `HTTP 429 from ${host}`, 429);
  }
  if (res.status !== 200) throw new ProviderError(provider, 'http', `HTTP ${res.status} from ${host}`, res.status);
  return res;
}

/**
 * GET with IPFS gateway fallback on rate limits, 5xx and timeouts. Host allowlist applies to every attempt.
 * maxWaitMs: how long to queue for a busy host before moving on (short for interactive lookups).
 */
export async function fetchWithFallback(http: Http, url: string, provider: string, allowHosts: readonly string[], maxBytes: number, signal?: AbortSignal, maxWaitMs = 8_000): Promise<HttpResponse> {
  let last: unknown;
  for (const u of ipfsAlternatives(url)) {
    try {
      return await getOnce(http, u, provider, allowHosts, maxBytes, signal, maxWaitMs);
    } catch (e) {
      last = e;
      if (signal?.aborted) throw e;
      const retryable = e instanceof ProviderError && (e.kind === 'rate_limited' || e.kind === 'timeout' || e.kind === 'network' || (e.kind === 'http' && (e.status ?? 0) >= 500));
      if (!retryable) throw e;
    }
  }
  throw last;
}

export async function fetchImageBytes(http: Http, url: string, provider: string, allowHosts: readonly string[], maxBytes: number, signal?: AbortSignal, maxWaitMs = 8_000): Promise<Buffer> {
  const res = await fetchWithFallback(http, url, provider, allowHosts, maxBytes, signal, maxWaitMs);
  const ct = (res.headers['content-type'] ?? '').toLowerCase();
  if (ct.startsWith('image/svg')) throw new ProviderError(provider, 'bad_content', 'SVG artwork is not decoded');
  if (ct && !ct.startsWith('image/') && !ct.startsWith('application/octet-stream') && !ct.startsWith('binary/'))
    throw new ProviderError(provider, 'bad_content', `Expected an image, got ${ct.split(';')[0]}`);
  return res.body;
}
