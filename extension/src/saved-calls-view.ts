import { shortMint } from '../../shared/solana.ts';
import type { InlineHistory } from '../../shared/types.ts';
import { external, h, icon } from './hud-elements.ts';
import { formatPriceChange } from './price-plot.ts';
import { listSavedCalls, removeSavedCall, savedCallKey, type SavedCall } from './saved-calls.ts';

const postDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

interface Options {
  loadHistory: (call: SavedCall) => Promise<InlineHistory | null>;
  showMessage: (message: string, error?: boolean) => void;
}

function priceFollowUp(call: SavedCall, name: string, load: Options['loadHistory']) {
  const button = h(
    'button',
    { type: 'button', class: 'text-button', 'aria-label': `Check price move for ${name}` },
    'Check price move',
  );
  const status = h('p', { class: 'saved-call-price muted', role: 'status', hidden: '' });
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.hidden = false;
    status.textContent = 'Checking price history…';
    delete status.dataset.direction;
    try {
      const history = await load(call);
      const move = history?.sincePostPct;
      const latest = history?.points.at(-1)?.time;
      if (typeof move !== 'number' || !Number.isFinite(move) || !latest || !Number.isFinite(latest)) {
        status.textContent = 'Price move unavailable for this post.';
        return;
      }
      const asOf = h('time', { datetime: new Date(latest).toISOString() }, postDate.format(latest));
      status.dataset.direction = move > 0 ? 'up' : move < 0 ? 'down' : 'flat';
      status.replaceChildren(h('strong', {}, formatPriceChange(move)), ' since post · ', asOf);
    } catch {
      status.textContent = 'Price history unavailable.';
    } finally {
      button.disabled = false;
    }
  });
  return { button, status };
}

export function savedCallsView({ loadHistory, showMessage }: Options) {
  const note = h('p', { class: 'muted', role: 'status' }, 'Loading saved calls…');
  const list = h('ul', { class: 'saved-calls-list', 'aria-label': 'Saved calls' });
  const heading = h('h1', { class: 'view-title', tabindex: '-1' }, 'Saved Calls');
  const node = h('section', { class: 'saved-calls', 'aria-label': 'Saved calls' }, heading, note, list);
  const rows = new Map<string, HTMLElement>();
  let version = 0;

  function row(call: SavedCall) {
    const name = call.name ?? (call.symbol ? `$${call.symbol}` : shortMint(call.mint));
    const followUp = priceFollowUp(call, name, loadHistory);
    const remove = h(
      'button',
      { type: 'button', class: 'text-button', 'aria-label': `Remove saved call for ${name}` },
      'Remove',
    );
    remove.addEventListener('click', async () => {
      if (remove.getAttribute('aria-disabled') === 'true') return;
      remove.setAttribute('aria-disabled', 'true');
      try {
        await removeSavedCall(call);
        showMessage('Call removed');
        await refresh();
      } catch {
        showMessage('Could not remove call', true);
      } finally {
        remove.removeAttribute('aria-disabled');
      }
    });
    const posted = h('time', { datetime: new Date(call.postedAt).toISOString() }, postDate.format(call.postedAt));
    const origin = external(
      call.postUrl,
      { class: 'text-link', 'aria-label': `Open original post for ${name}` },
      'Open post',
      icon('external'),
    );
    return h(
      'li',
      { class: 'token-card saved-call' },
      h('div', { class: 'saved-call-top' }, h('h2', { title: name }, name), remove),
      h('p', { class: 'saved-call-date muted' }, 'Posted ', posted),
      h('code', { class: 'saved-call-mint', title: call.mint }, call.mint),
      h('div', { class: 'saved-call-actions' }, origin, followUp.button),
      followUp.status,
    );
  }

  async function refresh() {
    if (!node.isConnected) return;
    const request = ++version;
    try {
      const saved = await listSavedCalls();
      if (request !== version || !node.isConnected) return;
      const active = document.activeElement;
      const wasInList = active instanceof HTMLElement && list.contains(active);
      const keys = new Set(saved.map(savedCallKey));
      for (const [key, element] of rows) {
        if (keys.has(key)) continue;
        rows.delete(key);
        element.remove();
      }
      for (const [index, call] of saved.entries()) {
        const key = savedCallKey(call);
        const element = rows.get(key) ?? row(call);
        rows.set(key, element);
        if (list.children[index] !== element) list.insertBefore(element, list.children[index] ?? null);
      }
      note.hidden = saved.length > 0;
      note.textContent = 'Use Save call on a verified match to add it here.';
      if (wasInList && active instanceof HTMLElement) {
        if (!active.isConnected) heading.focus({ preventScroll: true });
        else if (active !== document.activeElement) active.focus({ preventScroll: true });
      }
    } catch {
      if (request !== version || !node.isConnected) return;
      note.textContent = 'Saved calls could not be loaded.';
      note.hidden = false;
    }
  }

  return { node, refresh };
}
