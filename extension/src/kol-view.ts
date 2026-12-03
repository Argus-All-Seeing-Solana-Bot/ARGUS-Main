import { isSolanaAddressFormat, shortMint } from '../../shared/solana.ts';
import type { KolPosition, KolTokenActivity } from '../../shared/types.ts';
import { external, h, icon } from './hud-elements.ts';
import { buyTiming, type BuyTiming } from './kol-timing.ts';
import { dollars, fullCurrency, holders } from './token-display.ts';
import { setWalletTracked, trackedWallets } from './tracked-wallets.ts';

const STYLE = `
.argus-kols { min-width: 0; border-top: 1px solid var(--line, #4a3e59); padding-top: 6px; }
.argus-kols > summary { display: flex; align-items: center; justify-content: space-between; gap: 7px; color: inherit; font-weight: 650; padding: 5px 0; cursor: pointer; list-style: none; }
.argus-kols > summary::-webkit-details-marker { display: none; }
.argus-kols > summary svg { width: 14px; height: 14px; flex: none; }
.argus-kols[open] > summary svg { rotate: 180deg; }
.argus-kols-body { display: grid; gap: 7px; padding: 6px 0 2px; min-width: 0; }
.argus-kols-note { color: var(--muted, #bdb1c7); font-size: 11px; }
.argus-kols [hidden] { display: none; }
.argus-kols-filters { display: flex; gap: 4px; }
.argus-kols-filter, .argus-kol-track { padding: 3px 7px; border: 1px solid var(--line, #4a3e59); background: transparent; color: var(--muted, #bdb1c7); font: inherit; font-size: 10px; cursor: pointer; }
.argus-kols-filter[aria-pressed=true], .argus-kol-track[aria-pressed=true] { border-color: var(--lavender, #d09df4); color: var(--lavender, #d09df4); }
.argus-kol-track { justify-self: end; grid-column: 3; }
.argus-kol-list { display: grid; gap: 3px; list-style: none; margin: 0; padding: 0; }
.argus-kol { display: grid; grid-template-columns: 26px minmax(0, 1fr) max-content; gap: 4px 7px; align-items: center; padding: 7px; background: var(--inset, #15121c); min-width: 0; }
.argus-kol-avatar { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; object-fit: cover; color: var(--lavender, #d09df4); background: var(--surface, #21182e); font-weight: 650; }
.argus-kol-name { min-width: 0; }
.argus-kol-name strong { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.argus-kol-links { display: flex; gap: 5px; flex-wrap: wrap; font-size: 10px; }
.argus-kol-links a { color: var(--lavender, #d09df4); text-decoration: underline; }
.argus-kol-state { font-size: 10px; color: var(--muted, #bdb1c7); }
.argus-kol-state[data-state=holding], .argus-kol-metrics [data-sign=positive] { color: #8ce8b1; }
.argus-kol-metrics [data-sign=negative] { color: #ffadb9; }
.argus-kol-metrics { grid-column: 2 / -1; display: flex; flex-wrap: wrap; gap: 3px 12px; margin: 0; min-width: 0; font-size: 10px; }
.argus-kol-metrics dt { color: var(--muted, #bdb1c7); }
.argus-kol-metrics dd { margin: 0; font-size: 11px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.argus-kol-timing { grid-column: 2; font-size: 10px; color: var(--muted, #bdb1c7); }
.argus-kol-timing[data-timing=before] { color: var(--lavender, #d09df4); }
.argus-kols-retry { width: fit-content; color: var(--lavender, #d09df4); cursor: pointer; padding: 3px 6px; border: 1px solid var(--line, #4a3e59); background: var(--inset, #171320); }
`;

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const AVATAR = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const REFRESH_MS = 60_000;

function avatar(source: string | null, label: string) {
  const fallback = h('span', { class: 'argus-kol-avatar', 'aria-hidden': 'true' }, Array.from(label)[0]?.toUpperCase());
  if (!source || source.length > 160_000 || !AVATAR.test(source)) return fallback;
  const image = h('img', { class: 'argus-kol-avatar', src: source, alt: '', loading: 'lazy', decoding: 'async' });
  image.addEventListener('error', () => image.replaceWith(fallback), { once: true });
  return image;
}

function pnl(label: string, value: number | null) {
  const amount = typeof value === 'number' && Number.isFinite(value) ? value : null;
  return h(
    'div',
    {},
    h('dt', {}, label),
    h(
      'dd',
      {
        title: amount == null ? 'Unavailable' : fullCurrency.format(amount),
        'data-sign': amount == null || amount === 0 ? 'neutral' : amount > 0 ? 'positive' : 'negative',
      },
      amount == null ? '—' : `${amount > 0 ? '+' : ''}${dollars(amount)}`,
    ),
  );
}

