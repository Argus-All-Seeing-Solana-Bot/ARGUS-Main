import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../server/src/db.ts';
import { loadProfileTokens } from '../server/src/profile-tokens.ts';
import { pumpPoolAddress } from '../server/src/token-screening.ts';
import {
  parseProfileTokensRequest,
  profileHandleFromUrl,
  type ProfileTokensRequest,
} from '../shared/profile-tokens.ts';
import { linkedXProfileHandle } from '../shared/x-profile.ts';
import { curve, USDC } from './fixtures/pump.ts';
import { A, FakeHttp, testDeps } from './helpers.ts';

const handle = 'exact_account';
const profile = `https://www.twitter.com/${handle.toUpperCase()}/?ref=listing`;
const bio = (address: string, role: ProfileTokensRequest['references'][number]['role'] = 'either') => ({
  address,
  role,
  canonical: true,
});

function noteToken(store: Store, mint: string, links: string[] = []) {
  store.noteLinkedToken(mint, { name: null, symbol: null, description: null, via: 'launch-watcher' }, links);
}

test('profile requests validate bounded inline references and exact X profile destinations', () => {
  assert.deepEqual(parseProfileTokensRequest({ handle: handle.toUpperCase(), references: [bio(A.mint1)] }), {
    handle,
    references: [bio(A.mint1)],
  });
  assert.deepEqual(parseProfileTokensRequest({ handle, references: [] }), { handle, references: [] });
  assert.equal(parseProfileTokensRequest({ handle: '@exact_account', references: [] }), null);
  assert.equal(parseProfileTokensRequest({ handle, references: [bio('invalid')] }), null);
  assert.equal(parseProfileTokensRequest({ handle, references: Array.from({ length: 7 }, () => bio(A.mint1)) }), null);
  assert.equal(parseProfileTokensRequest({ handle, references: [{ ...bio(A.mint1), canonical: false }] }), null);
  assert.equal(profileHandleFromUrl(`https://x.com/${handle}/highlights`), handle);
  assert.equal(profileHandleFromUrl(`https://twitter.com/${handle}/with_replies`), handle);
  assert.equal(profileHandleFromUrl(`https://account@x.com/${handle}`), null);
  assert.equal(profileHandleFromUrl(`https://x.com.evil.example/${handle}`), null);
  assert.equal(profileHandleFromUrl(`https://x.com/${handle}/status/42`), null);
  assert.equal(profileHandleFromUrl('https://x.com/home'), null);
  assert.equal(linkedXProfileHandle(profile), handle);
  assert.equal(linkedXProfileHandle(`https://x.com/${handle}/highlights`), null);
  assert.equal(linkedXProfileHandle(`https://x.com/${handle}2`), `${handle}2`);
});

test('bio pool resolves and ranks first while linked tokens require the exact bare profile', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  for (const mint of [A.mint1, A.mint2, A.mint3, A.mint4, A.mint5]) http.mint(mint);
  http.pool(A.pool, A.mint2, 'BIO');
  http.wallet(A.wallet);
  noteToken(deps.store, A.mint1, [profile]);
  noteToken(deps.store, A.mint2, [`https://x.com/${handle}`]);
  noteToken(deps.store, A.mint3, [`https://x.com/${handle}2`]);
  noteToken(deps.store, A.mint4, [`https://x.com/${handle}/status/42`]);
  noteToken(deps.store, A.mint5, [`https://x.com.evil.example/${handle}`]);

  const result = await loadProfileTokens({ handle, references: [bio(A.pool, 'pair'), bio(A.wallet)] }, deps);
  assert.equal(result.status, 'matched');
  assert.deepEqual(
    result.tokens.map(({ mint, source }) => ({ mint, source })),
    [
      { mint: A.mint2, source: 'bio' },
      { mint: A.mint1, source: 'linked' },
    ],
  );
  assert.equal(result.tokens[0]?.pairAddress, A.pool);
  assert.equal(result.tokens[0]?.symbol, 'BIO');
  assert.ok(http.calls.every((call) => !call.includes('/token-profiles/latest')));
});

test('existing full source snapshots backfill profile links and refreshed sources remove them', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-profile-tokens-'));
  const path = join(dir, 'index.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = new Store(path);
  noteToken(before, A.mint1);
  const links = Array.from({ length: 20 }, (_, i) => `https://example.com/${i}`);
  before.refreshSocialLinks(A.mint1, { metadata: [...links, profile], dexscreener: [profile] }, 10);
  assert.equal(JSON.parse(before.getToken(A.mint1)!.social_links!).includes(profile), false);
  before.db.exec('DROP TABLE token_profile_links');
  before.close();

  const store = new Store(path);
  try {
    assert.deepEqual(store.tokensLinkingProfile(handle.toUpperCase(), 10), [A.mint1]);
    store.refreshSocialLinks(A.mint1, { metadata: [] }, 20);
    assert.deepEqual(store.tokensLinkingProfile(handle, 10), [A.mint1]);
    store.refreshSocialLinks(A.mint1, { dexscreener: [] }, 20);
    store.refreshSocialLinks(A.mint1, { metadata: [profile] }, 15);
    assert.deepEqual(store.tokensLinkingProfile(handle, 10), []);
    store.refreshSocialLinks(A.mint1, { metadata: [profile] }, 30);
    assert.deepEqual(store.tokensLinkingProfile(handle, 10), [A.mint1]);
    store.db.prepare("UPDATE tokens SET index_status = 'failed' WHERE mint = ?").run(A.mint1);
    assert.deepEqual(store.tokensLinkingProfile(handle, 10), []);
  } finally {
    store.close();
  }
});

