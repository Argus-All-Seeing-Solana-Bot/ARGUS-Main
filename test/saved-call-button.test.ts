import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { saveCallButton } from '../extension/src/saved-call-button.ts';
import { savedCallKey } from '../extension/src/saved-calls.ts';
import { xPostTime } from '../shared/x-post.ts';

const mint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const postId = '1801554966794563585';
const postUrl = `https://x.com/demo/status/${postId}`;
const key = savedCallKey({ postId, mint });
const stored = { mint, postId, postUrl, postedAt: xPostTime(postId), savedAt: Date.now() };
type StorageListener = (changes: Record<string, { newValue?: object }>) => void;

function mount(t: TestContext, entry: object | undefined) {
  const dom = new JSDOM();
  const scope = globalThis;
  const document = Object.getOwnPropertyDescriptor(scope, 'document');
  const chrome = Object.getOwnPropertyDescriptor(scope, 'chrome');
  const listeners = new Set<StorageListener>();
  const tokens: AbortController[] = [];
  Object.defineProperty(scope, 'document', { value: dom.window.document, configurable: true });
  Object.defineProperty(scope, 'chrome', {
    configurable: true,
    value: {
      storage: {
        local: {
          get: async () => ({ [key]: entry }),
          onChanged: {
            addListener: (listener: StorageListener) => listeners.add(listener),
            removeListener: (listener: StorageListener) => listeners.delete(listener),
          },
        },
      },
    },
  });
  t.after(() => {
    for (const token of tokens) token.abort();
    if (document) Object.defineProperty(scope, 'document', document);
    else Reflect.deleteProperty(scope, 'document');
    if (chrome) Object.defineProperty(scope, 'chrome', chrome);
    else Reflect.deleteProperty(scope, 'chrome');
    dom.window.close();
  });
  return {
    listeners,
    change(saved: boolean) {
      for (const listener of listeners) listener({ [key]: saved ? { newValue: stored } : {} });
    },
    button(save: () => Promise<boolean>) {
      const token = new AbortController();
      tokens.push(token);
      return { button: saveCallButton(save, { mint, postUrl, signal: token.signal }), token };
    },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('removing a saved call re-enables mounted buttons and subscriptions clean up', async (t) => {
  const { button, change, listeners } = mount(t, stored);
  const first = button(async () => true);
  const second = button(async () => true);
  assert.equal(listeners.size, 1);
  await settle();
  assert.equal(first.button.textContent, 'Call saved');
  assert.equal(second.button.getAttribute('aria-disabled'), 'true');
  change(false);
  assert.equal(first.button.textContent, 'Save call');
  assert.equal(second.button.getAttribute('aria-disabled'), null);
  first.token.abort();
  change(true);
  assert.equal(first.button.textContent, 'Save call');
  assert.equal(second.button.textContent, 'Call saved');
  second.token.abort();
  assert.equal(listeners.size, 0);
});

test('removal wins over a late save completion and the call can be saved again', async (t) => {
  const { button, change } = mount(t, undefined);
  let complete!: (value: boolean) => void;
  const writes = new Promise<boolean>((resolve) => {
    complete = resolve;
  });
  const first = button(() => writes);
  await settle();
  first.button.click();
  assert.equal(first.button.getAttribute('aria-disabled'), 'true');
  change(true);
  change(false);
  complete(true);
  await settle();
  assert.equal(first.button.textContent, 'Save call');
  assert.equal(first.button.getAttribute('aria-disabled'), null);
  first.button.click();
  await settle();
  assert.equal(first.button.textContent, 'Call saved');
});

test('invalid saved records leave Save call available', async (t) => {
  const { button } = mount(t, { ...stored, postUrl: 'https://example.com' });
  const first = button(async () => true);
  await settle();
  assert.equal(first.button.textContent, 'Save call');
  assert.equal(first.button.getAttribute('aria-disabled'), null);
});
