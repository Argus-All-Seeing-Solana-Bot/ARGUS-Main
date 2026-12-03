import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveHttp, ProviderError, type Http, type HttpRequest } from '../server/src/live-http.ts';
import { Mobula } from '../server/src/mobula.ts';
import type { ProviderCache } from '../server/src/provider-cache.ts';
import { SolanaRpc } from '../server/src/providers.ts';

const MINT_A = 'So11111111111111111111111111111111111111112';
const MINT_B = 'Es9vMFrzaCER1oUnqSxW6nnvA8TMXaaXJ1dcJ3XPymR';

function response(req: HttpRequest, value: unknown, status = 200) {
  return { status, headers: {}, body: Buffer.from(JSON.stringify(value)), finalUrl: req.url };
}

function asyncCache() {
  const rows = new Map<string, unknown>();
  const reads: string[][] = [];
  const writes: string[][] = [];
  const cache: ProviderCache = {
    async cacheGet<T>(key: string) {
      reads.push([key]);
      return rows.get(key) as T | undefined;
    },
    async cacheSet(key, value) {
      writes.push([key]);
      rows.set(key, value);
    },
    async cacheGetMany<T>(keys: readonly string[]) {
      reads.push([...keys]);
      return new Map(keys.filter((key) => rows.has(key)).map((key) => [key, rows.get(key) as T]));
    },
    async cacheSetMany(entries) {
      writes.push(entries.map(({ key }) => key));
      for (const { key, value } of entries) rows.set(key, value);
    },
  };
  return { cache, reads, writes };
}

test('Solana RPC awaits batched cache operations and preserves negatively cached DAS entries', async () => {
  const { cache, reads, writes } = asyncCache();
  const calls: string[] = [];
  const http: Http = {
    async request(req) {
      const { method } = JSON.parse(req.body ?? '{}') as { method: string };
      calls.push(method);
      if (method === 'getMultipleAccounts') return response(req, { result: { value: [null, null] } });
      return response(req, { result: [{ id: MINT_A, content: { metadata: { name: 'Wrapped SOL' } } }] });
    },
  };
  const rpc = new SolanaRpc(http, 'https://rpc.example.test/', 10, cache);
  for (let i = 0; i < 2; i++) {
    const accounts = await rpc.classify([MINT_A, MINT_B, MINT_A]);
    assert.equal(accounts.size, 2);
    assert.equal(accounts.get(MINT_B)?.classification, 'not_found');
    const assets = await rpc.getAssets([MINT_A, MINT_B, MINT_B]);
    assert.equal(assets.get(MINT_A)?.name, 'Wrapped SOL');
    assert.equal(assets.has(MINT_B), false);
  }
  assert.deepEqual(calls, ['getMultipleAccounts', 'getAssetBatch']);
  assert.deepEqual(
    reads.map((keys) => keys.length),
    [2, 2, 2, 2],
  );
  assert.deepEqual(
    writes.map((keys) => keys.length),
    [2, 2],
  );
});

test('Mobula batches metrics reads and keeps a cached missing token from calling the provider again', async () => {
  const { cache, reads } = asyncCache();
  const calls: string[] = [];
  const http: Http = {
    async request(req) {
      const mint = new URL(req.url).searchParams.get('address');
      calls.push(mint ?? 'unknown');
      return mint === MINT_A
        ? response(req, {
            data: {
              address: MINT_A,
              chainId: 'solana:solana',
              marketCapUSD: 100,
              security: { noMintAuthority: false },
            },
          })
        : response(req, null, 404);
    },
  };
  const mobula = new Mobula(http, cache, 'secret', 10);
  for (let i = 0; i < 2; i++) {
    const metrics = await mobula.loadMetrics([MINT_A, MINT_B, MINT_B], undefined, true);
    assert.equal(metrics.byMint.get(MINT_A)?.marketCapUsd?.value, 100);
    assert.equal(metrics.byMint.has(MINT_B), false);
    assert.equal(metrics.riskMints.has(MINT_A), true);
    assert.equal(metrics.failed, 0);
  }
  assert.deepEqual(calls.sort(), [MINT_A, MINT_B].sort());
  assert.deepEqual(
    reads.map((keys) => keys.length),
    [2, 2],
  );
});

test('the hosted HTTP transport rejects loopback even if the provider allowlist contains it', async () => {
  const http = new LiveHttp({ allowLoopback: false });
  for (const url of ['http://127.0.0.1:8787/', 'https://localhost/']) {
    await assert.rejects(
      http.request({ url, provider: 'test', allowHosts: [new URL(url).hostname], timeoutMs: 200, maxBytes: 16 }),
      (error: unknown) => error instanceof ProviderError && error.kind === 'blocked_host',
    );
  }
});
