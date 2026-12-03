import { readBoundedJson } from './json-response.ts';
import { launchFromToken, pulseViewRows, type Launch } from './parse.ts';

const STATE_KEY = 'launch-coverage:v1';
const CHECKPOINT_MS = 30_000;
const SETTLE_MS = 15_000;
const RETRY_MS = 30_000;
const MAX_ATTEMPTS = 3;
const MAX_WINDOW_MS = 10 * 60_000;
const PAGE_LIMIT = 100;
const PULSE_URL = 'https://api.mobula.io/api/2/pulse';
const BACKFILL_VIEW = 'argus-launch-backfill';

interface Interval {
  from: number;
  to: number;
}

interface PendingGap extends Interval {
  revision: string;
  readyAt: number;
  attempts: number;
}

interface BackfillRows {
  launches: Launch[];
  limited: boolean;
}

interface CoverageState {
  checkpoint?: { session: string; at: number };
  pending?: PendingGap;
  latest?: Interval & {
    result: 'backfilled' | 'limited' | 'unavailable';
    queued: number;
    checkedFrom: number;
  };
  limitedGaps?: number;
}

interface CoverageStorage {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
}

interface CoverageDependencies {
  load: (range: Interval) => Promise<BackfillRows>;
  enqueue: (launch: Launch, now: number) => void;
  transaction: <T>(run: () => T) => T;
}

export async function fetchBackfill(
  range: Interval,
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<BackfillRows> {
  const res = await fetcher(PULSE_URL, {
    method: 'POST',
    headers: { authorization: apiKey, 'content-type': 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(5_000),
    body: JSON.stringify({
      assetMode: true,
      views: [
        {
          name: BACKFILL_VIEW,
          model: 'new',
          chainId: ['solana:solana'],
          sortBy: 'created_at',
          sortOrder: 'desc',
          limit: PAGE_LIMIT,
          filters: { created_at: { gte: new Date(range.from), lte: new Date(range.to) } },
        },
      ],
    }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Mobula backfill returned HTTP ${res.status}`);
  }
  const value = await readBoundedJson(res, 2_000_000);
  const frame = value as { type?: string; payload?: unknown } | null;
  const rows = pulseViewRows(frame?.type === 'sync' ? frame.payload : value, BACKFILL_VIEW);
  if (!rows) throw new Error('Mobula backfill response did not contain the requested view');
  const launches = new Map<string, Launch>();
  let limited = rows.length >= PAGE_LIMIT;
  for (const row of rows.slice(0, PAGE_LIMIT)) {
    const launch = launchFromToken(row);
    if (!launch?.createdAt || launch.createdAt < range.from || launch.createdAt > range.to) {
      limited = true;
      continue;
    }
    if (!launches.has(launch.mint)) launches.set(launch.mint, launch);
  }
  return { launches: [...launches.values()], limited };
}

function queueGap(state: CoverageState, start: number, now: number) {
  const from = Math.max(0, start);
  if (from >= now) return;
  const prior = state.pending;
  state.pending = {
    revision: crypto.randomUUID(),
    from: Math.min(from, prior?.from ?? from),
    to: Math.max(now, prior?.to ?? now),
    readyAt: Math.max(now + SETTLE_MS, prior?.readyAt ?? 0),
    attempts: 0,
  };
}

export class LaunchCoverage {
  private readonly store: CoverageStorage;
  private readonly deps: CoverageDependencies;
  private running = false;
  private observedAt = 0;
  private session = '';

  constructor(store: CoverageStorage, deps: CoverageDependencies) {
    this.store = store;
    this.deps = deps;
  }

  private read() {
    return this.store.get<CoverageState>(STATE_KEY) ?? {};
  }

  observe(session: string, at: number) {
    if (session === this.session && at - this.observedAt < CHECKPOINT_MS) return;
    const state = this.read();
    if (state.checkpoint && state.checkpoint.session !== session)
      queueGap(state, state.checkpoint.at - CHECKPOINT_MS, at);
    state.checkpoint = { session, at };
    this.store.put(STATE_KEY, state);
    this.observedAt = at;
    this.session = session;
  }

  reportDropped(from: number, now: number) {
    const state = this.read();
    queueGap(state, Math.min(from, now) - CHECKPOINT_MS, now);
    this.store.put(STATE_KEY, state);
  }

  status() {
    const { checkpoint, pending, latest, limitedGaps } = this.read();
    return {
      checkpointAt: checkpoint?.at ?? null,
      pending: pending ? { from: pending.from, to: pending.to, retries: pending.attempts } : null,
      latest: latest ?? null,
      limitedGaps: limitedGaps ?? 0,
    };
  }

  private finish(gap: PendingGap, range: Interval, now: number, result: BackfillRows | null) {
    this.deps.transaction(() => {
      const state = this.read();
      if (state.pending?.revision !== gap.revision) return;
      if (!result && gap.attempts + 1 < MAX_ATTEMPTS) {
        state.pending = {
          ...gap,
          revision: crypto.randomUUID(),
          attempts: gap.attempts + 1,
          readyAt: now + RETRY_MS,
        };
      } else {
        for (const launch of result?.launches ?? []) this.deps.enqueue(launch, now);
        const status = !result ? 'unavailable' : result.limited || range.from !== gap.from ? 'limited' : 'backfilled';
        state.latest = {
          from: gap.from,
          to: gap.to,
          checkedFrom: range.from,
          result: status,
          queued: result?.launches.length ?? 0,
        };
        if (status !== 'backfilled') state.limitedGaps = (state.limitedGaps ?? 0) + 1;
        delete state.pending;
      }
      this.store.put(STATE_KEY, state);
    });
  }

  async recover(now: number, clock: () => number = Date.now) {
    const { pending } = this.read();
    if (!pending || this.running || pending.readyAt > now) return;
    this.running = true;
    try {
      const range = { from: Math.max(pending.from, pending.to - MAX_WINDOW_MS), to: pending.to };
      const result = await this.deps.load(range).catch(() => null);
      this.finish(pending, range, clock(), result);
    } finally {
      this.running = false;
    }
  }
}
