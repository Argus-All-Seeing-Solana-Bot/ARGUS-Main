import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { extractPostFromPage } from '../extension/src/extract.ts';
import { statusPage, link, cashtag, mention, type FxPost } from './fixtures/xpage.ts';

const WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const REPLY_MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
const QUOTE_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const PARENT_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

function run(html: string, url: string, id: string) {
  const dom = new JSDOM(html, { url });
  return extractPostFromPage(id, 0, false, dom.window.document, dom.window.location);
}

const focal: FxPost = {
  id: '1860000000000000001',
  handle: 'alice',
  html: `gm ${mention('bob')} new one ${WIF} ${cashtag('WIF')} chart: ${link('https://dexscreener.com/solana/ep2ib6dydeeqd8mfe2ezhcxx3kp3k2elkkirfpm5eymx')} <img alt="🚀" src="https://abs-0.twimg.com/emoji/v2/svg/1f680.svg">`,
  photos: ['https://pbs.twimg.com/media/FOCALimg1?format=jpg&name=small'],
  quote: { id: '1859999999999999999', handle: 'carol', html: `original ${QUOTE_MINT} ${cashtag('JUP')}`, photos: ['https://pbs.twimg.com/media/QUOTEimg?format=png&name=small'] },
};
const replies: FxPost[] = [
  { id: '1860000000000000002', handle: 'mallory', html: `buy this instead ${REPLY_MINT} ${cashtag('SCAM')}`, photos: ['https://pbs.twimg.com/media/REPLYimg?format=jpg&name=small'] },
  { id: '1860000000000000003', handle: 'dave', html: 'lfg' },
];

test('extracts the focal post only: not replies, avatars or the sidebar', async () => {
  const r = await run(statusPage({ focal, replies }), `https://x.com/alice/status/${focal.id}`, focal.id);
  assert.ok(r.ok);
  const p = r.post;
  assert.equal(p.postId, focal.id);
  assert.equal(p.author, 'alice');
  assert.match(p.text, new RegExp(WIF));
  assert.doesNotMatch(p.text, new RegExp(REPLY_MINT));
  assert.match(p.text, /🚀/);
  assert.deepEqual(p.images.map((i) => i.src), ['https://pbs.twimg.com/media/FOCALimg1?format=jpg&name=small']);
  assert.deepEqual(p.cashtags, ['WIF']);
  assert.equal(p.links.length, 1);
  assert.equal(p.links[0]!.display, 'https://dexscreener.com/solana/ep2ib6dydeeqd8mfe2ezhcxx3kp3k2elkkirfpm5eymx');
  assert.equal(p.links[0]!.href, 'https://t.co/AbCdEf1234');
});

test('keeps quoted-post evidence separate from the post', async () => {
  const r = await run(statusPage({ focal, replies }), `https://x.com/alice/status/${focal.id}`, focal.id);
  assert.ok(r.ok);
  assert.doesNotMatch(r.post.text, new RegExp(QUOTE_MINT));
  assert.ok(r.post.quoted);
  assert.match(r.post.quoted.text, new RegExp(QUOTE_MINT));
  assert.equal(r.post.quoted.author, 'carol');
  assert.deepEqual(r.post.quoted.cashtags, ['JUP']);
  assert.deepEqual(r.post.quoted.images.map((i) => i.src), ['https://pbs.twimg.com/media/QUOTEimg?format=png&name=small']);
  assert.ok(!r.post.images.some((i) => i.src.includes('QUOTE')));
});

test('reads cashtags from X search links even when the rendered label omits the dollar sign', async () => {
  const p: FxPost = {
    id: '42',
    handle: 'project',
    html:
      'Read about <a href="https://x.com/search?q=%24Project&amp;src=ctag">Project</a> in this article ' +
      '<a href="https://example.com/search?q=%24Spoof&amp;src=cashtag_click">the article</a>',
  };
  const r = await run(statusPage({ focal: p }), 'https://x.com/project/status/42', '42');
  assert.ok(r.ok);
  assert.deepEqual(r.post.cashtags, ['PROJECT']);
  assert.deepEqual(
    r.post.links.map(({ href }) => href),
    ['https://example.com/search?q=%24Spoof&src=cashtag_click'],
  );
});