test('cold lookup accepts exact Solana market profile links without sending the X handle', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  for (const mint of [A.mint1, A.mint2, A.mint3, A.mint4]) http.mint(mint);
  http.pair(A.pool, A.mint1, 'LINKED');
  const listed = (tokenAddress: string, url: string, chainId = 'solana') => ({
    chainId,
    tokenAddress,
    links: [null, { url }],
  });
  const direct = http.request.bind(http);
  let discoveryCalls = 0;
  http.request = (request) => {
    const url = new URL(request.url);
    if (url.pathname !== '/token-profiles/latest/v1') return direct(request);
    assert.equal(url.search, '');
    discoveryCalls++;
    const body = [
      listed(A.mint1, profile),
      listed(A.mint1, `https://x.com/${handle}`),
      listed(A.mint2, profile, 'ethereum'),
      listed(A.mint3, `https://x.com/${handle}_alt`),
      listed(A.mint4, `https://example.com/${handle}`),
    ];
    return Promise.resolve({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)), finalUrl: url.href });
  };
  const result = await loadProfileTokens({ handle, references: [] }, deps);
  assert.equal(result.status, 'matched');
  assert.deepEqual(
    result.tokens.map(({ mint, source, liquidityUsd }) => ({ mint, source, liquidityUsd })),
    [{ mint: A.mint1, source: 'linked', liquidityUsd: 10_000 }],
  );
  assert.deepEqual(await loadProfileTokens({ handle: 'other', references: [] }, deps), {
    tokens: [],
    status: 'no_match',
  });
  assert.equal(discoveryCalls, 1);
  assert.deepEqual(
    (await loadProfileTokens({ handle, references: [bio(A.mint2)] }, deps)).tokens.map(({ mint, source }) => ({
      mint,
      source,
    })),
    [
      { mint: A.mint2, source: 'bio' },
      { mint: A.mint1, source: 'linked' },
    ],
  );
  assert.equal(discoveryCalls, 1);
});

test('a market profile listing outage retains verified bio mints', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  const result = await loadProfileTokens({ handle, references: [bio(A.mint1)] }, deps);
  assert.equal(result.status, 'matched');
  assert.equal(result.tokens[0]?.mint, A.mint1);
  assert.equal(result.tokens[0]?.source, 'bio');
  assert.ok(http.calls.some((call) => call.includes('/token-profiles/latest')));
});

test('profile candidates use market screening, surface outages, and stop on client abort', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  http.mint(A.mint2);
  noteToken(deps.store, A.mint1, [profile]);
  assert.deepEqual(await loadProfileTokens({ handle, references: [] }, deps), { tokens: [], status: 'filtered' });
  http.rpcDown = true;
  assert.deepEqual(await loadProfileTokens({ handle, references: [bio(A.mint2)] }, deps), {
    tokens: [],
    status: 'unverified',
  });
  const before = http.calls.length;
  const reason = new Error('profile was closed');
  await assert.rejects(loadProfileTokens({ handle, references: [] }, deps, AbortSignal.abort(reason)), reason);
  assert.equal(http.calls.length, before);
});

test('a mismatched bio reference cannot give a linked token direct market screening priority', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { screenTokens: true });
  t.after(() => deps.store.close());
  http.mint(A.mint1);
  noteToken(deps.store, A.mint1, [profile]);
  await curve(http, A.mint1, 0n, { complete: true });
  const market = await pumpPoolAddress(A.mint1, USDC);
  http.pair(market, A.mint1, 'LINKED', 32_000);
  http.pairs[0]!.quoteToken.address = USDC;
  http.rawAccounts.set(market, {
    owner: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
    executable: false,
    lamports: 1,
    data: ['AQ==', 'base64'],
  });
  const request = http.request.bind(http);
  http.request = (input) =>
    input.url.includes('/tokens/v1/solana/')
      ? Promise.resolve({ status: 200, headers: {}, body: Buffer.from('[]'), finalUrl: input.url })
      : request(input);

  const linked = await loadProfileTokens({ handle, references: [] }, deps);
  assert.deepEqual(linked, { tokens: [], status: 'unverified' });
  assert.deepEqual(await loadProfileTokens({ handle, references: [bio(A.mint1, 'pair')] }, deps), linked);
  assert.ok(http.calls.every((call) => !call.includes('/latest/dex/pairs/solana/')));
  const direct = await loadProfileTokens({ handle, references: [bio(A.mint1, 'token')] }, deps);
  assert.equal(direct.tokens[0]?.pairAddress, market);
  assert.equal(direct.tokens[0]?.source, 'bio');
});