const timingLabels: Record<BuyTiming, string> = {
  before: 'First buy before this post',
  around: 'First buy around this post',
  after: 'First buy after this post',
};

function positionRow(position: KolPosition, timing: BuyTiming | null) {
  const { wallet, xHandle, state } = position;
  const name = position.name.trim() || shortMint(wallet);
  const track = h('button', { type: 'button', class: 'argus-kol-track', 'aria-pressed': 'false' }, 'Track');
  const row = h(
    'li',
    { class: 'argus-kol' },
    avatar(position.avatar, name),
    h(
      'div',
      { class: 'argus-kol-name' },
      h('strong', { title: name }, name),
      h(
        'div',
        { class: 'argus-kol-links' },
        xHandle && HANDLE.test(xHandle) ? external(`https://x.com/${xHandle}`, {}, `@${xHandle}`) : null,
        external(
          `https://solscan.io/account/${wallet}`,
          { title: wallet, 'aria-label': `Wallet ${wallet} on Solscan` },
          shortMint(wallet),
        ),
      ),
    ),
    h('span', { class: 'argus-kol-state', 'data-state': state }, state === 'holding' ? 'Holding' : 'Exited'),
    h(
      'dl',
      { class: 'argus-kol-metrics' },
      pnl('Realized PnL', position.realizedPnlUsd),
      pnl('Unrealized PnL', position.unrealizedPnlUsd),
    ),
    timing && position.firstBuyAt != null
      ? h(
          'time',
          {
            class: 'argus-kol-timing',
            'data-timing': timing,
            datetime: new Date(position.firstBuyAt).toISOString(),
            title: `First buy observed at ${new Date(position.firstBuyAt).toLocaleString()}`,
          },
          timingLabels[timing],
        )
      : null,
    track,
  );
  return { row, track, name, wallet };
}

function positionList(positions: KolPosition[], postedAt: number | null) {
  const timings = positions.map((position) => buyTiming(position.firstBuyAt, postedAt));
  const rows = positions.map((position, index) => positionRow(position, timings[index]!));
  const holding = positions.filter((position) => position.state === 'holding').length;
  const before = timings.filter((timing) => timing === 'before').length;
  const known = timings.filter(Boolean).length;
  const all = h('button', { type: 'button', class: 'argus-kols-filter', 'aria-pressed': 'true' }, 'All');
  const followed = h('button', { type: 'button', class: 'argus-kols-filter', 'aria-pressed': 'false' }, 'Tracked');
  const empty = h('p', { class: 'argus-kols-note', role: 'status', hidden: '' }, 'None of these wallets are tracked.');
  const status = h('p', { class: 'argus-kols-note', role: 'status', hidden: '' });
  const filters = h(
    'div',
    { class: 'argus-kols-filters', role: 'group', 'aria-label': 'Filter KOL wallets' },
    all,
    followed,
  );
  let tracked = new Set<string>();
  let trackedOnly = false;
  let trackingLoaded = false;
  let writeVersion = 0;
  const writing = new Set<string>();

  function update() {
    all.setAttribute('aria-pressed', String(!trackedOnly));
    followed.setAttribute('aria-pressed', String(trackedOnly));
    for (const { row, track, name, wallet } of rows) {
      const active = tracked.has(wallet);
      row.hidden = trackedOnly && !active;
      track.disabled = !trackingLoaded || writing.has(wallet);
      track.setAttribute('aria-pressed', String(active));
      track.setAttribute('aria-label', `Track ${name}'s wallet`);
      track.textContent = active ? 'Tracked' : 'Track';
    }
    empty.hidden = !trackedOnly || tracked.size > 0;
  }

  async function refreshTracking() {
    const version = writeVersion;
    try {
      const saved = await trackedWallets(rows.map(({ wallet }) => wallet));
      if (version === writeVersion && !writing.size) {
        tracked = saved;
        trackingLoaded = true;
        if (status.dataset.operation === 'read') status.hidden = true;
        update();
      }
    } catch {
      if (version !== writeVersion || writing.size) return;
      status.dataset.operation = 'read';
      status.textContent = 'Could not load tracked wallets.';
      status.hidden = false;
    }
  }

  all.addEventListener('click', () => {
    trackedOnly = false;
    update();
  });
  followed.addEventListener('click', () => {
    trackedOnly = true;
    update();
    void refreshTracking();
  });
  for (const { track, wallet } of rows) {
    track.addEventListener('click', async () => {
      const active = !tracked.has(wallet);
      writing.add(wallet);
      update();
      status.hidden = true;
      writeVersion++;
      try {
        await setWalletTracked(wallet, active);
        writeVersion++;
        if (active) tracked.add(wallet);
        else tracked.delete(wallet);
        if (trackedOnly && !active) followed.focus();
        update();
      } catch {
        status.dataset.operation = 'write';
        status.textContent = 'Could not update tracked wallets.';
        status.hidden = false;
      } finally {
        writing.delete(wallet);
        update();
      }
    });
  }

  update();
  return {
    refreshTracking,
    content: [
      h(
        'p',
        { class: 'argus-kols-note' },
        `${holding} holding · ${positions.length - holding} exited`,
        known > 0 ? ` · ${before} bought before` : null,
      ),
      filters,
      h('ul', { class: 'argus-kol-list' }, ...rows.map(({ row }) => row)),
      empty,
      status,
      postedAt != null && known < positions.length
        ? h(
            'p',
            { class: 'argus-kols-note' },
            known
              ? `First-buy times available for ${known} of ${positions.length} matches.`
              : 'First-buy timing unavailable for these wallets.',
          )
        : null,
    ].filter((node) => node !== null),
  };
}

