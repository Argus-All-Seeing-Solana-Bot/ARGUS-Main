// Address and link parsing that needs no network. Network validation (is this
// address actually a mint?) happens server-side via Solana RPC.

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Map<string, number>([...ALPHABET].map((c, i) => [c, i]));

export function base58Decode(input: string): Uint8Array | null {
  if (input.length === 0) return null;
  const bytes: number[] = []; // little-endian accumulator
  for (const ch of input) {
    const v = MAP.get(ch);
    if (v === undefined) return null;
    let carry = v;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  while (zeros < input.length && input[zeros] === '1') zeros++;
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i]!;
  return out;
}

// Alphanumeric runs of address-like length. Boundaries are any alphanumeric so a
// valid-looking substring inside a longer token is never reported on its own.
const TOKEN_RE = /(?<![A-Za-z0-9])[A-Za-z0-9]{32,48}(?![A-Za-z0-9])/g;
const EVM_RE = /^0x[a-fA-F0-9]{40}$/;
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/;

/** True when the string is base58 and decodes to exactly 32 bytes. */
export function isSolanaAddressFormat(s: string): boolean {
  if (s.length < 32 || s.length > 44) return false;
  const d = base58Decode(s);
  return d !== null && d.length === 32;
}

export const MAX_INLINE_ADDRESSES = 6;

export interface TextAddress {
  value: string;
  valid: boolean;
  reason?: string;
  kind: 'solana' | 'evm';
}

export function findAddressesInText(text: string): TextAddress[] {
  const out: TextAddress[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(TOKEN_RE)) {
    const v = m[0];
    if (seen.has(v)) continue;
    seen.add(v);
    if (EVM_RE.test(v)) {
      out.push({ value: v, valid: false, kind: 'evm', reason: 'EVM-style address; not a Solana address.' });
      continue;
    }
    const b58 = BASE58_RE.test(v);
    if (b58 && v.length <= 44) {
      const d = base58Decode(v);
      if (d && d.length === 32) {
        out.push({ value: v, valid: true, kind: 'solana' });
        continue;
      }
    }
    if (!looksAddressLike(v)) continue;
    const reason = !b58
      ? 'Contains characters Solana addresses never use (0, O, I or l).'
      : v.length > 44
        ? `${v.length} characters; Solana addresses are 32 to 44.`
        : `Decodes to ${base58Decode(v)?.length ?? 0} bytes; a Solana address is 32 bytes.`;
    out.push({ value: v, valid: false, kind: 'solana', reason });
  }
  return out;
}

/** Mixed case plus digits: ordinary words and hashtags almost never look like this. */
function looksAddressLike(s: string): boolean {
  return /[0-9]/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s);
}

export type LinkRole = 'token' | 'pair' | 'either';
export interface TokenLink {
  site: string;
  address: string;
  role: LinkRole;
  url: string;
  /**
   * False when the site lowercases addresses in its URLs (DEX Screener does).
   * Base58 is case-sensitive, so the real address must be looked up.
   */
  canonical: boolean;
}

/**
 * Recognise links to token/pair pages on sites people share in memecoin posts.
 * `role` says what the URL path is documented to contain; `either` means the
 * site accepts both a mint and a pair address and RPC must decide.
 */
