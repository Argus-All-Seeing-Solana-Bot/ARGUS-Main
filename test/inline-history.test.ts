import assert from 'node:assert/strict';
import test from 'node:test';
import type { HttpRequest } from '../server/src/http.ts';
import { loadInlineHistory, loadRecentTokenHistory } from '../server/src/inline-history.ts';
import { BadRequest, parseInlineHistoryRequest } from '../server/src/validate.ts';
import { A, FakeHttp, gate, testDeps } from './helpers.ts';

const minute = 60_000;
const hour = 60 * minute;
const empty = { points: [], baselineAt: null, sincePostPct: null };

function response(req: HttpRequest, data: unknown, status = 201) {
  return { status, body: Buffer.from(JSON.stringify({ data })), finalUrl: req.url, headers: {} };
}

function closes(req: HttpRequest, points: [number, number][]) {
  const ohlcv = points.map(([time, price]) => ({ t: time - minute, c: price }));
  return response(req, [{ address: A.mint1, chainId: 'solana:solana', ohlcv }]);
}

test('the feed chart uses actual completed candles and keeps a pre-post baseline', async (t) => {
  const now = Date.UTC(2026, 10, 30, 14);
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());

  http.extra = (req) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'https://api.mobula.io/api/2/token/ohlcv-history');
    assert.deepEqual(JSON.parse(req.body!), [
      {
        address: A.mint1,
        chainId: 'solana:solana',
        from: now - 180 * minute,
        to: now,
        period: '1m',
        amount: 180,
        usd: true,
        fill: false,
      },
    ]);
    assert.equal(req.headers?.authorization, 'test-key');
    return response(req, [
      {
        address: A.mint1,
        chainId: 'solana:solana',
        ohlcv: [
          { t: now - minute, c: 150 },
          { t: now - 11 * minute, c: 100 },
          { t: now - 10 * minute, c: 400 },
          { t: now - 2 * minute, c: 0 },
          { t: now - 3 * minute, c: '250' },
          { t: now, c: 2000 },
          { t: now - 181 * minute, c: 1000 },
        ],
      },
    ]);
  };
  const first = await loadInlineHistory(A.mint1, now - 10 * minute + 15_000, deps);
  assert.deepEqual(first, {
    points: [
      { time: now - 10 * minute, priceUsd: 100 },
      { time: now - 9 * minute, priceUsd: 400 },
      { time: now, priceUsd: 150 },
    ],
    baselineAt: now - 10 * minute,
    sincePostPct: 50,
  });

  const second = await loadInlineHistory(A.mint1, now - 8 * minute, deps);
  assert.equal(second.baselineAt, now - 9 * minute);
  assert.equal(second.sincePostPct, -62.5);
  assert.equal(http.calls.length, 1, 'posts with the same mint and period reuse the price series');
});

test('the feed chart ignores history for another mint, charting only scoped prices on retry', async (t) => {
  const now = Date.UTC(2026, 10, 30, 14);
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  const postedAt = now - 10 * minute;
  const ohlcv = [
    { t: now - 30 * minute, c: 200 },
    { t: now - 3 * minute, c: 250 },
  ];
  let address: string = A.mint2;
  http.extra = (req) => response(req, [{ address, chainId: 'solana:solana', ohlcv }]);
  assert.deepEqual(await loadInlineHistory(A.mint1, postedAt, deps), empty);
  address = A.mint1;
  assert.deepEqual(await loadInlineHistory(A.mint1, postedAt, deps), {
    points: [
      { time: now - 29 * minute, priceUsd: 200 },
      { time: now - 2 * minute, priceUsd: 250 },
    ],
    baselineAt: null,
    sincePostPct: null,
  });
});

test('profile charts share recent closed candles without borrowing the identity or timestamp of a post', async (t) => {
  const now = Date.UTC(2026, 11, 1, 13);
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) =>
    closes(req, [
      [now - hour - minute, 1],
      [now - hour, 2],
      [now - 3 * minute, 3],
      [now + minute, 4],
    ]);
  const [profile, post] = await Promise.all([
    loadRecentTokenHistory(A.mint1, deps),
    loadInlineHistory(A.mint1, now - 70 * minute, deps),
  ]);
  assert.deepEqual(profile, {
    points: [
      { time: now - hour, priceUsd: 2 },
      { time: now - 3 * minute, priceUsd: 3 },
    ],
  });
  assert.equal(post.points.length, 3);
  assert.equal(http.calls.length, 1);
  const stop = AbortSignal.abort(new Error('Profile changed'));
  await assert.rejects(loadRecentTokenHistory(A.mint1, deps, stop), /Profile changed/);
});

test('the feed chart gracefully handles provider failure and respects client cancellation', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) => response(req, null, 429);
  const post = Date.now() - minute;
  assert.deepEqual(await loadInlineHistory(A.mint1, post, deps), empty);
  const error = new Error('client disconnected');
  await assert.rejects(loadInlineHistory(A.mint1, post, deps, AbortSignal.abort(error)), error);
  assert.equal(http.calls.length, 1);
});

