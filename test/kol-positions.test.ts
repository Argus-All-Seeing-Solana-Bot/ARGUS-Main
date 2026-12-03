import { getAddressDecoder } from '@solana/addresses';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { HttpRequest } from '../server/src/http.ts';
import { loadKolPositions } from '../server/src/kol-positions.ts';
import { A, FakeHttp, gate, testDeps } from './helpers.ts';

const mint = A.mint1;
const chain = 'solana:solana';
const decodeAddress = getAddressDecoder();

function wallets(count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const bytes = new Uint8Array(32);
    bytes[0] = 1;
    bytes[30] = i >> 8;
    bytes[31] = i & 255;
    return decodeAddress.decode(bytes);
  });
}

function row(walletAddress: string, extra: Record<string, unknown> = {}) {
  return {
    chainId: chain,
    tokenAddress: mint,
    walletAddress,
    tokenAmountRaw: '1',
    tokenAmount: '0.000001',
    buys: 2,
    sells: 1,
    realizedPnlUSD: '-2.5',
    unrealizedPnlUSD: '33.75',
    ...extra,
  };
}

function setup(
  t: TestContext,
  serve: (
    scope: string[],
    request: HttpRequest,
    kind: 'trader' | 'holder',
  ) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>,
  buyTrades: (scope: string[]) => unknown[] = () => [],
) {
  const http = new FakeHttp();
  const deps = testDeps(http, { mobulaApiKey: 'fixture', mobulaRps: 1000 });
  t.after(() => deps.store.close());
  http.extra = async (request) => {
    assert.equal(request.recordFixture, false);
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.mobula.io');
    assert.equal(url.searchParams.get('address'), mint);
    assert.equal(url.searchParams.get('chainId'), chain);
    if (url.pathname === '/api/2/token/trades') {
      assert.equal(url.searchParams.get('mode'), 'asset');
      assert.equal(url.searchParams.get('type'), 'buy');
      assert.equal(url.searchParams.get('sortOrder'), 'asc');
      assert.equal(url.searchParams.get('limit'), '100');
      const scope = url.searchParams.get('transactionSenderAddresses')?.split(',') ?? [];
      assert.ok(scope.length > 0 && scope.length <= 25);
      return {
        status: 200,
        headers: {},
        finalUrl: request.url,
        body: Buffer.from(JSON.stringify({ data: buyTrades(scope) })),
      };
    }
    const route = /^\/api\/2\/token\/(trader|holder)-positions$/.exec(url.pathname);
    assert.ok(route);
    assert.equal(url.searchParams.get('includeFees'), 'true');
    assert.equal(url.searchParams.get('useSwapRecipient'), 'false');
    const scope = url.searchParams.get('walletAddresses')?.split(',') ?? [];
    assert.equal(Number(url.searchParams.get('limit')), scope.length);
    assert.ok(scope.length > 0 && scope.length <= 50);
    const { status, body } = await serve(scope, request, route[1] === 'trader' ? 'trader' : 'holder');
    return { status: status ?? 200, headers: {}, finalUrl: request.url, body: Buffer.from(JSON.stringify(body)) };
  };
  return deps.mobula!;
}

test('a filtered token query reports verified holding and exited wallets and separate signed PNL', async (t) => {
  const [holder, exited, transferred, received, absent] = wallets(5) as [string, string, string, string, string];
  const mobula = setup(t, (scope, _request, kind) => {
    if (kind === 'holder') {
      assert.deepEqual(scope, [received, absent]);
      return { body: { totalCount: 229, data: [row(received, { buys: 0, sells: 0 })] } };
    }
    assert.deepEqual(scope, [holder, exited, transferred, received, absent]);
    return {
      body: {
        totalCount: 229,
        data: [
          row(exited, { tokenAmountRaw: '0', tokenAmount: '0', realizedPnlUSD: '5.0', unrealizedPnlUSD: '0' }),
          row(holder, { tokenAmountRaw: '1', tokenAmount: '0', unrealizedPnlUSD: '-4.01' }),
          row(transferred, { tokenAmountRaw: '0', tokenAmount: '0', sells: 0 }),
        ],
      },
    };
  });
  assert.deepEqual(
    await loadKolPositions(
      mobula,
      mint,
      [holder, exited, transferred, received, absent, holder, 'invalid'],
      new AbortController().signal,
    ),
    {
      positions: [
        { wallet: holder, state: 'holding', realizedPnlUsd: -2.5, unrealizedPnlUsd: -4.01, firstBuyAt: null },
        { wallet: exited, state: 'exited', realizedPnlUsd: 5, unrealizedPnlUsd: 0, firstBuyAt: null },
        { wallet: received, state: 'holding', realizedPnlUsd: null, unrealizedPnlUsd: null, firstBuyAt: null },
      ],
      walletsChecked: 5,
    },
  );
});

test('wrong wallet, chain, mint, duplicated or contradictory rows are excluded and leave coverage partial', async (t) => {
  const roster = wallets(7);
  const [holder, duplicate, wrongChain, wrongMint, contradictory, unknownBalance, absent] = roster as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const mobula = setup(t, (_scope, _request, kind) =>
    kind === 'holder'
      ? { status: 503, body: {} }
      : {
          body: {
            totalCount: 20,
            data: [
              row(holder, { realizedPnlUSD: '', unrealizedPnlUSD: 'not observed' }),
              row(duplicate),
              row(duplicate),
              row(wrongChain, { chainId: 'evm:1' }),
              row(wrongMint, { tokenAddress: A.mint2 }),
              row(contradictory, { tokenAmountRaw: '0', tokenAmount: '5' }),
              row(unknownBalance, { tokenAmountRaw: undefined }),
              row(A.wallet),
            ],
          },
        },
  );
  const result = await loadKolPositions(mobula, mint, [...roster, absent], new AbortController().signal);
  assert.deepEqual(result, {
    positions: [{ wallet: holder, state: 'holding', realizedPnlUsd: null, unrealizedPnlUsd: null, firstBuyAt: null }],
    walletsChecked: 1,
  });
});

