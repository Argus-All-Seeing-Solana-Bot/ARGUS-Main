import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeps } from '../server/src/app.ts';
import { Store, tokenSocialLinks } from '../server/src/db.ts';
import { metaplexPda } from '../server/src/metadata.ts';
import { indexMints } from '../server/src/indexer.ts';
import { FakeHttp, testDeps, logo, A } from './helpers.ts';

const refresh = { maxAgeMs: 0, discoveredVia: 'test' };
const postLink = (id: string) => `https://x.com/argus/status/${id}`;

test('Metaplex address derivation matches the existing on-chain account', async () => {
  assert.equal(await metaplexPda(A.mint1), 'C1BpuaMytZAbSCFf9WM2gm6fAm54Yh1gh32ieptrp12B');
});

test('indexer: mints are indexed with artwork; pools and junk are rejected; failures are recorded', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1, { program: 'token-2022', name: 'Cat Coin', symbol: '$CAT' });
  http.mint(A.mint2);
  http.pool(A.pool, A.mint1, 'CAT');
  http.pair(A.pair2, A.mint2, 'DOG');
  http.pairs[0]!.info = { imageUrl: 'https://cdn.dexscreener.com/cms/images/cat?width=800' };
  http.pairs[1]!.info = {
    imageUrl: 'https://evil.example/dog.png',
    socials: [{ type: 'twitter', url: 'https://x.com/dog/status/123' }],
  };
  http.images.set('https://cdn.dexscreener.com/cms/images/cat?width=800', await logo(7));
  const deps = testDeps(http);

  const sum = await indexMints([A.mint1, A.mint2, A.pool, 'not-an-address'], deps, {
    maxAgeMs: 0,
    discoveredVia: 'test',
  });
  assert.equal(sum.indexed, 2);
  assert.equal(sum.notMint, 1);
  assert.equal(sum.failed, 1);

  const cat = deps.store.getToken(A.mint1)!;
  assert.equal(cat.program, 'token-2022');
  assert.equal(cat.symbol, 'CAT', 'leading $ stripped');
  assert.equal(cat.metadata_source, 'token-2022');
  const catArt = deps.store.artworksFor(A.mint1);
  assert.equal(catArt[0]!.status, 'hashed');
  assert.equal(catArt[0]!.source, 'dexscreener-icon');
  assert.ok(catArt[0]!.fetched_at);

  const dogArt = deps.store.artworksFor(A.mint2);
  assert.equal(dogArt[0]!.status, 'failed');
  assert.match(dogArt[0]!.error!, /not on the allowlist/);
  assert.match(deps.store.getToken(A.mint2)!.social_links!, /status\/123/);

  assert.equal(deps.store.getToken(A.pool)!.index_status, 'not_mint');
  assert.equal(deps.store.getPair(A.pool)!.mint, A.mint1, 'pair stored for pair-link resolution');

  const cov = deps.store.coverage();
  assert.equal(cov.tokens, 2);
  assert.equal(cov.tokensWithArtwork, 1);
  assert.deepEqual(cov.artworkSources, { 'dexscreener-icon': 1 });
  assert.ok(cov.lastIndexRun);

  // Fresh records are skipped unless forced.
  const again = await indexMints([A.mint1], deps, { maxAgeMs: 3_600_000, discoveredVia: 'test' });
  assert.equal(again.skipped, 1);
});

test('refresh replaces links only for sources that responded and retains the recorded launch claim', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1, { program: 'token-2022', name: 'Cat Coin', symbol: 'CAT' });
  const account = http.accounts.get(A.mint1)!;
  assert.ok(!Array.isArray(account.data) && account.data.parsed?.info);
  const uri = 'https://cdn.pump.fun/cat.json';
  account.data.parsed.info.extensions = [{ extension: 'tokenMetadata', state: { name: 'Cat Coin', uri } }];
  http.pair(A.pair2, A.mint1, 'CAT');
  http.pairs[0]!.info = { socials: [{ type: 'twitter', url: postLink('10001') }] };
  let metadata: { twitter?: string } | null = { twitter: postLink('10002') };
  http.extra = (request) => ({
    status: metadata ? 200 : 503,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(metadata)),
    finalUrl: request.url,
  });
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  const { store } = deps;
  const linked = (id: string) => store.tokensLinkingPost(id).map(({ mint }) => mint);
  store.noteLinkedToken(A.mint1, { name: null, symbol: null, description: null, via: 'launch-watcher' }, [
    postLink('10003'),
  ]);
  await indexMints([A.mint1], deps, refresh);
  assert.deepEqual(linked('10001'), [A.mint1]);
  assert.deepEqual(linked('10002'), [A.mint1]);

  http.pairs[0]!.info = { socials: [{ type: 'twitter', url: postLink('10004') }] };
  metadata = null;
  store.db.exec("DELETE FROM cache WHERE key LIKE 'ds:%'");
  await indexMints([A.mint1], deps, refresh);
  assert.deepEqual(linked('10001'), []);
  assert.deepEqual(linked('10002'), [A.mint1]);
  assert.deepEqual(linked('10004'), [A.mint1]);

  const normalRequest = http.request.bind(http);
  http.request = async (request) => {
    if (request.provider === 'dexscreener') {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('{}'),
        finalUrl: request.url,
      };
    }
    return normalRequest(request);
  };
  metadata = {};
  store.db.exec("DELETE FROM cache WHERE key LIKE 'ds:%'");
  await indexMints([A.mint1], deps, refresh);
  store.refreshSocialLinks(A.mint1, {
    'dexscreener-search': [postLink('10001')],
    'metadata-search': [postLink('10002')],
  });
  assert.deepEqual(linked('10001'), []);
  assert.deepEqual(linked('10002'), []);
  assert.deepEqual(linked('10003'), [A.mint1]);
  assert.deepEqual(linked('10004'), [A.mint1]);
  assert.deepEqual(tokenSocialLinks(store.getToken(A.mint1)), [postLink('10004'), postLink('10003')]);

  http.request = normalRequest;
  http.pairs[0]!.info = {};
  await indexMints([A.mint1], deps, refresh);
  assert.deepEqual(linked('10004'), []);
});

