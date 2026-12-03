import type { EvidenceScope, ExtractedSection } from '../../shared/types.ts';
import { parseTokenLink, type TokenLink } from '../../shared/solana.ts';
import { pool } from '../../shared/pool.ts';
import { ProviderError } from './live-http.ts';
import type { Deps } from './lookup.ts';

export interface Section {
  scope: EvidenceScope;
  s: ExtractedSection;
}
export interface LinkHit {
  scope: EvidenceScope;
  link: TokenLink;
}

const TOKEN_SITES =
  /(dexscreener|pump\.fun|birdeye|solscan|jup\.ag|raydium|gmgn|geckoterminal|dextools|photon|axiom|bullx|moonshot|bonk\.fun|solana\.fm|explorer\.solana)/i;
const SHORTLINK = /^https:\/\/t\.co\/[A-Za-z0-9]+\/?$/;
const MAX_SHORTLINKS = 8;

async function resolveShortLink(deps: Deps, href: string, signal?: AbortSignal): Promise<string | null> {
  const key = `tco:target:${href}`;
  const hit = await deps.store.cacheGet<string | null>(key);
  if (hit !== undefined) return hit;
  const res = await deps.http.request({
    url: href,
    provider: 'link_resolver',
    maxBytes: 64_000,
    timeoutMs: 3_500,
    allowHosts: ['t.co'],
    noFollow: true,
    signal,
  });
  if (res.status >= 400 && res.status !== 404 && res.status !== 410) {
    throw new ProviderError('link_resolver', 'http', `X link returned HTTP ${res.status}`, res.status);
  }
  const loc = res.status >= 300 && res.status < 400 ? res.headers.location : undefined;
  const target = loc && /^https?:\/\//i.test(loc) ? loc : null;
  await deps.store.cacheSet(key, target, target ? 7 * 86_400_000 : 300_000);
  return target;
}

export async function postTokenLinks(sections: Section[], deps: Deps, signal?: AbortSignal) {
  const hits: LinkHit[] = [];
  const short = new Map<string, { scopes: Set<EvidenceScope>; priority: number }>();
  for (const { scope, s } of sections) {
    for (const { href, display } of s.links.slice(0, 20)) {
      const direct = parseTokenLink(href) ?? parseTokenLink(display);
      if (direct) {
        hits.push({ scope, link: direct });
      } else if (SHORTLINK.test(href)) {
        const priority = (TOKEN_SITES.test(display) ? 2 : 0) + Number(scope === 'post');
        const previous = short.get(href) ?? { scopes: new Set<EvidenceScope>(), priority };
        previous.scopes.add(scope);
        previous.priority = Math.max(priority, previous.priority);
        short.set(href, previous);
      }
    }
  }
  const wanted = [...short].sort(([, a], [, b]) => b.priority - a.priority).slice(0, MAX_SHORTLINKS);
  const resolved: LinkHit[][] = [];
  let failed = 0;
  await pool(
    wanted.map(([url, item], index) => ({ url, item, index })),
    4,
    async ({ url, item, index }) => {
      try {
        const dest = await resolveShortLink(deps, url, signal);
        const link = dest ? parseTokenLink(dest) : null;
        if (link) resolved[index] = [...item.scopes].map((scope) => ({ scope, link }));
      } catch {
        failed++;
      }
    },
  );
  signal?.throwIfAborted();
  const seen = new Set<string>();
  const unique = [...hits, ...resolved.flat()].filter(({ scope, link }) => {
    const key = `${scope}:${link.address}:${link.role}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { hits: unique, attempted: wanted.length, failed };
}
