import { MAX_KOL_DIRECTORY_ENTRIES, parseKolIdentity } from '../../shared/kol-identity.ts';
import type { KolIdentity } from '../../shared/types.ts';
import type { Deps } from './lookup.ts';

const DIRECTORY_TTL_MS = 5 * 60_000;
const pending = new WeakMap<Deps, Promise<KolIdentity[] | null>>();

export function kolDirectoryOrigin(value: string) {
  try {
    const url = new URL(value);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

async function fetchDirectory(url: URL, deps: Deps): Promise<KolIdentity[] | null> {
  try {
    const response = await deps.http.request({
      url: new URL('/v1/kols', url).href,
      provider: 'kol_directory',
      headers: { authorization: `Bearer ${deps.cfg.kolDirectoryToken}` },
      maxBytes: 2_500_000,
      timeoutMs: 2_500,
      allowHosts: [url.hostname],
      noFollow: true,
      recordFixture: false,
    });
    if (response.status !== 200) return null;
    const body = JSON.parse(response.body.toString('utf8')) as { kols?: unknown } | null;
    if (!Array.isArray(body?.kols) || body.kols.length > MAX_KOL_DIRECTORY_ENTRIES) return null;
    const identities = new Map<string, KolIdentity>();
    for (const row of body.kols) {
      const identity = parseKolIdentity(row);
      if (!identity || identities.has(identity.wallet)) return null;
      identities.set(identity.wallet, identity);
    }
    return [...identities.values()];
  } catch {
    return null;
  }
}

export async function loadKolDirectory(deps: Deps): Promise<KolIdentity[] | null> {
  const url = kolDirectoryOrigin(deps.cfg.kolDirectoryUrl);
  if (!url || !deps.cfg.kolDirectoryToken) return Promise.resolve(null);
  const key = `kol:directory:v2:${url.origin}`;
  const cached = await deps.store.cacheGet<KolIdentity[]>(key);
  if (cached) return Promise.resolve(cached);
  const existing = pending.get(deps);
  if (existing) return existing;
  const request = fetchDirectory(url, deps)
    .then(async (directory) => {
      if (directory) await deps.store.cacheSet(key, directory, DIRECTORY_TTL_MS);
      return directory;
    })
    .finally(() => pending.delete(deps));
  pending.set(deps, request);
  return request;
}
