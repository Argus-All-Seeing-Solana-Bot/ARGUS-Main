import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchesFromMobula, linksFromMetadata, gatewayAlternatives } from '../workers/launch-watcher/src/parse.ts';
import { statusIdFromUrl } from '../shared/solana.ts';
import { lookup } from '../server/src/lookup.ts';
import { FakeHttp, testDeps, post, A } from './helpers.ts';
import { fetchLaunchMetadata } from '../workers/launch-watcher/src/metadata.ts';

// Shape observed on Mobula's Pulse V2 stream (asset mode), trimmed.
const NEW_TOKEN = {
  type: 'new-token',
  payload: {
    viewName: 'argus-launches',
    token: {
      address: '73nhbwfVgeiBwjjBZ7Ej7Txhg1LCsMKGnoh18E8Kpump',
      chainId: 'solana:solana',
      symbol: 'sigma',
      name: 'sigma',
      source: 'pumpfun',
      logo: 'https://cdn.example/l.webp',
      deployer: 'Dev111111111111111111111111111111111111111',
      createdAt: '2026-11-29T23:41:00.000Z',
      description: null,
      socials: {
        twitter: null,
        telegram: null,
        website: null,
        others: null,
        uri: 'https://ipfs.io/ipfs/QmMeta',
      },
    },
  },
};

test('watcher: parses Mobula new-token events and ignores everything else', () => {
  const l = launchesFromMobula(NEW_TOKEN)![0]!;
  assert.equal(l.mint, '73nhbwfVgeiBwjjBZ7Ej7Txhg1LCsMKGnoh18E8Kpump');
  assert.equal(l.metadataUri, 'https://ipfs.io/ipfs/QmMeta');
  assert.equal(l.twitter, null);
  assert.equal(l.createdAt, Date.parse('2026-11-29T23:41:00.000Z'));
  assert.equal(launchesFromMobula({ type: 'update-token', payload: NEW_TOKEN.payload }), null);
  assert.deepEqual(
    launchesFromMobula({
      ...NEW_TOKEN,
      payload: { token: { ...NEW_TOKEN.payload.token, chainId: 'evm:1' } },
    }),
    null,
  );
  assert.equal(launchesFromMobula('garbage'), null);
});

test('watcher catches launches present in the initial or refreshed view after reconnecting', () => {
  const row = { token: NEW_TOKEN.payload.token };
  for (const type of ['init', 'sync']) {
    const response = {
      type,
      payload: {
        'argus-launches': { data: [row, { ...NEW_TOKEN.payload.token, chainId: 'evm:1' }] },
        unrelated: { data: [row] },
      },
    };
    assert.deepEqual(
      launchesFromMobula(response)?.map((launch) => launch.mint),
      [NEW_TOKEN.payload.token.address],
    );
  }
});

test('only this watcher’s known snapshot shape can confirm stream activity without launches', () => {
  const empty = { type: 'init', payload: { 'argus-launches': { data: [] } } };
  assert.deepEqual(launchesFromMobula(empty), []);
  assert.equal(launchesFromMobula({ ...empty, payload: { unrelated: { data: [] } } }), null);
});

test('watcher: reads the post link from pump.fun-style metadata', () => {
  const md = linksFromMetadata({
    createdOn: 'pump.fun',
    twitter: 'https://x.com/nickducoff/status/2127174562173636652',
    website: '',
    image: 'https://cdn/x.webp',
  });
  assert.equal(md.twitter, 'https://x.com/nickducoff/status/2127174562173636652');
  assert.equal(md.website, null);
  assert.equal(statusIdFromUrl(md.twitter), '2127174562173636652');
  assert.equal(statusIdFromUrl('https://x.com/i/communities/123456789'), null);
  assert.equal(
    linksFromMetadata({ extensions: { twitter: 'https://twitter.com/a/status/99999' } }).twitter,
    'https://twitter.com/a/status/99999',
  );
  assert.equal(linksFromMetadata({ twitter: 'javascript:alert(1)' }).twitter, null);
});

