import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchFromMobula, linksFromMetadata, postIdOfLink, gatewayAlternatives } from '../workers/launch-watcher/src/parse.ts';
import { lookup } from '../server/src/lookup.ts';
import { FakeHttp, testDeps, post, A } from './helpers.ts';

// Shape observed on Mobula's Pulse V2 stream (asset mode), trimmed.
const NEW_TOKEN = {
  type: 'new-token',
  payload: {
    viewName: 'argus-launches',
    token: {
      address: '73nhbwfVgeiBwjjBZ7Ej7Txhg1LCsMKGnoh18E8Kpump', chainId: 'solana:solana', symbol: 'sigma', name: 'sigma', source: 'pumpfun',
      logo: 'https://cdn.example/l.webp', deployer: 'Dev111111111111111111111111111111111111111', createdAt: '2026-11-29T23:41:00.000Z',
      description: null, socials: { twitter: null, telegram: null, website: null, others: null, uri: 'https://ipfs.io/ipfs/QmMeta' },
    },
  },
};

test('watcher: parses Mobula new-token events and ignores everything else', () => {
  const l = launchFromMobula(NEW_TOKEN)!;
  assert.equal(l.mint, '73nhbwfVgeiBwjjBZ7Ej7Txhg1LCsMKGnoh18E8Kpump');
  assert.equal(l.metadataUri, 'https://ipfs.io/ipfs/QmMeta');
  assert.equal(l.twitter, null);
  assert.equal(l.createdAt, Date.parse('2026-11-29T23:41:00.000Z'));
  assert.equal(launchFromMobula({ type: 'update-token', payload: NEW_TOKEN.payload }), null);
  assert.equal(launchFromMobula({ ...NEW_TOKEN, payload: { token: { ...NEW_TOKEN.payload.token, chainId: 'evm:1' } } }), null);
  assert.equal(launchFromMobula('garbage'), null);
});

test('watcher: reads the post link from pump.fun-style metadata', () => {
  const md = linksFromMetadata({ createdOn: 'pump.fun', twitter: 'https://x.com/nickducoff/status/2127174562173636652', website: '', image: 'https://cdn/x.webp' });
  assert.equal(md.twitter, 'https://x.com/nickducoff/status/2127174562173636652');
  assert.equal(md.website, null);
  assert.equal(postIdOfLink(md.twitter), '2127174562173636652');
  assert.equal(postIdOfLink('https://x.com/i/communities/123456789'), null);
  assert.equal(linksFromMetadata({ extensions: { twitter: 'https://twitter.com/a/status/99999' } }).twitter, 'https://twitter.com/a/status/99999');
  assert.equal(linksFromMetadata({ twitter: 'javascript:alert(1)' }).twitter, null);
});

test('watcher: ipfs.io metadata is fetched from working gateways first', () => {
  const alts = gatewayAlternatives('https://ipfs.io/ipfs/QmMeta');
  assert.equal(alts[0], 'https://pump.mypinata.cloud/ipfs/QmMeta');
  assert.equal(alts[alts.length - 1], 'https://ipfs.io/ipfs/QmMeta');
  assert.deepEqual(gatewayAlternatives('https://j7m.io/metadata/x.json'), ['https://j7m.io/metadata/x.json']);
});

test('lookup: tokens the launch watcher recorded for a post show as "links this post"', async () => {
  const http = new FakeHttp();
  const seen: string[] = [];
  http.extra = (req) => {
    seen.push(`${req.url} ${req.headers?.authorization ?? ''}`);
    if (req.url === 'https://watcher.test/v1/post/2127174562173636652')
      return { status: 200, headers: { 'content-type': 'application/json' }, finalUrl: req.url, body: Buffer.from(JSON.stringify({ tokens: [{ mint: A.mint5, name: 'sigma', symbol: 'sigma', logo: null, description: null, source: 'pumpfun', created_at: 1, twitter: 'https://x.com/nickducoff/status/2127174562173636652', website: null, telegram: null }] })) };
    return { status: 404, headers: {} as Record<string, string>, body: Buffer.alloc(0), finalUrl: req.url };
  };
  const deps = testDeps(http, { watcherUrl: 'https://watcher.test', watcherToken: 'secret' });
  const r = await lookup({ post: post({ postId: '2127174562173636652', text: 'Apparently the kids are now calling aura “sigma”' }) }, deps, undefined, { liveDiscovery: false });
  assert.equal(r.candidates[0]?.mint, A.mint5);
  assert.equal(r.candidates[0]!.evidence[0]!.kind, 'linked_post');
  assert.ok(seen.some((x) => x.endsWith('Bearer secret')), 'sends the watcher token');
  assert.equal(r.providers.find((p) => p.provider === 'launch_watcher')!.state, 'ok');
  assert.equal(deps.store.getToken(A.mint5)?.discovered_via, 'launch-watcher');

  // Watcher down: lookup still completes, with a note.
  http.extra = () => ({ status: 503, headers: {} as Record<string, string>, body: Buffer.alloc(0), finalUrl: '' });
  const r2 = await lookup({ post: post({ postId: '555555555555', text: 'x' }) }, deps, undefined, { liveDiscovery: false });
  assert.equal(r2.status, 'complete');
  assert.equal(r2.providers.find((p) => p.provider === 'launch_watcher')!.state, 'degraded');
});
