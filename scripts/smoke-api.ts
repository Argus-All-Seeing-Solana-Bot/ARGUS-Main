import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { createDeps } from '../server/src/app.ts';
import type { HttpRequest } from '../server/src/http.ts';
import type { Store } from '../server/src/db.ts';
import type { Deps } from '../server/src/lookup.ts';
import { Mobula } from '../server/src/mobula.ts';
import { createApi } from '../server/src/server.ts';
import { WSOL_MINT } from '../shared/solana.ts';
import { curve, USDC } from '../test/fixtures/pump.ts';
import { A, FakeHttp, indexArtwork, logo } from '../test/helpers.ts';

const { mint1: WIF, mint2: JUP } = A;
const WIF_PAIR = 'EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx';
const MINUTE = 60_000;
const KOL_AVATAR = `https://directory.example/v1/kols/${A.wallet}/avatar?v=fixture`;

function json(req: HttpRequest, value: unknown, status = 200) {
  return { status, headers: {}, finalUrl: req.url, body: Buffer.from(JSON.stringify(value)) };
}

function inlineHistoryCandles(postedAt: number, minutesBefore: number, from: number, to: number) {
  const firstClose = postedAt - minutesBefore * MINUTE;
  const candles = [];
  for (let close = firstClose; close <= to; close += MINUTE) {
    const t = close - MINUTE;
    if (t >= from) candles.push({ t, c: close < postedAt ? 1 : close === postedAt ? 2 : 3 });
  }
  return candles;
}

