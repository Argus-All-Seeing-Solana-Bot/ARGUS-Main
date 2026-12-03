import { statusIdFromUrl } from '../../shared/solana.ts';
import type { Evidence, ExtractedPost } from '../../shared/types.ts';
import { isXProfileHandle, linkedXProfileHandle, parseXUrl } from '../../shared/x-profile.ts';

export function focalAccount(post: Pick<ExtractedPost, 'author' | 'url' | 'postId'>): string | null {
  const author = post.author?.replace(/^@/, '');
  if (!isXProfileHandle(author)) return null;
  const url = parseXUrl(post.url);
  if (!url || statusIdFromUrl(post.url) !== post.postId) return null;
  const owner = url.pathname.split('/')[1]?.toLowerCase();
  return owner === author.toLowerCase() ? author : null;
}

export function accountTickerEvidence(author: string, ticker: string, links: string[]): Evidence | null {
  const handle = author.toLowerCase();
  const linked = links.some((link) => linkedXProfileHandle(link) === handle);
  if (!linked) return null;
  return {
    kind: 'account_ticker',
    scope: 'post',
    tier: 'moderate',
    url: `https://x.com/${author}`,
    label: `@${author} posted $${ticker}, and this token lists that account.`,
    detail: 'The account link comes from the token’s metadata or market listing.',
  };
}
