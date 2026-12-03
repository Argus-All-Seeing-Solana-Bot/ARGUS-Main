import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchBackfill, LaunchCoverage } from '../workers/launch-watcher/src/backfill.ts';
import { launchFromToken, type Launch } from '../workers/launch-watcher/src/parse.ts';
import { A, gate } from './helpers.ts';

const START = Date.parse('2026-11-29T23:40:00Z');
const RESUMED = START + 60_000;
const READY = RESUMED + 15_000;
const token = {
  address: A.mint1,
  chainId: 'solana:solana',
  createdAt: new Date(START + 20_000).toISOString(),
};
const launch = launchFromToken(token)!;

class CoverageFixture {
  private storage = new Map<string, unknown>();
  enqueued: Launch[] = [];
  fail: 'before' | 'after' | null = null;

  get<T>(key: string) {
    return structuredClone(this.storage.get(key)) as T | undefined;
  }

  put<T>(key: string, value: T) {
    this.storage.set(key, structuredClone(value));
  }

  coverage(load: ConstructorParameters<typeof LaunchCoverage>[1]['load']) {
    return new LaunchCoverage(this, {
      load,
      enqueue: (launch) => this.enqueued.push(launch),
      transaction: (run) => {
        const state = structuredClone(this.storage);
        const count = this.enqueued.length;
        const result = run();
        if (this.fail === 'before') {
          this.storage = state;
          this.enqueued.length = count;
        }
        if (this.fail) throw new Error('transaction outcome was lost');
        return result;
      },
    });
  }
}

function disconnected(coverage: LaunchCoverage) {
  coverage.observe('first', START);
  coverage.observe('second', RESUMED);
}

test('a stream restart persists the missing interval and schedules one bounded request', async () => {
  const fixture = new CoverageFixture();
  fixture.coverage(async () => assert.fail('the original object has stopped')).observe('first', START);
  let requests = 0;
  const restarted = fixture.coverage(async (interval) => {
    requests++;
    assert.deepEqual(interval, { from: START - 30_000, to: RESUMED });
    return { launches: [launch], limited: false };
  });
  restarted.observe('second', RESUMED);
  restarted.observe('second', RESUMED + 10_000);
  assert.equal(restarted.status().checkpointAt, RESUMED);
  assert.deepEqual(restarted.status().pending, { from: START - 30_000, to: RESUMED, retries: 0 });
  await restarted.recover(READY - 1);
  assert.equal(requests, 0);
  await restarted.recover(READY, () => READY);
  assert.deepEqual(fixture.enqueued, [launch]);
  assert.equal(restarted.status().latest?.result, 'backfilled');
  assert.equal(restarted.status().pending, null);
});

test('reconnect gaps above the repair window remain visible after a successful partial recovery', async () => {
  const fixture = new CoverageFixture();
  const resumed = START + 30 * 60_000;
  const coverage = fixture.coverage(async (interval) => {
    assert.deepEqual(interval, { from: resumed - 10 * 60_000, to: resumed });
    return { launches: [], limited: false };
  });
  coverage.observe('first', START);
  coverage.observe('second', resumed);
  await coverage.recover(resumed + 15_000);
  assert.equal(coverage.status().latest?.result, 'limited');
  assert.equal(coverage.status().latest?.checkedFrom, resumed - 10 * 60_000);
  assert.equal(coverage.status().limitedGaps, 1);
});

test('a stale backfill response cannot complete a newer gap after a replacement takes ownership', async (t) => {
  const fixture = new CoverageFixture();
  const started = gate();
  const reply = gate();
  t.after(reply.resolve);
  const old = fixture.coverage(async () => {
    started.resolve();
    await reply.promise;
    return { launches: [launch], limited: false };
  });
  disconnected(old);
  const pending = old.recover(READY);
  await started.promise;
  const replacement = fixture.coverage(async () => ({ launches: [], limited: false }));
  replacement.observe('third', READY + 1_000);
  reply.resolve();
  await pending;
  assert.equal(fixture.enqueued.length, 0);
  assert.equal(replacement.status().pending?.to, READY + 1_000);
  assert.equal(replacement.status().latest, null);
});

