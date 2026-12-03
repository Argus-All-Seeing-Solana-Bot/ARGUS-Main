import { API_MAX_BODY_BYTES, CHROME_EXTENSION_ORIGIN } from '../../../server/src/api-policy.ts';
import { API_WORK_TIMEOUT_MS, createApiRoutes } from '../../../server/src/api-routes.ts';
import type { Deps } from '../../../server/src/lookup.ts';
import { BadRequest } from '../../../server/src/validate.ts';

const EXPENSIVE_ROUTES = new Set(['POST /v1/lookup', 'POST /v1/profile/tokens', 'GET /v1/kols']);

interface RateLimitBinding {
  limit(input: { key: string; delta?: number }): Promise<{ success: boolean }>;
}

export interface ApiBindings {
  ARGUS_ALLOWED_ORIGINS?: string;
  API_RATE_LIMIT: RateLimitBinding;
  SCAN_RATE_LIMIT: RateLimitBinding;
}

class RequestFault extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function boundedJson(request: Request, signal: AbortSignal): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestFault(415, 'Content-Type must be application/json');
  }
  if (Number(request.headers.get('content-length')) > API_MAX_BODY_BYTES) {
    throw new RequestFault(413, 'Request body too large');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new RequestFault(400, 'Body must be JSON');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const stop = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const read = await reader.read();
      signal.throwIfAborted();
      if (read.done) break;
      bytes += read.value.byteLength;
      if (bytes > API_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new RequestFault(413, 'Request body too large');
      }
      chunks.push(read.value);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw new RequestFault(400, 'Body must be JSON');
  }
}

function originAllowed(origin: string, setting?: string) {
  if (!CHROME_EXTENSION_ORIGIN.test(origin)) return false;
  const allowed = setting
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return !allowed?.length || allowed.includes(origin);
}

export function createWorkerApi<Env extends ApiBindings>(dependencies: (env: Env) => Deps) {
  return async function api(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('origin');
    const headers = new Headers({ 'cache-control': 'no-store', vary: 'Origin' });
    const json = (data: unknown, status: number) => Response.json(data, { headers, status });
    if (origin && !originAllowed(origin, env.ARGUS_ALLOWED_ORIGINS)) {
      return json({ error: 'Origin not allowed' }, 403);
    }
    if (origin) headers.set('access-control-allow-origin', origin);
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/v1/')) return json({ error: 'not found' }, 404);
    if (request.method === 'OPTIONS') {
      headers.set('access-control-allow-methods', 'GET, POST');
      headers.set('access-control-allow-headers', 'content-type');
      headers.set('access-control-max-age', '600');
      return new Response(null, { headers, status: 204 });
    }

    const route = `${request.method} ${url.pathname}`;
    if (route === 'GET /v1/health') return json({ ok: true, mode: 'live' }, 200);
    const mode = request.headers.get('sec-fetch-mode');
    if (mode === 'navigate' || mode === 'no-cors') return json({ error: 'Use an extension API request' }, 403);
    const budget = AbortSignal.timeout(API_WORK_TIMEOUT_MS);
    const signal = AbortSignal.any([request.signal, budget]);
    try {
      const key = request.headers.get('cf-connecting-ip') || 'unknown';
      const limiter = EXPENSIVE_ROUTES.has(route) ? env.SCAN_RATE_LIMIT : env.API_RATE_LIMIT;
      const weight = route === 'POST /v1/inline/preview' ? { delta: 3 } : {};
      if (!(await limiter.limit({ key, ...weight })).success) {
        headers.set('retry-after', '60');
        return json({ error: 'Too many requests. Try again shortly.' }, 429);
      }
      const handler = createApiRoutes(dependencies(env)).get(route);
      if (!handler) return json({ error: 'not found' }, 404);
      signal.throwIfAborted();
      const value = await handler(() => boundedJson(request, signal), url, signal);
      signal.throwIfAborted();
      return json(value, 200);
    } catch (error) {
      if (error instanceof RequestFault) return json({ error: error.message }, error.status);
      if (error instanceof BadRequest) return json({ error: error.message }, 400);
      if (budget.aborted) return json({ error: 'Argus lookup timed out' }, 504);
      if (request.signal.aborted) return json({ error: 'Request cancelled' }, 499);
      console.error('Argus request failed', error instanceof Error ? error.name : 'Unknown error');
      return json({ error: 'internal error' }, 500);
    }
  };
}
