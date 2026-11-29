// Argus API. Listens on loopback only; the extension is its only intended client.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { createDeps } from './app.ts';
import { lookup, type Deps } from './lookup.ts';
import { BadRequest, parseLookupRequest } from './validate.ts';
import { redactUrl } from './http.ts';
import type { LookupResult } from '../../shared/types.ts';

const MAX_BODY = 256_000;

export function createApi(deps: Deps) {
  const recent = new Map<string, { at: number; result: Promise<LookupResult> }>();

  const originOk = (origin: string | undefined) => {
    if (!origin) return true; // non-browser clients (CLI, tests)
    if (deps.cfg.allowedOrigins.length) return deps.cfg.allowedOrigins.includes(origin);
    return origin.startsWith('chrome-extension://');
  };

  async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > MAX_BODY) throw new BadRequest('Request body too large');
      chunks.push(c as Buffer);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new BadRequest('Body must be JSON');
    }
  }

  function send(res: ServerResponse, status: number, body: unknown, origin?: string) {
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
    if (origin && originOk(origin)) headers['access-control-allow-origin'] = origin;
    res.writeHead(status, headers).end(JSON.stringify(body));
  }

  return createServer(async (req, res) => {
    const origin = req.headers.origin;
    const url = new URL(req.url ?? '/', 'http://local');
    if (!originOk(origin)) return send(res, 403, { error: 'origin not allowed' });
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': origin ?? '*',
        'access-control-allow-methods': 'GET, POST',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '600',
      }).end();
      return;
    }
    try {
      if (req.method === 'GET' && url.pathname === '/v1/health')
        return send(res, 200, { ok: true, rpc: redactUrl(deps.cfg.rpcUrl).replace(/\/\/[^/]*@/, '//'), mode: deps.cfg.httpMode }, origin);
      if (req.method === 'GET' && url.pathname === '/v1/coverage') return send(res, 200, deps.store.coverage(), origin);
      if (req.method === 'POST' && url.pathname === '/v1/lookup') {
        const body = parseLookupRequest(await readBody(req));
        const key = createHash('sha256').update(JSON.stringify(body)).digest('hex');
        const now = Date.now();
        for (const [k, v] of recent) if (now - v.at > 60_000) recent.delete(k);
        let entry = recent.get(key);
        if (!entry) {
          const ac = new AbortController();
          res.on('close', () => !res.writableEnded && ac.abort(new Error('client went away')));
          entry = { at: now, result: lookup(body, deps, ac.signal) };
          recent.set(key, entry);
          entry.result.catch(() => recent.delete(key));
        }
        const delay = Number(process.env.ARGUS_TEST_DELAY_MS ?? 0); // tests only: widen the navigation race
        if (delay) await new Promise((r) => setTimeout(r, delay));
        const result = await entry.result;
        if (!res.writableEnded && !res.destroyed) send(res, 200, result, origin);
        return;
      }
      send(res, 404, { error: 'not found' }, origin);
    } catch (e) {
      if (e instanceof BadRequest) return send(res, 400, { error: e.message }, origin);
      if (res.destroyed) return;
      console.error('lookup failed:', (e as Error).message);
      send(res, 500, { error: 'internal error' }, origin);
    }
  });
}

if (import.meta.main) {
  const deps = createDeps();
  const server = createApi(deps);
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`\nPort ${deps.cfg.port} is already in use: an Argus API is probably already running in another terminal.`);
      console.error('Stop that one with Ctrl+C in its terminal (or run: kill $(lsof -ti tcp:' + deps.cfg.port + ')), then start this again.');
      console.error(`To run a second copy instead, set another port: ARGUS_PORT=8788 npm run api\n`);
      process.exit(1);
    }
    throw e;
  });
  server.listen(deps.cfg.port, deps.cfg.host, () => {
    const c = deps.store.coverage();
    console.log(`Argus API on http://${deps.cfg.host}:${deps.cfg.port} (http mode: ${deps.cfg.httpMode})`);
    console.log(`Index: ${c.tokens} tokens, ${c.artworks} artworks. DB: ${deps.cfg.dbPath}`);
  });
  const stop = () => server.close(() => (deps.store.close(), process.exit(0)));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