test('very recent posts use only completed short candles', async (t) => {
  const now = Date.UTC(2026, 10, 30, 14);
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) => {
    assert.equal(JSON.parse(req.body!)[0].period, '15s');
    return response(req, [
      {
        address: A.mint1,
        chainId: 'solana:solana',
        ohlcv: [
          { t: now - 60_000, c: 2 },
          { t: now - 15_000, c: 3 },
          { t: now, c: 8 },
        ],
      },
    ]);
  };
  const chart = await loadInlineHistory(A.mint1, now - 45_000, deps);
  assert.equal(chart.sincePostPct, 50);
  assert.deepEqual(
    chart.points.map(({ priceUsd }) => priceUsd),
    [2, 3],
  );
});

test('rapid previews share one history fetch and a cancelled post does not cancel the survivor', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  const provider = gate();
  const started = gate();
  const now = Date.now();
  http.extra = async (req) => {
    started.resolve();
    await provider.promise;
    return response(req, [{ address: A.mint1, chainId: 'solana:solana', ohlcv: [{ t: now - minute, c: 2 }] }]);
  };
  const stop = new AbortController();
  const first = assert.rejects(loadInlineHistory(A.mint1, now - 10 * minute, deps, stop.signal), {
    name: 'AbortError',
  });
  const second = loadInlineHistory(A.mint1, now - 12 * minute, deps);
  await started.promise;
  stop.abort();
  provider.resolve();
  await first;
  assert.equal((await second).points[0]?.priceUsd, 2);
  assert.equal(http.calls.length, 1);
});

test('receipts are an optional boolean on the history endpoint', () => {
  const body = { mint: A.mint1, postedAt: Date.UTC(2020, 0, 1) };
  assert.deepEqual(parseInlineHistoryRequest(body), { ...body, includeReceipt: false });
  assert.deepEqual(parseInlineHistoryRequest({ ...body, includeReceipt: true }), { ...body, includeReceipt: true });
  assert.throws(() => parseInlineHistoryRequest({ ...body, includeReceipt: 'true' }), BadRequest);
});

test('a completed receipt compares fixed hour windows without looking forward across their boundaries', async (t) => {
  const minuteAtPost = Date.UTC(2026, 10, 30, 12);
  const postedAt = minuteAtPost + 15_000;
  const now = minuteAtPost + 95 * minute;
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) => {
    const [query] = JSON.parse(req.body!);
    assert.equal(query.period, '1m');
    assert.equal(query.from, now - 180 * minute);
    assert.equal(query.fill, false);
    return closes(req, [
      [minuteAtPost - hour, 1],
      [minuteAtPost - hour + minute, 25],
      [minuteAtPost, 2],
      [minuteAtPost + minute, 11],
      [minuteAtPost + hour, 1.5],
      [minuteAtPost + hour + minute, 100],
      [now, 4],
    ]);
  };
  const result = await loadInlineHistory(A.mint1, postedAt, deps, undefined, true);
  assert.equal(result.sincePostPct, 100);
  assert.deepEqual(result.receipt, {
    beforePct: 100,
    afterPct: -25,
    asOf: minuteAtPost + hour,
    complete: true,
    points: [
      { time: minuteAtPost - hour, priceUsd: 1 },
      { time: minuteAtPost - hour + minute, priceUsd: 25 },
      { time: minuteAtPost, priceUsd: 2 },
      { time: minuteAtPost + minute, priceUsd: 11 },
      { time: minuteAtPost + hour, priceUsd: 1.5 },
    ],
  });
  assert.equal((await loadInlineHistory(A.mint1, postedAt, deps)).receipt, undefined);
  assert.equal(http.calls.length, 1, 'both chart modes share the rolling minute series');
});

test('a fresh receipt waits for a completed post candle, then reports its live price change', async (t) => {
  const ago = Date.UTC(2026, 10, 30, 12);
  const postedAt = ago + 30_000;
  t.mock.timers.enable({ apis: ['Date'], now: ago + 40_000 });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) =>
    closes(req, [
      [ago - hour, 1],
      [ago, 2],
      [ago + minute, 5],
      [ago + 2 * minute, 3],
      [ago + 3 * minute, 9],
    ]);

  const pending = await loadInlineHistory(A.mint1, postedAt, deps, undefined, true);
  assert.deepEqual(pending.receipt, {
    beforePct: 100,
    afterPct: null,
    asOf: ago,
    complete: false,
    points: [
      { time: ago - hour, priceUsd: 1 },
      { time: ago, priceUsd: 2 },
    ],
  });
  t.mock.timers.setTime(ago + 2.5 * minute);
  const live = (await loadInlineHistory(A.mint1, postedAt, deps, undefined, true)).receipt;
  assert.equal(live?.complete, false);
  assert.equal(live?.afterPct, 50);
  assert.equal(live?.asOf, ago + 2 * minute);
  assert.equal(live?.points.at(-1)?.priceUsd, 3);
  assert.equal(http.calls.length, 2);
});

