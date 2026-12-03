import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import type { KolIdentity } from '../shared/types.ts';
import { MAX_KOL_DIRECTORY_ENTRIES } from '../shared/kol-identity.ts';
import directory, { type Env } from '../workers/kol-directory/src/index.ts';

type Value = string | number | null;

class LocalStatement {
  readonly db: DatabaseSync;
  readonly sql: string;
  readonly values: Value[];

  constructor(db: DatabaseSync, sql: string, values: Value[] = []) {
    this.db = db;
    this.sql = sql;
    this.values = values;
  }

  bind(...values: Value[]) {
    return new LocalStatement(this.db, this.sql, values);
  }

  async all<T>() {
    return { success: true, results: this.db.prepare(this.sql).all(...this.values) as T[] };
  }

  run() {
    this.db.prepare(this.sql).run(...this.values);
  }
}

function harness(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const migration of ['0001_kol_directory.sql', '0002_kol_avatars.sql']) {
    db.exec(readFileSync(new URL(`../workers/kol-directory/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  const env = {
    ARGUS_KOL_DIRECTORY_TOKEN: 'reader',
    ARGUS_KOL_IMPORT_TOKEN: 'importer',
    DB: {
      prepare: (sql) => new LocalStatement(db, sql),
      async batch(statements: LocalStatement[]) {
        db.exec('BEGIN');
        try {
          for (const statement of statements) statement.run();
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return statements.map(() => ({ success: true }));
      },
    },
  } satisfies Env;
  const read = (token?: string) =>
    directory.fetch(
      new Request('https://directory.example/v1/kols', {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
      env,
    );
  const put = (kols: unknown[], token = 'importer', source = 'Approved fixture') =>
    directory.fetch(
      new Request('https://directory.example/v1/kols', {
        method: 'PUT',
        body: JSON.stringify({ source, kols }),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      }),
      env,
    );
  return { db, env, read, put };
}

const alpha = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function wallet(index: number) {
  const value = index + 256;
  return `${'1'.repeat(30)}${alpha[Math.floor(value / 58)]}${alpha[value % 58]}`;
}

function identity(index: number): KolIdentity {
  return { wallet: wallet(index), name: `Approved trader ${index}`, xHandle: `trader${index}`, avatarUrl: null };
}

async function thumbnail(color: string, width = 24, lossless = false) {
  const bytes = await sharp({ create: { width, height: 24, channels: 4, background: color } })
    .webp({ lossless })
    .toBuffer();
  return { bytes, data: `data:image/webp;base64,${bytes.toString('base64')}` };
}

test('KOL directory separates read and import credentials', async (t) => {
  const { read, put, env } = harness(t);
  assert.equal((await read()).status, 401);
  assert.equal((await read('importer')).status, 401);
  assert.equal((await put([identity(0)], 'reader')).status, 401);
  env.ARGUS_KOL_IMPORT_TOKEN = 'reader';
  assert.equal((await put([identity(0)], 'reader')).status, 401);
  assert.deepEqual(await (await read('reader')).json(), { kols: [] });
});

test('an approved KOL import adds and updates by wallet without clearing unlisted entries', async (t) => {
  const { db, read, put } = harness(t);
  const first = { ...identity(0), xHandle: '@trader0', avatarUrl: 'https://pbs.twimg.com/profile_images/sample.png' };
  assert.deepEqual(await (await put([first, identity(1)])).json(), { imported: 2 });
  const changed = { ...identity(0), name: 'Updated name', xHandle: null };
  assert.equal((await put([changed])).status, 200);
  assert.deepEqual(await (await read('reader')).json(), {
    kols: [{ ...changed, xHandle: 'trader0', avatarUrl: first.avatarUrl }, identity(1)],
  });
  assert.equal(db.prepare('SELECT source FROM kols WHERE wallet = ?').get(first.wallet)?.source, 'Approved fixture');
});

test('roster import validates the whole request before writing', async (t) => {
  const { read, put } = harness(t);
  assert.equal((await put([identity(0), identity(0)])).status, 400);
  assert.equal((await put([identity(0), { ...identity(1), wallet: 'invalid' }])).status, 400);
  assert.equal(
    (await put([identity(0), { ...identity(1), avatarUrl: 'https://name:password@example.org/avatar' }])).status,
    400,
  );
  assert.equal((await put([identity(0)], 'importer', '')).status, 400);
  assert.deepEqual(await (await read('reader')).json(), { kols: [] });
});

test('oversized directory imports receive 413 whether or not a length was declared', async (t) => {
  const { env, read } = harness(t);
  const headers = { authorization: 'Bearer importer', 'content-type': 'application/json' };
  const declared = await directory.fetch(
    new Request('https://directory.example/v1/kols', {
      method: 'PUT',
      headers: { ...headers, 'content-length': '2000001' },
      body: '{}',
    }),
    env,
  );
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new Uint8Array(2_000_001)),
    cancel() {
      cancelled = true;
    },
  });
  const options: RequestInit & { duplex: 'half' } = { method: 'PUT', headers, body, duplex: 'half' };
  const streamed = await directory.fetch(new Request('https://directory.example/v1/kols', options), env);
  assert.equal(declared.status, 413);
  assert.equal(streamed.status, 413);
  assert.ok(cancelled);
  assert.deepEqual(await (await read('reader')).json(), { kols: [] });
});

test('the capacity limit rolls back an import and never truncates the roster', async (t) => {
  const { db, read, put } = harness(t);
  const insert = db.prepare(
    "INSERT INTO kols(wallet, name, source, updated_at) VALUES (?, ?, 'fixture', '2026-12-01')",
  );
  for (let i = 0; i < MAX_KOL_DIRECTORY_ENTRIES; i++) insert.run(wallet(i), identity(i).name);
  const original = identity(0);
  const attempt = await put([{ ...original, name: 'Should roll back' }, identity(MAX_KOL_DIRECTORY_ENTRIES)]);
  assert.equal(attempt.status, 409);
  const data = (await (await read('reader')).json()) as { kols: KolIdentity[] };
  assert.equal(data.kols.length, MAX_KOL_DIRECTORY_ENTRIES);
  assert.equal(data.kols.find((kol) => kol.wallet === original.wallet)?.name, original.name);
  insert.run(wallet(MAX_KOL_DIRECTORY_ENTRIES), 'Unexpected direct write');
  assert.equal((await read('reader')).status, 503);
});

test('uploaded avatars are versioned, compact in the roster, and require directory credentials', async (t) => {
  const { env, read, put } = harness(t);
  const kol = identity(0);
  const initial = await thumbnail('#7258dc');
  const replacement = await thumbnail('#87c24a88', 24, true);
  const roster = async () => ((await (await read('reader')).json()) as { kols: KolIdentity[] }).kols;
  assert.equal((await put([{ ...kol, avatarData: initial.data }])).status, 200);
  const [record] = await roster();
  assert.match(record!.avatarUrl!, new RegExp(`^https://directory.example/v1/kols/${kol.wallet}/avatar\\?v=`));
  assert.deepEqual(Object.keys(record!).sort(), ['avatarUrl', 'name', 'wallet', 'xHandle']);

  const avatar = (url: string, token?: string) =>
    directory.fetch(new Request(url, { headers: token ? { authorization: `Bearer ${token}` } : {} }), env);
  assert.equal((await avatar(record!.avatarUrl!)).status, 401);
  assert.equal((await avatar(record!.avatarUrl!, 'importer')).status, 401);
  assert.equal((await avatar(`https://directory.example/v1/kols/${wallet(1)}/avatar`, 'reader')).status, 404);
  assert.equal((await avatar('https://directory.example/v1/kols/invalid/avatar', 'reader')).status, 404);
  const response = await avatar(record!.avatarUrl!, 'reader');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), initial.bytes);

  await put([{ ...kol, name: 'Updated name' }]);
  assert.equal((await roster())[0]!.avatarUrl, record!.avatarUrl);
  await put([{ ...kol, avatarData: initial.data }]);
  assert.equal((await roster())[0]!.avatarUrl, record!.avatarUrl);
  await put([{ ...kol, avatarData: replacement.data }]);
  const newUrl = (await roster())[0]!.avatarUrl!;
  assert.notEqual(newUrl, record!.avatarUrl);
  assert.deepEqual(Buffer.from(await (await avatar(newUrl, 'reader')).arrayBuffer()), replacement.bytes);
});

test('a malformed or overlarge thumbnail rejects the entire import', async (t) => {
  const { read, put } = harness(t);
  const valid = await thumbnail('#7258dc');
  const overwide = await thumbnail('#7258dc', 257);
  const corrupt = Buffer.from(valid.bytes);
  corrupt.writeUInt32LE(999_999, 4);
  for (const avatarData of [
    'data:image/png;base64,AAAA',
    'data:image/webp;base64,!@#',
    `data:image/webp;base64,${corrupt.toString('base64')}`,
    `data:image/webp;base64,${'A'.repeat(8192)}`,
    overwide.data,
  ]) {
    assert.equal((await put([identity(0), { ...identity(1), avatarData }])).status, 400);
  }
  assert.deepEqual(await (await read('reader')).json(), { kols: [] });
});
