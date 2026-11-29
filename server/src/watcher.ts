// Client for the Argus launch watcher (workers/launch-watcher): every new Solana
// launch with the X post its metadata links. Before checking which tokens link a
// post, the lookup asks the watcher and copies its answer into the local index.
import type { Deps } from './lookup.ts';
import { ProviderError } from './http.ts';

export interface WatcherToken {
  mint: string;
  name: string | null;
  symbol: string | null;
  logo: string | null;
  description: string | null;
  source: string | null;
  created_at: number | null;
  twitter: string | null;
  website: string | null;
  telegram: string | null;
}

/** Fetch watcher records for these post IDs and store them locally. Returns how many tokens it added or updated. */
export async function syncPostLinksFromWatcher(postIds: string[], deps: Deps, signal?: AbortSignal): Promise<number> {
  const { watcherUrl, watcherToken } = deps.cfg;
  if (!watcherUrl || !watcherToken) return 0;
  const host = new URL(watcherUrl).hostname;
  let n = 0;
  for (const id of postIds) {
    const key = `watcher:${id}`;
    let tokens = deps.store.cacheGet<WatcherToken[]>(key);
    if (!tokens) {
      const res = await deps.http.request({
        url: `${watcherUrl.replace(/\/$/, '')}/v1/post/${id}`,
        provider: 'launch_watcher',
        headers: { authorization: `Bearer ${watcherToken}` },
        maxBytes: 500_000,
        timeoutMs: 3_000,
        allowHosts: [host],
        signal,
      });
      if (res.status !== 200) throw new ProviderError('launch_watcher', 'http', `Launch watcher answered HTTP ${res.status}`, res.status);
      tokens = (JSON.parse(res.body.toString('utf8')) as { tokens?: WatcherToken[] }).tokens ?? [];
      deps.store.cacheSet(key, tokens, 30_000);
    }
    for (const t of tokens) {
      deps.store.noteLinkedToken(t.mint, { name: t.name, symbol: t.symbol, description: t.description, via: 'launch-watcher' }, [t.twitter, t.website, t.telegram].filter((x): x is string => !!x));
      n++;
    }
  }
  return n;
}
