import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexMints } from '../server/src/indexer.ts';
import { FakeHttp, testDeps, logo, A } from './helpers.ts';

test('indexer: mints are indexed with artwork; pools and junk are rejected; failures are recorded', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1, { program: 'token-2022', name: 'Cat Coin', symbol: '$CAT' });
  http.mint(A.mint2);
  http.pool(A.pool, A.mint1, 'CAT');
  http.pair(A.pair2, A.mint2, 'DOG');
  http.pairs[0]!.info = { imageUrl: 'https://cdn.dexscreener.com/cms/images/cat?width=800' };
  http.pairs[1]!.info = { imageUrl: 'https://evil.example/dog.png', socials: [{ type: 'twitter', url: 'https://x.com/dog/status/123' }] };
  http.images.set('https://cdn.dexscreener.com/cms/images/cat?width=800', await logo(7));
  const deps = testDeps(http);

  const sum = await indexMints([A.mint1, A.mint2, A.pool, 'not-an-address'], deps, { maxAgeMs: 0, discoveredVia: 'test' });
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
