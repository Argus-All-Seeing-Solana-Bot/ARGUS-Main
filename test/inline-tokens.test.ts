import assert from 'node:assert/strict';
import { test } from 'node:test';
import { base58Decode } from '../shared/solana.ts';
import type { InlinePreviewRequest } from '../shared/types.ts';
import { loadInlinePreview } from '../server/src/inline-preview.ts';
import { loadInlineTokens } from '../server/src/inline-tokens.ts';
import { pumpCurveAddress, pumpPoolAddress } from '../server/src/token-screening.ts';
import { A, FakeHttp, testDeps } from './helpers.ts';

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const PUMP_SWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

async function curve(http: FakeHttp, mint: string, reserve: bigint, quote = USDC, complete = false) {
  const data = Buffer.alloc(115);
  Buffer.from([23, 183, 248, 55, 96, 216, 172, 96]).copy(data);
  data.writeBigUInt64LE(reserve, 32);
  data[48] = Number(complete);
  Buffer.from(base58Decode(quote)!).copy(data, 83);
  http.rawAccounts.set(await pumpCurveAddress(mint), {
    owner: PUMP,
    executable: false,
    lamports: 1,
    data: [data.toString('base64'), 'base64'],
  });
}

test('feed snapshots enforce launch, real liquidity and risk checks and use circulating market cap', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true, mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.mint(A.mint1, { program: 'token-2022', name: 'Example', symbol: '$EX' });
  for (const mint of [A.mint2, A.mint3, A.mint5]) http.mint(mint);
  http.wallet(A.wallet);
  await Promise.all([
    curve(http, A.mint1, 12_000_000_000n),
    curve(http, A.mint2, 999_000_000n),
    curve(http, A.mint5, 2_000_000_000n),
  ]);
  const createdAt = '2026-01-02T00:00:00.000Z';
  const checkedMints: string[] = [];
  http.extra = (request) => {
    const url = new URL(request.url);
    assert.equal(url.pathname, '/api/2/token/details');
    const mint = url.searchParams.get('address');
    assert.ok(mint === A.mint1 || mint === A.mint5);
    checkedMints.push(mint);
    const data = {
      address: mint,
      chainId: 'solana:solana',
      priceUSD: 0.25,
      circulatingSupply: 200_000,
      marketCapUSD: 70_000,
      holdersCount: 42,
      volume24hUSD: 2_500,
      createdAt,
      security: { isBlacklisted: mint === A.mint5 },
    };
    return {
      status: 200,
      headers: {},
      body: Buffer.from(JSON.stringify({ data })),
      finalUrl: request.url,
    };
  };
  const tokens = await loadInlineTokens([A.wallet, A.mint2, A.mint1, A.mint3, A.mint5, A.mint1], deps);
  assert.deepEqual(checkedMints.toSorted(), [A.mint1, A.mint5].toSorted());
  assert.deepEqual(tokens, [
    {
      mint: A.mint1,
      name: 'Example',
      symbol: 'EX',
      pairAddress: null,
      marketCapUsd: 50_000,
      liquidityUsd: 12_000,
      volume24hUsd: 2_500,
      holders: 42,
      createdAt,
    },
  ]);
});

test('feed snapshots resolve recognized exact pools, deduplicate aliases and keep input order', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  http.mint(A.mint2);
  http.pool(A.pool, A.mint1, 'FIRST');
  http.pairs[0]!.volume = { h24: 123 };
  http.pair(A.pair2, A.mint2, 'SECOND');
  http.wallet(A.pair2);
  const tokens = await loadInlineTokens([A.mint2, A.pool, A.mint1, A.pair2], deps);
  assert.deepEqual(
    tokens.map((token) => token.mint),
    [A.mint2, A.mint1],
  );
  assert.equal(tokens[1]?.pairAddress, A.pool);
  assert.equal(tokens[1]?.marketCapUsd, null);
  assert.equal(tokens[1]?.volume24hUsd, null);
  assert.deepEqual(await loadInlineTokens([A.pair2], deps), []);
});

test('an aborted inline snapshot avoids provider requests', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  const reason = new Error('tab closed');
  await assert.rejects(loadInlineTokens([A.mint1], deps, AbortSignal.abort(reason)), reason);
  assert.deepEqual(http.calls, []);
});

test('classification provider failures remain retryable errors', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  http.rpcDown = true;
  await assert.rejects(loadInlineTokens([A.mint1], deps), /HTTP 503/);
});

const preview = (value: Partial<InlinePreviewRequest> = {}): InlinePreviewRequest => ({
  references: [],
  post: null,
  cashtags: [],
  ...value,
});

