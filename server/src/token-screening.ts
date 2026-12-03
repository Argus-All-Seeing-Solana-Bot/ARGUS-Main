import { address, getProgramDerivedAddress, type Address } from '@solana/addresses';
import { base58Decode, isSolanaAddressFormat, QUOTE_MINTS, WSOL_MINT } from '../../shared/solana.ts';
import type { TokenScreeningReport } from '../../shared/types.ts';
import type { Deps } from './lookup.ts';
import { nonnegativeNumber } from './metrics.ts';
import { pairPriceUsd, preferredPair } from './pairs.ts';
import type { Classified, DsPair } from './providers.ts';

const PUMP = address('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
const PUMP_SWAP = address('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA');
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BONDING_CURVE = Buffer.from([23, 183, 248, 55, 96, 216, 172, 96]);
const BENIGN_EXTENSIONS = new Set(['metadataPointer', 'tokenMetadata']);
const MIN_LIQUIDITY_USD = 1_000;
export const SCREEN_MARKET_TTL = 30_000;
export const SCREEN_MARKET_CACHE = 'screening';

interface Curve {
  complete: boolean;
  reserve: bigint;
  quoteMint: string | null;
}

interface EligibleMarket {
  liquidityUsd: number;
  pair: DsPair | undefined;
}

type Exclusion = keyof TokenScreeningReport['excluded'];

function newScreeningReport(): TokenScreeningReport {
  return { minLiquidityUsd: MIN_LIQUIDITY_USD, excluded: { origin: 0, liquidity: 0, risk: 0, unverified: 0 } };
}

async function pda(programAddress: Address, seeds: Uint8Array[]) {
  return (await getProgramDerivedAddress({ programAddress, seeds }))[0];
}

export function pumpCurveAddress(mint: string) {
  return pda(PUMP, [Buffer.from('bonding-curve'), base58Decode(mint)!]);
}

export async function pumpPoolAddress(mint: string, quoteMint: string) {
  const mintSeed = base58Decode(mint)!;
  const authority = await pda(PUMP, [Buffer.from('pool-authority'), mintSeed]);
  return pda(PUMP_SWAP, [
    Buffer.from('pool'),
    Buffer.alloc(2),
    base58Decode(authority)!,
    mintSeed,
    base58Decode(quoteMint)!,
  ]);
}

function parseCurve(data: Buffer): Curve | null {
  // The Pump IDL appends fields to the original five u64 values and the complete flag.
  if (data.length < 49 || !data.subarray(0, 8).equals(BONDING_CURVE) || data[48]! > 1) return null;
  const quote = data.subarray(83, 115);
  const quoteMint =
    !quote.some(Boolean) || quote.equals(base58Decode(WSOL_MINT)!)
      ? WSOL_MINT
      : quote.equals(base58Decode(USDC)!)
        ? USDC
        : null;
  return { complete: data[48] === 1, reserve: data.readBigUInt64LE(32), quoteMint };
}

function mintExclusion(info: Classified | undefined): Exclusion | null {
  if (info?.classification !== 'mint') return 'unverified';
  if (info.mintAuthority != null || info.freezeAuthority != null) return 'risk';
  if (info.mintAuthority !== null || info.freezeAuthority !== null) return 'unverified';
  if (info.program !== 'token-2022') return info.program === 'spl-token' ? null : 'unverified';
  if (!info.token2022Extensions) return 'unverified';
  return info.token2022Extensions.every((extension) => BENIGN_EXTENSIONS.has(extension)) ? null : 'risk';
}

async function getSolUsd(deps: Deps, signal: AbortSignal) {
  const markets = await deps.ds.tokenPairs([WSOL_MINT], signal, SCREEN_MARKET_TTL, SCREEN_MARKET_CACHE);
  const liquid = markets.filter(
    (pair) =>
      pair.baseToken.address === WSOL_MINT &&
      pair.quoteToken.address !== WSOL_MINT &&
      QUOTE_MINTS.has(pair.quoteToken.address) &&
      (nonnegativeNumber(pair.liquidity?.usd) ?? 0) >= 10_000,
  );
  const pair = preferredPair(liquid, WSOL_MINT);
  const price = pair ? pairPriceUsd(pair, WSOL_MINT) : null;
  return price !== null && price > 0 ? price : null;
}

async function screenMarket(
  mint: string,
  curveAddress: string,
  curve: Curve,
  pairs: DsPair[],
  solUsd: number | null,
  readPair?: (address: string) => Promise<DsPair | null>,
): Promise<EligibleMarket | Exclusion> {
  const { quoteMint } = curve;
  if (!quoteMint) return 'unverified';
  const marketAddress = curve.complete ? await pumpPoolAddress(mint, quoteMint) : curveAddress;
  const isExpectedPair = (item: DsPair) =>
    item.pairAddress === marketAddress && item.baseToken.address === mint && item.quoteToken.address === quoteMint;
  let pair = pairs.find(isExpectedPair);
  if (curve.complete && readPair && nonnegativeNumber(pair?.liquidity?.usd) === null) {
    const direct = await readPair(marketAddress);
    if (direct && isExpectedPair(direct)) pair = direct;
  }
  const liquidityUsd = curve.complete
    ? nonnegativeNumber(pair?.liquidity?.usd)
    : quoteMint === USDC
      ? Number(curve.reserve) / 1e6
      : curve.reserve === 0n
        ? 0
        : solUsd === null
          ? null
          : (Number(curve.reserve) / 1e9) * solUsd;
  if (liquidityUsd === null) return 'unverified';
  if (liquidityUsd < MIN_LIQUIDITY_USD) return 'liquidity';
  return { liquidityUsd, pair };
}

export async function screenTokenMarkets(
  mints: Iterable<string>,
  classification: (mint: string) => Classified | undefined,
  pairs: Map<string, DsPair[]>,
  deps: Deps,
  outer?: AbortSignal,
  priorityMints?: Iterable<string>,
): Promise<{
  accepted: Map<string, EligibleMarket>;
  exclusions: Map<string, Exclusion>;
  report: TokenScreeningReport;
}> {
  const report = newScreeningReport();
  const accepted = new Map<string, EligibleMarket>();
  const exclusions = new Map<string, Exclusion>();
  const exclude = (mint: string, reason: Exclusion) => {
    exclusions.set(mint, reason);
    report.excluded[reason]++;
  };
  const safe: string[] = [];
  for (const mint of new Set(mints)) {
    const excluded = isSolanaAddressFormat(mint) ? mintExclusion(classification(mint)) : 'unverified';
    if (excluded) exclude(mint, excluded);
    else safe.push(mint);
  }
  if (!safe.length) return { accepted, exclusions, report };

  const budget = AbortSignal.timeout(5_000);
  const signal = outer ? AbortSignal.any([outer, budget]) : budget;
  const addresses = await Promise.all(safe.map(pumpCurveAddress));
  let rawCurves;
  try {
    rawCurves = await deps.rpc.getMultipleBase64(addresses, signal, PUMP);
  } catch {
    outer?.throwIfAborted();
    for (const mint of safe) exclude(mint, 'unverified');
    return { accepted, exclusions, report };
  }

  const curves = safe.flatMap((mint, i) => {
    const curveAddress = addresses[i]!;
    const data = rawCurves.get(curveAddress);
    const curve = data ? parseCurve(data) : null;
    if (curve) return [{ mint, curveAddress, curve }];
    exclude(mint, data ? 'unverified' : 'origin');
    return [];
  });
  const needsSolUsd = curves.some(
    ({ curve }) => !curve.complete && curve.quoteMint === WSOL_MINT && curve.reserve > 0n,
  );
  const solUsd = needsSolUsd ? getSolUsd(deps, signal).catch(() => null) : Promise.resolve(null);
  const priority = new Set([...(priorityMints ?? [])].slice(0, 6));
  const readPair = (address: string) =>
    deps.ds.pair(address, signal, SCREEN_MARKET_TTL, SCREEN_MARKET_CACHE).catch(() => null);
  await Promise.all(
    curves.map(async ({ mint, curveAddress, curve }) => {
      const currentSolUsd =
        !curve.complete && curve.quoteMint === WSOL_MINT && curve.reserve > 0n ? await solUsd : null;
      const eligible = await screenMarket(
        mint,
        curveAddress,
        curve,
        pairs.get(mint) ?? [],
        currentSolUsd,
        priority.has(mint) ? readPair : undefined,
      );
      if (typeof eligible === 'string') exclude(mint, eligible);
      else accepted.set(mint, eligible);
    }),
  );
  outer?.throwIfAborted();
  const migrated = curves.flatMap(({ mint, curve }) => {
    const pool = accepted.get(mint)?.pair?.pairAddress;
    return curve.complete && pool ? [{ mint, pool }] : [];
  });
  if (migrated.length) {
    const pools = await deps.rpc
      .getMultipleBase64(
        migrated.map(({ pool }) => pool),
        signal,
        PUMP_SWAP,
      )
      .catch(() => new Map<string, Buffer | null>());
    outer?.throwIfAborted();
    for (const { mint, pool } of migrated) {
      if (pools.get(pool)?.length) continue;
      accepted.delete(mint);
      exclude(mint, 'unverified');
    }
  }
  return { accepted, exclusions, report };
}