test('bounded requests count only successful filters and preserve positions from good batches', async (t) => {
  const roster = wallets(121);
  const batches: string[][] = [];
  const mobula = setup(t, (scope, _request, kind) => {
    if (kind === 'holder') return { body: { totalCount: 229, data: [] } };
    batches.push(scope);
    if (scope[0] === roster[50]) return { status: 503, body: {} };
    return { body: { totalCount: 229, data: scope[0] === roster[0] ? [row(scope[0]!)] : [] } };
  });
  assert.deepEqual(await loadKolPositions(mobula, mint, roster, new AbortController().signal), {
    positions: [
      { wallet: roster[0], state: 'holding', realizedPnlUsd: -2.5, unrealizedPnlUsd: 33.75, firstBuyAt: null },
    ],
    walletsChecked: 71,
  });
  assert.equal(batches.length, 3);
  assert.deepEqual(batches.flat(), roster);
});

test('a scan deadline keeps a completed batch and prevents later batches from starting', async (t) => {
  const roster = wallets(200);
  const controller = new AbortController();
  const start = gate();
  const batches: string[][] = [];
  const mobula = setup(t, async (scope, request, kind) => {
    assert.equal(kind, 'trader');
    batches.push(scope);
    if (scope[0] === roster[0]) {
      return {
        body: {
          totalCount: scope.length,
          data: [
            row(scope[0]!),
            ...scope.slice(1).map((wallet) => row(wallet, { tokenAmountRaw: '0', tokenAmount: '0', sells: 0 })),
          ],
        },
      };
    }
    start.resolve();
    return new Promise((_, reject) => {
      request.signal?.addEventListener('abort', () => reject(new Error('deadline')), { once: true });
    });
  });
  const result = loadKolPositions(mobula, mint, roster, controller.signal);
  await start.promise;
  controller.abort();
  assert.deepEqual(await result, {
    positions: [
      { wallet: roster[0], state: 'holding', realizedPnlUsd: -2.5, unrealizedPnlUsd: 33.75, firstBuyAt: null },
    ],
    walletsChecked: 50,
  });
  assert.equal(batches.length, 3);
  await assert.rejects(loadKolPositions(mobula, mint, roster, controller.signal), { name: 'AbortError' });
});

const firstTradeAt = '2026-01-17T10:00:00.030Z';
const tradeTime = Date.parse(firstTradeAt);

function buy(wallet: string, date = tradeTime, extra: Record<string, unknown> = {}) {
  return {
    date,
    type: 'buy',
    blockchain: 'Solana',
    transactionSenderAddress: wallet,
    baseToken: { address: mint },
    baseTokenAmountRaw: '1',
    ...extra,
  };
}

test('buy-only positions reuse the verified first trade and mixed positions use one filtered buy request', async (t) => {
  const [only, mixed, noBuys, stillUnknown] = wallets(4) as [string, string, string, string];
  const queries: string[][] = [];
  const mobula = setup(
    t,
    () => ({
      body: {
        totalCount: 9,
        data: [
          row(only, { firstTradeAt, sells: 0 }),
          row(mixed, { firstTradeAt }),
          row(noBuys, { firstTradeAt, buys: 0 }),
          row(stillUnknown, { firstTradeAt }),
        ],
      },
    }),
    (scope) => {
      queries.push(scope);
      return [buy(stillUnknown, tradeTime - 1), buy(mixed, tradeTime + 2_500), buy(mixed, tradeTime + 5_000)];
    },
  );
  const result = await loadKolPositions(
    mobula,
    mint,
    [only, mixed, noBuys, stillUnknown],
    new AbortController().signal,
  );
  assert.deepEqual(queries, [[mixed, stillUnknown]]);
  assert.equal(result.walletsChecked, 4);
  assert.deepEqual(
    result.positions.map(({ firstBuyAt }) => firstBuyAt),
    [tradeTime, tradeTime + 2_500, null, null],
  );
});

test('irrelevant, malformed, or unsorted buy data does not alter supported positions or invent timing', async (t) => {
  const [wallet, other] = wallets(2) as [string, string];
  for (const data of [
    [buy(wallet, tradeTime, { blockchain: 'Base' })],
    [buy(wallet, tradeTime, { baseToken: { address: A.mint2 } })],
    [buy(other)],
    [buy(wallet, tradeTime, { type: 'sell' })],
    [buy(wallet, tradeTime, { baseTokenAmountRaw: '0' })],
    [buy(wallet, Date.UTC(2999, 0, 1))],
    [buy(wallet, tradeTime + 10), buy(wallet, tradeTime)],
  ]) {
    const mobula = setup(
      t,
      () => ({ body: { totalCount: 1, data: [row(wallet, { firstTradeAt })] } }),
      () => data,
    );
    const result = await loadKolPositions(mobula, mint, [wallet], new AbortController().signal);
    assert.equal(result.walletsChecked, 1);
    assert.equal(result.positions[0]?.firstBuyAt, null);
    assert.equal(result.positions[0]?.state, 'holding');
    assert.equal(result.positions[0]?.realizedPnlUsd, -2.5);
  }
});
