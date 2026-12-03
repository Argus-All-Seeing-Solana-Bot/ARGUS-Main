import {
  ADDRESS_IN_POST,
  type Candidate,
  type HolderProfile,
  type KolTokenActivity,
  type MetricSource,
  type TokenMetric,
} from '../../shared/types.ts';
import { isSolanaAddressFormat } from '../../shared/solana.ts';
import { brandMark } from './brand-marks.ts';
import { action, disclosure, external, h, icon, safeHttps } from './hud-elements.ts';
import { holderView } from './holder-view.ts';
import { kolView } from './kol-view.ts';
import { saveCallButton } from './saved-call-button.ts';
import { addressLine, age, dollars, fullCurrency, holderCount, holders, type Copy } from './token-display.ts';
import { tradeLinks, type TradeMarket } from './trade-links.ts';

export { addressLine, type Copy } from './token-display.ts';

const sources: Record<MetricSource, string> = {
  mobula: 'Mobula',
  dexscreener: 'DEX Screener',
  launch_watcher: 'Launch watcher',
};

function stat<T>(
  label: string,
  metric: TokenMetric<T> | null | undefined,
  format: (value: T) => string,
  fullValue?: (value: T) => string,
) {
  const title = metric
    ? [
        fullValue?.(metric.value),
        sources[metric.source],
        metric.fetchedAt && `Checked ${new Date(metric.fetchedAt).toLocaleString()}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : 'Data unavailable';
  return h(
    'div',
    { class: 'stat', title },
    h('dt', { class: 'k' }, label),
    h('dd', { class: 'v' }, metric ? format(metric.value) : '—'),
  );
}

function tokenStats(token: Candidate) {
  const metrics = token.metrics;
  return h(
    'dl',
    { class: 'stats' },
    stat('Market cap', metrics?.marketCapUsd, dollars, fullCurrency.format),
    stat(
      metrics?.volume24hUsd?.source === 'dexscreener' ? '24h pair vol.' : '24h volume',
      metrics?.volume24hUsd,
      dollars,
      fullCurrency.format,
    ),
    stat('Holders', metrics?.holders, holderCount, holders.format),
    stat(
      metrics?.createdAt?.source === 'launch_watcher' ? 'Launch age' : 'Token age',
      metrics?.createdAt,
      age,
      (value) => new Date(value).toLocaleString(),
    ),
  );
}

let nextTradeGroup = 0;

export function tradeActions(mint: string, market?: TradeMarket | null) {
  const [primary, ...other] = tradeLinks(mint, market);
  if (!primary) return null;

  const link = ({ id, name, href }: ReturnType<typeof tradeLinks>[number], first = false) =>
    external(
      href,
      {
        class: `trade-link ${id}${first ? ' trade-primary' : ''}`,
        'aria-label': `Open on ${name}`,
        title: `Open on ${name}`,
      },
      brandMark(id),
      h('span', {}, first ? `Open in ${name}` : name),
      first ? null : icon('trade'),
    );
  const options = h(
    'div',
    { class: 'trade-options', id: `trade-options-${++nextTradeGroup}`, hidden: '' },
    ...other.map((destination) => link(destination)),
  );
  const trigger = action('More trade destinations', 'chevron', () => setExpanded(options.hidden), 'trade-more');
  trigger.setAttribute('aria-controls', options.id);
  trigger.setAttribute('aria-expanded', 'false');
  const group = h(
    'div',
    { class: 'trade-actions', role: 'group', 'aria-label': 'Trade links' },
    link(primary, true),
    trigger,
    options,
  );

  function setExpanded(expanded: boolean) {
    options.hidden = !expanded;
    trigger.setAttribute('aria-expanded', String(expanded));
  }

  group.addEventListener('focusout', (event) => {
    if (!(event.relatedTarget instanceof Node) || !group.contains(event.relatedTarget)) setExpanded(false);
  });
  group.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || options.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    trigger.focus();
    setExpanded(false);
  });
  options.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('a')) return;
    trigger.focus();
    setExpanded(false);
  });
  return group;
}

export function tokenName(token: Candidate) {
  return token.name ?? (token.symbol ? `$${token.symbol}` : 'Unnamed token');
}

function tokenDetails(token: Candidate) {
  const links = token.links.flatMap((link) => {
    const url = safeHttps(link.url);
    if (!url) return [];
    const brand = link.kind === 'x' || link.kind === 'telegram' ? brandMark(link.kind) : null;
    return [external(url, { class: 'text-link' }, brand, link.label, icon('trade'))];
  });
  if (token.verifiedMint && isSolanaAddressFormat(token.mint))
    links.push(
      external(
        `https://solscan.io/token/${token.mint}`,
        { class: 'text-link' },
        brandMark('solscan'),
        'Solscan',
        icon('trade'),
      ),
    );
  const facts = [
    token.screenedLiquidityUsd === undefined ? '' : `Liquidity ${fullCurrency.format(token.screenedLiquidityUsd)}`,
    token.program === 'token-2022' ? 'Token-2022' : token.program ? 'SPL token' : '',
    token.mintAuthority ? `Mint authority ${token.mintAuthority}` : '',
    token.freezeAuthority === 'renounced'
      ? 'Freeze authority renounced'
      : token.freezeAuthority
        ? 'Freeze authority active'
        : '',
  ].filter(Boolean);
  if (!facts.length && !links.length && !token.description) return null;
  return disclosure(
    'Token details',
    facts.length ? h('p', { class: 'muted' }, facts.join(' · ')) : null,
    token.description ? h('p', {}, token.description) : null,
    links.length ? h('div', { class: 'text-links' }, ...links) : null,
  );
}

