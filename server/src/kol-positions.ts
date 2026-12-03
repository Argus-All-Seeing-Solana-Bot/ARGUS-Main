import { MAX_KOL_DIRECTORY_ENTRIES } from '../../shared/kol-identity.ts';
import { launchMillis } from '../../shared/launch-time.ts';
import { pool } from '../../shared/pool.ts';
import { isSolanaAddressFormat } from '../../shared/solana.ts';
import { finiteDecimal } from './metrics.ts';
import type { Mobula } from './mobula.ts';

const WALLETS_PER_REQUEST = 50;
const WALLETS_PER_TRADE_REQUEST = 25;
const MAX_TIMING_WALLETS = 4 * WALLETS_PER_TRADE_REQUEST;
const MAX_TRADES_PER_REQUEST = 100;

interface WalletPosition {
  wallet: string;
  state: 'holding' | 'exited';
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  firstBuyAt: number | null;
}

interface PositionCandidate extends WalletPosition {
  tradeLowerBound?: number | null;
}

interface PositionScan {
  positions: WalletPosition[];
  walletsChecked: number;
}

interface PositionBatch {
  complete: boolean;
  rows: Map<string, PositionCandidate | null>;
}

type PositionsKind = 'trader' | 'holder';

interface TraderRow {
  chainId?: unknown;
  walletAddress?: unknown;
  tokenAddress?: unknown;
  tokenAmountRaw?: unknown;
  tokenAmount?: unknown;
  buys?: unknown;
  sells?: unknown;
  realizedPnlUSD?: unknown;
  unrealizedPnlUSD?: unknown;
  firstTradeAt?: unknown;
}

function isPositiveRawAmount(value: unknown): boolean {
  return typeof value === 'string' && /^\d{1,100}$/.test(value) && /[1-9]/.test(value);
}

function readPosition(
  row: TraderRow,
  mint: string,
  wallet: string,
  kind: PositionsKind,
): PositionCandidate | null | undefined {
  const { chainId, tokenAddress, tokenAmountRaw, tokenAmount, sells, buys } = row;
  if (
    chainId !== 'solana:solana' ||
    tokenAddress !== mint ||
    typeof tokenAmountRaw !== 'string' ||
    !/^\d{1,100}$/.test(tokenAmountRaw)
  ) {
    return undefined;
  }

  const holding = /[1-9]/.test(tokenAmountRaw);
  if (!holding) {
    if ((finiteDecimal(tokenAmount) ?? 0) > 0) return undefined;
    if (typeof sells !== 'number' || !Number.isSafeInteger(sells) || sells < 0) return undefined;
    if (sells === 0) return null;
  }
  const hasBuys = typeof buys === 'number' && Number.isSafeInteger(buys) && buys > 0;
  const hasBasis = kind === 'trader' || hasBuys;
  const firstTradeAt = hasBuys ? launchMillis(row.firstTradeAt) : null;
  const firstBuyAt = sells === 0 ? firstTradeAt : null;
  return {
    wallet,
    state: holding ? 'holding' : 'exited',
    realizedPnlUsd: hasBasis ? finiteDecimal(row.realizedPnlUSD) : null,
    unrealizedPnlUsd: hasBasis ? finiteDecimal(row.unrealizedPnlUSD) : null,
    firstBuyAt,
    ...(hasBuys && firstBuyAt === null ? { tradeLowerBound: firstTradeAt } : {}),
  };
}

function readBatch(value: unknown, mint: string, wallets: string[], kind: PositionsKind): PositionBatch {
  const { data, totalCount } = (value ?? {}) as { data?: unknown; totalCount?: unknown };
  const rows = new Map<string, PositionCandidate | null>();
  if (!Array.isArray(data)) return { rows, complete: false };

  const requested = new Set(wallets);
  const seen = new Set<string>();
  for (const entry of data.slice(0, WALLETS_PER_REQUEST)) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as TraderRow;
    const wallet = row.walletAddress;
    if (typeof wallet !== 'string' || !requested.has(wallet)) continue;
    if (seen.has(wallet)) {
      rows.delete(wallet);
      continue;
    }
    seen.add(wallet);
    const position = readPosition(row, mint, wallet, kind);
    if (position !== undefined) rows.set(wallet, position);
  }
  // Mobula reports the token-wide total even for a filtered request.
  const complete =
    data.length <= wallets.length &&
    rows.size === data.length &&
    typeof totalCount === 'number' &&
    Number.isSafeInteger(totalCount) &&
    totalCount >= data.length;
  return { rows, complete };
}