test('ambiguous remote reads retry across restarts and expose an unresolved gap after three failures', async () => {
  const fixture = new CoverageFixture();
  let attempts = 0;
  const unavailable = async () => {
    attempts++;
    throw new Error('remote response was lost');
  };
  disconnected(fixture.coverage(unavailable));
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = READY + attempt * 30_000;
    const coverage = fixture.coverage(unavailable);
    await coverage.recover(now, () => now);
    assert.equal(coverage.status().pending?.retries, attempt < 2 ? attempt + 1 : undefined);
  }
  const restarted = fixture.coverage(unavailable);
  await restarted.recover(READY + 120_000);
  assert.equal(attempts, 3);
  assert.equal(restarted.status().latest?.result, 'unavailable');
  assert.equal(restarted.status().limitedGaps, 1);
});

test('post-reply local failures retry only if the launch queue transaction rolled back', async () => {
  for (const boundary of ['before', 'after'] as const) {
    const fixture = new CoverageFixture();
    let requests = 0;
    const load = async () => {
      requests++;
      return { launches: [launch], limited: false };
    };
    const old = fixture.coverage(load);
    disconnected(old);
    fixture.fail = boundary;
    await assert.rejects(old.recover(READY), /transaction outcome was lost/);
    assert.equal(fixture.enqueued.length, boundary === 'before' ? 0 : 1);
    fixture.fail = null;
    const restarted = fixture.coverage(load);
    await restarted.recover(READY + 1);
    assert.equal(requests, boundary === 'before' ? 2 : 1);
    assert.deepEqual(fixture.enqueued, [launch]);
    assert.equal(restarted.status().latest?.result, 'backfilled');
  }
});

test('dropped live launches schedule recovery even while the stream stays connected', () => {
  const fixture = new CoverageFixture();
  const coverage = fixture.coverage(async () => ({ launches: [], limited: false }));
  coverage.observe('first', START);
  coverage.reportDropped(START + 15_000, START + 20_000);
  assert.deepEqual(coverage.status().pending, { from: START - 15_000, to: START + 20_000, retries: 0 });
});

test('backfill uses the dated, capped Solana Pulse view and rejects rows outside it', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    assert.equal(input, 'https://api.mobula.io/api/2/pulse');
    assert.equal(init?.method, 'POST');
    assert.equal(init.redirect, 'manual');
    assert.equal(new Headers(init.headers).get('authorization'), 'fixture');
    const { assetMode, views } = JSON.parse(String(init.body));
    assert.equal(assetMode, true);
    assert.equal(views[0].model, 'new');
    assert.equal(views[0].limit, 100);
    assert.deepEqual(views[0].chainId, ['solana:solana']);
    assert.deepEqual(views[0].filters.created_at, {
      gte: new Date(START).toISOString(),
      lte: new Date(RESUMED).toISOString(),
    });
    const data = [{ token }, token, { ...token, address: A.mint2, createdAt: new Date(RESUMED + 1).toISOString() }];
    return Response.json({ type: 'sync', payload: { [views[0].name]: { data } } });
  };
  const result = await fetchBackfill({ from: START, to: RESUMED }, 'fixture', fetcher);
  assert.deepEqual(result, { launches: [launch], limited: true });
  await assert.rejects(
    fetchBackfill({ from: START, to: RESUMED }, 'fixture', async () => Response.json({ data: [] })),
    /requested view/,
  );
});

test('a full Pulse page indicates a coverage limit even when every returned row is usable', async () => {
  const result = await fetchBackfill({ from: START, to: RESUMED }, 'fixture', async (_input, init) => {
    const { views } = JSON.parse(String(init?.body));
    return Response.json({ [views[0].name]: { data: Array<unknown>(100).fill(token) } });
  });
  assert.deepEqual(result, { launches: [launch], limited: true });
});
