import assert from 'node:assert/strict';
import test from 'node:test';
import { lookup } from '../server/src/lookup.ts';
import { fallbackMetrics, mergeMetrics, mobulaMetrics } from '../server/src/metrics.ts';
import { A, FakeHttp, post, testDeps } from './helpers.ts';

function response(url: string, body: unknown, status = 200) {
  return { finalUrl: url, status, headers: {}, body: Buffer.from(JSON.stringify(body)) };
}

test('lookup uses mint-level Mobula metrics, preserves zero values, and caches by mint', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pair(A.pool, A.mint1, 'WIF');
  Object.assign(http.pairs[0]!, { marketCap: 12, volume: { h24: 99 } });
  let calls = 0;
  const createdAt = '2023-11-20T19:54:30.000Z';
  http.extra = (req) => {
    calls++;
    const url = new URL(req.url);
    assert.equal(url.pathname, '/api/2/token/details');
    assert.equal(url.searchParams.get('address'), A.mint1);
    assert.equal(url.searchParams.get('chainId'), 'solana:solana');
    assert.equal(req.headers?.authorization, 'test-mobula-key');
    assert.equal(req.noFollow, true);
    return response(req.url, {
      data: {
        address: A.mint1,
        chainId: 'solana:solana',
        marketCapUSD: 1023.45,
        holdersCount: 0,
        volume24hUSD: 0,
        createdAt,
      },
    });
  };
  const deps = testDeps(http, { mobulaApiKey: 'test-mobula-key' });
  t.after(() => deps.store.close());
  const request = { post: post({ text: A.mint1 }) };
  const first = await lookup(request, deps, undefined, { liveDiscovery: false });
  const m = first.candidates[0]!.metrics;
  assert.equal(m.marketCapUsd?.value, 1023.45);
  assert.equal(m.holders?.value, 0);
  assert.equal(m.volume24hUsd?.value, 0);
  assert.equal(m.volume24hUsd?.source, 'mobula');
  assert.equal(m.createdAt?.value, createdAt);
  assert.ok(m.createdAt?.fetchedAt);
  const next = await lookup(request, deps, undefined, { liveDiscovery: false });
  assert.deepEqual(next.candidates[0]!.metrics, m);
  assert.equal(calls, 1);
});

test('wrong mint or failed metrics keep the match and return only correctly scoped fallbacks', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pair(A.pool, A.mint1, 'WIF');
  Object.assign(http.pairs[0]!, { volume: { h24: 15 } });
  const deps = testDeps(http, { mobulaApiKey: 'test-mobula-key' });
  t.after(() => deps.store.close());
  const launchMillis = Date.parse('2023-11-20T19:54:30.000Z');
  deps.store.noteLinkedToken(
    A.mint1,
    { name: null, symbol: null, description: null, via: 'launch-watcher', createdAt: launchMillis },
    [],
  );
  http.extra = (req) =>
    response(req.url, { data: { address: A.mint2, chainId: 'solana:solana', marketCapUSD: 20, holdersCount: 10 } });
  const result = await lookup({ post: post({ text: A.mint1 }) }, deps, undefined, { liveDiscovery: false });
  assert.equal(result.verdict, 'match');
  assert.equal(result.status, 'complete');
  assert.equal(result.providers.find((p) => p.provider === 'token_metrics')?.state, 'degraded');
  const c = result.candidates[0]!;
  assert.equal(c.market?.fdv, 1_000_000);
  assert.deepEqual(c.metrics, {
    marketCapUsd: null,
    holders: null,
    volume24hUsd: { value: 15, source: 'dexscreener' },
    createdAt: { value: new Date(launchMillis).toISOString(), source: 'launch_watcher' },
  });
});

test('market cap, holders and token age stay unknown when providers only have invalid values or pair dates', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pair(A.pool, A.mint1, 'WIF');
  http.extra = (req) =>
    response(req.url, {
      data: {
        address: A.mint1,
        chainId: 'solana:solana',
        marketCapUSD: -10,
        holdersCount: 1.5,
        volume24hUSD: '',
        createdAt: 'invalid',
      },
    });
  const deps = testDeps(http, { mobulaApiKey: 'test-mobula-key' });
  t.after(() => deps.store.close());
  const result = await lookup({ post: post({ text: A.mint1 }) }, deps, undefined, { liveDiscovery: false });
  assert.ok(result.candidates[0]!.market?.pairCreatedAt);
  assert.deepEqual(result.candidates[0]!.metrics, {
    marketCapUsd: null,
    holders: null,
    volume24hUsd: null,
    createdAt: null,
  });
});

test('a pair quoting the candidate mint cannot donate the other token’s metrics', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pair(A.pool, A.mint2, 'OTHER');
  Object.assign(http.pairs[0]!, {
    quoteToken: { address: A.mint1, symbol: 'WIF', name: 'dogwifhat' },
    marketCap: 999,
    volume: { h24: 65 },
  });
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  const result = await lookup({ post: post({ text: A.mint1 }) }, deps, undefined, { liveDiscovery: false });
  const candidate = result.candidates[0]!;
  assert.equal(candidate.market?.pairAddress, A.pool);
  assert.equal(candidate.metrics.marketCapUsd, null);
  assert.equal(candidate.metrics.volume24hUsd, null);
  assert.equal(candidate.priceUsd, null);
});

