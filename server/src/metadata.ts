import { gatewayUrl } from '../../shared/media-urls.ts';
// Token name/symbol/artwork URL from on-chain metadata: the Token-2022 metadata
// extension when present, otherwise the Metaplex Token Metadata account.
import { address, getAddressEncoder, getProgramDerivedAddress } from '@solana/addresses';
import type { Http } from './live-http.ts';
import { ProviderError } from './live-http.ts';
import type { SolanaRpc, Classified } from './providers.ts';
import { fetchWithFallback } from './media.ts';

const METAPLEX = address('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
const addressEncoder = getAddressEncoder();
const metaplexSeed = addressEncoder.encode(METAPLEX);

export async function metaplexPda(mint: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: METAPLEX,
    seeds: ['metadata', metaplexSeed, addressEncoder.encode(address(mint))],
  });
  return pda;
}

export function parseMetaplexMetadata(buf: Buffer): { name: string; symbol: string; uri: string } | null {
  try {
    let o = 1 + 32 + 32;
    const str = () => {
      const len = buf.readUInt32LE(o);
      o += 4;
      if (len > 1000 || o + len > buf.length) throw new Error('bad length');
      const s = buf.subarray(o, o + len).toString('utf8').replace(/\0+$/g, '').trim();
      o += len;
      return s;
    };
    return { name: str(), symbol: str(), uri: str() };
  } catch {
    return null;
  }
}

export interface OnchainMetadata {
  name: string | null;
  symbol: string | null;
  uri: string | null;
  source: 'token-2022' | 'metaplex' | null;
}

export async function readOnchainMetadata(rpc: SolanaRpc, mint: string, c: Classified, signal?: AbortSignal, prefetched?: Buffer | null): Promise<OnchainMetadata> {
  if (c.token2022Metadata && (c.token2022Metadata.name || c.token2022Metadata.uri)) {
    const m = c.token2022Metadata;
    return { name: m.name || null, symbol: m.symbol || null, uri: m.uri || null, source: 'token-2022' };
  }
  const raw = prefetched !== undefined ? prefetched : await rpc.getAccountBase64(await metaplexPda(mint), signal);
  const m = raw ? parseMetaplexMetadata(raw) : null;
  if (!m) return { name: null, symbol: null, uri: null, source: null };
  return { name: m.name || null, symbol: m.symbol || null, uri: m.uri || null, source: 'metaplex' };
}

export interface OffchainMetadata {
  image: string | null;
  /** Social and website links the creator put in the metadata (twitter, website, telegram). */
  links: string[];
}

/** Fetch the off-chain JSON a metadata URI points at: its image URL and any links. */
export async function fetchOffchainMetadata(http: Http, uri: string, allowHosts: readonly string[], signal?: AbortSignal, maxWaitMs = 8_000): Promise<OffchainMetadata> {
  // Bounded at image size: some launchpads point the metadata URI straight at the image.
  const res = await fetchWithFallback(http, gatewayUrl(uri), 'metadata', allowHosts, 8_000_000, signal, maxWaitMs);
  const ct = (res.headers['content-type'] ?? '').toLowerCase();
  if (ct.startsWith('image/') || isImageMagic(res.body)) return { image: gatewayUrl(uri), links: [] };
  if (res.body.length > 256_000) throw new ProviderError('metadata', 'too_large', 'Metadata JSON larger than 256 KB');
  let j: Record<string, unknown>;
  try {
    const data: unknown = JSON.parse(res.body.toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object');
    j = data as Record<string, unknown>;
  } catch {
    throw new ProviderError('metadata', 'bad_content', 'Metadata URI did not return JSON');
  }
  const links = new Set<string>();
  const ext = (j.extensions ?? {}) as Record<string, unknown>;
  for (const v of [j.twitter, j.x, j.website, j.telegram, j.external_url, ext.twitter, ext.website, ext.telegram])
    if (typeof v === 'string' && /^https?:\/\//.test(v) && v.length < 500) links.add(v);
  return { image: typeof j.image === 'string' && j.image ? gatewayUrl(j.image) : null, links: [...links] };
}

function isImageMagic(b: Buffer): boolean {
  if (b.length < 12) return false;
  return (
    (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || // PNG
    (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || // JPEG
    b.subarray(0, 4).toString('latin1') === 'GIF8' ||
    (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP')
  );
}