async function loadBatch(mobula: Mobula, mint: string, wallets: string[], kind: PositionsKind, signal: AbortSignal) {
  if (!wallets.length) return readBatch({ data: [], totalCount: 0 }, mint, wallets, kind);
  const data = signal.aborted
    ? null
    : await mobula.filteredTokenPositions(mint, wallets, kind, signal).catch(() => null);
  return readBatch(data, mint, wallets, kind);
}

async function scanBatch(mobula: Mobula, mint: string, wallets: string[], signal: AbortSignal) {
  const trades = await loadBatch(mobula, mint, wallets, 'trader', signal);
  const missing = wallets.filter((wallet) => !trades.rows.has(wallet));
  const holders = await loadBatch(mobula, mint, missing, 'holder', signal);
  const holderPositions = [...holders.rows.values()].filter((row) => row !== null);
  const tradePositions = [...trades.rows.values()].filter((row) => row !== null);
  return {
    positions: [...tradePositions, ...holderPositions],
    walletsChecked:
      trades.complete && holders.complete
        ? wallets.length
        : trades.rows.size + (trades.complete ? holders.rows.size : holderPositions.length),
  };
}

function firstBuys(value: unknown, mint: string, wallets: string[]) {
  const times = new Map<string, number>();
  if (!Array.isArray(value) || value.length > MAX_TRADES_PER_REQUEST) return times;
  const requested = new Set(wallets);
  let latest = 0;
  for (const raw of value) {
    const row = raw as {
      date?: unknown;
      type?: unknown;
      blockchain?: unknown;
      transactionSenderAddress?: unknown;
      baseToken?: { address?: unknown } | null;
      baseTokenAmountRaw?: unknown;
    } | null;
    const time = launchMillis(row?.date);
    const wallet = row?.transactionSenderAddress;
    const chain = typeof row?.blockchain === 'string' ? row.blockchain.toLowerCase() : null;
    if (
      time === null ||
      time < latest ||
      typeof wallet !== 'string' ||
      !requested.has(wallet) ||
      (chain !== 'solana' && chain !== 'solana:solana') ||
      row?.type !== 'buy' ||
      row.baseToken?.address !== mint ||
      !isPositiveRawAmount(row.baseTokenAmountRaw)
    ) {
      return new Map<string, number>();
    }
    if (!times.has(wallet)) times.set(wallet, time);
    latest = time;
  }
  return times;
}

async function fillFirstBuys(mobula: Mobula, mint: string, rows: PositionCandidate[], signal: AbortSignal) {
  const unresolved = rows.filter(({ tradeLowerBound }) => tradeLowerBound !== undefined).slice(0, MAX_TIMING_WALLETS);
  const batches: PositionCandidate[][] = [];
  for (let i = 0; i < unresolved.length; i += WALLETS_PER_TRADE_REQUEST) {
    batches.push(unresolved.slice(i, i + WALLETS_PER_TRADE_REQUEST));
  }
  await pool(batches, 2, async (batch) => {
    if (signal.aborted) return;
    const wallets = batch.map(({ wallet }) => wallet);
    const response = await mobula.firstTokenBuyTrades(mint, wallets, MAX_TRADES_PER_REQUEST, signal).catch(() => null);
    if (signal.aborted) return;
    const boughtAt = firstBuys(response, mint, wallets);
    for (const row of batch) {
      const time = boughtAt.get(row.wallet);
      if (time !== undefined && time >= (row.tradeLowerBound ?? 0)) row.firstBuyAt = time;
    }
  });
}

export async function loadKolPositions(
  mobula: Mobula,
  mint: string,
  wallets: readonly string[],
  signal: AbortSignal,
): Promise<PositionScan> {
  signal.throwIfAborted();
  if (!isSolanaAddressFormat(mint)) return { positions: [], walletsChecked: 0 };

  const unique = [...new Set(wallets.filter(isSolanaAddressFormat))].slice(0, MAX_KOL_DIRECTORY_ENTRIES);
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += WALLETS_PER_REQUEST) {
    batches.push(unique.slice(i, i + WALLETS_PER_REQUEST));
  }
  const found = new Map<string, PositionCandidate>();
  let walletsChecked = 0;
  await pool(batches, 3, async (batch) => {
    if (signal.aborted) return;
    const { positions, walletsChecked: checked } = await scanBatch(mobula, mint, batch, signal);
    for (const position of positions) found.set(position.wallet, position);
    walletsChecked += checked;
  });
  const positions = unique.flatMap((wallet) => {
    const position = found.get(wallet);
    return position ? [position] : [];
  });
  await fillFirstBuys(mobula, mint, positions, signal);
  return { positions: positions.map(({ tradeLowerBound: _, ...position }) => position), walletsChecked };
}