const contract = (address: string): InlinePreviewRequest['references'][number] => ({
  address,
  role: 'either',
  canonical: true,
});

test('a direct contract settles the chart independently of duplicate ticker and market metadata', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  http.mint(A.mint1, {
    program: 'token-2022',
    name: 'Named mint',
    symbol: 'EX',
  });
  http.mint(A.mint2);
  http.pair(A.pair2, A.mint2, 'EX');
  await Promise.all([curve(http, A.mint1, 1_500_000_000n), curve(http, A.mint2, 1_500_000_000n)]);
  http.dsDown = true;

  const request = preview({
    references: [contract(A.mint1)],
    cashtags: ['EX'],
  });
  const matched = await loadInlinePreview(request, deps);
  assert.equal(matched.status, 'matched');
  assert.equal(matched.match, 'contract');
  assert.deepEqual(
    matched.tokens.map(({ mint }) => mint),
    [A.mint1],
  );
  assert.equal(matched.tokens[0]?.pairAddress, null);
  assert.equal(matched.tokens[0]?.symbol, 'EX');
  assert.equal(
    http.calls.some((call) => call.includes('/latest/dex/search')),
    false,
  );

  const calls = http.calls.length;
  assert.deepEqual(await loadInlinePreview({ ...request, cashtags: ['OTHER'] }, deps), matched);
  assert.equal(http.calls.length, calls);
});

test('a direct mint checks its canonical graduated pool when the batch listing omits it', async (t) => {
  const http = new FakeHttp();
  const request = http.request.bind(http);
  http.request = (input) =>
    input.url.includes('/tokens/v1/solana/')
      ? Promise.resolve({ status: 200, headers: {}, body: Buffer.from('[]'), finalUrl: input.url })
      : request(input);
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  await curve(http, A.mint1, 0n, USDC, true);
  const market = await pumpPoolAddress(A.mint1, USDC);
  http.pair(market, A.mint1, 'EX', 32_000);
  http.pairs[0]!.quoteToken.address = USDC;
  http.rawAccounts.set(market, {
    owner: PUMP_SWAP,
    executable: false,
    lamports: 1,
    data: ['AQ==', 'base64'],
  });

  const exact = await loadInlinePreview(preview({ references: [contract(A.mint1)] }), deps);
  assert.equal(exact.status, 'matched');
  assert.equal(exact.tokens[0]?.pairAddress, market);
  assert.equal(exact.tokens[0]?.liquidityUsd, 32_000);
  assert.equal((await loadInlinePreview(preview({ cashtags: ['EX'] }), deps)).status, 'unverified');
  assert.equal(http.calls.filter((call) => call.includes('/latest/dex/pairs/solana/')).length, 1);
});

test('direct rejected, missing and unverified references never substitute an unrelated ticker', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  for (const mint of [A.mint1, A.mint2, A.mint3]) http.mint(mint);
  http.pair(A.pair2, A.mint2, 'EX');
  await Promise.all([curve(http, A.mint1, 999_000_000n), curve(http, A.mint2, 2_500_000_000n)]);

  const check = (mint: string) => loadInlinePreview(preview({ references: [contract(mint)], cashtags: ['EX'] }), deps);
  assert.deepEqual(await check(A.mint1), { status: 'filtered', match: 'contract', tokens: [], reason: 'liquidity' });
  assert.deepEqual(await check(A.mint3), { status: 'filtered', match: 'contract', tokens: [], reason: 'origin' });
  assert.deepEqual(await check(A.missing), { status: 'no_match', match: 'contract', tokens: [] });
  http.rpcDown = true;
  assert.deepEqual(await check(A.mint4), { status: 'unverified', match: 'contract', tokens: [] });
  assert.equal(
    http.calls.some((call) => call.includes('/latest/dex/search')),
    false,
  );
});

