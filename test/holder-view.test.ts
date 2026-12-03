import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { holderView } from '../extension/src/holder-view.ts';
import type { HolderProfile } from '../shared/types.ts';

const mint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('malformed holder data shows a retry and incomplete rows do not hide valid totals', async (t) => {
  const { window } = new JSDOM();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: window.document, configurable: true });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'document', prior);
    else Reflect.deleteProperty(globalThis, 'document');
    window.close();
  });

  let calls = 0;
  const view = holderView(mint, async () => {
    calls++;
    const data = { mint, status: 'partial', totalHolders: 214 };
    return (calls === 1 ? data : { ...data, positions: [null, { wallet: mint }] }) as unknown as HolderProfile;
  });
  window.document.body.append(view);
  assert.equal(calls, 0);
  view.open = true;
  view.dispatchEvent(new window.Event('toggle'));
  await settle();
  assert.match(view.textContent ?? '', /Holder data unavailable/);

  view.querySelector('button')!.click();
  await settle();
  assert.equal(calls, 2);
  assert.match(view.querySelector('.argus-holder-stats')!.textContent ?? '', /Holders214Top 10 share—/);
  assert.equal(view.querySelector('.argus-holder-list'), null);
});
