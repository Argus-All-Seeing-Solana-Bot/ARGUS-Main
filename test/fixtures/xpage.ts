// Builds HTML that mirrors the structure x.com renders for a status page:
// <article data-testid="tweet"> per post, User-Name / tweetText / tweetPhoto test IDs,
// the permalink <a href="/user/status/id"><time>, quoted posts as div[role=link],
// avatars under Tweet-User-Avatar, and t.co links whose text holds the expanded URL.
// Used by the extraction unit tests, the Chrome smoke test and the demos.

export interface FxPost {
  id: string;
  handle: string;
  name?: string;
  html: string; // inner HTML of tweetText (use link() / cashtag() helpers)
  photos?: string[];
  video?: string;
  card?: { href: string; domain: string };
  quote?: FxPost;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** A t.co link the way X renders it: hidden protocol + visible part + hidden rest + ellipsis. */
export function link(expanded: string, tco = 'https://t.co/AbCdEf1234'): string {
  const noProto = expanded.replace(/^https?:\/\//, '');
  const vis = noProto.slice(0, 26);
  const rest = noProto.slice(26);
  return `<a dir="ltr" href="${esc(tco)}" rel="noopener noreferrer nofollow" target="_blank" role="link"><span aria-hidden="true" style="position:absolute;opacity:0">https://</span>${esc(vis)}<span aria-hidden="true" style="position:absolute;opacity:0">${esc(rest)}</span>${rest ? '<span aria-hidden="true">…</span>' : ''}</a>`;
}
export function cashtag(sym: string): string {
  return `<a dir="ltr" href="/search?q=%24${sym}&amp;src=cashtag_click" role="link">$${sym}</a>`;
}
export function mention(h: string): string {
  return `<a dir="ltr" href="/${h}" role="link">@${h}</a>`;
}

function userName(p: FxPost, withPermalink: boolean): string {
  return `<div data-testid="User-Name"><div><a href="/${p.handle}" role="link"><span>${esc(p.name ?? p.handle)}</span></a></div>
    <div><a href="/${p.handle}" role="link" tabindex="-1"><span>@${p.handle}</span></a>${withPermalink ? `<span>·</span><a href="/${p.handle}/status/${p.id}" role="link"><time datetime="2026-11-20T10:00:00.000Z">Nov 20</time></a>` : ''}</div></div>`;
}

function media(p: FxPost): string {
  let out = '';
  for (const [i, src] of (p.photos ?? []).entries())
    out += `<a href="/${p.handle}/status/${p.id}/photo/${i + 1}" role="link"><div data-testid="tweetPhoto"><div style="background-image:url(&quot;${esc(src)}&quot;)"></div><img alt="Image" draggable="true" src="${esc(src)}"></div></a>`;
  if (p.video) out += `<div data-testid="videoPlayer"><div data-testid="videoComponent"><video preload="none" poster="${esc(p.video)}"></video></div></div>`;
  if (p.card)
    out += `<div data-testid="card.wrapper"><div data-testid="card.layoutLarge.media"><a href="${esc(p.card.href)}" rel="noopener noreferrer nofollow" target="_blank" role="link"><div><img alt="" src="https://pbs.twimg.com/card_img/1/abc?format=jpg&amp;name=small"></div><div><span>${esc(p.card.domain)}</span></div></a></div></div>`;
  return out;
}

function quoteBlock(q: FxPost): string {
  // X renders quoted posts as a clickable div with no permalink anchor around the time.
  return `<div aria-labelledby="q" id="q"><div tabindex="0" role="link">
    <div data-testid="Tweet-User-Avatar"><img alt="" src="https://pbs.twimg.com/profile_images/2/q_normal.jpg"></div>
    ${userName(q, false).replace('</div></div>', '<span>·</span><time datetime="2026-11-19T10:00:00.000Z">Nov 19</time></div></div>')}
    <div lang="en" dir="auto" data-testid="tweetText">${q.html}</div>
    ${media(q)}
  </div></div>`;
}

export function article(p: FxPost, focal = false): string {
  const time = focal
    ? `<div><a href="/${p.handle}/status/${p.id}" role="link"><time datetime="2026-11-20T10:00:00.000Z">10:00 AM · Nov 20, 2026</time></a><a href="/${p.handle}/status/${p.id}/analytics">Views</a></div>`
    : '';
  return `<article aria-labelledby="a${p.id}" role="article" tabindex="-1" data-testid="tweet">
  <div data-testid="Tweet-User-Avatar"><a href="/${p.handle}"><img alt="" draggable="true" src="https://pbs.twimg.com/profile_images/1/${p.handle}_normal.jpg"></a></div>
  ${userName(p, !focal)}
  <div lang="en" dir="auto" data-testid="tweetText">${p.html}</div>
  ${media(p)}
  ${p.quote ? quoteBlock(p.quote) : ''}
  ${time}
  <div role="group"><button data-testid="reply">Reply</button><button data-testid="like">Like</button></div>
</article>`;
}

/** A full status page: optional thread parent, the focal post, then replies and "more posts". */
export function statusPage(opts: { parent?: FxPost; focal: FxPost; replies?: FxPost[] }): string {
  const cell = (inner: string) => `<div data-testid="cellInnerDiv">${inner}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Post on X</title></head><body>
<div id="react-root"><main role="main"><div data-testid="primaryColumn"><section role="region"><div aria-label="Timeline: Conversation">
${opts.parent ? cell(article(opts.parent)) : ''}
${cell(article(opts.focal, true))}
${(opts.replies ?? []).map((r) => cell(article(r))).join('\n')}
</div></section></div>
<aside><div data-testid="sidebarColumn"><img alt="" src="https://pbs.twimg.com/profile_images/9/side_normal.jpg"></div></aside></main></div></body></html>`;
}

/** A home timeline: several posts, none focal; each has its permalink in the header like on x.com. */
export function timelinePage(posts: FxPost[]): string {
  const css = `body{margin:0;background:#000;color:#e7e9ea;font:15px/1.4 -apple-system,BlinkMacSystemFont,sans-serif}
    main{max-width:600px;margin:0 auto;border-left:1px solid #2f3336;border-right:1px solid #2f3336}
    article{padding:12px 16px;border-bottom:1px solid #2f3336;position:relative}
    [data-testid="Tweet-User-Avatar"]{position:absolute;left:16px;top:12px}
    [data-testid="Tweet-User-Avatar"] img{width:40px;height:40px;border-radius:50%;background:#333}
    [data-testid="User-Name"],[data-testid="tweetText"],[role="group"],[data-testid="tweetPhoto"]{margin-left:52px}
    [data-testid="User-Name"]{display:flex;gap:4px;color:#71767b}[data-testid="User-Name"] a{color:inherit;text-decoration:none}
    [data-testid="User-Name"] div:first-child span{color:#e7e9ea;font-weight:700}
    [data-testid="User-Name"] div{display:flex;gap:4px}
    [role="group"]{display:flex;justify-content:space-between;max-width:425px;margin-top:8px;color:#71767b}
    [role="group"] button{background:none;border:0;color:#71767b;font:inherit;height:34px}
    a{color:#1d9bf0}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home / X</title><style>${css}</style></head><body>
<div id="react-root"><main role="main"><div data-testid="primaryColumn"><section role="region"><div aria-label="Timeline: Your Home Timeline">
${posts.map((p) => `<div data-testid="cellInnerDiv">${article(p)}</div>`).join('\n')}
</div></section></div></main></div></body></html>`;
}
