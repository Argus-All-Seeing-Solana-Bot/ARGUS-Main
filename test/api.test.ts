import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApi } from '../server/src/server.ts';
import { FakeHttp, testDeps, A, gate } from './helpers.ts';

const http = new FakeHttp();
http.mint(A.mint1);
const deps = testDeps(http);
const server = createApi(deps);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  deps.store.close();
});

const lookup = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/lookup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('web pages cannot call the API; the extension can', async () => {
  assert.equal(
    (await lookup({ post: { postId: '1', text: A.mint1 } }, { origin: 'https://evil.example' })).status,
    403,
  );
  assert.equal(
    (await lookup({ post: { postId: '1' } }, { origin: 'chrome-extension://not-an-extension' })).status,
    403,
  );
  const ok = await lookup({ post: { postId: '1', text: A.mint1 } }, { origin: extensionOrigin });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), extensionOrigin);
  assert.equal(((await ok.json()) as { candidates: { mint: string }[] }).candidates[0]!.mint, A.mint1);
});

function rawStatus(path: string, method: string, headers: Record<string, string>, chunks: string[] = []) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method, headers },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('the local listener enforces Host, request targets, and browser preflight rules', async () => {
  assert.throws(() => createApi({ ...deps, cfg: { ...deps.cfg, host: '0.0.0.0' } }), /ARGUS_HOST must be/);
  assert.equal(await rawStatus('/v1/health', 'GET', { host: 'example.test' }), 403);
  assert.equal(await rawStatus('http://127.0.0.1/v1/health', 'GET', {}), 400);
  for (const mode of ['navigate', 'no-cors']) {
    assert.equal(await rawStatus(`/v1/holders?mint=${A.mint1}`, 'GET', { 'sec-fetch-mode': mode }), 403);
  }
  const preflight = await fetch(`${base}/v1/lookup`, {
    method: 'OPTIONS',
    headers: { origin: extensionOrigin, 'access-control-request-method': 'POST' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), extensionOrigin);
  assert.equal(preflight.headers.get('vary'), 'Origin');
  const withoutOrigin = await fetch(`${base}/v1/lookup`, { method: 'OPTIONS' });
  assert.equal(withoutOrigin.headers.get('access-control-allow-origin'), null);
});

test('malformed and oversized requests are rejected', async () => {
  assert.equal((await lookup('not json')).status, 400);
  assert.equal((await lookup({ post: { postId: 'abc' } })).status, 400);
  assert.equal((await lookup({ post: { postId: '1', quoted: { postId: '../status' } } })).status, 400);
  assert.equal((await lookup({ post: { postId: '1', text: 'x'.repeat(20_000) } })).status, 400);
  assert.equal((await lookup({ post: { postId: '1' } }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal(
    (await lookup({ post: { postId: '1' } }, { 'content-type': 'application/json; charset=utf-8' })).status,
    200,
  );
  const huge = await lookup({ post: { postId: '1', text: 'x', pad: 'y'.repeat(300_000) } });
  assert.equal(huge.status, 413);
  const streamed = await rawStatus('/v1/lookup', 'POST', { 'content-type': 'application/json' }, [
    'a'.repeat(150_000),
    'b'.repeat(150_000),
  ]);
  assert.equal(streamed, 413);
});

test('inline routes accept bounded Solana inputs only from the API’s permitted origins', async () => {
  function inline(path: 'tokens' | 'history', body: unknown, origin = extensionOrigin) {
    return fetch(`${base}/v1/inline/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    });
  }

  assert.equal((await inline('tokens', { addresses: [A.mint1] }, 'https://x.com')).status, 403);
  assert.equal((await inline('tokens', { addresses: ['not-a-mint'] })).status, 400);
  assert.equal((await inline('tokens', { addresses: Array(7).fill(A.mint1) })).status, 400);
  assert.equal((await inline('history', { mint: A.mint1, postedAt: 1700000000 })).status, 400);
  assert.equal((await inline('history', { mint: A.mint1, postedAt: Date.now() + 120_000 })).status, 400);
  const previews = await inline('tokens', { addresses: [A.mint1, A.mint1] });
  assert.equal(previews.status, 200);
  assert.deepEqual(
    ((await previews.json()) as { mint: string }[]).map(({ mint }) => mint),
    [A.mint1],
  );
  const history = await inline('history', { mint: A.mint1, postedAt: Date.now() - 300_000 });
  assert.equal(history.status, 200);
  assert.deepEqual(await history.json(), { points: [], baselineAt: null, sincePostPct: null });
});

test('inline previews accept bounded references and use token activity routes', async () => {
  assert.equal((await fetch(`${base}/v1/investigate?handle=argus`)).status, 404);
  assert.equal((await fetch(`${base}/v1/investigate/replay`, { method: 'POST' })).status, 404);

  const request = (payload: unknown, origin = extensionOrigin) =>
    fetch(`${base}/v1/inline/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(payload),
    });
  const reference = { address: A.mint1, role: 'either', canonical: true };
  const payload = { references: [reference], cashtags: ['WIF'], post: null };
  assert.equal((await request(payload, 'https://x.com')).status, 403);
  assert.equal((await request({ ...payload, references: Array(7).fill(reference) })).status, 400);
  const response = await request(payload);
  assert.equal(response.status, 200);
  const preview = await response.json();
  assert.equal(preview.status, 'matched');
  assert.equal(preview.match, 'contract');
  assert.equal(preview.tokens[0].mint, A.mint1);
  assert.equal((await fetch(`${base}/v1/holders?mint=invalid`)).status, 400);
  const holders = await fetch(`${base}/v1/holders?mint=${A.mint1}`);
  assert.equal(holders.status, 200);
  assert.equal((await holders.json()).status, 'unavailable');
});

test('profile token and history routes accept only validated X handles and Solana references', async () => {
  const profile = (payload: unknown, origin = extensionOrigin) =>
    fetch(`${base}/v1/profile/tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(payload),
    });
  const reference = { address: A.mint1, role: 'either', canonical: true };
  const payload = { handle: 'Argus_profile', references: [reference] };
  assert.equal((await profile(payload, 'https://x.com')).status, 403);
  assert.equal((await profile({ ...payload, handle: 'alice/status/1' })).status, 400);
  assert.equal((await profile({ ...payload, references: Array(7).fill(reference) })).status, 400);
  const result = await profile(payload);
  assert.equal(result.status, 200);
  const { status, tokens } = await result.json();
  assert.equal(status, 'matched');
  assert.equal(tokens[0].mint, A.mint1);
  assert.equal(tokens[0].source, 'bio');

  const history = (mint: string, origin = extensionOrigin) =>
    fetch(`${base}/v1/profile/history?mint=${mint}`, { headers: { origin } });
  assert.equal((await history(A.mint1, 'https://x.com')).status, 403);
  assert.equal((await history('invalid')).status, 400);
  const chart = await history(A.mint1);
  assert.equal(chart.status, 200);
  assert.deepEqual(await chart.json(), { points: [] });
});

test(
  'busy requests are rejected and cancelling a lookup leaves identical work running',
  { timeout: 5_000 },
  async (t) => {
    const provider = new FakeHttp();
    provider.mint(A.mint1);
    const deps = testDeps(provider, { mobulaApiKey: 'test-mobula-key', apiMaxActiveRequests: 2 });
    const api = createApi(deps);
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    const started = [gate(), gate()];
    const release = gate();
    t.after(() => {
      release.resolve();
      api.close();
      deps.store.close();
    });
    let calls = 0;
    provider.extra = async (req) => {
      started[calls++]?.resolve();
      await release.promise;
      req.signal?.throwIfAborted();
      return {
        status: 200,
        headers: {},
        finalUrl: req.url,
        body: Buffer.from(JSON.stringify({ data: { address: A.mint1, chainId: 'solana:solana', marketCapUSD: 1999 } })),
      };
    };
    const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1/lookup`;
    const request = (signal?: AbortSignal) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ post: { postId: '1', text: A.mint1 } }),
        signal,
      });
    const stop = new AbortController();
    const first = assert.rejects(request(stop.signal), { name: 'AbortError' });
    await started[0]!.promise;
    const second = request();
    await started[1]!.promise;
    const rejected = await request();
    assert.equal(rejected.status, 503);
    assert.equal(rejected.headers.get('retry-after'), '1');
    assert.equal((await fetch(new URL('/v1/health', url))).status, 200);
    stop.abort();
    release.resolve();
    await first;
    const result = (await (await second).json()) as { candidates: { metrics: { marketCapUsd: { value: number } } }[] };
    assert.equal(result.candidates[0]?.metrics.marketCapUsd.value, 1999);
    assert.equal((await request()).status, 200);
  },
);

test('a completed lookup cache follows changes to indexed post links', async () => {
  const body = { post: { postId: '54321' } };
  const read = async () => {
    const response = await lookup(body);
    assert.equal(response.status, 200);
    return (await response.json()) as { candidates: { mint: string }[] };
  };
  assert.deepEqual((await read()).candidates, []);

  http.mint(A.mint2);
  deps.store.noteLinkedToken(A.mint2, { name: null, symbol: null, description: null, via: 'launch-watcher' }, [
    'https://x.com/argus/status/54321',
  ]);
  assert.equal((await read()).candidates[0]?.mint, A.mint2);
});

test('health and coverage endpoints', async () => {
  const h = (await (await fetch(`${base}/v1/health`)).json()) as { ok: boolean };
  assert.equal(h.ok, true);
  const c = (await (await fetch(`${base}/v1/coverage`)).json()) as { tokens: number };
  assert.equal(typeof c.tokens, 'number');
});