test('watcher: ipfs.io metadata is fetched from working gateways first', () => {
  const alts = gatewayAlternatives('https://ipfs.io/ipfs/QmMeta');
  assert.equal(alts[0], 'https://pump.mypinata.cloud/ipfs/QmMeta');
  assert.equal(alts[alts.length - 1], 'https://ipfs.io/ipfs/QmMeta');
  assert.deepEqual(gatewayAlternatives('https://j7m.io/metadata/x.json'), ['https://j7m.io/metadata/x.json']);
  assert.deepEqual(gatewayAlternatives('ipfs://QmMeta'), alts);
});

test('watcher metadata refuses arbitrary hosts and does not follow gateway redirects', async () => {
  const seen: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    seen.push(String(input));
    assert.equal(init?.redirect, 'manual');
    return new Response(null, { status: 302, headers: { location: 'https://unknown.example/metadata' } });
  };
  assert.equal(await fetchLaunchMetadata('https://unknown.example/private', 0, [], fetcher), null);
  assert.equal(seen.length, 0);
  assert.equal(await fetchLaunchMetadata('ipfs://QmMeta', 0, [], fetcher), null);
  assert.equal(seen.length, 2);
  assert.ok(seen.every((url) => !url.includes('unknown.example')));
});

test('watcher metadata stops streaming at the byte limit and still tries the next gateway', async () => {
  let streamed = false;
  let cancelled = false;
  const fetcher: typeof fetch = async (input) => {
    if (String(input).includes('pump.mypinata.cloud')) {
      return new Response(
        new ReadableStream({
          pull(controller) {
            streamed = true;
            controller.enqueue(new Uint8Array(201_000));
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    }
    return Response.json({ twitter: 'https://x.com/argus/status/99999', image: 'ipfs://QmImage' });
  };
  const metadata = await fetchLaunchMetadata('ipfs://QmMeta', 0, [], fetcher);
  assert.ok(streamed && cancelled);
  assert.equal(metadata?.twitter, 'https://x.com/argus/status/99999');
  assert.equal(metadata?.image, 'https://ipfs.io/ipfs/QmImage');
});

test('lookup: tokens the launch watcher recorded for a post show as "links this post"', async () => {
  const http = new FakeHttp();
  const seen: string[] = [];
  http.extra = (req) => {
    seen.push(`${req.url} ${req.headers?.authorization ?? ''}`);
    if (req.url === 'https://watcher.test/v1/post/2127174562173636652')
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        finalUrl: req.url,
        body: Buffer.from(
          JSON.stringify({
            tokens: [
              {
                mint: A.mint5,
                name: 'sigma',
                symbol: 'sigma',
                logo: null,
                description: null,
                source: 'pumpfun',
                created_at: 1,
                twitter: 'https://x.com/nickducoff/status/2127174562173636652',
                website: null,
                telegram: null,
              },
            ],
          }),
        ),
      };
    return { status: 404, headers: {} as Record<string, string>, body: Buffer.alloc(0), finalUrl: req.url };
  };
  const deps = testDeps(http, { watcherUrl: 'https://watcher.test', watcherToken: 'secret' });
  const r = await lookup(
    {
      post: post({ postId: '2127174562173636652', text: 'Apparently the kids are now calling aura “sigma”' }),
    },
    deps,
    undefined,
    { liveDiscovery: false },
  );
  assert.equal(r.candidates[0]?.mint, A.mint5);
  assert.equal(r.candidates[0]!.evidence[0]!.kind, 'linked_post');
  assert.ok(
    seen.some((x) => x.endsWith('Bearer secret')),
    'sends the watcher token',
  );
  assert.equal(r.providers.find((p) => p.provider === 'launch_watcher')!.state, 'ok');
  assert.equal(deps.store.getToken(A.mint5)?.discovered_via, 'launch-watcher');

  // Watcher down: preserve the response and mark the search incomplete.
  http.extra = () => ({
    status: 503,
    headers: {} as Record<string, string>,
    body: Buffer.alloc(0),
    finalUrl: '',
  });
  const r2 = await lookup({ post: post({ postId: '555555555555', text: 'x' }) }, deps, undefined, {
    liveDiscovery: false,
  });
  assert.equal(r2.status, 'partial');
  assert.equal(r2.verdict, 'incomplete');
  assert.equal(r2.providers.find((p) => p.provider === 'launch_watcher')!.state, 'degraded');
});

test('a quoted watcher error preserves the verified focal link and ignores mismatched rows', async (t) => {
  const focal = '2127174562173636652';
  const quote = '2127174562173636666';
  const http = new FakeHttp();
  http.mint(A.mint1);
  const deps = testDeps(http, { watcherUrl: 'https://watcher.test', watcherToken: 'secret' });
  t.after(() => deps.store.close());
  http.extra = ({ url, noFollow }) => {
    assert.equal(noFollow, true);
    const ok = url.endsWith(focal);
    const tokens = [
      {
        mint: A.mint1,
        twitter: `https://x.com/argus/status/${focal}`,
        created_at: '2026-11-29T23:41:00.000Z',
      },
      { mint: A.mint2, twitter: `https://x.com/argus/status/${quote}` },
    ];
    return {
      status: ok ? 200 : 503,
      headers: {},
      body: Buffer.from(JSON.stringify({ postId: focal, tokens })),
      finalUrl: url,
    };
  };
  const result = await lookup(
    {
      post: post({
        postId: focal,
        quoted: { postId: quote, author: 'argus', text: '', links: [], images: [], cashtags: [] },
      }),
    },
    deps,
    undefined,
    { liveDiscovery: false },
  );
  assert.equal(result.status, 'partial');
  assert.deepEqual(
    result.candidates.map(({ mint }) => mint),
    [A.mint1],
  );
  assert.equal(result.candidates[0]?.metrics.createdAt?.value, '2026-11-29T23:41:00.000Z');
  assert.equal(deps.store.getToken(A.mint2), undefined);
});

test('a failed post-link insert rolls back the local watcher import and can be retried', (t) => {
  const deps = testDeps(new FakeHttp());
  t.after(() => deps.store.close());
  const id = '2127174562173636652';
  const input = { name: 'Launch', symbol: 'NEW', description: null, via: 'launch-watcher' };
  const links = [`https://x.com/argus/status/${id}`];
  deps.store.db.exec(
    "CREATE TRIGGER fail_link BEFORE INSERT ON token_post_links BEGIN SELECT RAISE(ABORT, 'link write failed'); END",
  );
  assert.throws(() => deps.store.noteLinkedToken(A.mint1, input, links), /link write failed/);
  assert.equal(deps.store.getToken(A.mint1), undefined);
  deps.store.db.exec('DROP TRIGGER fail_link');
  deps.store.noteLinkedToken(A.mint1, input, links);
  const [link] = deps.store.tokensLinkingPost(id);
  assert.equal(link?.mint, A.mint1);
  assert.equal(link?.url, links[0]);
});

test('older cached post links are rechecked and a valid link can replace an invalid one', (t) => {
  const deps = testDeps(new FakeHttp());
  t.after(() => deps.store.close());
  const id = '2127174562173636652';
  const input = { name: 'Launch', symbol: 'NEW', description: null, via: 'launch-watcher' };
  const valid = `https://x.com/argus/status/${id}/quotes`;
  deps.store.noteLinkedToken(A.mint1, input, []);
  deps.store.db
    .prepare('INSERT INTO token_post_links(mint, post_id, url) VALUES(?,?,?)')
    .run(A.mint1, id, `https://x.com/argus/status/${id}extra`);
  assert.equal(deps.store.tokensLinkingPost(id).length, 0);
  deps.store.noteLinkedToken(A.mint1, input, [valid]);
  assert.equal(deps.store.tokensLinkingPost(id)[0]?.url, valid);
});