export function tokenCard(
  token: Candidate,
  featured: boolean,
  copy: Copy,
  showEvidence: (mint: string) => void,
  loaders: {
    holders: (mint: string) => Promise<HolderProfile | null>;
    kols: (mint: string) => Promise<KolTokenActivity | null>;
  },
  directCall?: { postedAt: number; postUrl: string; signal: AbortSignal; save: () => Promise<boolean> },
) {
  const name = tokenName(token);
  const verifiedMint = token.verifiedMint && isSolanaAddressFormat(token.mint);
  const save =
    verifiedMint && directCall
      ? saveCallButton(directCall.save, { mint: token.mint, postUrl: directCall.postUrl, signal: directCall.signal })
      : null;
  const ticker = token.symbol ? `$${token.symbol}` : '';
  const art = token.artworkThumb?.startsWith('data:image/')
    ? h('img', { class: 'token-art', src: token.artworkThumb, alt: '', loading: featured ? 'eager' : 'lazy' })
    : h(
        'div',
        { class: 'token-art placeholder', 'aria-hidden': 'true' },
        (token.symbol ?? name).slice(0, 2).toUpperCase(),
      );
  const evidence = token.evidence[0];
  const exact =
    token.verifiedMint &&
    evidence?.kind === 'explicit_address' &&
    evidence.scope === 'post' &&
    evidence.label === ADDRESS_IN_POST;
  const indirect = token.tier === 'weak' || evidence?.scope === 'quoted';
  const why = evidence
    ? h(
        'button',
        {
          type: 'button',
          class: `evidence-link${exact ? ' is-exact' : indirect ? ' is-indirect' : ''}`,
          title: evidence.label,
        },
        h('span', { class: 'evidence-signal', 'aria-hidden': 'true' }, exact ? icon('check') : null),
        h(
          'span',
          { class: 'evidence-link-text' },
          exact
            ? 'Exact address match'
            : evidence.scope === 'quoted'
              ? 'Quoted post'
              : evidence.kind === 'account_ticker'
                ? 'Account + ticker match'
                : evidence.label,
        ),
        exact ? null : icon('chevron'),
      )
    : null;
  why?.addEventListener('click', () => showEvidence(token.mint));
  const active = [
    token.mintAuthority === 'active' ? 'Mint authority active' : '',
    token.freezeAuthority === 'active' ? 'Freeze authority active' : '',
  ].filter(Boolean);
  return h(
    'article',
    { class: `token-card${featured ? ' featured' : ''}`, 'data-mint': token.mint },
    h(
      'div',
      { class: 'token-head' },
      art,
      h(
        'div',
        { class: 'token-id' },
        h('h2', { title: name }, name),
        h('span', { class: 'ticker' }, ticker && ticker !== name ? `${ticker} · Solana` : 'Solana'),
      ),
      exact
        ? null
        : token.verifiedMint
          ? h(
              'span',
              {
                class: 'verified',
                title: 'Mint verified on Solana',
                'aria-label': 'Mint verified on Solana',
              },
              icon('shield'),
              'Verified',
            )
          : h(
              'span',
              { class: 'unverified', title: 'Mint not verified', 'aria-label': 'Mint not verified' },
              icon('warn'),
            ),
    ),
    h('div', { class: 'token-body' }, why, tokenStats(token)),
    h(
      'div',
      { class: 'token-controls' },
      addressLine(token.mint, copy),
      active.length ? h('p', { class: 'authority' }, icon('warn'), active.join(' · ')) : null,
      save,
      token.verifiedMint ? tradeActions(token.mint, token.market) : null,
      verifiedMint ? kolView(token.mint, loaders.kols, directCall?.postedAt) : null,
      verifiedMint ? holderView(token.mint, loaders.holders) : null,
      tokenDetails(token),
    ),
  );
}
