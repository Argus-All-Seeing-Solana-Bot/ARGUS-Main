import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHolderProfile } from '../server/src/holder-profile.ts';
import type { HttpRequest } from '../server/src/http.ts';
import { A, FakeHttp, gate, testDeps } from './helpers.ts';

const chain = 'solana:solana';
const mint = A.mint1;

function reply(req: HttpRequest, body: unknown, status = 200) {
  return { status, headers: {}, body: Buffer.from(JSON.stringify(body)), finalUrl: req.url };
}

function holder(overrides: Record<string, unknown> = {}) {
  return {
    chainId: chain,
    tokenAddress: mint,
    walletAddress: A.wallet,
    percentageOfTotalSupply: '2.125',
    tokenAmount: '21250000.01',
    tokenAmountUSD: '23.70',
    buys: 4,
    sells: 0,
    realizedPnlUSD: '-6.25',
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      address: mint,
      chainId: chain,
      holdersCount: 123,
      top10HoldingsPercentage: 9.25,
      top50HoldingsPercentage: 18.5,
      ...overrides,
    },
  };
}

test('holder profiles reuse token details and preserve Mobula percentages and proven pool labels', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'fixture-key' });
  try {
    http.extra = (req) => {
      assert.equal(req.headers?.authorization, 'fixture-key');
      assert.equal(req.noFollow, true);
      assert.deepEqual(req.allowHosts, ['api.mobula.io']);
      const url = new URL(req.url);
      assert.equal(url.searchParams.get('address'), mint);
      assert.equal(url.searchParams.get('chainId'), chain);
      if (req.provider === 'token_metrics') return reply(req, summary());
      assert.equal(url.pathname, '/api/2/token/holder-positions');
      assert.equal(url.searchParams.get('limit'), '12');
      return reply(req, {
        totalCount: 123,
        data: [
          holder({ labels: ['proTrader', 'xss payload', 'proTrader'], walletMetadata: { entityName: ' Example ' } }),
          holder({
            walletAddress: A.pool,
            percentageOfTotalSupply: '11.5',
            labels: ['smartTrader'],
            walletMetadata: { entityType: 'liquidity_pool' },
          }),
        ],
      });
    };
    await deps.mobula?.loadMetrics([mint]);
    const profile = await loadHolderProfile(mint, deps);
    assert.equal(profile.status, 'ready');
    assert.equal(profile.totalHolders, 123);
    assert.equal(profile.top10SharePct, 9.25);
    assert.equal(profile.top50SharePct, 18.5);
    assert.deepEqual(
      profile.positions.map(({ wallet, sharePct, labels }) => [wallet, sharePct, labels]),
      [
        [A.pool, 11.5, ['liquidityPool']],
        [A.wallet, 2.125, ['proTrader']],
      ],
    );
    assert.deepEqual(profile.positions[1], {
      wallet: A.wallet,
      sharePct: 2.125,
      amount: 21250000.01,
      valueUsd: 23.7,
      entity: 'Example',
      labels: ['proTrader'],
      buys: 4,
      sells: 0,
      realizedPnlUsd: -6.25,
    });
    assert.deepEqual(await loadHolderProfile(mint, deps), profile);
    assert.deepEqual(
      http.calls.map((call) => call.split(' ')[0]),
      ['token_metrics', 'token_holders'],
    );
  } finally {
    deps.store.close();
  }
});

test('mismatched and malformed holder rows never replace partial same-mint details', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'fixture-key' });
  try {
    http.extra = (req) =>
      req.provider === 'token_metrics'
        ? reply(req, summary({ top50HoldingsPercentage: 180 }))
        : reply(req, {
            totalCount: 1,
            data: [
              holder({ tokenAddress: A.mint2 }),
              holder({ chainId: 'evm:1' }),
              holder({ walletAddress: 'unverified' }),
            ],
          });
    const profile = await loadHolderProfile(mint, deps);
    assert.equal(profile.status, 'partial');
    assert.deepEqual(profile.positions, []);
    assert.equal(profile.totalHolders, 123);
    assert.equal(profile.top10SharePct, 9.25);
    assert.equal(profile.top50SharePct, null);
  } finally {
    deps.store.close();
  }
});

test('valid holder rows can still supply an unfiltered count when Mobula details are unavailable', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'fixture-key' });
  try {
    http.extra = (req) =>
      req.provider === 'token_metrics'
        ? reply(req, { error: 'unavailable' }, 503)
        : reply(req, {
            totalCount: 124,
            data: [holder({ percentageOfTotalSupply: '0x123', tokenAmountUSD: '', buys: -1 })],
          });
    const profile = await loadHolderProfile(mint, deps);
    assert.equal(profile.status, 'partial');
    assert.equal(profile.totalHolders, 124);
    assert.equal(profile.top10SharePct, null);
    assert.equal(profile.positions[0]?.sharePct, null);
    assert.equal(profile.positions[0]?.valueUsd, null);
    assert.equal(profile.positions[0]?.buys, null);
  } finally {
    deps.store.close();
  }
});

test('an actual empty profile keeps zero distinct from total provider failure', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'fixture-key' });
  try {
    http.extra = (req) =>
      req.provider === 'token_metrics'
        ? reply(req, summary({ holdersCount: 0, top10HoldingsPercentage: 0, top50HoldingsPercentage: 0 }))
        : reply(req, { totalCount: 0, data: [] });
    const empty = await loadHolderProfile(mint, deps);
    assert.equal(empty.status, 'ready');
    assert.equal(empty.totalHolders, 0);
    assert.equal(empty.top10SharePct, 0);
    http.extra = (req) => reply(req, {}, 503);
    const unavailable = await loadHolderProfile(A.mint2, deps);
    assert.equal(unavailable.status, 'unavailable');
    assert.equal(unavailable.totalHolders, null);
    assert.equal(unavailable.fetchedAt, null);
  } finally {
    deps.store.close();
  }
});

test('an abandoned holder profile request cannot publish an artificial unavailable snapshot', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'fixture-key' });
  try {
    const entered = gate();
    const unblock = gate();
    http.extra = async (req) => {
      entered.resolve();
      await unblock.promise;
      req.signal?.throwIfAborted();
      return req.provider === 'token_metrics'
        ? reply(req, summary())
        : reply(req, { totalCount: 123, data: [holder()] });
    };
    const controller = new AbortController();
    const pending = loadHolderProfile(mint, deps, controller.signal);
    await entered.promise;
    controller.abort();
    unblock.resolve();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal((await loadHolderProfile(mint, deps)).status, 'ready');
  } finally {
    deps.store.close();
  }
});