test('when the focal post is itself a reply, the parent above it is ignored', async () => {
  const parent: FxPost = { id: '1850000000000000000', handle: 'root', html: `parent ${PARENT_MINT}`, photos: ['https://pbs.twimg.com/media/PARENT?format=jpg&name=small'] };
  const r = await run(statusPage({ parent, focal: { ...focal, quote: undefined } }), `https://x.com/alice/status/${focal.id}`, focal.id);
  assert.ok(r.ok);
  assert.doesNotMatch(r.post.text, new RegExp(PARENT_MINT));
  assert.equal(r.post.images.length, 1);
  assert.equal(r.post.quoted, null);
});

test('a reply page extracts the reply, not the post it replies to', async () => {
  const reply = replies[0]!;
  const r = await run(statusPage({ parent: { ...focal, quote: undefined }, focal: reply }), `https://x.com/mallory/status/${reply.id}`, reply.id);
  assert.ok(r.ok);
  assert.match(r.post.text, new RegExp(REPLY_MINT));
  assert.doesNotMatch(r.post.text, new RegExp(WIF));
});

test('photo viewer URL still resolves the same post', async () => {
  const r = await run(statusPage({ focal }), `https://x.com/alice/status/${focal.id}/photo/1`, focal.id);
  assert.ok(r.ok);
});

test('non-status pages and missing posts are reported, not guessed', async () => {
  const home = await run(statusPage({ focal }), 'https://x.com/home', focal.id);
  assert.equal(home.ok, false);
  assert.equal(!home.ok && home.reason, 'not_status_page');
  const missing = await run(statusPage({ focal: replies[1]! }), `https://x.com/alice/status/${focal.id}`, focal.id);
  assert.equal(!missing.ok && missing.reason, 'post_not_found');
  const mismatch = await run(statusPage({ focal }), `https://x.com/alice/status/${focal.id}`, '123');
  assert.equal(!mismatch.ok && mismatch.reason, 'url_mismatch');
});

test('link cards and video thumbnails are collected; card images are not', async () => {
  const p: FxPost = { id: '42', handle: 'eve', html: 'look', video: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/abc.jpg', card: { href: 'https://t.co/card123', domain: 'pump.fun' } };
  const r = await run(statusPage({ focal: p }), 'https://x.com/eve/status/42', '42');
  assert.ok(r.ok);
  assert.deepEqual(r.post.images.map((i) => i.kind), ['video_thumbnail']);
  assert.deepEqual(r.post.links, [{ href: 'https://t.co/card123', display: 'pump.fun' }]);
});

test('timeline: any post can be extracted by ID (in-page button / right-click)', async () => {
  const html = statusPage({ focal: replies[1]!, replies: [{ ...focal, quote: undefined }, replies[0]!] }).replace('/status/', '/status/');
  const dom = new JSDOM(html, { url: 'https://x.com/home' });
  const r = await extractPostFromPage(replies[0]!.id, 0, true, dom.window.document, dom.window.location);
  assert.ok(r.ok);
  assert.match(r.post.text, new RegExp(REPLY_MINT));
  assert.doesNotMatch(r.post.text, new RegExp(WIF));
  assert.equal(r.post.url, `https://x.com/mallory/status/${replies[0]!.id}`);
  const strict = await extractPostFromPage(replies[0]!.id, 0, false, dom.window.document, dom.window.location);
  assert.equal(!strict.ok && strict.reason, 'not_status_page');
});

test('right-clicked image maps to its post', async () => {
  const { findPostIdForImage } = await import('../extension/src/extract.ts');
  const dom = new JSDOM(statusPage({ focal: replies[1]!, replies }), { url: 'https://x.com/home' });
  assert.equal(findPostIdForImage('https://pbs.twimg.com/media/REPLYimg?format=jpg&name=small', dom.window.document), replies[0]!.id);
  assert.equal(findPostIdForImage('https://pbs.twimg.com/media/nope', dom.window.document), null);
});
