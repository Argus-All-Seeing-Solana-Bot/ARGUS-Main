import type {
  HolderProfile,
  InlineHistory,
  InlinePreviewRequest,
  InlinePreviewResult,
  KolTokenActivity,
} from '../../shared/types.ts';
import { isXPostTime, xPostTime } from '../../shared/x-post.ts';
import { mountInlineCard } from './inline-card.ts';
import { inlinePostUrl, inspectInlinePost } from './inline-evidence.ts';
import { INLINE_PREVIEWS_KEY } from './xorigins.ts';

interface VisiblePost {
  id: string;
  postedAt: number | null;
  permalink: HTMLAnchorElement;
  href: string;
  actionRow: Element;
  quotes: Element[];
}

interface Slot {
  article: Element;
  post: VisiblePost;
  host?: HTMLElement;
  card?: ReturnType<typeof mountInlineCard>;
  input?: PreviewInput;
  visible: boolean;
  attempted: boolean;
  loading: boolean;
  failed?: boolean;
}

interface PreviewInput {
  key: string;
  request: InlinePreviewRequest;
}

function postedTime({ id, postedAt }: VisiblePost): number | null {
  return isXPostTime(postedAt) ? postedAt : xPostTime(id);
}

const unavailable: InlinePreviewResult = { status: 'unverified', tokens: [], match: null };

