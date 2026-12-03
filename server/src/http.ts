// Bounded outbound HTTP. Every remote fetch the API makes goes through here so
// host restrictions, size limits, timeouts and record/replay apply uniformly.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  LiveHttp,
  ProviderError,
  providerRedirect,
  providerUrl,
  type Http,
  type HttpRequest,
  type HttpResponse,
} from './live-http.ts';

export {
  LiveHttp,
  ProviderError,
  hostAllowed,
  type ErrorKind,
  type Http,
  type HttpRequest,
  type HttpResponse,
} from './live-http.ts';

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
    u.username = '';
    u.password = '';
    for (const k of [...u.searchParams.keys()]) if (/key|token|secret|auth/i.test(k)) u.searchParams.set(k, 'REDACTED');
    return u.toString();
  } catch {
    return 'invalid-url';
  }
}

function fixtureKey(req: HttpRequest): string {
  // RPC endpoints carry credentials in the URL; key fixtures on provider + body for them.
  const keyUrl = req.provider === 'solana_rpc' ? 'rpc' : redactUrl(req.url);
  return createHash('sha256')
    .update(`${req.method ?? 'GET'} ${keyUrl} ${req.body ?? ''}`)
    .digest('hex')
    .slice(0, 24);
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
    if (req.recordFixture === false) return res;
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
    if (req.recordFixture === false) {
      throw new ProviderError(req.provider, 'no_fixture', 'Private request has no replay fixture');
    }
    let url = providerUrl(req.url, req);
    for (let hop = 0; ; hop++) {
      req.signal?.throwIfAborted();
      const file = join(this.dir, req.provider, `${fixtureKey({ ...req, url: url.href })}.json`);
      if (!existsSync(file))
        throw new ProviderError(req.provider, 'no_fixture', `No recorded response for ${redactUrl(url.href)}`);
      const fx = JSON.parse(readFileSync(file, 'utf8')) as Fixture;
      const body = Buffer.from(fx.bodyBase64, 'base64');
      if (body.length > req.maxBytes)
        throw new ProviderError(req.provider, 'too_large', `Response exceeded ${req.maxBytes} bytes`);
      if (fx.status >= 300 && fx.status < 400 && fx.headers.location && !req.noFollow) {
        url = providerRedirect(req, url, fx.headers.location, hop);
        continue;
      }
      return { status: fx.status, headers: fx.headers, body, finalUrl: url.href };
    }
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
    case 'live':
      return new LiveHttp();
    default:
      throw new Error('ARGUS_HTTP_MODE must be live, replay, record, or cache');
  }
}
