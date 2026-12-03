import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { lookup } from '../server/src/lookup.ts';
import { loadInlinePreview } from '../server/src/inline-preview.ts';
import { FakeHttp, testDeps, post, logo, indexArtwork, A } from './helpers.ts';
import { NO_RELIABLE_MATCH } from '../shared/types.ts';
import { formatFindings } from '../extension/src/findings.ts';

const IMG = (id: string) => `https://pbs.twimg.com/media/${id}?format=png&name=small`;
const SERVED = (id: string) => `https://pbs.twimg.com/media/${id}?format=png&name=large`;

test('explicit mint in the post: verified, labelled, strong', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pair(A.pool, A.mint1, 'WIF');
  const r = await lookup({ post: post({ text: `buy ${A.mint1}` }) }, testDeps(http));
  assert.equal(r.verdict, 'match');
  assert.equal(r.candidates[0]!.mint, A.mint1);
  assert.equal(r.candidates[0]!.evidence[0]!.label, 'Address appears in this post.');
  assert.equal(r.candidates[0]!.tier, 'strong');
  assert.equal(r.status, 'complete');
});

test('wallets, missing accounts, invalid and EVM addresses are not tokens', async () => {
  const http = new FakeHttp();
  http.wallet(A.wallet);
  const r = await lookup(
    {
      post: post({
        text: `${A.wallet} ${A.missing} EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcj0 0x6982508145454Ce325dDbE47a25d4ec3d2311933`,
      }),
    },
    testDeps(http),
  );
  const cls = Object.fromEntries(r.addresses.map((a) => [a.address.slice(0, 6), a.classification]));
  assert.equal(cls['5Q544f'], 'wallet');
  assert.equal(cls['4k3Dyj'], 'not_found');
  assert.equal(cls['EKpQGS'], 'invalid');
  assert.equal(cls['0x6982'], 'not_solana');
  assert.equal(r.candidates.length, 0);
  assert.equal(r.verdict, 'no_reliable_match');
  assert.equal(r.headline, NO_RELIABLE_MATCH);
});

test('pool address in text resolves to its mint and is labelled as a pool', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pool(A.pool, A.mint1, 'WIF');
  const r = await lookup({ post: post({ text: `pool ${A.pool}` }) }, testDeps(http));
  assert.equal(r.addresses[0]!.classification, 'pool');
  assert.equal(r.addresses[0]!.resolvedMint, A.mint1);
  assert.equal(r.candidates[0]!.mint, A.mint1);
  assert.match(r.candidates[0]!.evidence[0]!.label, /pool address/i);
});

test('pair links resolve to the mint, including DEX Screener lowercase URLs', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pool(A.pool, A.mint1, 'WIF');
  for (const display of [
    `https://dexscreener.com/solana/${A.pool.toLowerCase()}`,
    `https://www.geckoterminal.com/solana/pools/${A.pool}`,
    `https://dexscreener.com/solana/${A.pool}`,
  ]) {
    const r = await lookup(
      { post: post({ text: display, links: [{ href: 'https://t.co/x', display }] }) },
      testDeps(http),
    );
    assert.equal(r.candidates[0]?.mint, A.mint1, display);
    assert.equal(r.candidates[0]!.evidence[0]!.kind, 'token_link');
    assert.match(r.candidates[0]!.evidence[0]!.label, /pair link/);
  }
  // A token link straight to the mint
  const r2 = await lookup(
    { post: post({ links: [{ href: 'https://t.co/y', display: `https://pump.fun/coin/${A.mint1}` }] }) },
    testDeps(http),
  );
  assert.equal(r2.candidates[0]!.evidence[0]!.label, 'pump.fun token link in this post.');
});

test('a token link to a wallet is reported, not matched', async () => {
  const http = new FakeHttp();
  http.wallet(A.wallet);
  const r = await lookup(
    { post: post({ links: [{ href: 'https://t.co/z', display: `https://pump.fun/coin/${A.wallet}` }] }) },
    testDeps(http),
  );
  assert.equal(r.candidates.length, 0);
  assert.equal(r.addresses[0]!.classification, 'wallet');
});

