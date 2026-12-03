// Adds Argus post and profile controls after X permission is granted.
import { statusIdFromUrl } from '../../shared/solana.ts';
import { argusMark } from './argus-mark.ts';
import { loadBrandFonts } from './brand-fonts.ts';
import { createInlineFeed } from './inline-feed.ts';
import { LOOKUP_ACCESS_KEY, lookupAccessGranted } from './lookup-access.ts';
import { profileTokenView } from './profile-token-card.ts';
import { createProfileTokenInpage } from './profile-token-inpage.ts';
import { INPAGE_ORIGINS_KEY } from './xorigins.ts';

(() => {
  const w = window as unknown as { __argusInpage?: boolean };
  if (w.__argusInpage) return;
  w.__argusInpage = true;
  const ATTR = 'data-argus-btn';
  document
    .querySelectorAll(`[${ATTR}], [data-argus-inline], [data-argus-investigate]`)
    .forEach((host) => host.remove());
  const actions = new WeakMap<Element, HTMLElement>();
  const feed = createInlineFeed();
  const profiles = createProfileTokenInpage(document, {
    makeMark: argusMark,
    makeView: profileTokenView,
    send: (message) => chrome.runtime.sendMessage(message),
    shadowMode: __ARGUS_TEST__ ? 'open' : 'closed',
  });
  // The eye in each post's action row: X's grey at rest so it sits quietly with the
  // other actions, the brand violet and a glow on hover, mint once a lookup lands.
  const STYLE = `
    :host { display: flex; align-items: center; }
    button {
      all: unset; box-sizing: border-box; cursor: pointer; position: relative;
      display: inline-flex; align-items: center; justify-content: center; gap: 4px;
      width: 34px; height: 34px; padding: 0; border-radius: 999px;
      color: rgb(113, 118, 123);
      font: 600 12px/1 "Argus Chakra", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      transition: background-color .18s ease, color .18s ease, filter .18s ease;
    }
    button:hover, button:focus-visible {
      background: rgba(118, 28, 244, .16); color: #b48cff;
      filter: drop-shadow(0 0 6px rgba(118, 28, 244, .55));
    }
    button:focus-visible { outline: 1.5px solid #a370ff; outline-offset: 1px; }
    svg { width: 19px; height: 19px; flex: none; color: inherit; }
    .tip {
      position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%) translateY(4px);
      display: inline-flex; align-items: center; gap: 6px;
      white-space: nowrap; padding: 6px 10px 6px 9px; border-radius: 6px;
      font-size: 12px; font-weight: 600; letter-spacing: .01em;
      background: linear-gradient(180deg, rgba(28, 18, 44, .96), rgba(10, 7, 16, .96)); color: #faeed7;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, .1), inset 0 0 0 1px rgba(163, 112, 255, .4), 0 10px 26px rgba(0, 0, 0, .55);
      filter: none; opacity: 0; pointer-events: none; transition: opacity .16s ease, transform .16s ease;
    }
    .tip::before {
      content: ""; width: 6px; height: 6px; border-radius: 50%;
      background: #a370ff; box-shadow: 0 0 8px #a370ff;
    }
    button:hover .tip, button:focus-visible .tip { opacity: 1; transform: translateX(-50%); }
    .busy { color: #b48cff; background: rgba(118, 28, 244, .12); }
    .busy .argus-mark__triangle {
      transform-box: view-box; transform-origin: 50% 50%;
      animation: argus-rotate 1.3s linear infinite;
    }
    .done { color: #5bf0a2; filter: drop-shadow(0 0 6px rgba(91, 240, 162, .5)); }
    @keyframes argus-rotate { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .busy .argus-mark__triangle { animation: none; }
    }
  `;

  const quotes = (art: Element) =>
    [...art.querySelectorAll('div[role="link"]')].filter(
      (q) => q.closest('article') === art && q.querySelector('[data-testid="User-Name"]'),
    );

  function postOf(art: Element, qs: Element[]) {
    for (const t of art.querySelectorAll('a[href*="/status/"] time')) {
      const a = t.closest('a');
      if (!a || t.closest('article') !== art || qs.some((q) => q.contains(a))) continue;
      const href = a.getAttribute('href');
      const id = statusIdFromUrl(a.href);
      if (id && href) {
        const time = Date.parse(t.getAttribute('datetime') ?? '');
        return { id, permalink: a, href, postedAt: Number.isFinite(time) ? time : null };
      }
    }
    return null;
  }

  function decorate(art: Element) {
    const qs = quotes(art);
    const post = postOf(art, qs);
    const bars = [...art.querySelectorAll('[role="group"]')].filter(
      (g) => g.closest('article') === art && !qs.some((q) => q.contains(g)),
    );
    const bar = bars[bars.length - 1];
    if (!post || !bar) {
      actions.get(art)?.remove();
      actions.delete(art);
      feed.untrack(art);
      return;
    }
    feed.track(art, { ...post, actionRow: bar, quotes: qs });

    const { id } = post;
    const existing = actions.get(art);
    if (existing?.parentElement === bar && existing.getAttribute(ATTR) === id) return;
    existing?.remove();

    const host = document.createElement('div');
    host.setAttribute(ATTR, id);
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Check this post with Argus');
    const tip = document.createElement('span');
    tip.className = 'tip';
    tip.textContent = 'Check with Argus';
    let mark = argusMark();
    btn.append(mark, tip);
    root.append(style, btn);

    function setLoading(loading: boolean) {
      const next = argusMark(loading);
      mark.replaceWith(next);
      mark = next;
      btn.classList.toggle('busy', loading);
      btn.setAttribute('aria-busy', String(loading));
    }

    const stop = (e: Event) => e.stopPropagation();
    btn.addEventListener('pointerdown', stop);
    btn.addEventListener('mousedown', stop);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!allowed || btn.classList.contains('busy')) return;
      btn.classList.remove('done');
      setLoading(true);
      chrome.runtime
        .sendMessage({ type: 'inpage-lookup', postId: id })
        .then((result: { phase?: string } | undefined) => {
          if (result?.phase !== 'done') return;
          btn.classList.add('done');
          setTimeout(() => btn.classList.remove('done'), 1500);
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    });
    actions.set(art, host);
    bar.append(host);
  }

  let queued = false;
  let allowed = false;
  const scan = () => {
    queued = false;
    if (!allowed) return;
    profiles.sync();
    document.querySelectorAll('article').forEach(decorate);
    feed.prune();
  };
  function scheduleScan() {
    if (allowed && !queued) {
      queued = true;
      requestAnimationFrame(scan);
    }
  }
  window.addEventListener('popstate', scheduleScan);
  (window as Window & { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', scheduleScan);
  const observer = new MutationObserver(scheduleScan);
  const origin = `${location.origin}/*`;
  function setAllowed(next: boolean) {
    if (next === allowed) return;
    allowed = next;
    if (!allowed) {
      observer.disconnect();
      profiles.clear();
      feed.clear();
      document.querySelectorAll(`[${ATTR}]`).forEach((host) => host.remove());
      return;
    }
    loadBrandFonts();
    observer.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: ['href', 'datetime', 'poster', 'data-testid', 'aria-hidden', 'hidden'],
    });
    scheduleScan();
  }

  let originChanged = false;
  let originAllowed = false;
  let lookupAllowed = false;
  let accessRevision = 0;
  const applyAccess = () => setAllowed(originAllowed && lookupAllowed);
  async function checkLookupAccess() {
    const revision = ++accessRevision;
    const granted = await lookupAccessGranted().catch(() => false);
    if (revision !== accessRevision) return;
    lookupAllowed = granted;
    applyAccess();
  }

  chrome.storage.local.onChanged.addListener((changes) => {
    if (LOOKUP_ACCESS_KEY in changes) void checkLookupAccess();
    if (!(INPAGE_ORIGINS_KEY in changes)) return;
    originChanged = true;
    const origins: unknown = changes[INPAGE_ORIGINS_KEY]?.newValue;
    originAllowed = Array.isArray(origins) && origins.includes(origin);
    applyAccess();
  });
  void checkLookupAccess();
  void chrome.storage.local
    .get(INPAGE_ORIGINS_KEY)
    .then((settings) => {
      if (originChanged) return;
      const origins: unknown = settings[INPAGE_ORIGINS_KEY];
      originAllowed = origins === undefined || (Array.isArray(origins) && origins.includes(origin));
      applyAccess();
    })
    .catch(() => {});
})();
