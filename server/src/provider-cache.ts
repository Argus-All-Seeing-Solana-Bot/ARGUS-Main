import type { CacheEntry, StoreBackend } from './store-types.ts';

export type ProviderCache = Pick<StoreBackend, 'cacheGet' | 'cacheGetMany' | 'cacheSet' | 'cacheSetMany'>;

export async function readProviderCache<T>(store: ProviderCache, keys: readonly string[]): Promise<Map<string, T>> {
  if (!keys.length) return new Map();
  if (store.cacheGetMany) return store.cacheGetMany<T>(keys);
  const rows = await Promise.all(keys.map(async (key) => [key, await store.cacheGet<T>(key)] as const));
  const values = new Map<string, T>();
  for (const [key, value] of rows) if (value !== undefined) values.set(key, value);
  return values;
}

export async function writeProviderCache(store: ProviderCache, entries: readonly CacheEntry[]): Promise<void> {
  if (!entries.length) return;
  if (store.cacheSetMany) return store.cacheSetMany(entries);
  await Promise.all(entries.map(({ key, value, ttlMs }) => store.cacheSet(key, value, ttlMs)));
}
