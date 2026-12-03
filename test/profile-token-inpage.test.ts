import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  createProfileTokenInpage,
  type ProfileTokenMessage,
  type ProfileTokenViewOptions,
} from '../extension/src/profile-token-inpage.ts';

const mint = 'Cm6fNnMk7NfzStP9CZpsQA2v3jjzbcYGAxdJySmHpump';
const websiteMint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const timelineMint = 'So11111111111111111111111111111111111111112';
const controlSelector = '[data-argus-profile-tokens-control]';
const panelSelector = '[data-argus-profile-tokens]';
const result = { status: 'no_match', tokens: [] };

function header(handle: string, details = '') {
  return `<header>
    <div id="actions"><button data-testid="userActions">More</button></div>
    <div data-testid="UserName"><span>@Other</span><span>@${handle}</span></div>
    ${details}
  </header>`;
}

function setup(content: string, path: string, reply: (message: ProfileTokenMessage) => Promise<unknown>) {
  const { window } = new JSDOM(`<main data-testid="primaryColumn">${content}</main>`, {
    url: `https://x.com${path}`,
  });
  const doc = window.document;
  const sent: ProfileTokenMessage[] = [];
  const views: { options: ProfileTokenViewOptions; load: Promise<unknown>; disposed: boolean }[] = [];
  const controller = createProfileTokenInpage(doc, {
    makeMark: () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'),
    makeView: (options) => {
      const state = { options, load: options.load(), disposed: false };
      views.push(state);
      return {
        node: doc.createElement('section'),
        dispose: () => {
          state.disposed = true;
        },
      };
    },
    send: (message) => {
      sent.push(message);
      return reply(message);
    },
    shadowMode: 'open',
  });
  const button = () => doc.querySelector(controlSelector)?.shadowRoot?.querySelector('button') ?? null;
  return { window, doc, button, sync: controller.sync, sent, views };
}

test('one profile action appears before the profile tabs and only sends focal bio/website references on click', async (t) => {
  const { window, doc, button, sync, sent, views } = setup(
    '<div id="native">' +
      header(
        'Alice',
        `<div data-testid="UserDescription">hello<br>CA ${mint} $CAB <span hidden>${timelineMint}</span></div>
        <div data-testid="UserUrl"><a href="https://t.co/shop" title="https://pump.fun/coin/${websiteMint}">Market</a></div>`,
      ) +
      `<div id="timeline">
        <div role="tablist"><a role="tab" href="/Alice/with_replies">Replies</a></div>
        <section><article><div data-testid="UserDescription">${timelineMint}</div></article></section>
        <div data-testid="UserCell"><div data-testid="UserBio">${timelineMint}</div></div>
      </div></div>`,
    '/Alice/with_replies',
    () => Promise.resolve(result),
  );
  t.after(() => window.close());
  sync();
  sync();

  assert.equal(doc.querySelectorAll(controlSelector).length, 1);
  assert.equal(doc.querySelector(panelSelector), null);
  assert.equal(doc.querySelector('header')?.nextElementSibling?.matches(controlSelector), true);
  assert.equal(doc.querySelector('#actions')?.querySelector(controlSelector), null);
  assert.equal(button()?.getAttribute('aria-label'), 'Check profile tokens with Argus');
  assert.ok(button()?.querySelector('svg'));
  assert.deepEqual(sent, []);

  button()!.click();
  sync();
  assert.equal(doc.querySelector(controlSelector)?.nextElementSibling?.matches(panelSelector), true);
  assert.equal(doc.querySelector(panelSelector)?.nextElementSibling?.id, 'timeline');
  assert.equal(button()?.getAttribute('aria-expanded'), 'true');
  assert.equal(views[0]!.options.handle, 'Alice');
  assert.deepEqual(await views[0]!.load, result);
  assert.deepEqual(sent, [
    {
      type: 'argus-profile-tokens',
      request: {
        handle: 'alice',
        references: [
          { address: mint, role: 'either', canonical: true },
          { address: websiteMint, role: 'token', canonical: true },
        ],
      },
    },
  ]);
});

test('switching accounts discards a late result without treating a stale display name as the route handle', async (t) => {
  let resolve!: (value: unknown) => void;
  const deferred = new Promise((done) => {
    resolve = done;
  });
  const { window, doc, button, sync, sent, views } = setup(header('Alice'), '/Alice', () => deferred);
  t.after(() => window.close());
  sync();
  button()!.click();
  window.history.pushState(null, '', '/Other');
  sync();
  resolve(result);

  assert.equal(await views[0]!.load, null);
  assert.equal(views[0]!.disposed, true);
  assert.equal(button(), null);
  assert.equal(doc.querySelector(panelSelector), null);
  assert.equal(await views[0]!.options.loadHistory(mint), null);
  assert.equal(sent.length, 1);

  doc.querySelector('main')!.innerHTML = header('Other');
  sync();
  button()!.click();
  assert.deepEqual(sent.at(-1), { type: 'argus-profile-tokens', request: { handle: 'other', references: [] } });
  window.history.pushState(null, '', '/Other/status/42');
  sync();
  assert.equal(views[1]!.disposed, true);
  assert.equal(button(), null);
});

test('a failed request can retry with the latest bio and uses profile-scoped activity messages', async (t) => {
  const { window, doc, button, sync, sent, views } = setup(
    header('Alice', '<div data-testid="UserBio">Loading bio</div>'),
    '/Alice',
    () => Promise.reject(new Error('Unavailable')),
  );
  t.after(() => window.close());
  sync();
  button()!.click();
  assert.equal(await views[0]!.load, null);

  doc.querySelector('[data-testid="UserBio"]')!.textContent = `CA ${mint}`;
  const { load, loadHistory, loadHolders, loadKols } = views[0]!.options;
  assert.equal(await load(), null);
  await Promise.all([loadHistory(mint), loadHolders(mint), loadKols(mint)]);
  assert.deepEqual(sent.slice(1), [
    {
      type: 'argus-profile-tokens',
      request: { handle: 'alice', references: [{ address: mint, role: 'either', canonical: true }] },
    },
    { type: 'argus-profile-history', handle: 'alice', mint },
    { type: 'argus-profile-holders', handle: 'alice', mint },
    { type: 'argus-profile-kols', handle: 'alice', mint },
  ]);

  doc.querySelector(controlSelector)?.remove();
  sync();
  assert.equal(doc.querySelectorAll(controlSelector).length, 1);
  assert.equal(doc.querySelectorAll(panelSelector).length, 1);
  button()!.click();
  assert.equal(doc.querySelector(panelSelector), null);
  assert.equal(button()?.getAttribute('aria-expanded'), 'false');
  assert.equal(views[0]!.disposed, true);
});
