import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApi } from '../server/src/server.ts';
import { FakeHttp, testDeps, A } from './helpers.ts';

const http = new FakeHttp();
http.mint(A.mint1);
const server = createApi(testDeps(http));
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const lookup = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/lookup`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('web pages cannot call the API; the extension can', async () => {
  assert.equal((await lookup({ post: { postId: '1', text: A.mint1 } }, { origin: 'https://evil.example' })).status, 403);
  const ok = await lookup({ post: { postId: '1', text: A.mint1 } }, { origin: 'chrome-extension://abcdefghijklmnop' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'chrome-extension://abcdefghijklmnop');
  assert.equal(((await ok.json()) as { candidates: { mint: string }[] }).candidates[0]!.mint, A.mint1);
});

test('malformed and oversized requests are rejected', async () => {
  assert.equal((await lookup('not json')).status, 400);
  assert.equal((await lookup({ post: { postId: 'abc' } })).status, 400);
  assert.equal((await lookup({ post: { postId: '1', text: 'x'.repeat(20_000) } })).status, 400);
  const huge = await lookup({ post: { postId: '1', text: 'x', pad: 'y'.repeat(300_000) } }).catch(() => null);
  assert.ok(!huge || huge.status === 400);
});

test('health and coverage endpoints', async () => {
  const h = (await (await fetch(`${base}/v1/health`)).json()) as { ok: boolean };
  assert.equal(h.ok, true);
  const c = (await (await fetch(`${base}/v1/coverage`)).json()) as { tokens: number };
  assert.equal(typeof c.tokens, 'number');
});