test('panel and inline preview reject role mismatches and pools with two non-quote tokens', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.mint(A.mint2);
  http.pool(A.pool, A.mint1, 'WIF');
  http.pairs[0]!.quoteToken.address = A.mint2;
  const deps = testDeps(http);
  t.after(() => deps.store.close());

  for (const [url, address, role] of [
    [`https://www.geckoterminal.com/solana/pools/${A.pool}`, A.pool, 'pair'],
    [`https://www.geckoterminal.com/solana/pools/${A.mint1}`, A.mint1, 'pair'],
    [`https://pump.fun/coin/${A.pool}`, A.pool, 'token'],
  ] as const) {
    const panel = await lookup({ post: post({ links: [{ href: url, display: url }] }) }, deps, undefined, {
      liveDiscovery: false,
    });
    const inline = await loadInlinePreview(
      { references: [{ address, role, canonical: true }], cashtags: [], post: null },
      deps,
    );
    assert.deepEqual(panel.candidates, [], url);
    assert.deepEqual(inline.tokens, [], url);
  }
  const actual = `https://pump.fun/coin/${A.mint1}`;
  const result = await lookup(
    { post: post({ links: [{ href: actual, display: `https://pump.fun/coin/${A.mint2}` }] }) },
    deps,
  );
  assert.equal(result.candidates[0]?.mint, A.mint1);
});

test('a shortened link with generic display text resolves to a verified mint and transient errors are retried', async (t) => {
  const http = new FakeHttp();
  http.mint(A.mint5);
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  let requests = 0;
  http.extra = (req) => {
    assert.equal(req.noFollow, true);
    requests++;
    return {
      status: requests === 1 ? 503 : 302,
      headers: { location: `https://pump.fun/coin/${A.mint5}` },
      body: Buffer.alloc(0),
      finalUrl: req.url,
    };
  };
  const request = { post: post({ links: [{ href: 'https://t.co/genericTrade', display: 'Trade' }] }) };
  const failed = await lookup(request, deps, undefined, { liveDiscovery: false });
  assert.equal(failed.verdict, 'incomplete');
  const next = await lookup(request, deps, undefined, { liveDiscovery: false });
  assert.equal(next.verdict, 'match');
  assert.equal(next.candidates[0]?.mint, A.mint5);
  assert.equal(next.candidates[0]?.evidence[0]?.kind, 'token_link');
  assert.equal(requests, 2);
});

test('quoted-post evidence is kept separate and does not override the post', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.mint(A.mint2);
  const r = await lookup(
    {
      post: post({
        text: `mine ${A.mint1}`,
        quoted: { postId: '9', author: 'q', text: `theirs ${A.mint2}`, links: [], images: [], cashtags: [] },
      }),
    },
    testDeps(http),
  );
  assert.equal(r.verdict, 'match');
  assert.equal(r.candidates[0]!.mint, A.mint1);
  const q = r.candidates.find((c) => c.mint === A.mint2)!;
  assert.ok(q.evidence.every((e) => e.scope === 'quoted'));
  assert.equal(q.tier, 'moderate');
  assert.match(r.conflicts[0]!, /quoted post names/);
});

test('duplicate tickers are weak leads only: no reliable match', async () => {
  const http = new FakeHttp();
  http.pair(A.pool, A.mint1, 'DOGE', 50_000);
  http.pair(A.pair2, A.mint2, 'DOGE', 5_000);
  const deps = testDeps(http);
  const r = await lookup({ post: post({ text: 'this $DOGE is going up', cashtags: ['DOGE'] }) }, deps);
  assert.equal(r.candidates.length, 0);
  assert.equal(r.weakLeads.length, 2);
  assert.equal(r.weakLeads[0]!.mint, A.mint1, 'ordered by liquidity for display only');
  assert.ok(r.weakLeads.every((c) => c.evidence[0]!.kind === 'ticker_text' && c.tier === 'weak'));
  assert.equal(r.verdict, 'no_reliable_match');
  assert.match(formatFindings(r), /no reliable match/);
});

test('an image shared by several mints returns all of them as ambiguous', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  const art = await logo(21);
  await indexArtwork(deps, A.mint1, 'CAT', art);
  await indexArtwork(deps, A.mint2, 'CATZ', art, 'onchain-metadata');
  await indexArtwork(deps, A.mint3, 'KAT', await sharp(art).resize(128).jpeg({ quality: 70 }).toBuffer());
  await indexArtwork(deps, A.mint4, 'DOG', await logo(22));
  http.images.set(SERVED('cat'), await sharp(art).jpeg({ quality: 82 }).toBuffer());
  const r = await lookup({ post: post({ images: [{ src: IMG('cat'), alt: null, kind: 'photo' }] }) }, deps);
  assert.equal(r.verdict, 'ambiguous');
  assert.deepEqual(new Set(r.candidates.map((c) => c.mint)), new Set([A.mint1, A.mint2, A.mint3]));
  assert.ok(r.candidates.every((c) => c.evidence[0]!.kind === 'similar_artwork'));
  assert.ok(r.notes.some((n) => /does not show which token the artist endorsed/.test(n)));
});

