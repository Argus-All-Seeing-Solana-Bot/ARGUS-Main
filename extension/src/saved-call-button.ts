import { statusIdFromUrl } from '../../shared/solana.ts';
import { h, icon } from './hud-elements.ts';
import { readSavedCall, savedCallKey } from './saved-calls.ts';

type Listener = (saved: boolean) => void;
const listeners = new Map<string, Set<Listener>>();

function storageChanged(changes: Record<string, chrome.storage.StorageChange>) {
  for (const [key, change] of Object.entries(changes)) {
    const keyed = listeners.get(key);
    if (!keyed) continue;
    const saved = readSavedCall(key, change.newValue) !== null;
    for (const listener of keyed) listener(saved);
  }
}

function watch(key: string, signal: AbortSignal, listener: Listener) {
  if (!listeners.size) chrome.storage.local.onChanged.addListener(storageChanged);
  const keyed = listeners.get(key) ?? new Set<Listener>();
  keyed.add(listener);
  listeners.set(key, keyed);
  signal.addEventListener(
    'abort',
    () => {
      keyed.delete(listener);
      if (!keyed.size) listeners.delete(key);
      if (!listeners.size) chrome.storage.local.onChanged.removeListener(storageChanged);
    },
    { once: true },
  );
}

interface SaveSource {
  mint: string;
  postUrl: string;
  signal: AbortSignal;
}

export function saveCallButton(save: () => Promise<boolean>, source?: SaveSource) {
  const button = h('button', { type: 'button', class: 'saved-call-save' }, icon('clock'), 'Save call');
  let saved = false;
  let renderedSaved = false;
  let pending = false;
  let revision = 0;

  function render() {
    if (source?.signal.aborted) return;
    if (saved !== renderedSaved) {
      button.replaceChildren(icon(saved ? 'check' : 'clock'), saved ? 'Call saved' : 'Save call');
      renderedSaved = saved;
    }
    if (saved || pending) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }

  const postId = statusIdFromUrl(source?.postUrl);
  if (source && postId && !source.signal.aborted) {
    const key = savedCallKey({ postId, mint: source.mint });
    watch(key, source.signal, (exists) => {
      revision++;
      saved = exists;
      render();
    });
    void chrome.storage.local
      .get(key)
      .then((values) => {
        if (revision !== 0 || source.signal.aborted) return;
        saved = readSavedCall(key, values[key]) !== null;
        render();
      })
      .catch(() => {});
  }

  button.addEventListener('click', async () => {
    if (pending || saved || source?.signal.aborted) return;
    const started = ++revision;
    pending = true;
    render();
    try {
      const written = await save();
      if (revision === started && written) saved = true;
    } catch {
      if (revision === started) saved = false;
    } finally {
      pending = false;
      render();
    }
  });
  return button;
}
