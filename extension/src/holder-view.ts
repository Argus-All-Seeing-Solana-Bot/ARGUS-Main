import type { HolderPosition, HolderProfile } from '../../shared/types.ts';
import { isSolanaAddressFormat, shortMint } from '../../shared/solana.ts';
import { external, h, icon } from './hud-elements.ts';
import { dollars, holderCount } from './token-display.ts';

const STYLE = `
.argus-holders { min-width: 0; border-top: 1px solid var(--line, #4a3e59); padding-top: 6px; }
.argus-holders > summary, .argus-holder > summary { cursor: pointer; list-style: none; }
.argus-holders summary::-webkit-details-marker { display: none; }
.argus-holders > summary { display: flex; align-items: center; justify-content: space-between; gap: 7px; color: inherit; font-weight: 650; padding: 5px 0; }
.argus-holders summary svg { width: 14px; height: 14px; flex: none; }
.argus-holders[open] > summary svg { rotate: 180deg; }
.argus-holders-body { display: grid; gap: 7px; padding: 6px 0 2px; min-width: 0; }
.argus-holder-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(74px, 1fr)); gap: 1px; border: 1px solid var(--line, #4a3e59); background: var(--line, #4a3e59); margin: 0; }
.argus-holder-stats div { padding: 5px 6px; min-width: 0; background: var(--surface, #171320); }
.argus-holder-stats dt, .argus-holders-note, .argus-holder-info { color: var(--muted, #bdb1c7); font-size: 11px; }
.argus-holder-stats dd { margin: 0; font-weight: 650; overflow-wrap: anywhere; }
.argus-holder-list { display: grid; gap: 1px; list-style: none; margin: 0; padding: 0; }
.argus-holder { min-width: 0; padding: 4px 5px; background: var(--inset, #15121c); }
.argus-holder > summary { display: grid; grid-template-columns: minmax(0, 1fr) max-content max-content; gap: 6px; align-items: center; }
.argus-holder > summary strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.argus-holder > summary span { color: var(--lavender, #d09df4); font-variant-numeric: tabular-nums; }
.argus-holder-info { display: grid; gap: 3px; padding: 5px 0; overflow-wrap: anywhere; }
.argus-holder-info a { color: var(--lavender, #d09df4); text-decoration: underline; }
.argus-holders-retry { width: fit-content; color: var(--lavender, #d09df4); cursor: pointer; padding: 3px 6px; border: 1px solid var(--line, #4a3e59); background: var(--inset, #171320); }
`;

const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
const percent = (value: number | null) =>
  typeof value !== 'number' || !Number.isFinite(value) ? '—' : pct.format(value / 100);

function stat(label: string, value: string) {
  return h('div', {}, h('dt', {}, label), h('dd', {}, value));
}

function positionRow(position: HolderPosition) {
  const holder = position.labels.includes('liquidityPool')
    ? 'Liquidity pool'
    : position.labels.includes('locker')
      ? 'Locker'
      : null;
  const label = holder
    ? position.entity
      ? `${holder} · ${position.entity}`
      : holder
    : (position.entity ?? shortMint(position.wallet));
  const activity = [
    position.amount == null ? null : `${holderCount(position.amount)} tokens`,
    position.buys == null ? null : `${holderCount(position.buys)} buys`,
    position.sells == null ? null : `${holderCount(position.sells)} sells`,
    position.realizedPnlUsd == null ? null : `${dollars(position.realizedPnlUsd)} realized PnL`,
  ]
    .filter(Boolean)
    .join(' · ');
  return h(
    'li',
    {},
    h(
      'details',
      { class: 'argus-holder' },
      h(
        'summary',
        {},
        h('strong', { title: label }, label),
        h('span', {}, percent(position.sharePct)),
        h('span', {}, position.valueUsd == null ? '—' : dollars(position.valueUsd)),
      ),
      h(
        'div',
        { class: 'argus-holder-info' },
        external(`https://solscan.io/account/${position.wallet}`, {}, 'View wallet on Solscan'),
        position.labels.length ? h('p', {}, `Mobula labels · ${position.labels.join(', ')}`) : null,
        activity ? h('p', {}, activity) : null,
      ),
    ),
  );
}

function dataView(profile: HolderProfile) {
  const positions = profile.positions.filter(
    (position) =>
      typeof position?.wallet === 'string' && isSolanaAddressFormat(position.wallet) && Array.isArray(position.labels),
  );
  const date = profile.fetchedAt ? new Date(profile.fetchedAt) : null;
  return [
    h(
      'dl',
      { class: 'argus-holder-stats' },
      stat('Holders', profile.totalHolders == null ? '—' : holderCount(profile.totalHolders)),
      stat('Top 10 share', percent(profile.top10SharePct)),
      stat('Top 50 share', percent(profile.top50SharePct)),
    ),
    positions.length ? h('p', { class: 'argus-holders-note' }, 'Top reported positions · Share · Value') : null,
    positions.length ? h('ul', { class: 'argus-holder-list' }, ...positions.map(positionRow)) : null,
    h(
      'p',
      { class: 'argus-holders-note' },
      'Mobula',
      date && Number.isFinite(date.getTime()) ? ` · ${date.toLocaleTimeString()}` : null,
      profile.status === 'partial' ? ' · Some fields unavailable' : null,
    ),
  ];
}

export function holderView(mint: string, load: (mint: string) => Promise<HolderProfile | null>) {
  const body = h('div', { class: 'argus-holders-body' });
  const view = h('details', { class: 'argus-holders' }, h('summary', {}, 'Holder profile', icon('chevron')), body);
  let requested = false;

  async function fetchProfile() {
    requested = true;
    body.replaceChildren(h('p', { class: 'argus-holders-note', role: 'status' }, 'Loading holder data…'));
    let profile: HolderProfile | null;
    try {
      profile = await load(mint);
    } catch {
      profile = null;
    }
    if (!view.isConnected) return;
    if (
      profile?.mint === mint &&
      (profile.status === 'ready' || profile.status === 'partial') &&
      Array.isArray(profile.positions)
    ) {
      body.replaceChildren(...dataView(profile).filter((node) => node !== null));
      return;
    }
    const retry = h('button', { type: 'button', class: 'argus-holders-retry' }, 'Try again');
    retry.addEventListener('click', () => void fetchProfile(), { once: true });
    body.replaceChildren(h('p', { class: 'argus-holders-note', role: 'status' }, 'Holder data unavailable.'), retry);
  }

  view.addEventListener('toggle', () => {
    if (view.open && !requested) void fetchProfile();
  });
  // Both the panel and the isolated feed card can host the same disclosure.
  view.append(h('style', {}, STYLE));
  return view;
}
