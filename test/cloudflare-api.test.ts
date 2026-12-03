import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkerApi, type ApiBindings } from '../workers/argus-api/src/api.ts';
import { A, FakeHttp, testDeps } from './helpers.ts';

const origin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const otherOrigin = 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const endpoint = 'https://argus-api.example.test';
const ok = {
  async limit() {
    return { success: true };
  },
};

test('Worker route responses preserve the local API contract and reject disallowed browser origins', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  const api = createWorkerApi(() => deps);
  const env = { ARGUS_ALLOWED_ORIGINS: origin, API_RATE_LIMIT: ok, SCAN_RATE_LIMIT: ok };
  const send = (path: string, method: string, body?: unknown, requestOrigin = origin) =>
    api(
      new Request(endpoint + path, {
        method,
        headers: { origin: requestOrigin, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
    );

  assert.equal((await send('/v1/health', 'GET', undefined, 'https://x.com')).status, 403);
  assert.equal((await send('/v1/health', 'GET', undefined, otherOrigin)).status, 403);
  const options = await send('/v1/profile/tokens', 'OPTIONS');
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('access-control-allow-origin'), origin);
  assert.equal(options.headers.get('cache-control'), 'no-store');
  assert.equal((await send('/v1/inline/history', 'POST', { mint: 'bad' })).status, 400);
  const profile = await send('/v1/profile/tokens', 'POST', {
    handle: 'argus',
    references: [{ address: A.mint1, role: 'either', canonical: true }],
  });
  assert.equal(profile.status, 200);
  const result = await profile.json();
  assert.equal(result.status, 'matched');
  assert.equal(result.tokens[0].mint, A.mint1);
  assert.equal(result.tokens[0].source, 'bio');
  assert.equal((await send('/v1/profile/history?mint=' + A.mint1, 'GET')).status, 200);
  assert.equal((await send('/v1/kols?mint=' + A.mint1, 'GET')).status, 200);
});

test('Worker applies per-client throttles before lookup and refuses oversized streamed input', async (t) => {
  const deps = testDeps(new FakeHttp());
  t.after(() => deps.store.close());
  let instantiated = 0;
  const api = createWorkerApi(() => {
    instantiated++;
    return deps;
  });
  const env: ApiBindings = {
    API_RATE_LIMIT: ok,
    SCAN_RATE_LIMIT: {
      async limit({ key }) {
        assert.equal(key, '192.0.2.1');
        return { success: false };
      },
    },
  };
  const limited = await api(
    new Request(endpoint + '/v1/kols?mint=' + A.mint1, { headers: { 'cf-connecting-ip': '192.0.2.1' } }),
    env,
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal(instantiated, 0);

  const body = new ReadableStream<Uint8Array>({
    start(writer) {
      writer.enqueue(new Uint8Array(129_000));
      writer.enqueue(new Uint8Array(129_000));
      writer.close();
    },
  });
  const request = new Request(endpoint + '/v1/inline/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    duplex: 'half',
  } as RequestInit);
  assert.equal((await api(request, env)).status, 413);
  assert.equal(
    (await api(new Request(endpoint + '/v1/inline/tokens', { method: 'POST', body: 'wrong media type' }), env)).status,
    415,
  );
});
