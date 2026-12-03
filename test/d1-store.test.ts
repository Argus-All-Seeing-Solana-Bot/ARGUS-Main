import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { exportD1Index } from '../scripts/export-d1-index.ts';
import { Store } from '../server/src/db.ts';
import { tokenSocialLinks, type ArtworkRow, type TokenRow } from '../server/src/store-types.ts';
import { D1Store, type D1StoreDatabase, type D1StoreStatement } from '../workers/argus-api/src/d1-store.ts';

const migration = readFileSync(new URL('../workers/argus-api/migrations/0001_store.sql', import.meta.url), 'utf8');
const mint = 'So11111111111111111111111111111111111111112';
const previousPost = 'https://x.com/old/status/12345';
const indexedPost = 'https://x.com/new/status/54321';
const token: Omit<TokenRow, 'first_indexed_at' | 'refreshed_at'> = {
  mint,
  program: null,
  name: "Argus's token",
  symbol: 'ARG',
  decimals: 6,
  metadata_uri: null,
  metadata_source: null,
  index_status: 'ok',
  index_error: null,
  discovered_via: 'test',
};
const artwork: Omit<ArtworkRow, 'id'> = {
  mint,
  source: 'onchain-metadata',
  url: 'https://example.com/image.jpg',
  status: 'hashed',
  error: null,
  width: 10,
  height: 10,
  exact_sha: 'abc',
  phash_full: 'def',
  dhash_full: null,
  phash_center: null,
  dhash_center: null,
  low_detail: 0,
  thumb: 'data:image/webp;base64,abc',
  fetched_at: '2026-01-01T00:00:00.000Z',
};

function sqliteD1(t: TestContext) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(migration);
  t.after(() => sql.close());
  const queries: string[] = [];
  let afterCommitFailure = false;
  let cacheUnavailable = false;
  function prepare(query: string): D1StoreStatement {
    function create(values: (string | number | null)[]): D1StoreStatement {
      function rows<T>() {
        if (cacheUnavailable && query.includes('cache')) throw new Error('D1 cache unavailable');
        assert.ok(values.length <= 100, 'D1 allows at most 100 SQL parameters');
        queries.push(query);
        return sql.prepare(query).all(...values) as T[];
      }
      return {
        bind: (...params) => create(params),
        first: async <T>() => rows<T>()[0] ?? null,
        all: async <T>() => ({ success: true, results: rows<T>() }),
        run: async () => ({ success: true, results: rows() }),
      };
    }
    return create([]);
  }
  const database: D1StoreDatabase = {
    prepare,
    async batch<T>(statements: D1StoreStatement[]) {
      sql.exec('BEGIN IMMEDIATE');
      const results = [];
      try {
        for (const statement of statements) results.push(await statement.all<T>());
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
      if (afterCommitFailure) throw new Error('D1 response lost after commit');
      return results;
    },
  };
  return {
    sql,
    database,
    queries,
    store: new D1Store(database),
    loseBatchResponse(value: boolean) {
      afterCommitFailure = value;
    },
    disableCache(value: boolean) {
      cacheUnavailable = value;
    },
  };
}

test('D1 social snapshots replace both reverse indexes and reject stale source observations', async (t) => {
  const { store, database } = sqliteD1(t);
  await store.upsertToken(token);
  await store.refreshSocialLinks(mint, { 'metadata-search': [previousPost, 'https://x.com/old'] }, 20);
  const restart = new D1Store(database);
  assert.deepEqual(await restart.tokensLinkingProfile('OLD', 10), [mint]);
  assert.equal((await restart.tokensLinkingPost('12345'))[0]?.url, previousPost);
  const filler = Array.from({ length: 25 }, (_, index) => `https://example.com/social/${index}`);
  await restart.refreshSocialLinks(
    mint,
    {
      'metadata-search': [previousPost],
      metadata: [...filler, indexedPost, 'https://twitter.com/NEw', 'https://x.com.evil/new'],
    },
    30,
  );
  await store.refreshSocialLinks(mint, { metadata: [previousPost] }, 29);
  assert.deepEqual(await store.tokensLinkingProfile('old', 10), []);
  assert.deepEqual(await store.tokensLinkingPost('12345'), []);
  assert.deepEqual(await store.tokensLinkingProfile('new', 10), [mint]);
  assert.equal((await store.tokensLinkingPost('54321'))[0]?.url, indexedPost);
  assert.deepEqual(tokenSocialLinks(await store.getToken(mint)), filler.slice(0, 20));
});

