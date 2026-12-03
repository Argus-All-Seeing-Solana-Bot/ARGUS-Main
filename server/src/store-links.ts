import { claimedStatusId } from '../../shared/solana.ts';
import { linkedXProfileHandle } from '../../shared/x-profile.ts';

export const INDEXED_SOURCES = { 'dexscreener-search': 'dexscreener', 'metadata-search': 'metadata' } as const;

export function exactPostLinks(links: string[]): Map<string, string> {
  const posts = new Map<string, string>();
  for (const link of links) {
    const id = claimedStatusId(link);
    if (id && !posts.has(id)) posts.set(id, link);
  }
  return posts;
}

export function exactProfileHandles(links: string[]): string[] {
  return [...new Set(links.map(linkedXProfileHandle).filter((handle) => handle !== null))];
}
