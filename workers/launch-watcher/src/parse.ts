import { launchMillis } from '../../../shared/launch-time.ts';
import { gatewayUrl, ipfsPath } from '../../../shared/media-urls.ts';
import { isSolanaAddressFormat } from '../../../shared/solana.ts';

export interface Launch {
  mint: string;
  name: string | null;
  symbol: string | null;
  logo: string | null;
  description: string | null;
  source: string | null;
  deployer: string | null;
  createdAt: number | null;
  metadataUri: string | null;
  twitter: string | null;
  website: string | null;
  telegram: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : null);
export const LAUNCH_VIEW = 'argus-launches';
export const LAUNCH_VIEW_LIMIT = 5;

export function launchFromToken(value: unknown): Launch | null {
  if (typeof value !== 'object' || !value) return null;
  const d = value as Record<string, unknown>;
  const t = d.token && typeof d.token === 'object' ? (d.token as Record<string, unknown>) : d;
  const mint = str(t.address) ?? str(d.address);
  const chain = str(t.chainId) ?? str(d.chainId);
  if (!mint || !isSolanaAddressFormat(mint) || (chain && chain !== 'solana:solana')) return null;
  const socials = (d.socials ?? t.socials ?? {}) as Record<string, unknown>;
  const createdAt = launchMillis(t.createdAt ?? t.created_at ?? d.createdAt ?? d.created_at);
  return {
    mint,
    name: str(t.name) ?? str(d.name),
    symbol: str(t.symbol) ?? str(d.symbol),
    logo: str(t.logo) ?? str(d.logo),
    description: str(d.description) ?? str(t.description),
    source: str(t.source) ?? str(d.source),
    deployer: str(t.deployer) ?? str(d.deployer),
    createdAt,
    metadataUri: str(socials.uri) ?? str(t.uri) ?? str(d.uri),
    twitter: str(socials.twitter),
    website: str(socials.website),
    telegram: str(socials.telegram),
  };
}

export function pulseViewRows(payload: unknown, view: string): unknown[] | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = (payload as Record<string, { data?: unknown } | undefined>)[view];
  return Array.isArray(value?.data) ? value.data : null;
}

export function launchesFromMobula(msg: unknown): Launch[] | null {
  if (typeof msg !== 'object' || !msg) return null;
  const m = msg as { type?: string; payload?: Record<string, unknown> };
  if (m.type === 'new-token') {
    if (m.payload?.viewName && m.payload.viewName !== LAUNCH_VIEW) return null;
    const launch = launchFromToken(m.payload?.token);
    return launch ? [launch] : null;
  }
  if (m.type !== 'init' && m.type !== 'sync') return null;
  const rows = pulseViewRows(m.payload, LAUNCH_VIEW);
  return (
    rows?.slice(0, LAUNCH_VIEW_LIMIT).flatMap((entry) => {
      const launch = launchFromToken(entry);
      return launch ? [launch] : [];
    }) ?? null
  );
}

/** Links from a token's off-chain metadata JSON (pump.fun style and Metaplex "extensions"). */
export function linksFromMetadata(json: unknown): {
  twitter: string | null;
  website: string | null;
  telegram: string | null;
  description: string | null;
  image: string | null;
} {
  const j = (json ?? {}) as Record<string, unknown>;
  const ext = (j.extensions ?? {}) as Record<string, unknown>;
  const url = (v: unknown) => {
    const s = str(v);
    return s && /^https?:\/\//i.test(s) ? s : null;
  };
  return {
    twitter: url(j.twitter) ?? url(ext.twitter) ?? url(j.x),
    website: url(j.website) ?? url(ext.website) ?? url(j.external_url),
    telegram: url(j.telegram) ?? url(ext.telegram),
    description: str(j.description),
    image: typeof j.image === 'string' ? url(gatewayUrl(j.image)) : null,
  };
}

/** Same content on other public IPFS gateways, for rate-limited ipfs.io URLs. */
export function gatewayAlternatives(url: string): string[] {
  const normalized = gatewayUrl(url);
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return [normalized];
  }
  const path = parsed.protocol === 'https:' ? ipfsPath(parsed) : null;
  if (!path) return [normalized];
  const alts = ['pump.mypinata.cloud', 'ipfs.filebase.io', '4everland.io'].map((g) => `https://${g}/ipfs/${path}`);
  return [...alts.filter((candidate) => candidate !== normalized), normalized];
}
