import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { API_WORK_TIMEOUT_MS, createApiRoutes } from './api-routes.ts';
import {
  allowedOrigin,
  checkLocalRequest,
  clientSignal,
  readJsonBody,
  RequestError,
  requestUrl,
  sendJson,
  sendPreflight,
} from './api-request.ts';
import { createDeps } from './app.ts';
import { rpcHost } from './config.ts';
import type { Deps } from './lookup.ts';
import { BadRequest } from './validate.ts';

export function createApi(deps: Deps) {
  const { cfg } = deps;
  if (!['127.0.0.1', 'localhost', '::1'].includes(cfg.host)) {
    throw new Error('ARGUS_HOST must be 127.0.0.1, localhost, or ::1');
  }
  let activeRequests = 0;
  const handlers = createApiRoutes(deps, {
    cacheLookups: true,
    delayLookup(signal) {
      const testDelay = Number(process.env.ARGUS_TEST_DELAY_MS ?? 0);
      return testDelay > 0 ? delay(testDelay, undefined, { signal }) : undefined;
    },
  });

  return createServer(
    { headersTimeout: 10_000, requestTimeout: 15_000, connectionsCheckingInterval: 1000 },
    async (req, res) => {
      let origin: string | undefined;
      let budget: AbortSignal | undefined;
      try {
        checkLocalRequest(req);
        const from = req.headers.origin;
        if (from !== undefined && !allowedOrigin(from, cfg.allowedOrigins)) {
          throw new RequestError(403, 'Origin not allowed', true);
        }
        origin = from;
        const url = requestUrl(req.url);
        if (req.method === 'OPTIONS') return sendPreflight(res, origin);

        const route = `${req.method} ${url.pathname}`;
        if (route === 'GET /v1/health') {
          return sendJson(res, 200, { ok: true, rpc: rpcHost(cfg), mode: cfg.httpMode }, origin);
        }
        const handler = handlers.get(route);
        if (!handler) return sendJson(res, 404, { error: 'not found' }, origin);
        const fetchMode = req.headers['sec-fetch-mode'];
        if (fetchMode === 'navigate' || fetchMode === 'no-cors') {
          throw new RequestError(403, 'Use an extension API request', true);
        }
        if (activeRequests >= cfg.apiMaxActiveRequests) {
          res.shouldKeepAlive = false;
          res.setHeader('retry-after', '1');
          return sendJson(res, 503, { error: 'Argus is busy. Try again shortly.' }, origin);
        }

        budget = AbortSignal.timeout(API_WORK_TIMEOUT_MS);
        const signal = AbortSignal.any([clientSignal(res), budget]);
        activeRequests++;
        try {
          const result = await handler(() => readJsonBody(req), url, signal);
          signal.throwIfAborted();
          sendJson(res, 200, result, origin);
        } finally {
          activeRequests--;
        }
      } catch (error) {
        if (res.destroyed || res.writableEnded) return;
        if (error instanceof RequestError) {
          if (error.closeConnection) res.shouldKeepAlive = false;
          sendJson(res, error.status, { error: error.message }, origin);
        } else if (error instanceof BadRequest) {
          sendJson(res, 400, { error: error.message }, origin);
        } else if (budget?.aborted) {
          sendJson(res, 504, { error: 'Argus lookup timed out' }, origin);
        } else {
          console.error('Argus request failed:', error instanceof Error ? error.message : 'Unknown error');
          sendJson(res, 500, { error: 'internal error' }, origin);
        }
      }
    },
  );
}

if (import.meta.main) {
  const deps = createDeps();
  const server = createApi(deps);
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`Port ${deps.cfg.port} is already in use. Stop that process or run ARGUS_PORT=8788 npm run api.`);
      process.exit(1);
    }
    throw e;
  });
  server.listen(deps.cfg.port, deps.cfg.host, () => {
    const c = deps.store.coverage();
    const host = deps.cfg.host === '::1' ? '[::1]' : deps.cfg.host;
    console.log(`Argus API on http://${host}:${deps.cfg.port} (http mode: ${deps.cfg.httpMode})`);
    console.log(`Index: ${c.tokens} tokens, ${c.artworks} artworks. DB: ${deps.cfg.dbPath}`);
  });
  const stop = () => server.close(() => (deps.store.close(), process.exit(0)));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
