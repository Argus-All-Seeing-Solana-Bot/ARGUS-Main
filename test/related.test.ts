import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { lookup } from '../server/src/lookup.ts';
import { discoveryQueries } from '../server/src/discover.ts';
import { categorizeLinks } from '../server/src/enrich.ts';
import { FakeHttp, testDeps, post, logo, indexArtwork, A } from './helpers.ts';

const POST_ID = '2127139705653518434';
const POST_URL = `https://x.com/cb_doge/status/${POST_ID}`;
const IMG = (id: string) => `https://pbs.twimg.com/media/${id}?format=png&name=small`;
const SERVED = (id: string) => `https://pbs.twimg.com/media/${id}?format=png&name=large`;

test('tokens whose own metadata links the post are found from the index', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  await indexArtwork(deps, A.mint1, 'ELON', await logo(70));
  await indexArtwork(deps, A.mint2, 'Elon', await logo(71));
  deps.store.setSocialLinks(A.mint1, [`https://x.com/cb_doge/status/${POST_ID}?s=20`, 'https://t.me/elon']);
  deps.store.setSocialLinks(A.mint2, [POST_URL]);
  const r = await lookup({ post: post({ postId: POST_ID, url: POST_URL, text: 'The Lord of the Watts' }) }, deps, undefined, { liveDiscovery: false });
  assert.equal(r.verdict, 'ambiguous');
  assert.deepEqual(new Set(r.candidates.map((c) => c.mint)), new Set([A.mint1, A.mint2]));
  assert.ok(r.candidates.every((c) => c.evidence[0]!.kind === 'linked_post'));
  assert.match(r.headline, /2 tokens are tied to this post \(2 link to it/);

  const off = await lookup({ post: post({ postId: POST_ID, url: POST_URL, text: 'x' }) }, deps, undefined, { liveDiscovery: false, linkedPosts: false });
  assert.equal(off.candidates.length, 0, 'linked-post evidence can be switched off (evaluation)');
});

test('a named mint stays the match; other tokens claiming the post are flagged', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  http.mint(A.mint5);
  await indexArtwork(deps, A.mint1, 'COPY', await logo(72));
  deps.store.setSocialLinks(A.mint1, [POST_URL]);
  const r = await lookup({ post: post({ postId: POST_ID, url: POST_URL, text: `real: ${A.mint5}` }) }, deps, undefined, { liveDiscovery: false });
  assert.equal(r.verdict, 'match');
  assert.equal(r.candidates[0]!.mint, A.mint5);
  assert.match(r.conflicts.join(' '), /another token links to it in their own metadata \(\$COPY\)/);
});

test('enrichment: Helius image becomes a thumbnail; description, links and authorities are filled', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.asset(A.mint1, { name: 'Dog Wif Hat', symbol: '$WIF', description: 'the dog', image: 'https://cdn.helius-rpc.com/cdn-cgi/image//https://ipfs.io/ipfs/bafyimg', jsonUri: 'https://ipfs.io/ipfs/bafyjson' });
  http.images.set('https://cdn.helius-rpc.com/cdn-cgi/image//https://ipfs.io/ipfs/bafyimg', await logo(73));
  http.extra = (req) =>
    req.url.includes('bafyjson')
      ? { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ image: 'x', twitter: 'https://x.com/dogwifcoin', website: 'https://dogwif.example', telegram: 'https://t.me/dogwif' })), finalUrl: req.url }
      : http.images.has(req.url)
        ? { status: 200, headers: { 'content-type': 'image/png' }, body: http.images.get(req.url)!, finalUrl: req.url }
        : { status: 404, headers: {} as Record<string, string>, body: Buffer.alloc(0), finalUrl: req.url };
  const r = await lookup({ post: post({ text: `ca ${A.mint1}` }) }, testDeps(http), undefined, { liveDiscovery: false });
  const c = r.candidates[0]!;
  assert.ok(c.artworkThumb?.startsWith('data:image/webp;base64,'));
  assert.equal(c.description, 'the dog');
  assert.equal(c.symbol, 'WIF');
  assert.equal(c.mintAuthority, 'renounced');
  assert.equal(c.freezeAuthority, 'renounced');
  assert.deepEqual(c.links.map((l) => l.kind).sort(), ['telegram', 'website', 'x']);
  assert.equal(r.providers.find((p) => p.provider === 'token_metadata')!.state, 'ok');
});

