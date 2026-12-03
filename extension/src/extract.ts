import type { ExtractResult, ExtractedImage, ExtractedLink, ExtractedSection } from '../../shared/types.ts';

/**
 * Injected into the active x.com tab with chrome.scripting.executeScript, only
 * after the user clicks the toolbar icon or the context-menu item.
 *
 * MUST be self-contained: Chrome serialises this function's source, so it can
 * reference nothing outside its own body.
 *
 * Picks the <article> whose own permalink (the timestamp link) points at the
 * requested post ID. Replies, the parent thread and adjacent posts are other
 * articles and are ignored. A quoted post lives inside the article as a
 * div[role=link]; its text, links and images are returned separately.
 *
 * anyPage=false: the page must be that post's status page (toolbar flow).
 * anyPage=true:  the post may be anywhere on an x.com page, e.g. the timeline
 *                (the in-page Argus button and right-click flows).
 */
export async function extractPostFromPage(expectedId: string, waitMs = 4000, anyPage = false, doc: Document = document, loc: Location = location): Promise<ExtractResult> {
  const STATUS = /^\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{1,25})(?:\/(?:photo|video)\/\d+)?\/?$/;
  const HOSTS = ['x.com', 'twitter.com', 'mobile.x.com', 'mobile.twitter.com'];
  const m = loc.pathname.match(STATUS);
  if (!HOSTS.includes(loc.hostname) || (!anyPage && !m))
    return { ok: false, reason: 'not_status_page', message: 'Open an individual post (x.com/…/status/…) first.' };
  if (!anyPage && m && m[1] !== expectedId)
    return { ok: false, reason: 'url_mismatch', message: 'The page changed while Argus was starting. Try again.' };

  const idFromHref = (href: string | null): string | null => {
    if (!href) return null;
    try {
      const mm = new URL(href, loc.href).pathname.match(/\/status\/(\d{1,25})(?:\/|$)/);
      return mm ? mm[1]! : null;
    } catch {
      return null;
    }
  };
  const quoteRoots = (article: Element): Element[] =>
    [...article.querySelectorAll('div[role="link"]')].filter(
      (el) => el.closest('article') === article && el.querySelector('[data-testid="User-Name"]') && el.querySelector('[data-testid="tweetText"], [data-testid="tweetPhoto"]'),
    );

  const findArticle = (): Element | null => {
    for (const art of doc.querySelectorAll('article')) {
      const quotes = quoteRoots(art);
      for (const t of art.querySelectorAll('a[href*="/status/"] time')) {
        const a = t.closest('a');
        if (!a || t.closest('article') !== art || quotes.some((q) => q.contains(a))) continue;
        if (idFromHref(a.getAttribute('href')) === expectedId) return art;
      }
    }
    return null;
  };

  let article = findArticle();
  const deadline = Date.now() + waitMs;
  while (!article && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    article = findArticle();
  }
  if (!article) return { ok: false, reason: 'post_not_found', message: 'The post is not visible on this page yet. Scroll it into view and try again.' };

  const textOf = (el: Element): string => {
    let out = '';
    const walk = (n: Node) => {
      if (n.nodeType === 3) out += n.nodeValue ?? '';
      else if (n.nodeType === 1) {
        const e = n as Element;
        if (e.tagName === 'IMG') out += e.getAttribute('alt') ?? '';
        else if (e.tagName === 'BR') out += '\n';
        else if (e.tagName === 'A') out += (e.textContent ?? '').replace(/…$/, '');
        else e.childNodes.forEach(walk);
      }
    };
    walk(el);
    return out.replace(/ /g, ' ').trim();
  };

  const searchCashtag = (href: string) => {
    try {
      const url = new URL(href, loc.href);
      const query = url.searchParams.get('q');
      if (
        url.protocol === 'https:' &&
        HOSTS.includes(url.hostname) &&
        url.pathname === '/search' &&
        query &&
        /^\$[A-Za-z][A-Za-z0-9_]{0,14}$/.test(query)
      )
        return query.slice(1).toUpperCase();
    } catch {}
    return null;
  };

  const section = (root: Element, exclude: Element[]): ExtractedSection => {
    const own = (sel: string) => [...root.querySelectorAll(sel)].filter((e) => !exclude.some((x) => x.contains(e)));
    const textEl = own('[data-testid="tweetText"]')[0];
    const links: ExtractedLink[] = [];
    const cashtags = new Set<string>();
    if (textEl)
      for (const a of textEl.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href') ?? '';
        const tag = searchCashtag(href);
        if (tag) {
          cashtags.add(tag);
          continue;
        }
        if (href.startsWith('/')) continue; // mentions, hashtags
        links.push({ href, display: (a.textContent ?? '').replace(/…$/, '').trim() });
      }
    for (const a of own('[data-testid="card.wrapper"] a[href]')) {
      const href = a.getAttribute('href') ?? '';
      if (!href.startsWith('/') && !links.some((l) => l.href === href)) links.push({ href, display: (a.textContent ?? '').trim().slice(0, 300) });
    }
    const images: ExtractedImage[] = [];
    const seen = new Set<string>();
    for (const img of own('[data-testid="tweetPhoto"] img')) {
      const src = img.getAttribute('src') ?? '';
      if (!src || seen.has(src) || /\/(profile_images|emoji|hashflags)\//.test(src)) continue;
      seen.add(src);
      images.push({ src, alt: img.getAttribute('alt'), kind: 'photo' });
    }
    for (const v of own('[data-testid="videoPlayer"] video[poster], [data-testid="videoComponent"] video[poster]')) {
      const src = v.getAttribute('poster') ?? '';
      if (src && !seen.has(src)) {
        seen.add(src);
        images.push({ src, alt: null, kind: 'video_thumbnail' });
      }
    }
    let author: string | null = null;
    const nameBox = own('[data-testid="User-Name"]')[0];
    if (nameBox) {
      const handle = [...nameBox.querySelectorAll('span')].map((s) => s.textContent ?? '').find((s) => /^@[A-Za-z0-9_]{1,15}$/.test(s));
      author = handle ? handle.slice(1) : null;
    }
    return { author, text: textEl ? textOf(textEl) : '', links: links.slice(0, 30), images: images.slice(0, 8), cashtags: [...cashtags] };
  };

  const quotes = quoteRoots(article);
  const main = section(article, quotes);
  const q = quotes[0];
  let quoted = null;
  if (q) {
    const qs = section(q, []);
    const qLink = q.querySelector('time')?.closest('a') ?? q.querySelector('a[href*="/status/"]');
    quoted = { ...qs, postId: idFromHref(qLink?.getAttribute('href') ?? null) };
  }
  return {
    ok: true,
    post: {
      ...main,
      author: main.author ?? (m ? loc.pathname.split('/')[1] ?? null : null),
      postId: expectedId,
      url: m && m[1] === expectedId ? `https://x.com${loc.pathname}` : `https://x.com/${main.author ?? 'i/web'}/status/${expectedId}`,
      quoted,
    },
  };
}

/**
 * Injected after a right-click on an image: which post (by its own permalink) contains it?
 * Self-contained for the same reason as extractPostFromPage.
 */
export function findPostIdForImage(src: string, doc: Document = document): string | null {
  for (const img of doc.querySelectorAll('article img')) {
    if (img.getAttribute('src') !== src) continue;
    const art = img.closest('article')!;
    for (const t of art.querySelectorAll('a[href*="/status/"] time')) {
      const a = t.closest('a');
      if (!a || t.closest('article') !== art) continue;
      const inQuote = [...art.querySelectorAll('div[role="link"]')].some((q) => q.contains(a) && q.querySelector('[data-testid="User-Name"]'));
      if (inQuote) continue;
      const mm = (a.getAttribute('href') ?? '').match(/\/status\/(\d{1,25})(?:\/|$)/);
      if (mm) return mm[1]!;
    }
  }
  return null;
}
