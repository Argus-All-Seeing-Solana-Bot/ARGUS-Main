// Enrichment for found tokens: Helius DAS (name, symbol, description, image,
// supply, price), on-chain mint/freeze authority, social links, and a small
// thumbnail rendered server-side so the extension never loads remote images.
import type { Deps } from './lookup.ts';
import { tokenSocialLinks } from './store-types.ts';
import { readTokens } from './read-tokens.ts';
import { ImageRejected } from './image-processing.ts';
import type { Classified, DasAsset } from './providers.ts';
import { fetchImageBytes } from './media.ts';
import { fetchOffchainMetadata, type OffchainMetadata } from './metadata.ts';
import type { TokenLinkOut } from '../../shared/types.ts';

export interface Profile {
  das: DasAsset | null;
  cls: Classified | null;
  links: string[];
  launchLogo: string | null;
  thumb?: string;
}

/** DAS + mint accounts for many mints in two batched RPC calls. Never throws; reports DAS failure. */
export async function loadProfiles(
  mints: string[],
  deps: Deps,
  signal?: AbortSignal,
): Promise<{ profiles: Map<string, Profile>; dasError: string | null; classificationError: string | null }> {
  const profiles = new Map<string, Profile>();
  let das = new Map<string, DasAsset>();
  let dasError: string | null = null;
  let cls = new Map<string, Classified>();
  const ids = [...new Set(mints)];
  if (!ids.length) return { profiles, dasError, classificationError: null };
  const [[d, c], rows] = await Promise.all([
    Promise.allSettled([deps.rpc.getAssets(ids, signal), deps.rpc.classify(ids, signal)]),
    readTokens(deps.store, ids),
  ]);
  if (d.status === 'fulfilled') das = d.value;
  else dasError = (d.reason as Error).message;
  if (c.status === 'fulfilled') cls = c.value;
  for (const m of ids) {
    const row = rows.get(m);
    const links = tokenSocialLinks(row);
    profiles.set(m, { das: das.get(m) ?? null, cls: cls.get(m) ?? null, links, launchLogo: row?.launch_logo ?? null });
  }
  return { profiles, dasError, classificationError: c.status === 'rejected' ? (c.reason as Error).message : null };
}

/** Social links from the metadata JSON (twitter/website/telegram), cached a day per mint. */
export async function liveLinks(
  mint: string,
  jsonUri: string,
  deps: Deps,
  signal?: AbortSignal,
  timeoutMs = 3500,
): Promise<OffchainMetadata | null> {
  const key = `meta:${mint}`;
  const hit = await deps.store.cacheGet<OffchainMetadata | null>(key);
  if (hit !== undefined) return hit;
  const sig = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  try {
    const m = await fetchOffchainMetadata(deps.http, jsonUri, deps.cfg.metadataHosts, sig, 1000);
    await deps.store.cacheSet(key, m, 86_400_000);
    return m;
  } catch {
    if (signal?.aborted) throw signal.reason;
    await deps.store.cacheSet(key, null, 1_800_000);
    return null;
  }
}

/** 72px WebP data URL of a token image, cached a day per mint (failures for 5 minutes). */
export async function thumbFor(mint: string, urls: string[], deps: Deps, signal?: AbortSignal): Promise<string | null> {
  const key = `thumb:${mint}`;
  const hit = await deps.store.cacheGet<string | null>(key);
  if (hit !== undefined) return hit;
  const image = await fetchFirstImage(urls, deps, signal, 5000);
  if (!image) {
    if (!signal?.aborted) await deps.store.cacheSet(key, null, 300_000);
    return null;
  }
  try {
    const data = await deps.images.thumbnail(image.bytes, deps.cfg.maxImagePixels, signal);
    await deps.store.cacheSet(key, data, 86_400_000);
    return data;
  } catch (error) {
    if (!signal?.aborted && error instanceof ImageRejected) await deps.store.cacheSet(key, null, 300_000);
    return null;
  }
}

/** Try each URL in order (Helius CDN, then the original and its IPFS alternatives). */
export async function fetchFirstImage(
  urls: string[],
  deps: Deps,
  signal: AbortSignal | undefined,
  perTryMs: number,
): Promise<{ url: string; bytes: Buffer } | null> {
  for (const url of urls) {
    if (signal?.aborted) return null;
    try {
      const sig = AbortSignal.any([AbortSignal.timeout(perTryMs), ...(signal ? [signal] : [])]);
      const bytes = await fetchImageBytes(
        deps.http,
        url,
        'artwork',
        deps.cfg.artworkHosts,
        deps.cfg.maxImageBytes,
        sig,
        1000,
      );
      return { url, bytes };
    } catch {
      /* next source */
    }
  }
  return null;
}

/** Image URLs to try for a token, best first: the Helius CDN copy, then the original. */
export function imageUrlsOf(p: Profile | undefined): string[] {
  return [...new Set([p?.das?.cdnImage, p?.das?.image, p?.launchLogo].filter((x): x is string => !!x))];
}

export function categorizeLinks(urls: string[]): TokenLinkOut[] {
  const out: TokenLinkOut[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const key = `${host}${u.pathname.replace(/\/$/, '')}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (host === 'x.com' || host === 'twitter.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      const label =
        parts[1] === 'status'
          ? `Post by @${parts[0]}`
          : parts[0] === 'i' && parts[1] === 'communities'
            ? 'X community'
            : parts[0]
              ? `@${parts[0]}`
              : 'X';
      out.push({ kind: 'x', label, url: u.toString() });
    } else if (host === 't.me' || host === 'telegram.me')
      out.push({ kind: 'telegram', label: 'Telegram', url: u.toString() });
    else
      out.push({ kind: out.some((l) => l.kind === 'website') ? 'other' : 'website', label: host, url: u.toString() });
  }
  return out.slice(0, 6);
}
