import { pool } from '../../../shared/pool.ts';
import { claimedStatusId } from '../../../shared/solana.ts';
import { launchPostId } from './launch-store.ts';
import type { LaunchMetadata } from './metadata.ts';
import type { Launch } from './parse.ts';

interface OutboxStorage {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
  delete(key: string): boolean;
  list<T>(options: { prefix: string; end?: string; limit: number }): Iterable<[string, T]>;
}

interface Entry {
  launch: Launch;
  attempts: number;
  readyAt: number;
}

interface Batch {
  revision: string;
  entries: Entry[];
}

interface OutboxDependencies {
  loadMetadata: (uri: string, attempt: number) => Promise<LaunchMetadata | null>;
  writeLaunches: (launches: Launch[], recordedAt: number) => Promise<void>;
  flush: () => Promise<void>;
}

interface Receipt {
  recorded: number;
  withPostLink: number;
  metadataFailed: number;
}

const PREFIX = 'launch-outbox:';
const WINDOW_MS = 4_000;
const MAX_PER_DRAIN = 24;
const MAX_WINDOW_BATCHES = 64;
const MAX_SCAN = 24;
const RETRY_MS = 8_000;

function windowStart(now: number): number {
  return Math.floor(now / WINDOW_MS) * WINDOW_MS;
}

function keyFor(window: number, i: number): string {
  return `${PREFIX}${String(window).padStart(14, '0')}:${String(i).padStart(2, '0')}`;
}

function betterSocial(current: string | null, extra: string | null): string | null {
  return claimedStatusId(current) ? current : claimedStatusId(extra) ? extra : (current ?? extra);
}

async function prepare(
  entry: Entry,
  deps: OutboxDependencies,
  now: number,
): Promise<{ launch?: Launch; retry?: Entry; metadataFailed?: true }> {
  const { launch, attempts } = entry;
  if (!launch.metadataUri || launchPostId(launch)) return { launch };
  const metadata = await deps.loadMetadata(launch.metadataUri, attempts);
  if (metadata) {
    return {
      launch: {
        ...launch,
        twitter: betterSocial(launch.twitter, metadata.twitter),
        website: betterSocial(launch.website, metadata.website),
        telegram: launch.telegram ?? metadata.telegram,
        description: launch.description ?? metadata.description,
        logo: launch.logo ?? metadata.image,
      },
    };
  }
  if (attempts >= 2) return { launch, metadataFailed: true };
  return { retry: { launch, attempts: attempts + 1, readyAt: now + RETRY_MS } };
}

export class LaunchOutbox {
  private readonly store: OutboxStorage;
  private readonly deps: OutboxDependencies;

  constructor(store: OutboxStorage, deps: OutboxDependencies) {
    this.store = store;
    this.deps = deps;
  }

  enqueue(launch: Launch, now: number): void {
    // The current time bucket is writable. Drains only read closed buckets.
    const window = windowStart(now);
    for (let i = 0; i < MAX_WINDOW_BATCHES; i++) {
      const key = keyFor(window, i);
      const batch = this.store.get<Batch>(key);
      if (batch?.entries.some((entry) => entry.launch.mint === launch.mint)) return;
      if (batch && batch.entries.length >= MAX_PER_DRAIN) continue;
      this.store.put<Batch>(key, {
        revision: crypto.randomUUID(),
        entries: [...(batch?.entries ?? []), { launch, attempts: 0, readyAt: now }],
      });
      return;
    }
    throw new Error('Launch intake exceeded the current storage window');
  }

  pending(now = Date.now()) {
    const batches = [...this.store.list<Batch>({ prefix: PREFIX, limit: MAX_SCAN + 1 })];
    const oldest = batches[0]?.[0].slice(PREFIX.length).split(':')[0];
    return {
      queued: batches.reduce((count, [, batch]) => count + batch.entries.length, 0),
      queuedIsLowerBound: batches.length > MAX_SCAN,
      oldestQueuedAgeMs: oldest ? Math.max(0, now - Number(oldest)) : null,
    };
  }

  async drain(now: number): Promise<Receipt> {
    const receipt = { recorded: 0, withPostLink: 0, metadataFailed: 0 };
    const batches = [...this.store.list<Batch>({ prefix: PREFIX, end: keyFor(windowStart(now), 0), limit: MAX_SCAN })];
    const plans = [];
    let remaining = MAX_PER_DRAIN;
    for (const [key, batch] of batches) {
      const work: { index: number; entry: Entry }[] = [];
      batch.entries.forEach((entry, index) => {
        if (remaining > 0 && entry.readyAt <= now) {
          work.push({ index, entry });
          remaining--;
        }
      });
      if (work.length)
        plans.push({ key, batch, work, results: new Map<number, Awaited<ReturnType<typeof prepare>>>() });
      if (!remaining) break;
    }
    if (!plans.length) return receipt;

    await this.deps.flush();
    await pool(
      plans.flatMap((plan) => plan.work.map((item) => ({ plan, item }))),
      5,
      async ({ plan, item }) => {
        plan.results.set(item.index, await prepare(item.entry, this.deps, now));
      },
    );
    const ready = plans.flatMap(({ results, work }) =>
      work.flatMap(({ index }) => {
        const launch = results.get(index)?.launch;
        return launch ? [launch] : [];
      }),
    );
    if (ready.length) await this.deps.writeLaunches(ready, now);

    for (const { key, batch, results } of plans) {
      // A stale drain may have written to D1. It cannot change a newer local revision.
      if (this.store.get<Batch>(key)?.revision !== batch.revision) continue;
      const entries = batch.entries.flatMap((entry, index) => {
        const result = results.get(index);
        if (!result) return [entry];
        if (result.retry) return [result.retry];
        receipt.recorded++;
        if (result.launch && launchPostId(result.launch)) receipt.withPostLink++;
        if (result.metadataFailed) receipt.metadataFailed++;
        return [];
      });
      if (entries.length) this.store.put<Batch>(key, { revision: crypto.randomUUID(), entries });
      else this.store.delete(key);
    }
    await this.deps.flush();
    return receipt;
  }
}
