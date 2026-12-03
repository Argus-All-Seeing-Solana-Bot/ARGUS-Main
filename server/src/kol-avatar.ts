import { createHash } from 'node:crypto';
import { encodeAvatar } from '../../shared/kol-avatar.ts';
import { ImageRejected } from './image-processing.ts';
import { kolDirectoryOrigin } from './kol-directory.ts';
import { ProviderError } from './live-http.ts';
import type { Deps } from './lookup.ts';
import { fetchImageBytes } from './media.ts';

const MAX_AVATAR_BYTES = 500_000;

async function fetchDirectoryAvatar(url: URL, deps: Deps, signal: AbortSignal) {
  const response = await deps.http.request({
    url: url.href,
    provider: 'kol_avatar',
    headers: { authorization: `Bearer ${deps.cfg.kolDirectoryToken}` },
    maxBytes: 16_000,
    timeoutMs: 1_500,
    allowHosts: [url.hostname],
    noFollow: true,
    recordFixture: false,
    signal,
  });
  if (response.status !== 200)
    throw new ProviderError('kol_avatar', 'http', 'Directory avatar unavailable', response.status);
  if (response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'image/webp')
    throw new ImageRejected('Unsupported directory avatar format');
  const avatar = encodeAvatar(response.body);
  if (!avatar) throw new ImageRejected('Invalid directory avatar');
  return avatar;
}

function definitelyUnavailable(error: unknown) {
  return (
    error instanceof ImageRejected ||
    (error instanceof ProviderError &&
      (error.kind === 'too_large' || error.kind === 'bad_content' || error.status === 404 || error.status === 410))
  );
}

export async function kolAvatar(
  wallet: string,
  avatarUrl: string | null,
  deps: Deps,
  signal: AbortSignal,
): Promise<string | null | undefined> {
  if (!avatarUrl) return null;
  if (signal.aborted) return undefined;
  const url = new URL(avatarUrl);
  const directory = kolDirectoryOrigin(deps.cfg.kolDirectoryUrl);
  const owned =
    Boolean(deps.cfg.kolDirectoryToken) &&
    directory?.origin === url.origin &&
    url.pathname === `/v1/kols/${wallet}/avatar`;
  const hosts = deps.cfg.kolAvatarHosts;
  if (!owned && (directory?.origin === url.origin || !hosts.includes(url.hostname))) return null;
  const key = `kol:avatar:v2:${createHash('sha256').update(url.href).digest('hex')}`;
  const cached = await deps.store.cacheGet<string | null>(key);
  if (cached !== undefined) return cached;
  try {
    let result: string;
    if (owned) result = await fetchDirectoryAvatar(url, deps, signal);
    else {
      const bytes = await fetchImageBytes(
        { request: (request) => deps.http.request({ ...request, recordFixture: false }) },
        url.href,
        'kol_avatar',
        hosts,
        MAX_AVATAR_BYTES,
        signal,
        800,
      );
      result = await deps.images.avatar(bytes, signal);
    }
    signal.throwIfAborted();
    await deps.store.cacheSet(key, result, 86_400_000);
    return result;
  } catch (error) {
    if (signal.aborted || !definitelyUnavailable(error)) return undefined;
    await deps.store.cacheSet(key, null, 300_000);
    return null;
  }
}
