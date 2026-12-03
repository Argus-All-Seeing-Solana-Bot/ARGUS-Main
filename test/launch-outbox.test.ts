import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { launchValues, UPSERT_LAUNCH } from '../workers/launch-watcher/src/launch-store.ts';
import { LaunchOutbox } from '../workers/launch-watcher/src/outbox.ts';
import type { LaunchMetadata } from '../workers/launch-watcher/src/metadata.ts';
import type { Launch } from '../workers/launch-watcher/src/parse.ts';
import { A, gate } from './helpers.ts';

const POST_ID = '2127174562173636652';
const POST = `https://x.com/argus/status/${POST_ID}`;
const URI = 'https://ipfs.io/ipfs/QmMeta';
const META: LaunchMetadata = {
  twitter: POST,
  website: null,
  telegram: null,
  description: 'A launch',
  image: null,
};

function launch(mint = A.mint1, patch: Partial<Launch> = {}): Launch {
  return {
    mint,
    name: 'Argus',
    symbol: 'ARG',
    logo: null,
    description: null,
    source: 'pumpfun',
    deployer: null,
    createdAt: null,
    metadataUri: null,
    twitter: null,
    website: null,
    telegram: null,
    ...patch,
  };
}

class Kv {
  private readonly data = new Map<string, unknown>();
  failDelete = false;

  get<T>(key: string): T | undefined {
    return structuredClone(this.data.get(key)) as T | undefined;
  }

  list<T>({ prefix, end, limit }: { prefix: string; end?: string; limit: number }): [string, T][] {
    const keys = [...this.data.keys()].sort().filter((key) => key.startsWith(prefix) && (!end || key < end));
    return keys.slice(0, limit).map((key) => [key, this.get<T>(key)!]);
  }

  put<T>(key: string, value: T): void {
    this.data.set(key, structuredClone(value));
  }

  delete(key: string): boolean {
    if (this.failDelete) throw new Error('local ack write failed');
    return this.data.delete(key);
  }
}

