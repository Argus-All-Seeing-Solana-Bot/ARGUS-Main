import { Buffer } from 'node:buffer';
import { hostAllowed } from '../../shared/hosts.ts';

export { hostAllowed } from '../../shared/hosts.ts';

export type ErrorKind =
  'timeout' | 'network' | 'http' | 'rate_limited' | 'too_large' | 'blocked_host' | 'bad_content' | 'no_fixture';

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
  recordFixture?: false;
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

export function providerUrl(value: string, req: HttpRequest, base?: URL, allowLoopback = true): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new ProviderError(req.provider, 'blocked_host', 'Malformed URL');
  }
  if (url.username || url.password)
    throw new ProviderError(req.provider, 'blocked_host', 'Credentials are not allowed in provider URLs');
  if (!allowLoopback && isLoopback(url.hostname))
    throw new ProviderError(req.provider, 'blocked_host', 'Loopback provider URLs are not permitted');
  if (url.protocol !== 'https:' && !(allowLoopback && url.protocol === 'http:' && isLoopback(url.hostname)))
    throw new ProviderError(req.provider, 'blocked_host', `Only https is allowed (${url.hostname})`);
  if (!hostAllowed(url.hostname, req.allowHosts))
    throw new ProviderError(req.provider, 'blocked_host', `Host ${url.hostname} is not on the allowlist`);
  return url;
}

export function providerRedirect(
  req: HttpRequest,
  from: URL,
  location: string,
  hop: number,
  allowLoopback = true,
): URL {
  if (hop >= (req.maxRedirects ?? 3)) throw new ProviderError(req.provider, 'http', 'Too many redirects');
  const to = providerUrl(location, req, from, allowLoopback);
  const privateHeaders = Object.keys(req.headers ?? {}).some((key) =>
    /^(?:authorization|proxy-authorization|cookie)$/i.test(key),
  );
  if (to.origin !== from.origin && (req.body !== undefined || privateHeaders)) {
    throw new ProviderError(
      req.provider,
      'blocked_host',
      'Provider credentials and bodies cannot redirect to a different origin',
    );
  }
  return to;
}

export class LiveHttp implements Http {
  private readonly allowLoopback: boolean;

  constructor({ allowLoopback = true }: { allowLoopback?: boolean } = {}) {
    this.allowLoopback = allowLoopback;
  }

  async request(req: HttpRequest): Promise<HttpResponse> {
    const timeout = AbortSignal.timeout(req.timeoutMs);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    try {
      let url = providerUrl(req.url, req, undefined, this.allowLoopback);
      for (let hop = 0; ; hop++) {
        signal.throwIfAborted();
        const res = await fetch(url, {
          method: req.method ?? 'GET',
          headers: { 'user-agent': UA, ...req.headers },
          body: req.body,
          redirect: 'manual',
          signal,
        });
        const headers = Object.fromEntries(res.headers);
        if (res.status >= 300 && res.status < 400 && headers.location) {
          await res.body?.cancel();
          if (req.noFollow) return { status: res.status, headers, body: Buffer.alloc(0), finalUrl: url.href };
          url = providerRedirect(req, url, headers.location, hop, this.allowLoopback);
          continue;
        }
        const declared = Number(headers['content-length'] ?? '0');
        if (declared > req.maxBytes) {
          await res.body?.cancel();
          throw new ProviderError(req.provider, 'too_large', `Response is ${declared} bytes; limit is ${req.maxBytes}`);
        }
        const body = await readCapped(res, req);
        signal.throwIfAborted();
        return { status: res.status, headers, body, finalUrl: url.href };
      }
    } catch (error) {
      req.signal?.throwIfAborted();
      if (timeout.aborted) throw new ProviderError(req.provider, 'timeout', `Timed out after ${req.timeoutMs} ms`);
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(req.provider, 'network', 'Provider connection or response stream failed');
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
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
}
