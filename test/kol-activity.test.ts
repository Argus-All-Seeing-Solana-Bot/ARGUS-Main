import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import type { HttpRequest } from '../server/src/http.ts';
import { loadKolTokenActivity } from '../server/src/kol-activity.ts';
import { kolAvatar } from '../server/src/kol-avatar.ts';
import { A, FakeHttp, gate, logo, testDeps } from './helpers.ts';

const mint = A.mint1;
const identities = [
  {
    wallet: A.wallet,
    name: 'Fixture Holder',
    xHandle: 'fixtureholder',
    avatarUrl: 'https://pbs.twimg.com/profile_images/123/fixture.png',
  },
  {
    wallet: A.mint2,
    name: 'Fixture Seller',
    xHandle: 'fixtureseller',
    avatarUrl: 'https://unapproved.example/image.png',
  },
];
const config = {
  kolDirectoryUrl: 'https://dir.example',
  kolDirectoryToken: 'read-fixture',
  mobulaApiKey: 'mobula-fixture',
};
const firstTradeAt = '2026-01-17T10:00:00.030Z';

function json(request: HttpRequest, value: unknown, status = 200) {
  return { status, headers: {}, finalUrl: request.url, body: Buffer.from(JSON.stringify(value)) };
}

function position(walletAddress: string, balance: string, pnl: number) {
  return {
    walletAddress,
    chainId: 'solana:solana',
    tokenAddress: mint,
    tokenAmountRaw: balance,
    tokenAmount: balance,
    buys: 1,
    sells: balance === '0' ? 1 : 0,
    firstTradeAt,
    realizedPnlUSD: pnl,
    unrealizedPnlUSD: balance === '0' ? null : -25,
  };
}

test('KOL activity joins the authorized directory to mint-specific positions and returns only proxied avatars', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, config);
  t.after(() => deps.store.close());
  const image = await logo(20, 64);
  const called: string[] = [];
  http.extra = async (request) => {
    called.push(request.provider);
    assert.equal(request.recordFixture, false);
    if (request.provider === 'kol_directory') {
      assert.equal(request.headers?.authorization, 'Bearer read-fixture');
      assert.equal(request.noFollow, true);
      assert.equal(request.url, 'https://dir.example/v1/kols');
      return json(request, { kols: identities });
    }
    if (request.provider === 'token_traders') {
      assert.equal(new URL(request.url).searchParams.get('address'), mint);
      return json(request, { totalCount: 20, data: [position(A.mint2, '0', 110), position(A.wallet, '5', 50)] });
    }
    if (request.provider === 'token_trades') {
      assert.equal(new URL(request.url).searchParams.get('transactionSenderAddresses'), A.mint2);
      return json(request, {
        data: [
          {
            date: Date.parse(firstTradeAt) + 60_000,
            type: 'buy',
            blockchain: 'Solana',
            transactionSenderAddress: A.mint2,
            baseToken: { address: mint },
            baseTokenAmountRaw: '1',
          },
        ],
      });
    }
    assert.equal(request.provider, 'kol_avatar');
    assert.equal(request.url, identities[0]!.avatarUrl);
    return { status: 200, headers: { 'content-type': 'image/png' }, finalUrl: request.url, body: image };
  };
  const result = await loadKolTokenActivity(mint, deps);
  assert.equal(result.status, 'ready');
  assert.equal(result.walletsChecked, 2);
  assert.equal(result.walletsTotal, 2);
  assert.deepEqual(
    result.positions.map(({ state }) => state),
    ['holding', 'exited'],
  );
  assert.equal(result.positions[0]?.xHandle, 'fixtureholder');
  assert.equal(result.positions[0]?.realizedPnlUsd, 50);
  assert.equal(result.positions[0]?.unrealizedPnlUsd, -25);
  assert.equal(result.positions[0]?.firstBuyAt, Date.parse(firstTradeAt));
  assert.match(result.positions[0]?.avatar ?? '', /^data:image\/webp;base64,/);
  assert.equal(result.positions[1]?.avatar, null);
  assert.equal(result.positions[1]?.unrealizedPnlUsd, null);
  assert.equal(result.positions[1]?.firstBuyAt, Date.parse(firstTradeAt) + 60_000);
  assert.deepEqual(await loadKolTokenActivity(mint, deps), result);
  assert.deepEqual(called, ['kol_directory', 'token_traders', 'token_trades', 'kol_avatar']);
});

test('an empty directory is distinct from an unauthorized or malformed directory', async (t) => {
  for (const [status, payload, expected] of [
    [200, { kols: [] }, 'ready'],
    [401, {}, 'unavailable'],
    [200, { kols: [identities[0], identities[0]] }, 'unavailable'],
  ] as const) {
    const http = new FakeHttp();
    const deps = testDeps(http, config);
    t.after(() => deps.store.close());
    http.extra = (request) => {
      assert.equal(request.provider, 'kol_directory');
      return json(request, payload, status);
    };
    const result = await loadKolTokenActivity(mint, deps);
    assert.equal(result.status, expected);
    assert.equal(result.walletsTotal, 0);
    assert.deepEqual(result.positions, []);
  }
});