test('token creation time takes precedence when a watcher event has a later launch timestamp', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  const deps = testDeps(http, { mobulaApiKey: 'test-mobula-key' });
  t.after(() => deps.store.close());
  deps.store.noteLinkedToken(
    A.mint1,
    {
      name: null,
      symbol: null,
      description: null,
      via: 'launch-watcher',
      createdAt: Date.parse('2026-11-29T23:00:00.000Z'),
    },
    [],
  );
  const createdAt = '2026-11-29T07:00:00.000Z';
  http.extra = (req) => response(req.url, { data: { address: A.mint1, chainId: 'solana:solana', createdAt } });
  const result = await lookup({ post: post({ text: A.mint1 }) }, deps, undefined, { liveDiscovery: false });
  assert.equal(result.candidates[0]?.metrics.createdAt?.value, createdAt);
  assert.equal(result.candidates[0]?.metrics.createdAt?.source, 'mobula');
});

test('market cap uses the USD price and circulating supply without substituting FDV', () => {
  const fetchedAt = '2026-11-29T07:00:00.000Z';
  const values = { priceUSD: 0.25, priceToken: 0.01, totalSupply: 10_000, marketCapDilutedUSD: 2_500 };
  const calculated = mobulaMetrics({ ...values, circulatingSupply: 6_000, marketCapUSD: 2_500 }, fetchedAt);
  assert.deepEqual(calculated.marketCapUsd, { value: 1_500, source: 'mobula', fetchedAt });
  assert.equal(mobulaMetrics({ ...values, marketCapUSD: 0 }, fetchedAt).marketCapUsd, null);
  assert.equal(mobulaMetrics({ ...values, marketCapUSD: 2_500 }, fetchedAt).marketCapUsd, null);
  assert.equal(mobulaMetrics({ ...values, marketCapUSD: 1_400 }, fetchedAt).marketCapUsd?.value, 1_400);
  assert.equal(
    mobulaMetrics({ ...values, priceUSD: undefined, circulatingSupply: 6_000 }, fetchedAt).marketCapUsd,
    null,
  );
});

test('a zero cap leaves an available fallback and an older snapshot cannot replace a newer cap', () => {
  const http = new FakeHttp();
  http.pair(A.pool, A.mint1, 'WIF');
  const pair = http.pairs[0]!;
  pair.marketCap = 0;
  assert.equal(fallbackMetrics(A.mint1, pair, null).marketCapUsd, null);
  pair.marketCap = 1200;
  const fallback = fallbackMetrics(A.mint1, pair, null);
  const checkedAt = '2026-11-29T07:00:00.000Z';
  assert.equal(mergeMetrics(fallback, mobulaMetrics({ marketCapUSD: 0 }, checkedAt)).marketCapUsd?.value, 1200);
  const older = mobulaMetrics({ marketCapUSD: 1900 }, checkedAt);
  const newer = mobulaMetrics({ marketCapUSD: 1600 }, '2026-11-29T07:00:24.000Z');
  assert.deepEqual(mergeMetrics(newer, older).marketCapUsd, newer.marketCapUsd);
});

test('risk checks fetch same-mint details independently of search cache and cache definite flags', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-mobula-key' });
  t.after(() => deps.store.close());
  const detailRequests: string[] = [];
  const asset = (address: string) => ({
    address,
    chainId: 'solana:solana',
    marketCapUSD: 1100,
    holdersCount: 10,
    volume24hUSD: 10,
    createdAt: '2026-11-29T07:00:00.000Z',
  });
  http.extra = (req) => {
    if (req.provider === 'mobula_search')
      return response(req.url, { data: [{ ...asset(A.mint1), security: { isHoneypot: true } }, asset(A.mint2)] });
    const address = new URL(req.url).searchParams.get('address')!;
    detailRequests.push(address);
    const security = {
      noMintAuthority: address !== A.mint2,
      balanceMutable: address === A.mint3,
      isBlacklisted: null,
      isFreezable: false,
    };
    return response(req.url, { data: { ...asset(address), security } });
  };
  const mobula = deps.mobula!;
  const signal = new AbortController().signal;
  await mobula.search('foo', signal);
  const summary = await mobula.loadMetrics([A.mint1, A.mint2], signal);
  assert.equal(summary.byMint.size, 2);
  assert.equal(summary.riskMints.size, 0);
  assert.equal(detailRequests.length, 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    const screened = await mobula.loadMetrics([A.mint1, A.mint2, A.mint2, A.mint3], signal, true);
    assert.equal(screened.failed, 0);
    assert.deepEqual(screened.riskMints, new Set([A.mint2, A.mint3]));
  }
  assert.deepEqual(detailRequests.toSorted(), [A.mint1, A.mint2, A.mint3].toSorted());
});
