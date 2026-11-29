// Bounded outbound HTTP. Every remote fetch the API makes goes through here so
// host restrictions, size limits, timeouts and record/replay apply uniformly.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export type ErrorKind = 'timeout' | 'network' | 'http' | 'rate_limited' | 'too_large' | 'blocked_host' | 'bad_content' | 'no_fixture';

export class ProviderError extends Error {
  readonly provider: string;
  readonly kind: ErrorKind;
  readonly status: number | undefined;
  constructor(provider: string, kind: ErrorKind, message: string, status?: number) {
    super(message);
    this.provider = provider;
    this.kind = kind;
    this.status = status;
  }
}

export interface HostRule {
  /** Exact host ("pbs.twimg.com") or wildcard suffix ("*.mypinata.cloud"). */
  pattern: string;
}

export function hostAllowed(host: string, allow: readonly string[]): boolean {
  const h = host.toLowerCase();
  return allow.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) && h.length > p.length - 1 : h === p));
}

export interface HttpRequest {
  url: string;
  provider: string;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  maxBytes: number;
  timeoutMs: number;
  /** Hosts this request (and every redirect hop) may reach. */
  allowHosts: readonly string[];
  maxRedirects?: number;
  /** Return 3xx responses instead of following them (used for t.co resolution). */
  noFollow?: boolean;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  finalUrl: string;
}

export interface Http {
  request(req: HttpRequest): Promise<HttpResponse>;
}

const UA = 'ArgusIndexer/0.1 (+local)';

export class LiveHttp implements Http {
  async request(req: HttpRequest): Promise<HttpResponse> {
    let url = req.url;
    const maxRedirects = req.maxRedirects ?? 3;
    for (let hop = 0; ; hop++) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new ProviderError(req.provider, 'blocked_host', `Malformed URL`);
      }
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback(parsed.hostname)))
        throw new ProviderError(req.provider, 'blocked_host', `Only https is allowed (${parsed.hostname})`);
      if (!hostAllowed(parsed.hostname, req.allowHosts))
        throw new ProviderError(req.provider, 'blocked_host', `Host ${parsed.hostname} is not on the allowlist`);

      const timeout = AbortSignal.timeout(req.timeoutMs);
      const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await fetch(url, {
          method: req.method ?? 'GET',
          headers: { 'user-agent': UA, ...req.headers },
          body: req.body,
          redirect: 'manual',
          signal,
        });
      } catch (e) {
        if (req.signal?.aborted) throw e;
        if (timeout.aborted) throw new ProviderError(req.provider, 'timeout', `Timed out after ${req.timeoutMs} ms`);
        throw new ProviderError(req.provider, 'network', `Network error: ${(e as Error).message}`);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k] = v));

      if (res.status >= 300 && res.status < 400 && headers.location) {
        if (req.noFollow) {
          await res.body?.cancel();
          return { status: res.status, headers, body: Buffer.alloc(0), finalUrl: url };
        }
        await res.body?.cancel();
        if (hop >= maxRedirects) throw new ProviderError(req.provider, 'http', 'Too many redirects');
        url = new URL(headers.location, url).toString();
        continue;
      }
      const declared = Number(headers['content-length'] ?? '0');
      if (declared > req.maxBytes) {
        await res.body?.cancel();
        throw new ProviderError(req.provider, 'too_large', `Response is ${declared} bytes; limit is ${req.maxBytes}`);
      }
      const body = await readCapped(res, req);
      return { status: res.status, headers, body, finalUrl: url };
    }
  }
}

