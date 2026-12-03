import { isSolanaAddressFormat, MAX_INLINE_ADDRESSES, statusIdFromUrl } from './solana.ts';
import type { InlinePreviewRequest } from './types.ts';

export const MAX_INLINE_CASHTAGS = 3;
const CASHTAG = /^[A-Za-z][A-Za-z0-9_]{0,14}$/;

export function parseInlineReferences(references: unknown): InlinePreviewRequest['references'] | null {
  if (!Array.isArray(references) || references.length > MAX_INLINE_ADDRESSES) return null;
  const cleanReferences: InlinePreviewRequest['references'] = [];
  for (const reference of references) {
    const { address, role, canonical } = (reference ?? {}) as Record<string, unknown>;
    if (
      typeof address !== 'string' ||
      (role !== 'token' && role !== 'pair' && role !== 'either') ||
      typeof canonical !== 'boolean'
    )
      return null;
    if (canonical ? !isSolanaAddressFormat(address) : role === 'token' || !/^[1-9a-z]{32,44}$/.test(address))
      return null;
    if (!cleanReferences.some((item) => item.address === address && item.role === role && item.canonical === canonical))
      cleanReferences.push({ address, role, canonical });
  }
  return cleanReferences;
}

export function parseInlinePreview(value: unknown): InlinePreviewRequest | null {
  if (!value || typeof value !== 'object') return null;
  const { references, cashtags, post } = value as Record<string, unknown>;
  const cleanReferences = parseInlineReferences(references);
  if (
    !cleanReferences ||
    !Array.isArray(cashtags) ||
    cashtags.length > MAX_INLINE_CASHTAGS ||
    (!cleanReferences.length && !cashtags.length)
  )
    return null;

  const tags = new Set<string>();
  for (const tag of cashtags) {
    if (typeof tag !== 'string' || !CASHTAG.test(tag)) return null;
    tags.add(tag.toUpperCase());
  }
  let context: InlinePreviewRequest['post'] = null;
  if (post != null && !cleanReferences.length) {
    const { postId, author, url } = post as Record<string, unknown>;
    if (
      typeof postId !== 'string' ||
      !/^\d{1,25}$/.test(postId) ||
      typeof url !== 'string' ||
      url.length > 300 ||
      statusIdFromUrl(url) !== postId ||
      (author !== null && (typeof author !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(author)))
    )
      return null;
    context = { postId, url, author };
  }
  return { references: cleanReferences, cashtags: cleanReferences.length ? [] : [...tags], post: context };
}
