import { isSolanaAddressFormat } from '../../shared/solana.ts';
import type { HolderPosition, HolderProfile } from '../../shared/types.ts';
import type { Deps } from './lookup.ts';
import { finiteDecimal, nonnegativeNumber } from './metrics.ts';

const POSITION_LIMIT = 12;
const LABELS = new Set([
  'sniper',
  'insider',
  'bundler',
  'proTrader',
  'smartTrader',
  'freshTrader',
  'freshTrader30d',
  'dev',
  'liquidityPool',
  'locker',
]);

function count(value: unknown): number | null {
  const parsed = nonnegativeNumber(value);
  return parsed !== null && Number.isSafeInteger(parsed) ? parsed : null;
}

function position(value: unknown, mint: string): HolderPosition | null {
  const row = value as Record<string, unknown> | null;
  if (
    row?.chainId !== 'solana:solana' ||
    row.tokenAddress !== mint ||
    typeof row.walletAddress !== 'string' ||
    !isSolanaAddressFormat(row.walletAddress)
  ) {
    return null;
  }

  const balance = nonnegativeNumber(finiteDecimal(row.tokenAmount));
  const valueUsd = nonnegativeNumber(finiteDecimal(row.tokenAmountUSD));
  const share = nonnegativeNumber(finiteDecimal(row.percentageOfTotalSupply));
  const sharePct = share !== null && share <= 100 ? share : null;
  if (balance === 0 || !(balance || sharePct || valueUsd)) return null;

  const metadata = row.walletMetadata as { entityName?: unknown; entityType?: unknown } | null;
  const labelList = Array.isArray(row.labels)
    ? new Set(row.labels.filter((label): label is string => typeof label === 'string' && LABELS.has(label)))
    : new Set<string>();
  const type = typeof metadata?.entityType === 'string' ? metadata.entityType : '';
  const pool = labelList.has('liquidityPool') || /^liquidity[\s_-]?pool$/i.test(type);
  const locker = labelList.has('locker') || type.toLowerCase() === 'locker';
  return {
    wallet: row.walletAddress,
    sharePct,
    amount: balance,
    valueUsd,
    entity: typeof metadata?.entityName === 'string' ? metadata.entityName.trim().slice(0, 100) || null : null,
    labels: pool ? ['liquidityPool'] : locker ? ['locker'] : [...labelList],
    buys: count(row.buys),
    sells: count(row.sells),
    realizedPnlUsd: finiteDecimal(row.realizedPnlUSD),
  };
}

function parsePositionList(value: unknown, mint: string) {
  const envelope = value as { data?: unknown; totalCount?: unknown } | null;
  if (!Array.isArray(envelope?.data)) return null;
  const wallets = new Map<string, HolderPosition>();
  const rows = envelope.data.slice(0, POSITION_LIMIT);
  for (const row of rows) {
    const parsed = position(row, mint);
    if (parsed && !wallets.has(parsed.wallet)) wallets.set(parsed.wallet, parsed);
  }

  const positions = [...wallets.values()].sort(
    (a, b) => (b.sharePct ?? -1) - (a.sharePct ?? -1) || (b.amount ?? -1) - (a.amount ?? -1),
  );
  const total = count(envelope.totalCount);
  const complete = positions.length === rows.length && total !== null && total >= positions.length;
  if (!positions.length && !(rows.length === 0 && total === 0)) return null;
  return { positions, total: complete ? total : null, complete };
}

export async function loadHolderProfile(mint: string, deps: Deps, outer?: AbortSignal): Promise<HolderProfile> {
  outer?.throwIfAborted();
  const unavailable: HolderProfile = {
    mint,
    status: 'unavailable',
    fetchedAt: null,
    totalHolders: null,
    top10SharePct: null,
    top50SharePct: null,
    positions: [],
  };
  if (!deps.mobula || !isSolanaAddressFormat(mint)) return unavailable;

  const key = `mobula:holders:v1:${mint}`;
  const cached = await deps.store.cacheGet<HolderProfile>(key);
  if (cached) return cached;

  const budget = AbortSignal.timeout(4_000);
  const signal = outer ? AbortSignal.any([budget, outer]) : budget;
  const [summary, rows] = await Promise.all([
    deps.mobula.holderSummary(mint, signal).catch(() => null),
    deps.mobula.holderPositions(mint, POSITION_LIMIT, signal).catch(() => null),
  ]);
  outer?.throwIfAborted();

  const listed = parsePositionList(rows, mint);
  const positions = listed?.positions ?? [];
  const hasPositions = positions.length > 0;
  const summaryCount = summary?.totalHolders ?? null;
  const totalHolders =
    summaryCount !== null && summaryCount >= positions.length ? summaryCount : (listed?.total ?? null);
  const top10 = summary?.top10SharePct ?? null;
  const top50 = summary?.top50SharePct ?? null;
  const inconsistentShares = top10 !== null && top50 !== null && top10 > top50;
  const top10SharePct = inconsistentShares ? null : top10;
  const top50SharePct = inconsistentShares ? null : top50;
  const hasSummary = top10SharePct !== null && top50SharePct !== null && totalHolders !== null;
  const hasData = hasPositions || totalHolders !== null || top10SharePct !== null || top50SharePct !== null;
  const hasList = listed?.complete && (hasPositions || totalHolders === 0);
  const status = hasList && hasSummary ? 'ready' : hasData ? 'partial' : 'unavailable';
  const profile: HolderProfile = {
    mint,
    status,
    fetchedAt: hasData ? new Date().toISOString() : null,
    totalHolders,
    top10SharePct,
    top50SharePct,
    positions,
  };
  await deps.store.cacheSet(key, profile, status === 'ready' ? 45_000 : 6_000);
  return profile;
}