test('D1 social source and reverse index changes roll back together when a write fails', async (t) => {
  const { sql, store } = sqliteD1(t);
  await store.upsertToken(token);
  await store.refreshSocialLinks(mint, { metadata: [previousPost, 'https://x.com/old'] }, 1);
  const revision = await store.indexRevision();
  sql.exec(
    "CREATE TRIGGER reject_test_profile BEFORE INSERT ON token_profile_links WHEN NEW.handle = 'new' BEGIN SELECT RAISE(ABORT, 'write failed'); END",
  );
  await assert.rejects(
    store.refreshSocialLinks(mint, { metadata: [indexedPost, 'https://x.com/new'] }, 2),
    /write failed/,
  );
  assert.equal(await store.indexRevision(), revision);
  assert.deepEqual(await store.tokensLinkingProfile('old', 10), [mint]);
  assert.deepEqual(await store.tokensLinkingPost('54321'), []);
  assert.deepEqual(tokenSocialLinks(await store.getToken(mint)), [previousPost, 'https://x.com/old']);
});

test('D1 retry of an ambiguously acknowledged watcher update keeps earlier post links and avoids duplicates', async (t) => {
  const { store, database, loseBatchResponse } = sqliteD1(t);
  const launch = { name: token.name, symbol: '$ARG', description: null, via: 'launch-watcher' };
  await store.noteLinkedToken(mint, launch, [previousPost, 'https://twitter.com/Old']);
  loseBatchResponse(true);
  await assert.rejects(
    store.noteLinkedToken(mint, launch, [indexedPost, 'https://x.com/new/status/12345', 'https://x.com/New']),
    /after commit/,
  );
  loseBatchResponse(false);
  const restarted = new D1Store(database);
  const revision = await restarted.indexRevision();
  await restarted.noteLinkedToken(mint, launch, [indexedPost, 'https://x.com/new/status/12345', 'https://x.com/New']);
  assert.equal(await restarted.indexRevision(), revision);
  assert.equal((await restarted.tokensLinkingPost('12345'))[0]?.url, previousPost);
  assert.equal((await restarted.tokensLinkingPost('54321'))[0]?.url, indexedPost);
  assert.deepEqual(await restarted.tokensLinkingProfile('new', 10), [mint]);
  assert.equal((await restarted.getToken(mint))?.symbol, 'ARG');
});

test('D1 cache batches preserve null, skip oversized UTF-8 data and tolerate cache errors', async (t) => {
  const { store, disableCache } = sqliteD1(t);
  const keys = Array.from({ length: 101 }, (_, index) => `key:${index}`);
  await store.cacheSetMany([
    ...keys.map((key) => ({ key, value: null, ttlMs: 120_000 })),
    { key: 'too-big', value: 'à'.repeat(1_000_000), ttlMs: 120_000 },
    { key: 'stale', value: { result: true }, ttlMs: -120_000 },
  ]);
  const entries = await store.cacheGetMany([...keys, 'too-big', 'stale']);
  assert.equal(entries.size, keys.length);
  assert.equal(entries.get(keys[100]!), null);
  await store.purgeExpiredCache();
  assert.equal(await store.cacheGet('too-big'), undefined);
  disableCache(true);
  assert.deepEqual(await store.cacheGetMany(keys), new Map());
  assert.equal(await store.cacheGet(keys[0]!), undefined);
  await store.cacheSet('new-key', true, 30_000);
});

