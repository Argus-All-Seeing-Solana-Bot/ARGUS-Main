// Per-tab lookup state machine. Pure logic with injected browser effects so the
// stale-response rules can be unit-tested without Chrome.
import type { ExtractResult, ExtractedPost, LookupResult } from '../../shared/types.ts';
import { statusIdFromUrl } from '../../shared/solana.ts';

export type Phase = 'unsupported' | 'extracting' | 'searching' | 'done' | 'error' | 'stale';
export type ErrorKind = 'extract' | 'permission' | 'api_unreachable' | 'api_error';

export interface TabState {
  tabId: number;
  lookupId: string;
  phase: Phase;
  trigger: 'toolbar' | 'context_menu' | 'panel' | 'inpage' | 'shortcut';
  postId: string | null;
  url: string;
  message?: string;
  errorKind?: ErrorKind;
  post?: ExtractedPost;
  result?: LookupResult;
  startedAt: number;
  finishedAt?: number;
}

export class ApiError extends Error {
  readonly kind: 'api_unreachable' | 'api_error';
  constructor(kind: 'api_unreachable' | 'api_error', message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface ControllerDeps {
  /** anyPage: the post may be anywhere on the page (timeline), not only its own status page. */
  extract(tabId: number, postId: string, anyPage: boolean): Promise<ExtractResult>;
  /** Current URL of the tab as the page sees it; throws if access was revoked (navigation). */
  currentUrl(tabId: number): Promise<string>;
  callApi(post: ExtractedPost, signal: AbortSignal): Promise<LookupResult>;
  read(tabId: number): Promise<TabState | undefined>;
  save(state: TabState): Promise<void> | void;
  clear(tabId: number): Promise<void> | void;
  newId(): string;
  now(): number;
}

export function createController(d: ControllerDeps) {
  const live = new Map<
    number,
    { id: string; postId: string | null; startUrl: string; anyPage: boolean; ac: AbortController; state: TabState }
  >();
  const recovery = new Map<number, symbol>();
  const writes = new Map<number, Promise<void>>();

  const pathOf = (u: string) => {
    try {
      const x = new URL(u);
      return `${x.hostname}${x.pathname.replace(/\/$/, '')}`;
    } catch {
      return u;
    }
  };
  /** Is the tab still showing the post this lookup is for? */
  const samePost = (entry: { postId: string | null; startUrl: string; anyPage: boolean }, url: string) =>
    (entry.postId !== null && statusIdFromUrl(url) === entry.postId) ||
    (entry.anyPage && pathOf(url) === pathOf(entry.startUrl));

  function write<T>(tabId: number, save: () => Promise<T> | T): Promise<T> {
    const task = (writes.get(tabId) ?? Promise.resolve()).then(save);
    const settled = task.then(
      () => {},
      () => {},
    );
    writes.set(tabId, settled);
    void settled.then(() => {
      if (writes.get(tabId) === settled) writes.delete(tabId);
    });
    return task;
  }

  function put(s: TabState) {
    return write(s.tabId, async () => {
      const cur = live.get(s.tabId);
      if (!cur || cur.id !== s.lookupId || (cur.ac.signal.aborted && s.phase !== 'stale')) return false;
      try {
        await d.save(s);
        cur.state = s;
        return true;
      } catch (error) {
        if (live.get(s.tabId) === cur) live.delete(s.tabId);
        cur.ac.abort();
        throw error;
      }
    });
  }

  function staleState(state: TabState, url: string, message: string): TabState {
    const { post: _post, result: _result, errorKind: _error, ...summary } = state;
    return { ...summary, phase: 'stale', url, message, finishedAt: d.now() };
  }

  /**
   * Start a lookup. Without explicitPostId the tab must be on a post's status page;
   * with it (in-page button, right-click) the post may be anywhere on the page.
   */
  async function start(
    tabId: number,
    url: string,
    trigger: TabState['trigger'],
    explicitPostId?: string,
  ): Promise<TabState> {
    live.get(tabId)?.ac.abort();
    recovery.delete(tabId);
    const id = d.newId();
    const postId = explicitPostId ?? statusIdFromUrl(url);
    const anyPage = !!explicitPostId && statusIdFromUrl(url) !== explicitPostId;
    const ac = new AbortController();
    const base: TabState = { tabId, lookupId: id, phase: 'extracting', trigger, postId, url, startedAt: d.now() };
    live.set(tabId, { id, postId, startUrl: url, anyPage, ac, state: base });

    if (!postId) {
      const s: TabState = {
        ...base,
        phase: 'unsupported',
        message:
          'Pick a post to check: open it and click the Argus icon, right-click it, or use the Argus button under it.',
      };
      await put(s);
      return s;
    }
    if (!(await put(base))) return base;

    let ex: ExtractResult;
    try {
      ex = await d.extract(tabId, postId, anyPage);
    } catch {
      if (ac.signal.aborted) return base;
      const s: TabState = {
        ...base,
        phase: 'error',
        errorKind: 'permission',
        message: 'Argus could not read this tab. Open the post and click the Argus icon to grant access.',
        finishedAt: d.now(),
      };
      await put(s);
      return s;
    }
    if (ac.signal.aborted || live.get(tabId)?.id !== id) return base;
    if (!ex.ok || ex.post.postId !== postId) {
      const s: TabState = {
        ...base,
        phase: 'error',
        errorKind: 'extract',
        message: ex.ok ? 'The selected post moved before Argus could read it.' : ex.message,
        finishedAt: d.now(),
      };
      await put(s);
      return s;
    }
    const searching: TabState = { ...base, phase: 'searching', post: ex.post };
    if (!(await put(searching))) return searching;

    let result: LookupResult;
    try {
      result = await d.callApi(ex.post, ac.signal);
    } catch (e) {
      if (ac.signal.aborted) return searching; // whoever aborted owns the state now
      const kind = e instanceof ApiError ? e.kind : 'api_error';
      const s: TabState = {
        ...searching,
        phase: 'error',
        errorKind: kind,
        message: (e as Error).message,
        finishedAt: d.now(),
      };
      await put(s);
      return s;
    }
    if (ac.signal.aborted || live.get(tabId)?.id !== id) return searching;
    if (result.postId !== postId) {
      const s: TabState = {
        ...searching,
        phase: 'error',
        errorKind: 'api_error',
        message: 'The API answered for a different post; result discarded.',
        finishedAt: d.now(),
      };
      await put(s);
      return s;
    }
    // Last check before showing anything: is this tab still on the same post?
    let nowUrl: string | null = null;
    try {
      nowUrl = await d.currentUrl(tabId);
    } catch {
      nowUrl = null;
    }
    if (ac.signal.aborted || live.get(tabId)?.id !== id) return searching;
    const entry = live.get(tabId)!;
    if (!nowUrl || !samePost(entry, nowUrl)) {
      const s = staleState(
        searching,
        nowUrl ?? '',
        'The tab moved to another page before results arrived. Click Argus on the post you want to check.',
      );
      await put(s);
      return s;
    }
    const done: TabState = { ...searching, phase: 'done', result, finishedAt: d.now() };
    await put(done);
    return done;
  }

  async function onNavigated(tabId: number, url: string) {
    const cur = live.get(tabId);
    if (cur) {
      if (cur.state.phase === 'stale' || cur.state.phase === 'unsupported' || samePost(cur, url)) return;
      cur.ac.abort();
      const message =
        cur.state.phase === 'done'
          ? 'You left the post these results were for. Click Argus to look up the post now on screen.'
          : 'The tab moved to another page during the lookup, so it was cancelled.';
      await put(staleState(cur.state, url, message));
      return;
    }

    const check = Symbol();
    recovery.set(tabId, check);
    try {
      const stored = await d.read(tabId);
      if (!stored || stored.tabId !== tabId || !stored.postId || stored.phase === 'stale') return;
      const interrupted = stored.phase === 'extracting' || stored.phase === 'searching';
      const same = samePost(
        { postId: stored.postId, startUrl: stored.url, anyPage: statusIdFromUrl(stored.url) !== stored.postId },
        url,
      );
      if (same && !interrupted) return;
      const message = same
        ? 'This lookup was interrupted. Click Argus to try again.'
        : 'You left the post this lookup was for. Click Argus to check the post now on screen.';
      await write(tabId, () => {
        if (recovery.get(tabId) === check && !live.has(tabId)) return d.save(staleState(stored, url, message));
      });
    } finally {
      if (recovery.get(tabId) === check) recovery.delete(tabId);
    }
  }

  async function onRemoved(tabId: number) {
    live.get(tabId)?.ac.abort();
    live.delete(tabId);
    recovery.delete(tabId);
    await write(tabId, () => d.clear(tabId));
  }

  return { start, onNavigated, onRemoved };
}