function activityView(activity: KolTokenActivity, postedAt: number | null) {
  const positions = activity.positions.filter(
    (position) =>
      typeof position?.wallet === 'string' &&
      isSolanaAddressFormat(position.wallet) &&
      typeof position.name === 'string' &&
      (position.state === 'holding' || position.state === 'exited'),
  );
  const list = positions.length ? positionList(positions, postedAt) : null;
  const date = activity.checkedAt ? new Date(activity.checkedAt) : null;
  const coverage = `Checked ${holders.format(activity.walletsChecked)} of ${holders.format(activity.walletsTotal)} directory wallets`;
  return {
    refreshTracking: list?.refreshTracking,
    content: [
      ...(list?.content ?? [
        h(
          'p',
          { class: 'argus-kols-note', role: 'status' },
          activity.status === 'partial'
            ? 'No activity found in the wallets checked.'
            : activity.walletsTotal === 0
              ? 'The KOL directory is empty.'
              : 'No activity found in tracked KOL wallets.',
        ),
      ]),
      h(
        'p',
        { class: 'argus-kols-note' },
        coverage,
        date && Number.isFinite(date.getTime()) ? ` · ${date.toLocaleTimeString()}` : null,
        activity.status === 'partial' ? ' · Some results may be missing' : null,
      ),
    ],
  };
}

export function kolView(
  mint: string,
  load: (mint: string) => Promise<KolTokenActivity | null>,
  postedAt: number | null = null,
) {
  const body = h('div', { class: 'argus-kols-body' });
  const view = h(
    'details',
    { class: 'argus-kols' },
    h('summary', {}, 'KOLs', icon('chevron')),
    body,
    h('style', {}, STYLE),
  );
  let loading = false;
  let checkedAt: number | null = null;
  let refreshTracking: (() => Promise<void>) | undefined;

  async function fetchActivity() {
    if (loading) return;
    loading = true;
    checkedAt = Date.now();
    refreshTracking = undefined;
    body.replaceChildren(h('p', { class: 'argus-kols-note', role: 'status' }, 'Checking KOL wallets…'));
    let activity: KolTokenActivity | null;
    try {
      activity = await load(mint);
    } catch {
      activity = null;
    } finally {
      loading = false;
    }
    if (!view.isConnected) return;
    if ((activity?.status === 'ready' || activity?.status === 'partial') && Array.isArray(activity.positions)) {
      const next = activityView(activity, postedAt);
      body.replaceChildren(...next.content);
      refreshTracking = next.refreshTracking;
      void refreshTracking?.();
      return;
    }

    const retry = h('button', { type: 'button', class: 'argus-kols-retry' }, 'Try again');
    retry.addEventListener('click', () => void fetchActivity(), { once: true });
    body.replaceChildren(h('p', { class: 'argus-kols-note', role: 'status' }, 'KOL activity unavailable.'), retry);
  }

  view.addEventListener('toggle', () => {
    if (!view.open) return;
    if (checkedAt == null || Date.now() - checkedAt >= REFRESH_MS) void fetchActivity();
    else void refreshTracking?.();
  });
  return view;
}
