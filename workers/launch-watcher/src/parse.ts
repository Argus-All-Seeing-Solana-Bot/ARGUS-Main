// Pure parsing for the launch watcher (no Cloudflare APIs), shared with the
// local Argus tests.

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

/** A new launch from a Mobula Pulse V2 "new-token" message (asset mode), or null for anything else. */
export function launchFromMobula(msg: unknown): Launch | null {
  const m = msg as { type?: string; payload?: { token?: Record<string, unknown> } };
  if (m?.type !== 'new-token') return null;
  const d = m.payload?.token;
  if (!d) return null;
  const t = ((d.token as Record<string, unknown> | undefined) ?? d) as Record<string, unknown>;
  const mint = str(t.address) ?? str(d.address);
  const chain = str(t.chainId) ?? str(d.chainId);
  if (!mint || (chain && chain !== 'solana:solana')) return null;
  const socials = (d.socials ?? {}) as Record<string, unknown>;
  const created = str(t.createdAt) ?? str(d.createdAt) ?? str(d.created_at);
  return {
    mint,
    name: str(t.name) ?? str(d.name),
    symbol: str(t.symbol) ?? str(d.symbol),
    logo: str(t.logo) ?? str(d.logo),
    description: str(d.description),
    source: str(t.source) ?? str(d.source),
    deployer: str(t.deployer) ?? str(d.deployer),
    createdAt: created ? Date.parse(created) || null : null,
    metadataUri: str(socials.uri),
    twitter: str(socials.twitter),
    website: str(socials.website),
    telegram: str(socials.telegram),
  };
}

/** Links from a token's off-chain metadata JSON (pump.fun style and Metaplex "extensions"). */
export function linksFromMetadata(json: unknown): { twitter: string | null; website: string | null; telegram: string | null; description: string | null; image: string | null } {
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
    image: url(j.image),
  };
}

/** X status ID linked by a URL (x.com / twitter.com, any handle), or null. */
export function postIdOfLink(url: string | null): string | null {
  if (!url) return null;
  const m = url.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i)\/(?:web\/)?status\/(\d{5,25})/);
  return m ? m[1]! : null;
}

/** Same content on other public IPFS gateways, for rate-limited ipfs.io URLs. */
export function gatewayAlternatives(url: string): string[] {
  const m = url.match(/^https?:\/\/[^/]+\/ipfs\/(.+)$/) ?? url.match(/^https?:\/\/([a-z0-9]{46,})\.ipfs\.[^/]+\/?(.*)$/i);
  if (!m) return [url];
  const path = m.length === 3 && m[2] ? `${m[1]}/${m[2]}` : m[1]!;
  // Measured 2026-11-30: ipfs.io, dweb.link, w3s.link and nftstorage.link answer 429 to server requests;
  // these three serve pump.fun metadata reliably. The original URL goes last.
  const alts = ['pump.mypinata.cloud', 'ipfs.filebase.io', '4everland.io'].map((g) => `https://${g}/ipfs/${path}`);
  return [...alts.filter((a) => a !== url), url];
}
