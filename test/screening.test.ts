import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { WSOL_MINT } from '../shared/solana.ts';
import type { LookupResult } from '../shared/types.ts';
import { loadConfig } from '../server/src/config.ts';
import { lookup } from '../server/src/lookup.ts';
import { createApi } from '../server/src/server.ts';
import { pumpCurveAddress, pumpPoolAddress } from '../server/src/token-screening.ts';
import { curve, USDC } from './fixtures/pump.ts';
import { A, FakeHttp, post, testDeps } from './helpers.ts';

const PUMP_SWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const options = { liveDiscovery: false };

function parsedMint(http: FakeHttp, mint: string) {
  const account = http.accounts.get(mint)!;
  assert.ok(!Array.isArray(account.data));
  return account.data.parsed!.info!;
}

async function projectToken(http: FakeHttp, mint: string, reserve: bigint) {
  http.mint(mint);
  http.pair(await curve(http, mint, reserve), mint, 'TICK');
  const pair = http.pairs.at(-1)!;
  pair.quoteToken.address = USDC;
  pair.info = { socials: [{ type: 'twitter', url: 'https://x.com/ProjectX' }] };
}

const projectPost = post({ author: 'ProjectX', url: 'https://x.com/ProjectX/status/1', text: '$TICK' });

test('the API enables screening by default and retains only verified launches above the real-reserve minimum', async (t) => {
  const http = new FakeHttp();
  for (const mint of [A.mint1, A.mint2, A.mint3, A.mint5]) http.mint(mint);
  await curve(http, A.mint1, 1_000_000_000n);
  const shallow = await curve(http, A.mint2, 999_990_000n);
  http.pair(shallow, A.mint2, 'SHALLOW', 90_000);
  http.pairs.at(-1)!.quoteToken.address = USDC;
  await curve(http, A.mint3, 10_000_000_000n, { owner: '11111111111111111111111111111111' });
  http.pair(A.pool, A.mint5, 'FAKEPUMP', 90_000);
  http.pairs.at(-1)!.dexId = 'pumpswap';

  const deps = testDeps(http, { screenTokens: loadConfig().screenTokens });
  const api = createApi(deps);
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) =>
        api.close(() => {
          deps.store.close();
          resolve();
        }),
      ),
  );
  const response = await fetch(`http://127.0.0.1:${(api.address() as AddressInfo).port}/v1/lookup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' },
    body: JSON.stringify({ post: post({ text: `${A.mint1} ${A.mint2} ${A.mint3} ${A.mint5}` }) }),
  });
  assert.equal(response.status, 200);
  const result = (await response.json()) as LookupResult;
  assert.equal(result.verdict, 'match');
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.mint),
    [A.mint1],
  );
  assert.equal(result.candidates[0]?.screenedLiquidityUsd, 1_000);
  assert.deepEqual(result.screening?.excluded, { origin: 2, liquidity: 1, risk: 0, unverified: 0 });
});

test('migrated launches use their canonical PumpSwap pair and disregard a deeper unrelated side pool', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.mint(A.mint2);
  for (const mint of [A.mint1, A.mint2]) await curve(http, mint, 0n, { complete: true, quote: WSOL_MINT });
  const canonical = await pumpPoolAddress(A.mint1, WSOL_MINT);
  http.pair(A.pool, A.mint1, 'DEEP', 900_000);
  http.pairs.at(-1)!.marketCap = 1234;
  http.pair(canonical, A.mint1, 'DEEP', 10_000);
  http.rawAccounts.set(canonical, {
    owner: PUMP_SWAP,
    executable: false,
    lamports: 1,
    data: [Buffer.from([1]).toString('base64'), 'base64'],
  });
  const official = http.pairs.at(-1)!;
  official.marketCap = official.fdv!;
  http.pair(await pumpPoolAddress(A.mint2, WSOL_MINT), A.mint2, 'LOW', 500);
  http.pair(A.pair2, A.mint2, 'LOW', 100_000);
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());

  const lookupPost = { post: post({ text: `${A.mint1} ${A.mint2}` }) };
  const result = await lookup(lookupPost, deps, undefined, options);
  const [accepted] = result.candidates;
  assert.equal(result.candidates.length, 1);
  assert.equal(accepted?.market?.pairAddress, canonical);
  assert.equal(accepted?.screenedLiquidityUsd, 10_000);
  assert.equal(accepted?.metrics.marketCapUsd, null, 'FDV copied into the market cap field is ambiguous');
  assert.equal(result.screening?.excluded.liquidity, 1);
  http.rawAccounts.delete(canonical);
  const unavailable = await lookup(lookupPost, deps, undefined, options);
  assert.equal(unavailable.candidates.length, 0);
  assert.equal(unavailable.screening?.excluded.unverified, 1);
});

test('a SOL-paired bonding curve uses a priced real reserve and fails closed when the price is missing', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  await curve(http, A.mint1, 10_000_000_000n, { quote: WSOL_MINT });
  const request = { post: post({ text: A.mint1 }) };
  const first = testDeps(http, { screenTokens: true });
  t.after(() => first.store.close());
  const incomplete = await lookup(request, first, undefined, options);
  assert.equal(incomplete.verdict, 'incomplete');
  assert.equal(incomplete.candidates.length, 0);
  assert.equal(incomplete.screening?.excluded.unverified, 1);

  http.pair(A.pool, WSOL_MINT, 'SOL', 5_000_000);
  http.pairs[0]!.quoteToken.address = USDC;
  http.pairs[0]!.priceUsd = '100';
  const second = testDeps(http, { screenTokens: true });
  t.after(() => second.store.close());
  const priced = await lookup(request, second, undefined, options);
  assert.equal(priced.candidates[0]?.screenedLiquidityUsd, 1_000);
});

test('risk and verification gates apply before verdicts and also screen ticker-only leads', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.mint(A.mint2, { program: 'token-2022', name: 'Eligible' });
  http.mint(A.mint3, { program: 'token-2022', name: 'Restricted' });
  http.mint(A.mint4);
  parsedMint(http, A.mint1).freezeAuthority = A.wallet;
  parsedMint(http, A.mint3).extensions = [{ extension: 'permanentDelegate', state: { delegate: A.wallet } }];
  delete parsedMint(http, A.mint4).mintAuthority;
  for (const mint of [A.mint1, A.mint2, A.mint3, A.mint4]) await curve(http, mint, 1_200_000_000n);
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  const direct = await lookup({ post: post({ text: `${A.mint1} ${A.mint4}` }) }, deps, undefined, options);
  assert.deepEqual(direct.screening?.excluded, { origin: 0, liquidity: 0, risk: 1, unverified: 1 });
  assert.equal(direct.candidates.length, 0);

  const first = await pumpCurveAddress(A.mint2);
  const second = await pumpCurveAddress(A.mint3);
  http.pair(first, A.mint2, 'TICK');
  http.pair(second, A.mint3, 'TICK');
  const leads = await lookup({ post: post({ postId: '2', text: '$TICK' }) }, deps, undefined, options);
  assert.equal(leads.candidates.length, 0);
  assert.deepEqual(
    leads.weakLeads.map((candidate) => candidate.mint),
    [A.mint2],
  );
  assert.equal(leads.screening?.excluded.risk, 1);
});

test('ticker leads beyond the check limit do not make a complete search partial', async (t) => {
  const http = new FakeHttp();
  for (const suffix of '23456789ABCDEFGHJ') {
    const mint = `${'1'.repeat(31)}${suffix}`;
    http.mint(mint);
    const pair = await curve(http, mint, 1_000_000_000n);
    http.pair(pair, mint, 'TICK');
    http.pairs.at(-1)!.quoteToken.address = USDC;
  }
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());

  const result = await lookup({ post: post({ text: '$TICK' }) }, deps, undefined, options);
  assert.equal(result.status, 'complete');
  assert.equal(result.screening?.excluded.unverified, 0);
  assert.equal(result.weakLeads.length, 10);
});

test('screened tokens with a provider-reported rug flag are removed before ranking and verdict', async (t) => {
  const http = new FakeHttp();
  for (const mint of [A.mint1, A.mint2]) await projectToken(http, mint, 1_000_000_000n);
  http.extra = (request) => {
    const mint = new URL(request.url).searchParams.get('address');
    const data = {
      address: mint,
      chainId: 'solana:solana',
      priceUSD: 0.003,
      circulatingSupply: 100_000,
      marketCapUSD: 12,
      marketCapDilutedUSD: 9999,
      security: { isBlacklisted: mint === A.mint1, noMintAuthority: true },
    };
    return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ data })), finalUrl: request.url };
  };
  const deps = testDeps(http, { screenTokens: true, mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());

  const result = await lookup({ post: post({ text: `${A.mint1} ${A.mint2}` }) }, deps, undefined, options);
  assert.equal(result.verdict, 'match');
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.mint),
    [A.mint2],
  );
  assert.equal(result.candidates[0]?.metrics.marketCapUsd?.value, 300);
  assert.equal(result.screening?.excluded.risk, 1);
  const accountMatch = await lookup({ post: projectPost }, deps, undefined, options);
  assert.equal(accountMatch.verdict, 'match');
  assert.equal(accountMatch.candidates.length, 1);
  assert.equal(accountMatch.candidates[0]?.mint, A.mint2);
  assert.equal(accountMatch.screening?.excluded.risk, 1);
});

test('only eligible and unverified project-account claims contribute to ambiguity', async (t) => {
  const http = new FakeHttp();
  await projectToken(http, A.mint1, 1_000_000_000n);
  await projectToken(http, A.mint2, 900_000_000n);
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());

  const result = await lookup({ post: projectPost }, deps, undefined, options);
  assert.equal(result.verdict, 'match');
  assert.deepEqual(
    result.candidates.map(({ mint }) => mint),
    [A.mint1],
  );
  assert.equal(result.screening?.excluded.liquidity, 1);

  await curve(http, A.mint2, 900_000_000n, { valid: false });
  const unverified = await lookup({ post: projectPost }, deps, undefined, options);
  assert.equal(unverified.verdict, 'ambiguous');
  assert.equal(unverified.candidates.length, 1);
  assert.equal(unverified.screening?.excluded.unverified, 1);

  await curve(http, A.mint2, 1_000_000_000n);
  const eligible = await lookup({ post: projectPost }, deps, undefined, options);
  assert.equal(eligible.verdict, 'ambiguous');
  assert.equal(eligible.candidates.length, 2);
});