test('an RPC without DAS only loses details: the search still completes', async () => {
  const http = new FakeHttp();
  http.mint(A.mint1);
  http.dasUnsupported = true;
  const r = await lookup({ post: post({ text: A.mint1 }) }, testDeps(http), undefined, { liveDiscovery: false });
  assert.equal(r.verdict, 'match');
  assert.equal(r.status, 'complete');
  const tm = r.providers.find((p) => p.provider === 'token_metadata')!;
  assert.equal(tm.state, 'degraded');
  assert.match(tm.message, /DAS/);
});

test('live discovery finds a token outside the index by its image and its link, and remembers it', async () => {
  const http = new FakeHttp();
  const deps = testDeps(http);
  const art = await logo(80);
  // A token DEX Screener search returns for the post's phrase, not in the index.
  http.mint(A.mint3);
  http.pair(A.pool, A.mint3, 'WATTS');
  http.pairs[0]!.baseToken.name = 'The Lord of the Watts';
  http.pairs[0]!.info = { socials: [{ type: 'twitter', url: POST_URL }] };
  http.asset(A.mint3, { name: 'The Lord of the Watts', symbol: 'WATTS', image: 'https://cdn.helius-rpc.com/watts.png' });
  http.images.set('https://cdn.helius-rpc.com/watts.png', art);
  http.images.set(SERVED('watts'), await sharp(art).jpeg({ quality: 80 }).toBuffer());
  const r = await lookup({ post: post({ postId: POST_ID, url: POST_URL, text: 'The Lord of the Watts ⚡', images: [{ src: IMG('watts'), alt: null, kind: 'photo' }] }) }, deps);
  assert.equal(r.discovery?.ran, true);
  assert.equal(r.discovery?.queries[0], 'The Lord of the Watts');
  const c = r.candidates.find((x) => x.mint === A.mint3)!;
  assert.ok(c, 'found by live search');
  assert.deepEqual(new Set(c.evidence.map((e) => e.kind)), new Set(['linked_post', 'similar_artwork']));
  assert.equal(r.verdict, 'match');
  // Remembered: now in the index, with artwork and the post link.
  assert.equal(deps.store.getToken(A.mint3)?.discovered_via, 'live-discovery');
  assert.equal(deps.store.tokensLinkingPost(POST_ID)[0]?.mint, A.mint3);
  assert.ok(deps.store.artworksFor(A.mint3).some((a) => a.status === 'hashed'));
});

test('discovery queries: quoted words, then tickers, a short first line, then distinctive words', () => {
  // The real miss: a pump.fun "sigma" coin linked this post; the quoted word is the narrative.
  const q = discoveryQueries([{ scope: 'post', text: 'Apparently the kids are now calling aura “sigma”', cashtags: [] }]);
  assert.equal(q[0], 'sigma');
  assert.ok(q.includes('aura'));
  assert.ok(!q.some((x) => /apparently the kids/i.test(x)));
  assert.deepEqual(discoveryQueries([{ scope: 'post', text: 'The Lord of the Watts ⚡ https://t.co/x', cashtags: [] }]).slice(0, 1), ['The Lord of the Watts']);
  const w = discoveryQueries([{ scope: 'post', text: 'gm $WIF holders, big news today for everyone who held #DogWifHat', cashtags: ['WIF'] }]);
  assert.deepEqual(w.slice(0, 2), ['WIF', 'DogWifHat']);
  assert.deepEqual(discoveryQueries([{ scope: 'post', text: '🚀🚀', cashtags: [] }]), []);
});

test('post time comes from the X snowflake ID', async () => {
  const { postTimeMs } = await import('../server/src/discover.ts');
  assert.equal(new Date(postTimeMs('2127174562173636652')!).toISOString().slice(0, 16), '2026-11-29T22:55');
  assert.equal(postTimeMs('abc'), null);
});

test('links are categorised for display', () => {
  const l = categorizeLinks(['https://x.com/dogwifcoin', 'https://x.com/a/status/1', 'https://t.me/x', 'https://dogwif.example/', 'javascript:alert(1)', 'https://x.com/dogwifcoin/']);
  assert.deepEqual(l.map((x) => `${x.kind}:${x.label}`), ['x:@dogwifcoin', 'x:Post by @a', 'telegram:Telegram', 'website:dogwif.example']);
});