test('artwork revisions cross SQLite connections and a failed refresh preserves the previous hash', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-index-'));
  const dbPath = join(dir, 'index.sqlite');
  const http = new FakeHttp();
  const deps = createDeps(
    { dbPath, rpcUrl: 'https://rpc.test', dexscreenerBase: 'https://api.dexscreener.test', mobulaApiKey: '' },
    http,
  );
  const reader = new Store(dbPath);
  t.after(() => {
    reader.close();
    deps.store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = 'https://cdn.dexscreener.com/cms/images/cat?width=800';
  http.mint(A.mint1);
  http.pair(A.pair2, A.mint1, 'CAT');
  http.pairs[0]!.info = { imageUrl: url };
  http.images.set(url, await logo(7));
  assert.deepEqual(reader.hashedArtworks(), []);
  assert.equal(reader.coverage().artworks, 0);

  await indexMints([A.mint1], deps, refresh);
  const good = reader.hashedArtworks();
  const goodArtwork = deps.store.artworksFor(A.mint1)[0]!;
  const revision = reader.indexRevision();
  assert.equal(good[0]?.exact_sha, goodArtwork.exact_sha);
  assert.equal(reader.coverage().artworks, 1);
  deps.store.cacheSet('provider:unrelated', true, 10_000);
  assert.equal(reader.indexRevision(), revision);
  assert.strictEqual(reader.hashedArtworks(), good);

  http.extra = (request) => ({
    status: 503,
    headers: {},
    body: Buffer.alloc(0),
    finalUrl: request.url,
  });
  const outage = await indexMints([A.mint1], deps, refresh);
  assert.equal(outage.artworksFailed, 1);
  assert.deepEqual(
    { ...deps.store.artworksFor(A.mint1)[0] },
    { ...goodArtwork, error: 'HTTP 503 from cdn.dexscreener.com' },
  );
  assert.strictEqual(reader.hashedArtworks(), good);

  http.extra = null;
  http.images.set(url, await logo(9));
  await indexMints([A.mint1], deps, refresh);
  assert.equal(deps.store.artworksFor(A.mint1)[0]?.error, null);
  assert.notEqual(reader.hashedArtworks()[0]?.exact_sha, goodArtwork.exact_sha);
  deps.store.db.prepare("UPDATE tokens SET index_status = 'heldout' WHERE mint = ?").run(A.mint1);
  assert.deepEqual(reader.hashedArtworks(), []);
  assert.equal(reader.coverage().artworks, 0);
});

test('migration rebuilds exact links from the saved snapshots and removes obsolete post rows', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-index-'));
  const dbPath = join(dir, 'index.sqlite');
  const original = new Store(dbPath);
  original.noteLinkedToken(A.mint1, { name: null, symbol: null, description: null, via: 'launch-watcher' }, [
    postLink('10010'),
  ]);
  original.db.exec('DROP TABLE token_social_sources');
  original.db
    .prepare('INSERT INTO token_post_links(mint, post_id, url) VALUES(?, ?, ?)')
    .run(A.mint1, '10011', postLink('10011'));
  original.close();
  const migrated = new Store(dbPath);
  t.after(() => {
    migrated.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(migrated.tokensLinkingPost('10010')[0]?.mint, A.mint1);
  assert.deepEqual(migrated.tokensLinkingPost('10011'), []);
  migrated.refreshSocialLinks(A.mint1, { dexscreener: [], metadata: [] }, 20);
  migrated.refreshSocialLinks(A.mint1, { dexscreener: [postLink('10011')] }, 10);
  assert.equal(migrated.tokensLinkingPost('10010')[0]?.mint, A.mint1);
  assert.deepEqual(migrated.tokensLinkingPost('10011'), []);
});
