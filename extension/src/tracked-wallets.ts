import { isSolanaAddressFormat } from '../../shared/solana.ts';

const trackingKey = (wallet: string) => `tracked-kol:${wallet}`;

export async function trackedWallets(wallets: string[]): Promise<Set<string>> {
  if (!wallets.length) return new Set();
  const saved = await globalThis.chrome?.storage?.local?.get(wallets.map(trackingKey));
  return new Set(wallets.filter((wallet) => saved?.[trackingKey(wallet)] === true));
}

export async function setWalletTracked(wallet: string, tracked: boolean) {
  const storage = globalThis.chrome?.storage?.local;
  if (!storage || !isSolanaAddressFormat(wallet)) throw new Error('Tracked wallet storage unavailable');
  const key = trackingKey(wallet);
  if (tracked) await storage.set({ [key]: true });
  else await storage.remove(key);
}