test('D1 artwork coverage, thumbnail and hash cache reflect successful refreshes and keep prior hashes after a failure', async (t) => {
  const { store } = sqliteD1(t);
  await store.upsertToken(token);
  assert.deepEqual(await store.hashedArtworks(), []);
  const run = await store.startRun('test', 1);
  await store.upsertArtwork(artwork);
  await store.finishRun(run, { indexed: 1, skipped: 0, failed: 0 });
  const revision = await store.indexRevision();
  await store.recordArtworkFailure({ ...artwork, status: 'fetch_failed', error: 'offline', thumb: null }, true);
  assert.equal((await store.hashedArtworks())[0]?.exact_sha, 'abc');
  assert.equal(await store.artworkThumb(mint), artwork.thumb);
  assert.equal((await store.artworksFor(mint))[0]?.error, 'offline');
  assert.equal(await store.indexRevision(), revision);
  const coverage = await store.coverage();
  assert.equal(coverage.tokens, 1);
  assert.equal(coverage.tokensWithArtwork, 1);
  assert.equal(coverage.artworks, 1);
  assert.ok(coverage.lastIndexRun);
  await store.upsertToken({ ...token, index_status: 'failed' });
  assert.deepEqual(await store.hashedArtworks(), []);
});

test('new D1Store instances reuse artwork scans for the same database revision and refresh token timestamps', async (t) => {
  const { database, queries, store } = sqliteD1(t);
  const oldTime = '2026-01-01T00:00:00.000Z';
  const newTime = '2026-12-01T00:00:00.000Z';
  await store.upsertToken(token, oldTime);
  await store.upsertArtwork(artwork);
  assert.equal((await store.hashedArtworks())[0]?.exact_sha, 'abc');
  assert.equal((await store.coverage()).newestRefresh, oldTime);

  const next = new D1Store(database);
  await next.upsertToken(token, newTime);
  assert.equal((await next.coverage()).newestRefresh, newTime);
  assert.equal((await next.hashedArtworks())[0]?.exact_sha, 'abc');
  const scans = () =>
    queries.filter((query) => query.includes('a.exact_sha') || query.includes('COUNT(DISTINCT a.mint)'));
  assert.equal(scans().length, 2);

  await next.upsertArtwork({ ...artwork, exact_sha: 'next' });
  assert.equal((await store.hashedArtworks())[0]?.exact_sha, 'next');
  assert.equal((await store.coverage()).artworks, 1);
  assert.equal(scans().length, 4);

  const isolated = sqliteD1(t).store;
  await isolated.upsertToken(token);
  await isolated.upsertArtwork({ ...artwork, exact_sha: 'isolated' });
  assert.equal((await isolated.hashedArtworks())[0]?.exact_sha, 'isolated');
});

test('D1 index seed copies durable records from a SQLite snapshot without copying cache values', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'argus-index-seed-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'source.sqlite');
  const source = new Store(path);
  try {
    const output = join(directory, 'seed.sql');
    source.upsertToken({ ...token, discovered_via: 'file:/private/user/local-index-input' });
    source.upsertArtwork(artwork);
    source.refreshSocialLinks(mint, { metadata: [indexedPost, 'https://x.com/new'] }, 1);
    const run = source.startRun('file:/private/user/local-index-input', 1);
    source.finishRun(run, { indexed: 1, skipped: 0, failed: 0 });
    source.cacheSet('private-test-cache', 'never export this', 1_000_000);
    const counts = exportD1Index(path, output);
    assert.equal(counts.tokens, 1);
    assert.equal(counts.token_social_sources, 1);
    const seed = readFileSync(output, 'utf8');
    assert.doesNotMatch(seed, /private-test-cache|never export this|local-index-input/);
    const { sql, store } = sqliteD1(t);
    sql.exec(seed);
    assert.equal((await store.getTokens([mint])).get(mint)?.name, token.name);
    assert.equal((await store.getToken(mint))?.discovered_via, 'file');
    assert.equal((await store.coverage()).lastIndexRun, source.coverage().lastIndexRun);
    assert.equal((await store.tokensLinkingPost('54321'))[0]?.url, indexedPost);
    assert.deepEqual(await store.tokensLinkingProfile('new', 10), [mint]);
    assert.equal(await store.artworkThumb(mint), artwork.thumb);
    await store.refreshSocialLinks(mint, { dexscreener: [previousPost] }, 2);
    assert.equal((await store.tokensLinkingPost('54321'))[0]?.url, indexedPost);
    assert.throws(() => exportD1Index(path, output), /EEXIST/);
  } finally {
    source.close();
  }
});