test('a new launch receipt compares the earliest available close before the post', async (t) => {
  const postedAt = Date.UTC(2026, 10, 30, 11, 22);
  const beforeFrom = postedAt - 5 * minute;
  const now = postedAt + 25 * minute;
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) =>
    closes(req, [
      [postedAt - hour - 3 * minute, 200],
      [beforeFrom, 1],
      [postedAt - 4 * minute, 7],
      [postedAt, 2],
      [now, 4],
    ]);

  const { receipt } = await loadInlineHistory(A.mint1, postedAt, deps, undefined, true);
  assert.deepEqual(receipt, {
    points: [
      { time: beforeFrom, priceUsd: 1 },
      { time: postedAt - 4 * minute, priceUsd: 7 },
      { time: postedAt, priceUsd: 2 },
      { time: now, priceUsd: 4 },
    ],
    beforePct: 100,
    beforeFrom,
    afterPct: 100,
    asOf: now,
    complete: false,
  });
});

test('a first close at the post supports a receipt without a before comparison', async (t) => {
  const postedAt = Date.UTC(2026, 10, 30, 11, 22);
  t.mock.timers.enable({ apis: ['Date'], now: postedAt });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) =>
    closes(req, [
      [postedAt, 2],
      [postedAt + hour, 3],
      [postedAt + hour + minute, 9],
    ]);

  const fresh = await loadInlineHistory(A.mint1, postedAt, deps, undefined, true);
  assert.deepEqual(fresh.receipt, {
    points: [{ time: postedAt, priceUsd: 2 }],
    beforePct: null,
    afterPct: null,
    asOf: postedAt,
    complete: false,
  });

  t.mock.timers.setTime(postedAt + hour + 10 * minute);
  const completed = await loadInlineHistory(A.mint1, postedAt, deps, undefined, true);
  assert.deepEqual(completed.receipt, {
    points: [
      { time: postedAt, priceUsd: 2 },
      { time: postedAt + hour, priceUsd: 3 },
    ],
    beforePct: null,
    afterPct: 50,
    asOf: postedAt + hour,
    complete: true,
  });
});

test('a complete hour with sparse or out-of-window endpoints has no receipt', async (t) => {
  const postedAt = Date.UTC(2026, 10, 30, 12);
  const now = postedAt + 2 * hour;
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  http.extra = (req) => {
    const [query] = JSON.parse(req.body!);
    if (query.to === now) {
      return closes(req, [
        [postedAt, 2],
        [now, 9],
      ]);
    }
    return closes(req, [
      [postedAt - hour, 1],
      [postedAt, 2],
      [postedAt + hour - 4 * minute, 5],
      [postedAt + hour + minute, 9],
    ]);
  };
  const result = await loadInlineHistory(A.mint1, postedAt, deps, undefined, true);
  assert.equal(result.sincePostPct, 350);
  assert.equal(result.receipt, undefined);
});

test('historical receipt windows are bounded and shared across posts and cancellation', async (t) => {
  const postedAt = Date.UTC(2026, 10, 30, 12);
  const now = postedAt + 12 * hour;
  t.mock.timers.enable({ apis: ['Date'], now });
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'test-key' });
  t.after(() => deps.store.close());
  const started = gate();
  const provider = gate();
  http.extra = async (req) => {
    const [query] = JSON.parse(req.body!);
    if (query.period !== '1m') return response(req, null);
    assert.equal(query.from, postedAt - hour - 3 * minute);
    assert.equal(query.to, postedAt + hour);
    assert.equal(query.amount, 123);
    started.resolve();
    await provider.promise;
    return closes(req, [
      [postedAt - hour, 1],
      [postedAt, 2],
      [postedAt + hour, 4],
    ]);
  };
  const stop = new AbortController();
  const first = assert.rejects(loadInlineHistory(A.mint1, postedAt + 15_000, deps, stop.signal, true), {
    name: 'AbortError',
  });
  const second = loadInlineHistory(A.mint1, postedAt + 30_000, deps, undefined, true);
  await started.promise;
  stop.abort();
  provider.resolve();
  await first;
  const result = await second;
  assert.ok(result.receipt);
  assert.equal(result.receipt.beforePct, 100);
  assert.equal(result.receipt.afterPct, 100);
  assert.equal(result.receipt.complete, true);
  assert.deepEqual(result.points, result.receipt.points, 'the focused receipt can render if the wider chart is empty');
  await loadInlineHistory(A.mint1, postedAt + 40_000, deps, undefined, true);
  assert.equal(http.calls.length, 2);
});
