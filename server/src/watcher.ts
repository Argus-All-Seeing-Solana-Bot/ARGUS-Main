import { claimedStatusId, isSolanaAddressFormat } from '../../shared/solana.ts';
import { ProviderError } from './live-http.ts';
import type { Deps } from './lookup.ts';
import { launchMillis } from '../../shared/launch-time.ts';

interface WatcherMatch {
  mint: string;
  name: string | null;
  symbol: string | null;
  logo: string | null;
  description: string | null;
  createdAt: number | null;
  links: string[];
}

function parseMatch(value: unknown, postId: string): WatcherMatch | null {
  if (typeof value !== 'object' || !value) return null;
  const row = value as Record<string, unknown>;
  const str = (key: string, max: number) =>
    typeof row[key] === 'string' ? row[key].trim().slice(0, max) || null : null;
  const mint = str('mint', 100);
  if (!mint || !isSolanaAddressFormat(mint)) return null;
  const links = ['twitter', 'website', 'telegram'].flatMap((key) => {
    const link = str(key, 500);
    return link ? [link] : [];
  });
  if (!links.some((url) => claimedStatusId(url) === postId)) return null;
  const createdAt = launchMillis(row.created_at);
  return {
    mint,
    name: str('name', 150),
    symbol: str('symbol', 50),
    logo: str('logo', 500),
    description: str('description', 500),
    createdAt,
    links,
  };
}

async function importPostMatches(
  id: string,
  deps: Deps,
  signal?: AbortSignal,
): Promise<{ count: number; rejected: number }> {
  if (!/^\d{1,25}$/.test(id)) throw new ProviderError('launch_watcher', 'bad_content', 'Invalid X post ID');
  const { watcherUrl, watcherToken } = deps.cfg;
  const key = `watcher:imported:${id}`;
  const cached = await deps.store.cacheGet<{ count: number; rejected: number }>(key);
  if (cached !== undefined) return cached;
  const host = new URL(watcherUrl).hostname;
  const res = await deps.http.request({
    url: `${watcherUrl.replace(/\/$/, '')}/v1/post/${id}`,
    provider: 'launch_watcher',
    headers: { authorization: `Bearer ${watcherToken}` },
    maxBytes: 500_000,
    timeoutMs: 3_000,
    allowHosts: [host],
    noFollow: true,
    signal,
  });
  if (res.status !== 200)
    throw new ProviderError('launch_watcher', 'http', `Launch watcher answered HTTP ${res.status}`, res.status);
  let data: { postId?: string; tokens?: unknown[] } | null;
  try {
    data = JSON.parse(res.body.toString('utf8')) as typeof data;
  } catch {
    throw new ProviderError('launch_watcher', 'bad_content', 'Launch watcher response was not JSON');
  }
  // Older watcher responses omitted the envelope ID. Each row must still link the requested post.
  if (!data || !Array.isArray(data.tokens) || (data.postId !== undefined && data.postId !== id)) {
    throw new ProviderError('launch_watcher', 'bad_content', 'Launch watcher response did not match the X post');
  }
  let count = 0;
  let rejected = 0;
  for (const raw of data.tokens) {
    const token = parseMatch(raw, id);
    if (!token) {
      rejected++;
      continue;
    }
    await deps.store.noteLinkedToken(token.mint, { ...token, via: 'launch-watcher' }, token.links);
    count++;
  }
  const result = { count, rejected };
  await deps.store.cacheSet(key, result, 30_000);
  return result;
}

export async function syncPostLinksFromWatcher(postIds: string[], deps: Deps, signal?: AbortSignal) {
  const results = await Promise.allSettled([...new Set(postIds)].map((id) => importPostMatches(id, deps, signal)));
  signal?.throwIfAborted();
  let count = 0;
  let incomplete = false;
  for (const result of results) {
    if (result.status === 'rejected') incomplete = true;
    else {
      count += result.value.count;
      incomplete ||= result.value.rejected > 0;
    }
  }
  return { count, incomplete };
}
