import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController, ApiError, type TabState } from '../extension/src/controller.ts';
import type { ExtractedPost, LookupResult } from '../shared/types.ts';

const URL1 = 'https://x.com/a/status/111';
const URL2 = 'https://x.com/b/status/222';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}
const postFor = (id: string): ExtractedPost => ({ postId: id, url: '', author: 'a', text: '', links: [], images: [], cashtags: [], quoted: null });
const resultFor = (id: string) => ({ postId: id, verdict: 'match' }) as unknown as LookupResult;

function harness() {
  const saved: TabState[] = [];
  const pageUrl = new Map<number, string>();
  const apiCalls: { post: ExtractedPost; d: ReturnType<typeof deferred<LookupResult>>; signal: AbortSignal }[] = [];
  let n = 0;
  const c = createController({
    extract: async (_tab, postId) => ({ ok: true, post: postFor(postId) }),
    currentUrl: async (tab) => {
      const u = pageUrl.get(tab);
      if (!u) throw new Error('Cannot access contents of the page');
      return u;
    },
    callApi: (post, signal) => {
      const d = deferred<LookupResult>();
      signal.addEventListener('abort', () => d.reject(new DOMException('aborted', 'AbortError')));
      apiCalls.push({ post, d, signal });
      return d.promise;
    },
    save: (s) => void saved.push(s),
    clear: () => {},
    newId: () => `L${++n}`,
    now: () => 0,
  });
  const last = (tab: number) => [...saved].reverse().find((s) => s.tabId === tab);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { c, saved, pageUrl, apiCalls, last, tick };
}

test('normal lookup ends in done with the result', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  const p = t.c.start(1, URL1, 'toolbar');
  await t.tick();
  t.apiCalls[0]!.d.resolve(resultFor('111'));
  const s = await p;
  assert.equal(s.phase, 'done');
  assert.equal(t.last(1)!.result!.postId, '111');
});

test('navigating to another post during lookup aborts and never shows the late result', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  const p = t.c.start(1, URL1, 'toolbar');
  await t.tick();
  t.pageUrl.set(1, URL2);
  await t.c.onNavigated(1, URL2);
  assert.equal(t.apiCalls[0]!.signal.aborted, true);
  t.apiCalls[0]!.d.resolve(resultFor('111')); // late answer
  await p;
  assert.equal(t.last(1)!.phase, 'stale');
  assert.ok(!t.saved.some((s) => s.phase === 'done'));
});

test('photo-viewer navigation on the same post does not cancel', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  const p = t.c.start(1, URL1, 'toolbar');
  await t.tick();
  await t.c.onNavigated(1, `${URL1}/photo/1`);
  t.apiCalls[0]!.d.resolve(resultFor('111'));
  assert.equal((await p).phase, 'done');
});

test('a newer lookup supersedes an older one; the older result is dropped', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  const first = t.c.start(1, URL1, 'toolbar');
  await t.tick();
  const second = t.c.start(1, URL1, 'panel');
  await t.tick();
  t.apiCalls[0]!.d.resolve(resultFor('111'));
  t.apiCalls[1]!.d.resolve(resultFor('111'));
  await Promise.all([first, second]);
  const done = t.saved.filter((s) => s.phase === 'done');
  assert.equal(done.length, 1);
  assert.equal(done[0]!.lookupId, 'L2');
});

test('results never cross tabs', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  t.pageUrl.set(2, URL2);
  const a = t.c.start(1, URL1, 'toolbar');
  const b = t.c.start(2, URL2, 'toolbar');
  await t.tick();
  t.apiCalls[1]!.d.resolve(resultFor('222'));
  t.apiCalls[0]!.d.resolve(resultFor('111'));
  await Promise.all([a, b]);
  assert.equal(t.last(1)!.result!.postId, '111');
  assert.equal(t.last(2)!.result!.postId, '222');
});

test('navigation the browser did not report is caught by the final URL check', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  const p = t.c.start(1, URL1, 'toolbar');
  await t.tick();
  t.pageUrl.delete(1); // activeTab grant revoked by a navigation we never heard about
  t.apiCalls[0]!.d.resolve(resultFor('111'));
  assert.equal((await p).phase, 'stale');
});

test('an answer for a different post is discarded', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  const p = t.c.start(1, URL1, 'toolbar');
  await t.tick();
  t.apiCalls[0]!.d.resolve(resultFor('999'));
  const s = await p;
  assert.equal(s.phase, 'error');
  assert.ok(!t.saved.some((x) => x.phase === 'done'));
});

test('API unreachable is its own error, distinct from no match', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  const p = t.c.start(1, URL1, 'toolbar');
  await t.tick();
  t.apiCalls[0]!.d.reject(new ApiError('api_unreachable', 'down'));
  const s = await p;
  assert.equal(s.phase, 'error');
  assert.equal(s.errorKind, 'api_unreachable');
});

test('non-status pages are unsupported and nothing is extracted', async () => {
  const t = harness();
  const s = await t.c.start(1, 'https://x.com/home', 'toolbar');
  assert.equal(s.phase, 'unsupported');
  assert.equal(t.apiCalls.length, 0);
});

test('closing the tab aborts its lookup', async () => {
  const t = harness();
  t.pageUrl.set(1, URL1);
  void t.c.start(1, URL1, 'toolbar');
  await t.tick();
  await t.c.onRemoved(1);
  assert.equal(t.apiCalls[0]!.signal.aborted, true);
});

test('timeline lookup by post ID survives opening that post, but not leaving the timeline elsewhere', async () => {
  const t = harness();
  t.pageUrl.set(1, 'https://x.com/home');
  const p = t.c.start(1, 'https://x.com/home', 'inpage', '111');
  await t.tick();
  await t.c.onNavigated(1, URL1); // user opened the very post being checked
  t.pageUrl.set(1, URL1);
  t.apiCalls[0]!.d.resolve(resultFor('111'));
  assert.equal((await p).phase, 'done');

  const p2 = t.c.start(1, 'https://x.com/home', 'inpage', '111');
  t.pageUrl.set(1, 'https://x.com/home');
  await t.tick();
  await t.c.onNavigated(1, 'https://x.com/explore');
  t.apiCalls[1]!.d.resolve(resultFor('111'));
  await p2;
  assert.equal(t.last(1)!.phase, 'stale');
});