test('only the configured directory avatar for the same wallet receives the read credential', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, { ...config, kolAvatarHosts: ['dir.example', 'pbs.twimg.com'] });
  t.after(() => deps.store.close());
  let processed = 0;
  deps.images = {
    ...deps.images,
    async avatar() {
      processed++;
      throw new Error('Image container is cold');
    },
  };
  const body = await sharp(await logo(9, 48))
    .webp()
    .toBuffer();
  const padded = Buffer.concat([Buffer.from('prefix'), body, Buffer.from('suffix')]);
  const requested: string[] = [];
  http.extra = (request) => {
    requested.push(request.url);
    assert.equal(request.headers?.authorization, 'Bearer read-fixture');
    assert.equal(request.noFollow, true);
    return {
      status: 200,
      headers: { 'content-type': 'image/webp' },
      finalUrl: request.url,
      body: request.url.endsWith('fixture') ? padded.subarray(6, -6) : Buffer.from('invalid WebP'),
    };
  };
  const signal = new AbortController().signal;
  const image = `https://dir.example/v1/kols/${A.wallet}/avatar?v=fixture`;
  assert.equal(await kolAvatar(A.wallet, image, deps, signal), `data:image/webp;base64,${body.toString('base64')}`);
  const invalid = image.replace('fixture', 'invalid');
  assert.equal(await kolAvatar(A.wallet, invalid, deps, signal), null);
  assert.equal(await kolAvatar(A.mint2, image, deps, signal), null);
  assert.equal(await kolAvatar(A.wallet, `https://elsewhere.example/v1/kols/${A.wallet}/avatar`, deps, signal), null);
  assert.equal(await kolAvatar(A.wallet, 'https://dir.example/v1/kols', deps, signal), null);
  assert.equal(processed, 0);
  assert.deepEqual(requested, [image, invalid]);
});

test('a transient image processor failure can retry an external avatar without rerunning the KOL scan', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, config);
  t.after(() => deps.store.close());
  const original = deps.images.avatar;
  let processed = 0;
  deps.images = {
    ...deps.images,
    async avatar(bytes, signal) {
      if (++processed === 1) throw new Error('Image processor unavailable');
      return original(bytes, signal);
    },
  };
  const body = await logo(20, 64);
  let scans = 0;
  http.extra = (request) => {
    if (request.provider === 'kol_directory') return json(request, { kols: [identities[0]] });
    if (request.provider === 'token_traders') {
      scans++;
      return json(request, { totalCount: 1, data: [position(A.wallet, '5', 50)] });
    }
    assert.equal(request.provider, 'kol_avatar');
    assert.equal(request.headers?.authorization, undefined);
    return { status: 200, headers: { 'content-type': 'image/png' }, finalUrl: request.url, body };
  };
  const first = await loadKolTokenActivity(mint, deps);
  assert.equal(first.status, 'ready');
  assert.equal(first.positions[0]?.avatar, null);
  const second = await loadKolTokenActivity(mint, deps);
  const avatar = second.positions[0]?.avatar;
  assert.match(avatar ?? '', /^data:image\/webp;base64,/);
  const metadata = await sharp(Buffer.from(avatar!.split(',')[1]!, 'base64')).metadata();
  assert.equal(metadata.width, 48);
  assert.equal(metadata.height, 48);
  assert.equal(second.checkedAt, first.checkedAt);
  assert.deepEqual(await loadKolTokenActivity(mint, deps), second);
  assert.equal(processed, 2);
  assert.equal(scans, 1);
});

test('a cancelled token card leaves the same wallet scan running for other views', async (t) => {
  const http = new FakeHttp();
  const deps = testDeps(http, config);
  const entered = gate();
  const release = gate();
  t.after(() => {
    release.resolve();
    deps.store.close();
  });
  let scans = 0;
  http.extra = async (request) => {
    if (request.provider === 'kol_directory') return json(request, { kols: [{ ...identities[0], avatarUrl: null }] });
    assert.equal(request.provider, 'token_traders');
    scans++;
    entered.resolve();
    await release.promise;
    return json(request, { totalCount: 1, data: [position(A.wallet, '3', 10)] });
  };
  const controller = new AbortController();
  const abandoned = assert.rejects(loadKolTokenActivity(mint, deps, controller.signal), { name: 'AbortError' });
  await entered.promise;
  const survivor = loadKolTokenActivity(mint, deps);
  controller.abort();
  await abandoned;
  release.resolve();
  assert.equal((await survivor).positions[0]?.wallet, A.wallet);
  assert.equal(scans, 1);
});