export function parseTokenLink(raw: string): TokenLink | null {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  const pick = (v: string | undefined | null, role: LinkRole, site: string): TokenLink | null => {
    if (!v) return null;
    const cleaned = v.split(/[?#]/)[0]!;
    return isSolanaAddressFormat(cleaned) ? { site, address: cleaned, role, url: u.toString(), canonical: true } : null;
  };
  const q = (k: string) => u.searchParams.get(k);

  switch (host) {
    case 'dexscreener.com': {
      if (parts[0]?.toLowerCase() !== 'solana' || !parts[1]) return null;
      const seg = parts[1];
      if (/^[1-9a-z]{32,44}$/.test(seg) && seg === seg.toLowerCase())
        return { site: 'DEX Screener', address: seg, role: 'either', url: u.toString(), canonical: false };
      return pick(seg, 'either', 'DEX Screener');
    }
    case 'pump.fun':
    case 'swap.pump.fun':
      if (parts[0] === 'coin') return pick(parts[1], 'token', 'pump.fun');
      return pick(parts[0], 'token', 'pump.fun') ?? pick(q('input') ?? q('output'), 'token', 'pump.fun');
    case 'birdeye.so':
      if (parts[0] === 'token' || (parts[0] === 'solana' && parts[1] === 'token'))
        return pick(parts[parts.indexOf('token') + 1], 'token', 'Birdeye');
      return null;
    case 'solscan.io':
      if (parts[0] === 'token') return pick(parts[1], 'token', 'Solscan');
      if (parts[0] === 'account') return pick(parts[1], 'either', 'Solscan');
      return null;
    case 'explorer.solana.com':
    case 'solana.fm':
    case 'orb.helius.dev':
      if (parts[0] === 'address' || parts[0] === 'token') return pick(parts[1], 'either', host);
      return null;
    case 'jup.ag':
    case 'jupiter.ag': {
      if (parts[0] === 'tokens') return pick(parts[1], 'token', 'Jupiter');
      if (parts[0] === 'swap' && parts[1]) {
        const sides = parts[1].split('-');
        const nonSol = sides.find((s) => isSolanaAddressFormat(s) && s !== WSOL_MINT);
        return pick(nonSol, 'token', 'Jupiter');
      }
      return pick(q('buy') ?? q('outputMint'), 'token', 'Jupiter');
    }
    case 'raydium.io':
      return pick(q('outputMint') ?? q('outputCurrency') ?? q('mint'), 'token', 'Raydium');
    case 'gmgn.ai': {
      const i = parts.indexOf('token');
      if (i >= 0 && parts[i + 1]) return pick(parts[i + 1]!.split('_').pop(), 'token', 'GMGN');
      return null;
    }
    case 'geckoterminal.com':
      return parts[0] === 'solana' && parts[1] === 'pools' ? pick(parts[2], 'pair', 'GeckoTerminal') : null;
    case 'dextools.io': {
      const i = parts.indexOf('pair-explorer');
      return i >= 0 && parts.includes('solana') ? pick(parts[i + 1], 'pair', 'DEXTools') : null;
    }
    case 'photon-sol.tinyastro.io':
      return parts.includes('lp') ? pick(parts[parts.indexOf('lp') + 1], 'pair', 'Photon') : null;
    case 'axiom.trade':
      return parts[0] === 'meme' || parts[0] === 't' ? pick(parts[1], 'either', 'Axiom') : null;
    case 'neo.bullx.io':
      return pick(q('address'), 'token', 'BullX');
    case 'moonshot.money':
    case 'letsbonk.fun':
    case 'bonk.fun':
      return pick(parts[parts.length - 1], 'token', host);
    default:
      return null;
  }
}

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
/** Mints that are quote assets, never the memecoin side of a pair. */
export const QUOTE_MINTS = new Set([
  WSOL_MINT,
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

function parseStatusId(url: string | null | undefined, allowQuotesView: boolean): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!['x.com', 'twitter.com', 'mobile.x.com', 'mobile.twitter.com'].includes(host)) return null;
  const m = u.pathname.match(
    /^\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{1,25})(?:\/(?:photo|video)\/\d+|(\/quotes))?\/?$/,
  );
  return m && (allowQuotesView || !m[2]) ? m[1]! : null;
}

export function statusIdFromUrl(url: string | null | undefined): string | null {
  return parseStatusId(url, false);
}

export function claimedStatusId(url: string | null | undefined): string | null {
  return parseStatusId(url, true);
}

const CASHTAG_RE = /(?<![A-Za-z0-9_$])\$([A-Za-z][A-Za-z0-9_]{0,14})(?![A-Za-z0-9_])/g;
export function findCashtags(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(CASHTAG_RE)) out.add(m[1]!.toUpperCase());
  return [...out];
}

/** Display form of a ticker: no leading "$", trimmed. Compare with toUpperCase(). */
export function cleanSymbol(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim().replace(/^\$+/, '').trim();
  return t || null;
}

export function shortMint(m: string): string {
  return m.length > 12 ? `${m.slice(0, 4)}…${m.slice(-4)}` : m;
}
