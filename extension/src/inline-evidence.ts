import { findCashtags, statusIdFromUrl } from '../../shared/solana.ts';
import type { InlinePreviewRequest } from '../../shared/types.ts';
import { boundedText, createTokenReferences } from './token-evidence.ts';

const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.x.com', 'mobile.twitter.com']);

function xUrl(value: string, base: string) {
  try {
    const url = new URL(value, base);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && X_HOSTS.has(url.hostname))
      return url;
  } catch {}
  return null;
}

export function inlinePostUrl(href: string, base: string, postId: string): string | null {
  const url = xUrl(href, base);
  if (!url || statusIdFromUrl(url.href) !== postId) return null;
  return `https://x.com${url.pathname.replace(/\/(?:photo|video)\/\d+\/?$|\/$/g, '')}`;
}

export function inspectInlinePost(
  article: Element,
  post: { id: string; href: string; quotes: Element[] },
): InlinePreviewRequest {
  const primary = (node: Element) =>
    node.closest('article') === article && !post.quotes.some((quote) => quote.contains(node));
  const references = createTokenReferences();
  const cashtags = new Set<string>();
  const texts = [...article.querySelectorAll<HTMLElement>('[data-testid="tweetText"]')].filter(primary);
  for (const text of texts) {
    const content = boundedText(text);
    references.readText(content);
    for (const tag of findCashtags(content)) cashtags.add(tag);
  }
  const base = article.ownerDocument.URL;
  for (const anchor of article.querySelectorAll(
    '[data-testid="tweetText"] a[href], [data-testid="card.wrapper"] a[href]',
  )) {
    if (!primary(anchor)) continue;
    const href = anchor.getAttribute('href') ?? '';
    const search = xUrl(href, base);
    const tag = search?.pathname === '/search' ? search.searchParams.get('q') : null;
    if (tag && /^\$[A-Za-z][A-Za-z0-9_]{0,14}$/.test(tag)) {
      cashtags.add(tag.slice(1).toUpperCase());
      continue;
    }
    references.readLink(anchor);
  }
  const direct = references.list();
  const tags = direct.length ? [] : [...cashtags].slice(0, 3);
  const url = tags.length ? xUrl(post.href, base) : null;
  const owner = url?.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})(?:\/|$)/);
  return {
    references: direct,
    cashtags: tags,
    post:
      owner?.[2] === post.id
        ? { postId: post.id, author: owner[1]!, url: `https://x.com/${owner[1]}/status/${post.id}` }
        : null,
  };
}