async function seedInlineFixtures(deps: Deps<Store>, postedAt: number) {
  const artwork = await logo(32);
  const avatar = await sharp(artwork).resize(48, 48).webp().toBuffer();
  deps.cfg.kolDirectoryUrl = 'https://directory.example';
  deps.cfg.kolDirectoryToken = 'offline-directory';
  const shortHistoryRpc = new FakeHttp();
  shortHistoryRpc.mint(JUP);
  const originalRequest = deps.http.request.bind(deps.http);
  deps.http.request = async (req) => {
    const url = new URL(req.url);
    if (req.provider === 'kol_directory') {
      return json(req, {
        kols: [
          { wallet: A.wallet, name: 'Holding Fixture', xHandle: 'holdingfixture', avatarUrl: KOL_AVATAR },
          { wallet: A.mint2, name: 'Exited Fixture', xHandle: 'exitedfixture', avatarUrl: null },
        ],
      });
    }
    if (req.provider === 'kol_avatar' && req.url === KOL_AVATAR) {
      return req.headers?.authorization === 'Bearer offline-directory'
        ? { status: 200, headers: { 'content-type': 'image/webp' }, body: avatar, finalUrl: req.url }
        : json(req, { error: 'Unauthorized' }, 401);
    }
    if (req.provider === 'solana_rpc' && req.body) {
      const { method, params } = JSON.parse(req.body);
      if (method === 'getMultipleAccounts' && params?.[0]?.length === 1 && params[0][0] === JUP) {
        return shortHistoryRpc.request(req);
      }
    }
    if (
      req.provider === 'dexscreener' &&
      url.pathname === '/latest/dex/search' &&
      url.searchParams.get('q') === 'WIF'
    ) {
      return json(req, {
        pairs: [
          {
            chainId: 'solana',
            dexId: 'raydium',
            pairAddress: WIF_PAIR,
            url: `https://dexscreener.com/solana/${WIF_PAIR}`,
            baseToken: { address: WIF, symbol: 'WIF', name: 'dogwifhat' },
            quoteToken: { address: WSOL_MINT, symbol: 'SOL', name: 'Solana' },
            liquidity: { usd: 3_000_000 },
          },
        ],
      });
    }
    if (req.provider === 'dexscreener' && url.pathname === '/token-profiles/latest/v1') return json(req, []);
    if (req.provider === 'post_images' && url.pathname === '/media/argus-inline-fixture') {
      return { status: 200, headers: { 'content-type': 'image/png' }, body: artwork, finalUrl: req.url };
    }
    return originalRequest(req);
  };
  await indexArtwork(deps, WIF, 'WIF', artwork);
  await indexArtwork(deps, JUP, 'JUP', artwork);
  deps.store.setSocialLinks(WIF, ['https://x.com/timeline_b']);
  deps.store.setSocialLinks(JUP, ['https://twitter.com/ARGUS_Profile']);
  deps.mobula = new Mobula(
    {
      async request(req) {
        if (req.provider === 'mobula_search') return json(req, { data: [] });
        if (req.provider === 'token_traders') {
          const walletAddresses = new URL(req.url).searchParams.get('walletAddresses')?.split(',') ?? [];
          return json(req, {
            totalCount: 42,
            data: [A.wallet, A.mint2]
              .filter((wallet) => walletAddresses.includes(wallet))
              .map((walletAddress) => {
                const exited = walletAddress === A.mint2;
                return {
                  chainId: 'solana:solana',
                  tokenAddress: WIF,
                  walletAddress,
                  tokenAmountRaw: exited ? '0' : '1000',
                  tokenAmount: exited ? '0' : '1000',
                  buys: 2,
                  sells: 1,
                  firstTradeAt: new Date(postedAt - 5 * MINUTE).toISOString(),
                  realizedPnlUSD: exited ? -200 : 180,
                  unrealizedPnlUSD: exited ? null : 35,
                };
              }),
          });
        }
        if (req.provider === 'token_trades') {
          const wallets = new URL(req.url).searchParams.get('transactionSenderAddresses')?.split(',') ?? [];
          return json(req, {
            data: [A.wallet, A.mint2]
              .filter((wallet) => wallets.includes(wallet))
              .map((wallet) => ({
                date: postedAt + (wallet === A.wallet ? -MINUTE : MINUTE),
                blockchain: 'solana',
                type: 'buy',
                transactionSenderAddress: wallet,
                baseToken: { address: WIF },
                baseTokenAmountRaw: '1000',
              })),
          });
        }
        if (req.provider === 'token_metrics' && new URL(req.url).searchParams.get('address') === WIF) {
          return json(req, {
            data: {
              address: WIF,
              chainId: 'solana:solana',
              priceUSD: 3,
              circulatingSupply: 100_000,
              holdersCount: 42,
              top10HoldingsPercentage: 21,
              top50HoldingsPercentage: 45,
            },
          });
        }
        if (req.provider === 'token_holders') {
          return json(req, {
            totalCount: 42,
            data: [
              {
                chainId: 'solana:solana',
                tokenAddress: WIF,
                walletAddress: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1',
                tokenAmount: '1000',
                tokenAmountUSD: '3000',
                percentageOfTotalSupply: 1,
                walletMetadata: { entityName: 'Fixture wallet' },
              },
            ],
          });
        }
        if (req.provider !== 'token_history') return json(req, { data: null }, 404);
        const [query] = JSON.parse(req.body ?? '[]');
        if (
          (query?.address !== WIF && query?.address !== JUP) ||
          query.chainId !== 'solana:solana' ||
          query.period !== '1m' ||
          query.usd !== true
        ) {
          return json(req, { data: null }, 400);
        }
        return json(
          req,
          {
            data: [
              {
                address: query.address,
                chainId: 'solana:solana',
                ohlcv: inlineHistoryCandles(postedAt, query.address === JUP ? 4 : 60, query.from, query.to),
              },
            ],
          },
          201,
        );
      },
    },
    deps.store,
    'smoke-fixture',
    deps.cfg.mobulaRps,
  );
}

async function createScreenedDeps() {
  const http = new FakeHttp();
  for (const [mint, reserve, symbol] of [
    [WIF, 1_000_000_000n, 'ELIGIBLE'],
    [JUP, 999_990_000n, 'SHALLOW'],
  ] as const) {
    http.mint(mint);
    http.pair(await curve(http, mint, reserve), mint, symbol, 90_000);
    http.pairs.at(-1)!.quoteToken.address = USDC;
  }
  return createDeps({ dbPath: ':memory:', watcherUrl: '', watcherToken: '', mobulaApiKey: '' }, http);
}

if (import.meta.main) {
  const [mode, port, postedAt] = process.argv.slice(2);
  const externalProviders = mode === 'record';
  const deps =
    mode === 'screened'
      ? await createScreenedDeps()
      : createDeps({
          screenTokens: false,
          ...(externalProviders ? {} : { watcherUrl: '', watcherToken: '', mobulaApiKey: '' }),
        });
  if (mode === 'inline') await seedInlineFixtures(deps, Number(postedAt));
  const api = createApi(deps);
  api.listen(Number(port), '127.0.0.1', () => process.send?.((api.address() as AddressInfo).port));
}
