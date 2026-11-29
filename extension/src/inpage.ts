// Optional content script (registered only after the user turns on "Argus button
// on posts" and grants x.com access). It adds a small Argus button to each post's
// action row. It reads nothing from posts by itself: a click sends only the post
// ID to the service worker, which then extracts that one post.
(() => {
  const w = window as unknown as { __argusInpage?: boolean };
  if (w.__argusInpage) return;
  w.__argusInpage = true;

  const ATTR = 'data-argus-btn';
  const STYLE = `
    :host { display: flex; align-items: center; }
    button {
      all: unset; box-sizing: border-box; cursor: pointer; position: relative;
      display: inline-flex; align-items: center; gap: 4px; height: 34px; padding: 0 8px; border-radius: 999px;
      color: rgb(113, 118, 123); font: 600 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      transition: background-color .15s ease, color .15s ease;
    }
    button:hover, button:focus-visible { background: rgba(122, 60, 240, .14); color: #a77bff; }
    button:focus-visible { outline: 2px solid #a77bff; }
    svg { width: 19px; height: 19px; flex: none; }
    .tip {
      position: absolute; bottom: calc(100% + 6px); left: 50%; transform: translateX(-50%) translateY(4px);
      white-space: nowrap; padding: 5px 9px; border-radius: 8px; font-size: 12px; font-weight: 600;
      background: #16141c; color: #f3ecdf; box-shadow: 0 0 0 1px rgba(243,236,223,.1), 0 8px 20px rgba(0,0,0,.45);
      opacity: 0; pointer-events: none; transition: opacity .15s ease, transform .15s ease;
    }
    button:hover .tip, button:focus-visible .tip { opacity: 1; transform: translateX(-50%); }
    .busy svg { animation: pulse 1s ease-in-out infinite; color: #a77bff; }
    .done { color: #4ade9b; }
    @keyframes pulse { 50% { opacity: .35; } }
  `;
  // The Argus mark: triangle with the eye, iris in brand violet.
  const ICON = `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 2.8 22 20H2L12 2.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M6.6 14.2c3-3.4 7.8-3.4 10.8 0-3 3.4-7.8 3.4-10.8 0z" fill="currentColor" opacity=".9"/>
    <circle cx="12" cy="14.2" r="2.1" fill="#7a3cf0"/><circle cx="12" cy="14.2" r=".9" fill="#050407"/>
  </svg>`;

  const idFromHref = (href: string | null) => href?.match(/\/status\/(\d{1,25})(?:\/|$)/)?.[1] ?? null;
  const quotes = (art: Element) =>
    [...art.querySelectorAll('div[role="link"]')].filter((q) => q.closest('article') === art && q.querySelector('[data-testid="User-Name"]'));

  function postIdOf(art: Element): string | null {
    const qs = quotes(art);
    for (const t of art.querySelectorAll('a[href*="/status/"] time')) {
      const a = t.closest('a');
      if (!a || t.closest('article') !== art || qs.some((q) => q.contains(a))) continue;
      const id = idFromHref(a.getAttribute('href'));
      if (id) return id;
    }
    return null;
  }

  function decorate(art: Element) {
    if (art.querySelector(`[${ATTR}]`)) return;
    const id = postIdOf(art);
    if (!id) return;
    const qs = quotes(art);
    const bars = [...art.querySelectorAll('[role="group"]')].filter((g) => g.closest('article') === art && !qs.some((q) => q.contains(g)));
    const bar = bars[bars.length - 1];
    if (!bar) return;

    const host = document.createElement('div');
    host.setAttribute(ATTR, id);
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Check this post with Argus');
    btn.innerHTML = `${ICON}<span class="tip">Check with Argus</span>`; // constant markup
    root.append(style, btn);

    const stop = (e: Event) => e.stopPropagation();
    btn.addEventListener('pointerdown', stop);
    btn.addEventListener('mousedown', stop);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.className = 'busy';
      chrome.runtime
        .sendMessage({ type: 'inpage-lookup', postId: id })
        .then(() => {
          btn.className = 'done';
          setTimeout(() => (btn.className = ''), 1500);
        })
        .catch(() => (btn.className = ''));
    });
    bar.append(host);
  }

  let queued = false;
  const scan = () => {
    queued = false;
    document.querySelectorAll('article').forEach(decorate);
  };
  new MutationObserver(() => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(scan);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();