test('a pixel-identical image is "same artwork"', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  const art = await logo(31);
  await indexArtwork(deps, A.mint1, 'SAME', art);
  http.images.set(SERVED('same'), art);
  const r = await lookup({ post: post({ images: [{ src: IMG('same'), alt: null, kind: 'photo' }] }) }, deps);
  assert.equal(r.verdict, 'match');
  assert.equal(r.candidates[0]!.evidence[0]!.kind, 'same_artwork');
  assert.match(r.headline, /not proof/);
});

test('a focal contract stays a match while the other artwork hits remain available as evidence', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  http.mint(A.mint5);
  const art = await logo(41);
  for (const m of [A.mint1, A.mint2, A.mint3]) await indexArtwork(deps, m, `C${m.slice(0, 2)}`, art);
  http.images.set(SERVED('x'), art);
  const r = await lookup(
    { post: post({ text: `real one: ${A.mint5}`, images: [{ src: IMG('x'), alt: null, kind: 'photo' }] }) },
    deps,
  );
  assert.equal(r.verdict, 'match');
  assert.equal(r.candidates[0]!.mint, A.mint5);
  assert.deepEqual(r.directMints, [A.mint5]);
  assert.equal(r.candidates.length, 4);
  assert.match(r.conflicts[0]!, /image matches 3 other tokens/);
});

test('a provider outage cannot replace a claimed direct address with a matching image', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  t.after(() => deps.store.close());
  const bytes = await logo(32);
  await indexArtwork(deps, A.mint1, 'COPY', bytes);
  http.images.set(SERVED('same'), bytes);
  http.rpcDown = true;
  const result = await lookup(
    { post: post({ text: `CA ${A.missing}`, images: [{ src: IMG('same'), alt: null, kind: 'photo' }] }) },
    deps,
    undefined,
    { liveDiscovery: false },
  );
  assert.equal(result.directCheck, 'unverified');
  assert.equal(result.verdict, 'incomplete');
  assert.equal(result.candidates[0]?.evidence[0]?.kind, 'same_artwork');
});

test('an unknown meme: completed search, no reliable match', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  for (const [i, m] of [A.mint1, A.mint2, A.mint3].entries()) await indexArtwork(deps, m, `T${i}`, await logo(50 + i));
  http.images.set(SERVED('meme'), await logo(99));
  const r = await lookup(
    { post: post({ text: 'lol', images: [{ src: IMG('meme'), alt: null, kind: 'photo' }] }) },
    deps,
  );
  assert.equal(r.verdict, 'no_reliable_match');
  assert.equal(r.status, 'complete');
  assert.equal(r.headline, NO_RELIABLE_MATCH);
  assert.equal(r.images[0]!.state, 'hashed');
  assert.equal(r.coverage.tokens, 3);
});

test('provider outage is reported as incomplete, never as an empty result', async () => {
  const http = new FakeHttp();
  http.rpcDown = true;
  http.dsDown = true;
  const deps = testDeps(http);
  const r = await lookup({ post: post({ text: `ca: ${A.mint1}` }) }, deps);
  assert.equal(r.status, 'partial');
  assert.equal(r.verdict, 'incomplete');
  assert.notEqual(r.headline, NO_RELIABLE_MATCH);
  assert.equal(r.addresses[0]!.classification, 'unverified');
  assert.equal(r.providers.find((p) => p.provider === 'solana_rpc')!.state, 'unavailable');
  assert.match(formatFindings(r), /search incomplete/);
});

test('RPC outage falls back to mints the index verified earlier', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  await indexArtwork(deps, A.mint1, 'IDX', await logo(60));
  http.rpcDown = true;
  const r = await lookup({ post: post({ text: `ca: ${A.mint1}` }) }, deps);
  assert.equal(r.candidates[0]!.mint, A.mint1);
  assert.equal(r.status, 'partial');
  assert.ok(r.notes.some((n) => /verified at index time/.test(n)));
});

test('image download failure marks images, keeps address evidence', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  const r = await lookup(
    {
      post: post({
        text: A.mint1,
        images: [
          { src: IMG('missing'), alt: null, kind: 'photo' },
          { src: 'https://evil.com/a.png', alt: null, kind: 'photo' },
        ],
      }),
    },
    testDeps(http),
  );
  assert.equal(r.candidates[0]!.mint, A.mint1);
  assert.equal(r.images[0]!.state, 'failed');
  assert.equal(r.images[1]!.state, 'skipped');
  assert.ok(!http.calls.some((c) => c.includes('evil.com')));
});

test('copy findings text includes full mints and the evidence kind', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.pair(A.pool, A.mint1, 'WIF');
  const r = await lookup({ post: post({ text: `${A.mint1} $WIF`, cashtags: ['WIF'] }) }, testDeps(http));
  const text = formatFindings(r);
  assert.match(text, new RegExp(`\\$WIF ${A.mint1} \\(address in post\\)`));
  assert.ok(text.length <= 280);
});
