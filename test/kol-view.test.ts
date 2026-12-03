import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { buyTiming } from '../extension/src/kol-timing.ts';
import { kolView } from '../extension/src/kol-view.ts';
import type { KolPosition, KolTokenActivity } from '../shared/types.ts';

const mint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const wallet = 'So11111111111111111111111111111111111111112';
const otherWallet = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const avatar = 'data:image/png;base64,iVBORw0KGgo=';

function mount(t: TestContext, load: (mint: string) => Promise<KolTokenActivity | null>, postedAt?: number) {
  const dom = new JSDOM();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
    dom.window.close();
  });
  const view = kolView(mint, load, postedAt);
  dom.window.document.body.append(view);
  const open = () => {
    view.open = true;
    view.dispatchEvent(new dom.window.Event('toggle'));
  };
  return { view, open, body: view.querySelector('.argus-kols-body')! };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('KOL activity loads on open and keeps current holdings, exits, and PnL separate', async (t) => {
  let calls = 0;
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const { view, open, body } = mount(t, async (address) => {
    calls++;
    assert.equal(address, mint);
    return {
      status: 'partial',
      checkedAt: null,
      walletsChecked: 2,
      walletsTotal: 7,
      positions: [
        {
          wallet,
          name: 'A Trader',
          xHandle: 'atrader',
          avatar,
          state: 'holding',
          realizedPnlUsd: 200,
          unrealizedPnlUsd: -30,
        },
        {
          wallet: otherWallet,
          name: 'Former Trader',
          xHandle: 'bad/path',
          avatar: 'https://other.invalid/avatar.jpg',
          state: 'exited',
          realizedPnlUsd: -50,
          unrealizedPnlUsd: null,
        },
      ],
    };
  });
  assert.equal(calls, 0);
  open();
  await settle();
  const rows = [...body.querySelectorAll('li')];
  assert.equal(rows.length, 2);
  assert.match(rows[0]!.textContent ?? '', /Holding.*Realized PnL\+\$200.*Unrealized PnL-\$30/);
  assert.equal(rows[0]!.querySelector('a')?.href, 'https://x.com/atrader');
  assert.equal(rows[0]!.querySelector('img')?.src, avatar);
  assert.match(rows[1]!.textContent ?? '', /Exited.*Realized PnL-\$50.*Unrealized PnL—/);
  assert.equal(rows[1]!.querySelector('img'), null);
  assert.equal(rows[1]!.querySelectorAll('a').length, 1);
  assert.match(body.textContent ?? '', /Checked 2 of 7 directory wallets.*Some results may be missing/);
  open();
  await settle();
  assert.equal(calls, 1);

  view.open = false;
  now += 60_000;
  open();
  await settle();
  assert.equal(calls, 2);
});

test('KOL activity retries availability errors and shows empty coverage distinctly', async (t) => {
  let calls = 0;
  const { open, body } = mount(t, async () =>
    ++calls === 1
      ? null
      : {
          status: 'ready',
          checkedAt: null,
          walletsChecked: 3,
          walletsTotal: 3,
          positions: [],
        },
  );
  open();
  await settle();
  assert.match(body.textContent ?? '', /KOL activity unavailable/);
  body.querySelector('button')!.click();
  await settle();
  assert.match(body.textContent ?? '', /No activity found in tracked KOL wallets.*Checked 3 of 3 directory wallets/);
  assert.equal(calls, 2);
});

test('KOL timing distinguishes known buys from missing timestamps with a one-second tolerance', () => {
  const post = Date.UTC(2025, 0, 1);
  assert.equal(buyTiming(post - 1000, post), 'before');
  assert.equal(buyTiming(post - 500, post), 'around');
  assert.equal(buyTiming(post + 1000, post), 'after');
  assert.equal(buyTiming(null, post), null);
  assert.equal(buyTiming(post, null), null);
  assert.equal(buyTiming(Number.NaN, post), null);
  assert.equal(buyTiming(Date.now() + 60_000, post), null);
});

test('KOL rows show call timing and tracking persists between views without discarding other wallets', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  const storage = new Map<string, unknown>();
  let fail = false;
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      storage: {
        local: {
          get: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, storage.get(key)])),
          set: async (values: Record<string, unknown>) => {
            if (fail) throw new Error('Storage write failed');
            for (const [key, value] of Object.entries(values)) storage.set(key, value);
          },
          remove: async (key: string) => {
            storage.delete(key);
          },
        },
      },
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'chrome', original);
    else Reflect.deleteProperty(globalThis, 'chrome');
  });
  const post = Date.UTC(2025, 0, 1);
  const position: KolPosition = {
    wallet,
    name: 'Before',
    xHandle: null,
    avatar: null,
    state: 'holding',
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    firstBuyAt: post - 60_000,
  };
  const activity: KolTokenActivity = {
    status: 'ready',
    checkedAt: null,
    walletsChecked: 3,
    walletsTotal: 3,
    positions: [
      position,
      { ...position, wallet: otherWallet, name: 'After', firstBuyAt: post + 60_000 },
      { ...position, wallet: mint, name: 'Unknown', firstBuyAt: null },
    ],
  };
  const first = mount(t, async () => activity, post);
  first.open();
  await settle();
  assert.deepEqual(
    [...first.body.querySelectorAll('time')].map((time) => time.textContent),
    ['First buy before this post', 'First buy after this post'],
  );
  assert.match(first.body.textContent ?? '', /First-buy times available for 2 of 3/);
  const buttons = first.body.querySelectorAll<HTMLButtonElement>('.argus-kol-track');
  buttons[0]!.click();
  buttons[1]!.click();
  await settle();
  assert.equal(storage.size, 2);
  fail = true;
  buttons[2]!.click();
  await settle();
  assert.match(first.body.textContent ?? '', /Could not update tracked wallets/);
  assert.equal(buttons[2]!.getAttribute('aria-pressed'), 'false');

  first.view.open = false;
  const second = mount(t, async () => activity);
  second.open();
  await settle();
  assert.equal(second.body.querySelectorAll('time').length, 0);
  second.body.querySelectorAll<HTMLButtonElement>('.argus-kols-filter')[1]!.click();
  const visible = () => [...second.body.querySelectorAll<HTMLLIElement>('li')].filter((row) => !row.hidden);
  assert.equal(visible().length, 2);
  visible()[0]!.querySelector('button')!.click();
  await settle();
  assert.equal(visible().length, 1);
  assert.match(visible()[0]!.textContent ?? '', /After/);
});
