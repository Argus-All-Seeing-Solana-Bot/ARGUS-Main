import { hostAllowed, TOKEN_METADATA_HOSTS } from '../../../shared/hosts.ts';
import { readBoundedJson } from './json-response.ts';
import { gatewayAlternatives, linksFromMetadata } from './parse.ts';

export type LaunchMetadata = ReturnType<typeof linksFromMetadata>;
const MAX_BYTES = 200_000;
const FETCHES_PER_ATTEMPT = 2;

function allowedUrl(raw: string, hosts: readonly string[]): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && hostAllowed(url.hostname, hosts)
      ? url
      : null;
  } catch {
    return null;
  }
}

export async function fetchLaunchMetadata(
  uri: string,
  attempt: number,
  extraHosts: string[] = [],
  fetcher: typeof fetch = fetch,
): Promise<LaunchMetadata | null> {
  const hosts = [...TOKEN_METADATA_HOSTS, ...extraHosts];
  const urls = gatewayAlternatives(uri).flatMap((url) => {
    const allowed = allowedUrl(url, hosts);
    return allowed ? [allowed] : [];
  });
  if (!urls.length) return null;
  const start = (attempt * FETCHES_PER_ATTEMPT) % urls.length;
  const ordered = [...urls.slice(start), ...urls.slice(0, start)].slice(0, FETCHES_PER_ATTEMPT);
  for (const url of ordered) {
    try {
      const res = await fetcher(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(2_000),
        headers: { accept: 'application/json' },
      });
      const json = await readBoundedJson(res, MAX_BYTES);
      if (json && typeof json === 'object' && !Array.isArray(json)) return linksFromMetadata(json);
    } catch {
      continue;
    }
  }
  return null;
}
