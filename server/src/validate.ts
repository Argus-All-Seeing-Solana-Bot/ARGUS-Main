import type { ExtractedImage, ExtractedLink, ExtractedPost, LookupRequest, QuotedSection } from '../../shared/types.ts';
import { isSolanaAddressFormat, MAX_INLINE_ADDRESSES } from '../../shared/solana.ts';

export class BadRequest extends Error {}

const str = (v: unknown, max: number, field: string): string => {
  if (typeof v !== 'string') throw new BadRequest(`${field} must be a string`);
  if (v.length > max) throw new BadRequest(`${field} is longer than ${max} characters`);
  return v;
};
const optStr = (v: unknown, max: number, field: string): string | null => (v == null ? null : str(v, max, field));
const arr = <T>(v: unknown, max: number, field: string, each: (x: unknown, i: number) => T): T[] => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new BadRequest(`${field} must be an array`);
  return v.slice(0, max).map(each);
};

function links(v: unknown, f: string): ExtractedLink[] {
  return arr(v, 30, f, (x, i) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return {
      href: str(o.href ?? '', 2048, `${f}[${i}].href`),
      display: str(o.display ?? '', 2048, `${f}[${i}].display`),
    };
  });
}
function images(v: unknown, f: string): ExtractedImage[] {
  return arr(v, 8, f, (x, i) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const kind = o.kind === 'video_thumbnail' ? 'video_thumbnail' : 'photo';
    return { src: str(o.src, 2048, `${f}[${i}].src`), alt: optStr(o.alt, 1000, `${f}[${i}].alt`), kind };
  });
}
function cashtags(v: unknown, f: string): string[] {
  return arr(v, 20, f, (x, i) => str(x, 20, `${f}[${i}]`));
}

export function parseLookupRequest(body: unknown): LookupRequest {
  const p = ((body ?? {}) as Record<string, unknown>).post as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object') throw new BadRequest('post is required');
  const postId = str(p.postId, 25, 'post.postId');
  if (!/^\d{1,25}$/.test(postId)) throw new BadRequest('post.postId must be a numeric X post ID');
  let quoted: QuotedSection | null = null;
  if (p.quoted && typeof p.quoted === 'object') {
    const q = p.quoted as Record<string, unknown>;
    const quotedPostId = optStr(q.postId, 25, 'quoted.postId');
    if (quotedPostId !== null && !/^\d{1,25}$/.test(quotedPostId))
      throw new BadRequest('quoted.postId must be a numeric X post ID');
    quoted = {
      postId: quotedPostId,
      author: optStr(q.author, 100, 'quoted.author'),
      text: str(q.text ?? '', 10_000, 'quoted.text'),
      links: links(q.links, 'quoted.links'),
      images: images(q.images, 'quoted.images'),
      cashtags: cashtags(q.cashtags, 'quoted.cashtags'),
    };
  }
  const post: ExtractedPost = {
    postId,
    url: str(p.url ?? '', 2048, 'post.url'),
    author: optStr(p.author, 100, 'post.author'),
    text: str(p.text ?? '', 10_000, 'post.text'),
    links: links(p.links, 'post.links'),
    images: images(p.images, 'post.images'),
    cashtags: cashtags(p.cashtags, 'post.cashtags'),
    quoted,
  };
  return { post };
}

export function parseInlineTokenRequest(body: unknown): string[] {
  const addresses = (body as { addresses?: unknown } | null)?.addresses;
  if (
    !Array.isArray(addresses) ||
    !addresses.length ||
    addresses.length > MAX_INLINE_ADDRESSES ||
    !addresses.every((address) => typeof address === 'string' && isSolanaAddressFormat(address))
  ) {
    throw new BadRequest(`Provide one to ${MAX_INLINE_ADDRESSES} Solana addresses`);
  }
  return [...new Set(addresses)];
}

export function parseInlineHistoryRequest(body: unknown): { mint: string; postedAt: number; includeReceipt: boolean } {
  const { mint, postedAt, includeReceipt } = (body ?? {}) as {
    mint?: unknown;
    postedAt?: unknown;
    includeReceipt?: unknown;
  };
  if (typeof mint !== 'string' || !isSolanaAddressFormat(mint)) throw new BadRequest('Provide a Solana mint');
  if (
    typeof postedAt !== 'number' ||
    !Number.isSafeInteger(postedAt) ||
    postedAt < Date.UTC(2020, 0, 1) ||
    postedAt > Date.now() + 60_000
  ) {
    throw new BadRequest('Provide a valid post timestamp in milliseconds');
  }
  if (includeReceipt !== undefined && typeof includeReceipt !== 'boolean') {
    throw new BadRequest('includeReceipt must be a boolean');
  }
  return { mint, postedAt, includeReceipt: includeReceipt === true };
}