test('direct previews attach a reason only when every resolved mint has the same proven exclusion', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true, mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  for (const mint of [A.mint1, A.mint2, A.mint3, A.mint4]) http.mint(mint);
  await Promise.all([
    curve(http, A.mint1, 3_000_000_000n),
    curve(http, A.mint2, 2_000_000_000n),
    curve(http, A.mint3, 500_000_000n),
    curve(http, A.mint4, 3_000_000_000n, 'So11111111111111111111111111111111111111112'),
  ]);
  http.extra = (request) => ({
    status: 200,
    headers: {},
    finalUrl: request.url,
    body: Buffer.from(
      JSON.stringify({
        data: {
          address: new URL(request.url).searchParams.get('address'),
          chainId: 'solana:solana',
          security: { isBlacklisted: true },
        },
      }),
    ),
  });
  const check = (...mints: string[]) => loadInlinePreview(preview({ references: mints.map(contract) }), deps);
  assert.deepEqual(await check(A.mint1, A.mint2), {
    status: 'filtered',
    match: 'contract',
    tokens: [],
    reason: 'risk',
  });
  assert.deepEqual(await check(A.mint1, A.mint3), { status: 'filtered', match: 'contract', tokens: [] });
  assert.deepEqual(await check(A.mint3, A.mint4), { status: 'unverified', match: 'contract', tokens: [] });
});

test('lowercased DEX aliases retain chain verification and the link role', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  http.pool(A.pool, A.mint1, 'EX');
  http.wallet(A.pair2);
  http.pair(A.pair2, A.mint1, 'EX');

  const check = (address: string, role: 'pair' | 'token') =>
    loadInlinePreview(
      preview({
        references: [{ address: address.toLowerCase(), role, canonical: false }],
      }),
      deps,
    );
  assert.deepEqual(
    (await check(A.pool, 'pair')).tokens.map(({ mint }) => mint),
    [A.mint1],
  );
  assert.equal(http.calls.filter((call) => call.includes('/latest/dex/pairs/solana/')).length, 1);
  assert.deepEqual(
    (await check(A.mint1, 'token')).tokens.map(({ mint }) => mint),
    [A.mint1],
  );
  assert.equal((await check(A.pair2, 'pair')).status, 'no_match');
});

test('an exact issuer account can narrow a cashtag with multiple eligible contracts', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  for (const mint of [A.mint1, A.mint2, A.mint3]) http.mint(mint);
  http.pair(A.pool, A.mint1, 'EX', 250_000);
  http.pair(A.pair2, A.mint2, 'Ex');
  http.pairs[1]!.info = {
    socials: [{ type: 'twitter', url: 'https://x.com/Example' }],
  };
  http.pair(A.mint4, A.mint3, 'EXTRA', 500_000);

  const plain = await loadInlinePreview(preview({ cashtags: ['EX'] }), deps);
  assert.equal(plain.status, 'ambiguous');
  assert.equal(plain.match, 'ticker');
  assert.deepEqual(
    plain.tokens.map(({ mint }) => mint),
    [A.mint1, A.mint2],
  );
  const account = await loadInlinePreview(
    preview({
      cashtags: ['EX'],
      post: {
        author: 'example',
        postId: '123',
        url: 'https://x.com/Example/status/123',
      },
    }),
    deps,
  );
  assert.equal(account.status, 'matched');
  assert.equal(account.match, 'account');
  assert.deepEqual(
    account.tokens.map(({ mint }) => mint),
    [A.mint2],
  );
  assert.equal((await loadInlinePreview(preview({ cashtags: ['EXTRA'] }), deps)).match, 'ticker');
});

test('an issuer collision remains ambiguous while the competing mint has unverified liquidity', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  http.mint(A.mint2);
  http.pair(A.pool, A.mint1, 'EX');
  http.pair(A.pair2, A.mint2, 'EX');
  for (const pair of http.pairs)
    pair.info = {
      socials: [{ type: 'twitter', url: 'https://x.com/Example' }],
    };
  await curve(http, A.mint1, 3_000_000_000n);
  await curve(http, A.mint2, 4_000_000_000n, 'So11111111111111111111111111111111111111112');
  const multiple = await loadInlinePreview(
    preview({
      cashtags: ['EX'],
      post: {
        author: 'example',
        postId: '123',
        url: 'https://x.com/Example/status/123',
      },
    }),
    deps,
  );
  assert.equal(multiple.match, 'account');
  assert.equal(multiple.status, 'ambiguous');
  assert.deepEqual(
    multiple.tokens.map(({ mint }) => mint),
    [A.mint1],
  );
});

test('a cashtag shared with a liquid token outside Pump.fun keeps the supported choice ambiguous', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  http.mint(A.mint2);
  http.pair(A.pool, A.mint1, 'EX');
  http.pair(A.pair2, A.mint2, 'EX', 250_000);
  await curve(http, A.mint1, 3_000_000_000n);

  const shared = await loadInlinePreview(preview({ cashtags: ['EX'] }), deps);
  assert.equal(shared.status, 'ambiguous');
  assert.deepEqual(
    shared.tokens.map(({ mint }) => mint),
    [A.mint1],
  );
});