async function readCapped(res: Response, req: HttpRequest): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > req.maxBytes) {
        await reader.cancel();
        throw new ProviderError(req.provider, 'too_large', `Response exceeded ${req.maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError(req.provider, 'network', `Body read failed: ${(e as Error).message}`);
  }
  return Buffer.concat(chunks);
}

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
}

interface Fixture {
  url: string;
  method: string;
  requestBody?: string;
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
}

/** Redact query-string secrets (e.g. RPC api keys) before anything is persisted or logged. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (/key|token|secret|auth/i.test(k)) u.searchParams.set(k, 'REDACTED');
    return u.toString();
  } catch {
    return 'invalid-url';
  }
}

function fixtureKey(req: HttpRequest): string {
  // RPC endpoints carry credentials in the URL; key fixtures on provider + body for them.
  const keyUrl = req.provider === 'solana_rpc' ? 'rpc' : redactUrl(req.url);
  return createHash('sha256').update(`${req.method ?? 'GET'} ${keyUrl} ${req.body ?? ''}`).digest('hex').slice(0, 24);
}

/** Records live responses to disk so tests and demos can replay them without network. */
export class RecordingHttp implements Http {
  private readonly inner: Http;
  private readonly dir: string;
  constructor(inner: Http, dir: string) {
    this.inner = inner;
    this.dir = dir;
  }
  async request(req: HttpRequest): Promise<HttpResponse> {
    const res = await this.inner.request(req);
    const dir = join(this.dir, req.provider);
    mkdirSync(dir, { recursive: true });
    const fx: Fixture = {
      url: req.provider === 'solana_rpc' ? 'rpc' : redactUrl(req.url),
      method: req.method ?? 'GET',
      requestBody: req.body,
      status: res.status,
      headers: pickHeaders(res.headers),
      bodyBase64: res.body.toString('base64'),
    };
    writeFileSync(join(dir, `${fixtureKey(req)}.json`), JSON.stringify(fx, null, 1));
    return res;
  }
}

function pickHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['content-type', 'location', 'retry-after']) if (h[k]) out[k] = h[k];
  return out;
}

export class ReplayHttp implements Http {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  async request(req: HttpRequest): Promise<HttpResponse> {
    const host = safeHost(req.url);
    if (!host || !hostAllowed(host, req.allowHosts))
      throw new ProviderError(req.provider, 'blocked_host', `Host ${host} is not on the allowlist`);
    const file = join(this.dir, req.provider, `${fixtureKey(req)}.json`);
    if (!existsSync(file)) throw new ProviderError(req.provider, 'no_fixture', `No recorded response for ${redactUrl(req.url)}`);
    const fx = JSON.parse(readFileSync(file, 'utf8')) as Fixture;
    const body = Buffer.from(fx.bodyBase64, 'base64');
    if (body.length > req.maxBytes) throw new ProviderError(req.provider, 'too_large', `Response exceeded ${req.maxBytes} bytes`);
    if (fx.status >= 300 && fx.status < 400 && fx.headers.location && !req.noFollow)
      return this.request({ ...req, url: new URL(fx.headers.location, req.url).toString() });
    return { status: fx.status, headers: fx.headers, body, finalUrl: req.url };
  }
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** Replay first, fall back to live+record when a fixture is missing. Used by the eval harness. */
export class CachingHttp implements Http {
  private readonly replay: ReplayHttp;
  private readonly record: RecordingHttp;
  constructor(dir: string) {
    this.replay = new ReplayHttp(dir);
    this.record = new RecordingHttp(new LiveHttp(), dir);
  }
  /** Per-provider counts of responses served from recordings vs fetched live. */
  readonly stats: Record<string, { replayed: number; live: number }> = {};
  async request(req: HttpRequest): Promise<HttpResponse> {
    const s = (this.stats[req.provider] ??= { replayed: 0, live: 0 });
    try {
      const r = await this.replay.request(req);
      s.replayed++;
      return r;
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'no_fixture') {
        s.live++;
        return this.record.request(req);
      }
      throw e;
    }
  }
}

export function makeHttp(mode: string, fixtureDir: string): Http {
  switch (mode) {
    case 'replay':
      return new ReplayHttp(fixtureDir);
    case 'record':
      return new RecordingHttp(new LiveHttp(), fixtureDir);
    case 'cache':
      return new CachingHttp(fixtureDir);
    default:
      return new LiveHttp();
  }
}
