import { createHash } from 'node:crypto';
import { pool } from '../../shared/pool.ts';
import type { KolIdentity, KolPosition, KolTokenActivity } from '../../shared/types.ts';
import { kolAvatar } from './kol-avatar.ts';
import { loadKolDirectory } from './kol-directory.ts';
import { loadKolPositions } from './kol-positions.ts';
import type { Deps } from './lookup.ts';
import { waitForTask } from './request-task.ts';

const MAX_AVATARS = 32;
const MAX_AVATAR_CONCURRENCY = 4;
interface ActivitySnapshot {
  activity: KolTokenActivity;
  unresolvedAvatars: number[];
}
const pending = new WeakMap<Deps, Map<string, Promise<ActivitySnapshot>>>();
const unavailable: KolTokenActivity = {
  status: 'unavailable',
  positions: [],
  checkedAt: null,
  walletsChecked: 0,
  walletsTotal: 0,
};

async function fillAvatars(
  snapshot: ActivitySnapshot,
  identities: ReadonlyMap<string, KolIdentity>,
  deps: Deps,
  signal?: AbortSignal,
): Promise<ActivitySnapshot> {
  if (!snapshot.unresolvedAvatars.length) return snapshot;
  const positions = [...snapshot.activity.positions];
  const unresolvedAvatars: number[] = [];
  const deadline = AbortSignal.timeout(1_500);
  const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
  await pool(snapshot.unresolvedAvatars, MAX_AVATAR_CONCURRENCY, async (i) => {
    const row = positions[i];
    if (!row) return;
    const avatar = await kolAvatar(row.wallet, identities.get(row.wallet)?.avatarUrl ?? null, deps, budget);
    if (avatar === undefined) unresolvedAvatars.push(i);
    else if (avatar) positions[i] = { ...row, avatar };
  });
  signal?.throwIfAborted();
  return { activity: { ...snapshot.activity, positions }, unresolvedAvatars };
}

async function checkActivity(
  mint: string,
  identities: ReadonlyMap<string, KolIdentity>,
  deps: Deps,
): Promise<ActivitySnapshot> {
  const walletsTotal = identities.size;
  if (!walletsTotal)
    return {
      activity: { ...unavailable, status: 'ready', checkedAt: new Date().toISOString() },
      unresolvedAvatars: [],
    };
  if (!deps.mobula) return { activity: { ...unavailable, walletsTotal }, unresolvedAvatars: [] };

  const { positions, walletsChecked } = await loadKolPositions(
    deps.mobula,
    mint,
    [...identities.keys()],
    AbortSignal.timeout(7_500),
  ).catch(() => ({ positions: [], walletsChecked: 0 }));
  if (!walletsChecked) return { activity: { ...unavailable, walletsTotal }, unresolvedAvatars: [] };

  const matched = positions
    .flatMap((position) => {
      const identity = identities.get(position.wallet);
      return identity ? [{ ...identity, ...position }] : [];
    })
    .sort(
      (a, b) =>
        Number(a.state === 'exited') - Number(b.state === 'exited') ||
        a.name.localeCompare(b.name) ||
        a.wallet.localeCompare(b.wallet),
    );
  const result: KolPosition[] = matched.map(({ avatarUrl: _source, ...row }) => ({ ...row, avatar: null }));
  const activity: KolTokenActivity = {
    status: walletsChecked === walletsTotal ? 'ready' : 'partial',
    checkedAt: new Date().toISOString(),
    walletsChecked,
    walletsTotal,
    positions: result,
  };
  return fillAvatars(
    {
      activity,
      unresolvedAvatars: matched.slice(0, MAX_AVATARS).flatMap(({ avatarUrl }, i) => (avatarUrl ? [i] : [])),
    },
    identities,
    deps,
  );
}

export async function loadKolTokenActivity(mint: string, deps: Deps, signal?: AbortSignal): Promise<KolTokenActivity> {
  signal?.throwIfAborted();
  const roster = await waitForTask(loadKolDirectory(deps), signal);
  if (!roster) return unavailable;
  signal?.throwIfAborted();
  const revision = createHash('sha256').update(JSON.stringify(roster)).digest('hex').slice(0, 20);
  const key = `kol:activity:v3:${mint}:${revision}`;
  const identities = new Map(roster.map((row) => [row.wallet, row]));
  const cached = await deps.store.cacheGet<ActivitySnapshot>(key);
  if (cached) return (await fillAvatars(cached, identities, deps, signal)).activity;

  const flights = pending.get(deps) ?? new Map<string, Promise<ActivitySnapshot>>();
  pending.set(deps, flights);
  let request = flights.get(key);
  if (!request) {
    request = checkActivity(mint, identities, deps)
      .then(async (result) => {
        if (result.activity.status !== 'unavailable')
          await deps.store.cacheSet(key, result, result.activity.status === 'ready' ? 60_000 : 15_000);
        return result;
      })
      .finally(() => flights.delete(key));
    flights.set(key, request);
  }
  return (await waitForTask(request, signal)).activity;
}