function d1(t: { after: (fn: () => void) => unknown }) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../workers/launch-watcher/schema.sql', import.meta.url), 'utf8'));
  const upsert = db.prepare(UPSERT_LAUNCH);
  return {
    get: (mint = A.mint1) => db.prepare('SELECT * FROM launches WHERE mint = ?').get(mint),
    async write(launches: Launch[], now: number) {
      db.exec('BEGIN');
      try {
        for (const l of launches) upsert.run(...launchValues(l, now));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function outbox(
  kv: Kv,
  writeLaunches: (launches: Launch[], now: number) => Promise<void>,
  overrides: Partial<ConstructorParameters<typeof LaunchOutbox>[1]> = {},
) {
  return new LaunchOutbox(kv, {
    writeLaunches,
    loadMetadata: async () => META,
    flush: async () => {},
    ...overrides,
  });
}

test('a replacement object drains launches captured before a crash, after the bucket closes', async (t) => {
  const kv = new Kv();
  const db = d1(t);
  outbox(kv, db.write).enqueue(launch(), 10_000);
  const restarted = outbox(kv, db.write);
  assert.deepEqual(restarted.pending(12_000), {
    queued: 1,
    queuedIsLowerBound: false,
    oldestQueuedAgeMs: 4_000,
  });
  assert.equal((await restarted.drain(11_999)).recorded, 0);
  assert.equal((await restarted.drain(12_000)).recorded, 1);
  assert.equal(restarted.pending().queued, 0);
  assert.equal(restarted.pending().oldestQueuedAgeMs, null);
  assert.equal(db.get()?.recorded_at, 12_000);
});

test('a crash before local durability cannot send an unconfirmed launch to D1', async (t) => {
  const kv = new Kv();
  const db = d1(t);
  const first = outbox(kv, db.write, {
    flush: async () => {
      throw new Error('local durability unavailable');
    },
  });
  first.enqueue(launch(), 10_000);
  await assert.rejects(first.drain(12_000), /local durability unavailable/);
  assert.equal(db.get(), undefined);
  assert.equal((await outbox(kv, db.write).drain(13_000)).recorded, 1);
});

test('a definite D1 failure keeps the batch available for another object', async (t) => {
  const kv = new Kv();
  const db = d1(t);
  const first = outbox(kv, async () => {
    throw new Error('D1 unavailable');
  });
  first.enqueue(launch(), 10_000);
  await assert.rejects(first.drain(12_000), /D1 unavailable/);
  assert.equal(first.pending().queued, 1);
  assert.equal(db.get(), undefined);
  assert.equal((await outbox(kv, db.write).drain(13_000)).recorded, 1);
});

test('an ambiguous D1 reply keeps pending data and replays without changing the first recorded time', async (t) => {
  const kv = new Kv();
  const db = d1(t);
  const first = outbox(kv, async (rows, now) => {
    await db.write(rows, now);
    throw new Error('D1 response disappeared after commit');
  });
  first.enqueue(launch(A.mint1, { twitter: POST }), 10_000);
  await assert.rejects(first.drain(12_000), /after commit/);
  assert.equal(first.pending().queued, 1);
  assert.equal(db.get()?.post_id, POST_ID);
  assert.equal((await outbox(kv, db.write).drain(14_000)).recorded, 1);
  assert.equal(db.get()?.recorded_at, 12_000);
});

test('a post-ack local delete failure keeps the batch and safely repeats the D1 write', async (t) => {
  const kv = new Kv();
  const db = d1(t);
  const first = outbox(kv, db.write);
  first.enqueue(launch(), 10_000);
  kv.failDelete = true;
  await assert.rejects(first.drain(12_000), /local ack write failed/);
  assert.equal(first.pending().queued, 1);
  kv.failDelete = false;
  assert.equal((await outbox(kv, db.write).drain(20_000)).recorded, 1);
  assert.equal(db.get()?.recorded_at, 12_000);
});

test('an uncertain local flush after the acknowledged delete does not recreate the batch', async (t) => {
  const kv = new Kv();
  const db = d1(t);
  let flushes = 0;
  const first = outbox(kv, db.write, {
    flush: async () => {
      if (++flushes === 2) throw new Error('local response lost after delete');
    },
  });
  first.enqueue(launch(), 10_000);
  await assert.rejects(first.drain(12_000), /local response lost/);
  assert.equal((await outbox(kv, db.write).drain(20_000)).recorded, 0);
  assert.equal(db.get()?.recorded_at, 12_000);
});

test(
  'a stale drain after ownership loss cannot acknowledge a replacement’s newer retry state',
  { timeout: 5_000 },
  async (t) => {
    const kv = new Kv();
    const db = d1(t);
    const started = gate();
    const release = gate();
    t.after(release.resolve);
    const old = outbox(kv, async (rows, now) => {
      started.resolve();
      await release.promise;
      await db.write(rows, now);
    });
    old.enqueue(launch(), 10_000);
    old.enqueue(launch(A.mint2, { metadataUri: URI }), 10_001);
    const oldDrain = old.drain(12_000);
    await started.promise;
    const replacement = outbox(kv, db.write, { loadMetadata: async () => null });
    assert.equal((await replacement.drain(13_000)).recorded, 1);
    assert.equal(replacement.pending().queued, 1);
    release.resolve();
    assert.equal((await oldDrain).recorded, 0);
    assert.equal(replacement.pending().queued, 1);
    assert.equal((await replacement.drain(20_000)).recorded, 0);
    const later = outbox(kv, db.write, {
      loadMetadata: async (_uri, attempt) => {
        assert.equal(attempt, 1);
        return META;
      },
    });
    assert.equal((await later.drain(21_000)).recorded, 1);
    assert.equal(db.get(A.mint2)?.post_id, POST_ID);
    assert.equal(later.pending().queued, 0);
  },
);

test('metadata retries are durable and stop after three attempts', async (t) => {
  const kv = new Kv();
  const db = d1(t);
  const seen: number[] = [];
  const overrides = {
    loadMetadata: async (_: string, attempt: number) => {
      seen.push(attempt);
      return null;
    },
  };
  outbox(kv, db.write, overrides).enqueue(launch(A.mint1, { metadataUri: URI }), 10_000);
  assert.equal((await outbox(kv, db.write, overrides).drain(12_000)).recorded, 0);
  assert.equal((await outbox(kv, db.write, overrides).drain(20_000)).recorded, 0);
  assert.equal((await outbox(kv, db.write, overrides).drain(28_000)).metadataFailed, 1);
  assert.deepEqual(seen, [0, 1, 2]);
  assert.equal(db.get()?.metadata_uri, URI);
});

test('a replay can fill a missing post link while preserving the first known claim', async (t) => {
  const db = d1(t);
  await db.write([launch(A.mint1, { twitter: 'https://x.com/argus' })], 10_000);
  await db.write([launch(A.mint1, { twitter: POST })], 12_000);
  await db.write([launch(A.mint1, { twitter: 'https://x.com/argus/status/99999' })], 14_000);
  assert.equal(db.get()?.twitter, POST);
  assert.equal(db.get()?.post_id, POST_ID);
  assert.equal(db.get()?.recorded_at, 10_000);
});
