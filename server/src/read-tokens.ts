import type { StoreBackend, TokenRow } from './store-types.ts';

export async function readTokens(store: StoreBackend, mints: readonly string[]): Promise<Map<string, TokenRow>> {
  const unique = [...new Set(mints)];
  if (!unique.length) return new Map();
  if (store.getTokens) return store.getTokens(unique);
  const rows = await Promise.all(unique.map((mint) => store.getToken(mint)));
  return new Map(rows.flatMap((row) => (row ? [[row.mint, row]] : [])));
}
