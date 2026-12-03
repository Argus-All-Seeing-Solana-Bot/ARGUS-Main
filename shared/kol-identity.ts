import { isSolanaAddressFormat } from './solana.ts';
import type { KolIdentity } from './types.ts';

export const MAX_KOL_DIRECTORY_ENTRIES = 2000;

export function parseKolIdentity(value: unknown): KolIdentity | null {
  if (!value || typeof value !== 'object') return null;
  const { wallet, name, xHandle, avatarUrl } = value as Record<string, unknown>;
  if (typeof wallet !== 'string' || !isSolanaAddressFormat(wallet)) return null;
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\x00-\x1f\x7f]/.test(name)) return null;
  const handle = typeof xHandle === 'string' ? xHandle.replace(/^@/, '') : xHandle;
  if (handle != null && (typeof handle !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(handle))) return null;
  let avatar: string | null = null;
  if (avatarUrl != null) {
    if (typeof avatarUrl !== 'string' || avatarUrl.length > 400) return null;
    try {
      const url = new URL(avatarUrl);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
      avatar = url.href;
      if (avatar.length > 400) return null;
    } catch {
      return null;
    }
  }
  return { wallet, name: name.trim(), xHandle: handle ?? null, avatarUrl: avatar };
}