export function createInlineFeed() {
  const slots = new Map<Element, Slot>();
  const queue = new Set<Slot>();
  let enabled = false;
  let revision = 0;
  let active = 0;

  function attached({ article, post }: Slot) {
    return (
      article.isConnected &&
      article.contains(post.actionRow) &&
      article.contains(post.permalink) &&
      post.permalink.getAttribute('href') === post.href
    );
  }

  async function load(slot: Slot, input: PreviewInput, at: number) {
    const { id, actionRow } = slot.post;
    const { request } = input;
    const current = () =>
      enabled && at === revision && slots.get(slot.article) === slot && slot.input === input && attached(slot);
    const received = (await chrome.runtime
      .sendMessage({ type: 'argus-inline-preview', request })
      .catch(() => null)) as InlinePreviewResult | null;
    if (!current()) return;
    const result = received ?? unavailable;
    slot.failed = !received || result.status === 'unverified';
    if (slot.failed && !slot.visible) slot.attempted = false;
    if (!result.tokens.length && !request.references.length) return;

    if (!slot.card) {
      const loadTokenActivity = <T>(
        type: 'argus-token-holders' | 'argus-token-kols',
        mint: string,
      ): Promise<T | null> =>
        current() ? (chrome.runtime.sendMessage({ type, mint }) as Promise<T | null>) : Promise.resolve(null);
      const host = document.createElement('div');
      host.dataset.argusInline = id;
      const { marginInlineStart, marginInlineEnd } = getComputedStyle(actionRow);
      host.style.marginInlineStart = marginInlineStart;
      host.style.marginInlineEnd = marginInlineEnd;
      slot.host = host;
      actionRow.before(host);
      slot.card = mountInlineCard(host, postedTime(slot.post), {
        postUrl: inlinePostUrl(slot.post.href, slot.article.ownerDocument.URL, id),
        isVisible: () => current() && host.isConnected && slot.visible && !document.hidden,
        loadHistory: (mint, time, includeReceipt) =>
          current()
            ? (chrome.runtime.sendMessage({
                type: 'argus-inline-history',
                mint,
                postedAt: time,
                ...(includeReceipt ? { includeReceipt: true } : {}),
              }) as Promise<InlineHistory | null>)
            : Promise.resolve(null),
        loadHolders: (mint) => loadTokenActivity<HolderProfile>('argus-token-holders', mint),
        loadKols: (mint) => loadTokenActivity<KolTokenActivity>('argus-token-kols', mint),
        openPanel: () => {
          if (current()) void chrome.runtime.sendMessage({ type: 'inpage-lookup', postId: id }).catch(() => {});
        },
        retryPreview: () => {
          if (!current() || slot.loading || !slot.failed) return;
          slot.attempted = false;
          queue.add(slot);
          drain();
        },
      });
    }
    slot.card.show(result);
    if (slot.visible && !document.hidden) slot.card.loadVisibleChart();
  }

  function clear(slot: Slot) {
    slot.card?.dispose();
    slot.host?.remove();
    delete slot.host;
    delete slot.card;
    delete slot.input;
    slot.attempted = false;
    slot.failed = false;
  }

  function stage(slot: Slot) {
    if (!enabled || document.hidden || !slot.visible || !attached(slot)) return;
    const request = inspectInlinePost(slot.article, slot.post);
    const key = `${slot.post.postedAt}:${JSON.stringify(request)}`;
    if (slot.input?.key !== key) {
      queue.delete(slot);
      clear(slot);
      slot.input = { key, request };
    }
    if (slot.host && !slot.host.isConnected) slot.post.actionRow.before(slot.host);
    slot.card?.loadVisibleChart();
    if (!slot.attempted && (request.references.length || request.cashtags.length)) queue.add(slot);
  }

  function drain() {
    if (!enabled || document.hidden) return;
    for (const slot of queue) {
      if (active >= 2) break;
      if (slot.loading) continue;
      queue.delete(slot);
      if (!slot.input || slot.attempted || !slot.visible || !attached(slot)) continue;
      slot.attempted = true;
      slot.loading = true;
      slot.failed = false;
      active++;
      void load(slot, slot.input, revision)
        .catch(() => {})
        .finally(() => {
          slot.loading = false;
          active--;
          drain();
        });
    }
  }

  const visibility = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const slot = slots.get(entry.target);
      if (!slot) continue;
      slot.visible = entry.isIntersecting;
      if (slot.visible) stage(slot);
      else {
        slot.card?.pause();
        if (slot.failed) slot.attempted = false;
        queue.delete(slot);
      }
    }
    drain();
  });

  function setEnabled(next: boolean) {
    if (enabled === next) return;
    enabled = next;
    revision++;
    if (next) {
      for (const element of slots.keys()) visibility.observe(element);
    } else {
      visibility.disconnect();
      queue.clear();
      for (const slot of slots.values()) {
        clear(slot);
        slot.visible = false;
      }
    }
  }

  function forget(slot: Slot) {
    visibility.unobserve(slot.article);
    queue.delete(slot);
    clear(slot);
    slots.delete(slot.article);
  }

  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(INLINE_PREVIEWS_KEY in changes)) return;
    changed = true;
    setEnabled(changes[INLINE_PREVIEWS_KEY]?.newValue === true);
  });
  void chrome.storage.local
    .get(INLINE_PREVIEWS_KEY)
    .then((settings) => {
      if (!changed) setEnabled(settings[INLINE_PREVIEWS_KEY] === true);
    })
    .catch(() => {});
  document.addEventListener('visibilitychange', () => {
    for (const slot of slots.values()) {
      if (document.hidden) slot.card?.pause();
      else stage(slot);
    }
    drain();
  });

  return {
    clear() {
      for (const slot of slots.values()) forget(slot);
    },
    untrack(article: Element) {
      const slot = slots.get(article);
      if (slot) forget(slot);
    },
    track(article: Element, post: VisiblePost) {
      const prior = slots.get(article);
      if (prior?.post.id === post.id && prior.post.actionRow === post.actionRow) {
        prior.post = post;
        stage(prior);
        return;
      }
      if (prior) forget(prior);
      slots.set(article, { article, post, visible: false, attempted: false, loading: false });
      if (enabled) visibility.observe(article);
    },
    prune() {
      for (const slot of slots.values()) {
        if (!attached(slot)) forget(slot);
      }
      drain();
    },
  };
}
