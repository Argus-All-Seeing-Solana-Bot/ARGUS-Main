import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { inlineHistoryView } from '../extension/src/inline-history-view.ts';
import type { InlineHistory } from '../shared/types.ts';

const MINUTE = 60_000;
const postTime = Date.UTC(2026, 0, 1, 13);
const now = postTime + 59 * MINUTE;
const token = {
  mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  symbol: 'WIF',
  name: null,
  pairAddress: null,
  marketCapUsd: null,
  liquidityUsd: null,
  volume24hUsd: null,
  holders: null,
  createdAt: null,
};

function history(asOf: number, complete: boolean, afterPct: number): InlineHistory {
  const points = [
    { time: postTime - 60 * MINUTE, priceUsd: 1 },
    { time: postTime, priceUsd: 2 },
    { time: asOf, priceUsd: 2 * (1 + afterPct / 100) },
  ];
  return {
    points,
    baselineAt: postTime,
    sincePostPct: afterPct,
    receipt: { points, beforePct: 100, afterPct, asOf, complete },
  };
}

function mount(t: TestContext, loadHistory: () => Promise<InlineHistory>) {
  const dom = new JSDOM();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
  const noop = () => {};
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    value: () => ({
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      stroke: noop,
      closePath: noop,
      fill: noop,
      arc: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
    }),
  });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  let visible = true;
  const view = inlineHistoryView({
    token,
    tokenLabel: '$WIF',
    postedAt: postTime,
    postUrl: 'https://x.com/caller/status/42',
    isVisible: () => visible,
    loadHistory,
  });
  dom.window.document.body.append(view.chartSlot);
  t.after(() => {
    view.dispose();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
    dom.window.close();
  });
  return {
    view,
    setVisible: (next: boolean) => {
      visible = next;
    },
  };
}

test('visible live receipts refresh their existing controls and stop once the hour ends', async (t) => {
  let calls = 0;
  const { view, setVisible } = mount(t, async () =>
    ++calls === 1 ? history(now, false, 50) : history(now + MINUTE, true, 55),
  );
  view.loadVisible();
  await Promise.resolve();
  assert.match(view.chartSlot.textContent ?? '', /Since the post/);
  const copy = view.chartSlot.querySelector('button.receipt-copy');
  assert.ok(copy);

  setVisible(false);
  view.pause();
  t.mock.timers.tick(MINUTE);
  assert.equal(calls, 1);
  setVisible(true);
  view.loadVisible();
  t.mock.timers.tick(0);
  await Promise.resolve();
  assert.equal(calls, 2);
  assert.match(view.chartSlot.textContent ?? '', /1 hour after/);
  assert.strictEqual(view.chartSlot.querySelector('button.receipt-copy'), copy);
  t.mock.timers.tick(5 * MINUTE);
  assert.equal(calls, 2);
});

test('a removed preview discards an in-flight receipt', async (t) => {
  let resolve!: (value: InlineHistory) => void;
  const pending = new Promise<InlineHistory>((done) => {
    resolve = done;
  });
  const { view } = mount(t, () => pending);
  view.loadVisible();
  view.dispose();
  resolve(history(now, false, 50));
  await Promise.resolve();
  assert.equal(view.chartSlot.querySelector('.call-receipt'), null);
});

test('a fresh ordinary chart gives temporarily missing receipt history one retry', async (t) => {
  let calls = 0;
  const { points, baselineAt, sincePostPct } = history(now, false, 50);
  const { view } = mount(t, async () => {
    calls++;
    return { points, baselineAt, sincePostPct };
  });
  view.loadVisible();
  await Promise.resolve();
  assert.ok(view.chartSlot.querySelector('canvas'));
  assert.equal(view.chartSlot.querySelector('.call-receipt'), null);
  assert.match(view.chartSlot.textContent ?? '', /Call receipt unavailable/);

  t.mock.timers.tick(MINUTE);
  await Promise.resolve();
  assert.equal(calls, 2);
  t.mock.timers.tick(2 * MINUTE);
  assert.equal(calls, 2);
});
