import type { ExtractedPost, LookupResult, ProviderName } from '../../shared/types.ts';
import { statusIdFromUrl } from '../../shared/solana.ts';
import { brandMark } from './brand-marks.ts';
import { formatFindings } from './findings.ts';
import { action, disclosure, external, h, icon, safeHttps } from './hud-elements.ts';
import { addressLine, tokenName, tradeActions, type Copy } from './token-card.ts';

const sourceNames: Record<ProviderName, string> = {
  solana_rpc: 'Solana',
  dexscreener: 'Market data',
  post_images: 'X images',
  link_resolver: 'Post links',
  token_metadata: 'Token metadata',
  launch_watcher: 'Launch watcher',
  mobula_search: 'Token discovery',
  token_metrics: 'Token metrics',
  token_screening: 'Token checks',
  live_discovery: 'Live search',
};

function postSource(post: ExtractedPost, full: boolean) {
  const url = safeHttps(post.url);
  const link =
    url && statusIdFromUrl(url) === post.postId
      ? external(
          url,
          { class: 'icon-button', 'aria-label': 'Open source post on X', title: 'Open source post on X' },
          icon('trade'),
        )
      : null;
  return h(
    'section',
    { class: full ? 'post-source full' : 'post-source', 'aria-label': 'Source post' },
    h('span', { class: 'x-mark' }, brandMark('x')),
    h(
      'div',
      { class: 'post-content' },
      h('strong', {}, post.author ? `@${post.author}` : 'X post'),
      h('p', {}, post.text || (post.images.length ? 'Image post' : 'Post with links')),
      full && post.quoted
        ? h(
            'blockquote',
            {},
            h('strong', {}, post.quoted.author ? `Quoted · @${post.quoted.author}` : 'Quoted post'),
            h('p', {}, post.quoted.text || 'Image or link'),
          )
        : null,
    ),
    link,
  );
}

export function postPreview(post: ExtractedPost | undefined) {
  return post ? postSource(post, false) : null;
}

export function resultEvidence(result: LookupResult, post: ExtractedPost | undefined, copy: Copy) {
  const leads = [...result.candidates, ...result.weakLeads];
  const mints = new Set(leads.map((token) => token.mint));
  const status = result.providers.filter(({ state }) => state === 'unavailable' || state === 'degraded');
  const findings = formatFindings(result);
  const screening = result.screening;
  const filterNotes = screening
    ? (
        [
          ['origin', 'without confirmed pump.fun origin'],
          ['liquidity', `below the $${screening.minLiquidityUsd.toLocaleString('en-US')} liquidity minimum`],
          ['risk', 'flagged by risk checks'],
          ['unverified', 'with checks we could not verify'],
        ] as const
      ).flatMap(([reason, label]) => {
        const count = screening.excluded[reason];
        return count ? [h('li', {}, `${count} ${label}`)] : [];
      })
    : [];
  const copyFindings = action('Copy findings', 'copy', () => void copy(findings, 'Findings'));
  copyFindings.id = 'copy-findings';
  const addresses = result.addresses.length
    ? disclosure(
        'Addresses found',
        ...result.addresses.map((address) => {
          const mint = address.classification === 'mint' ? address.address : address.resolvedMint;
          const extraMint = !result.screening && mint && !mints.has(mint) ? mint : null;
          if (extraMint) mints.add(extraMint);
          return h(
            'div',
            { class: 'found-address' },
            h('p', {}, address.scope === 'quoted' ? 'Quoted · ' : null, address.message),
            addressLine(address.address, copy, address.classification === 'mint' ? 'Contract address' : 'Address'),
            extraMint && extraMint !== address.address ? addressLine(extraMint, copy) : null,
            extraMint ? tradeActions(extraMint) : null,
          );
        }),
      )
    : null;
  const images = result.images.length
    ? disclosure(
        'Images checked',
        h(
          'div',
          { class: 'image-list' },
          ...result.images.map((image) =>
            h(
              'figure',
              {},
              image.thumb?.startsWith('data:image/')
                ? h('img', { src: image.thumb, alt: 'Image checked', loading: 'lazy' })
                : h('span', { class: 'image-fallback' }, icon('warn')),
              h('figcaption', {}, image.scope === 'quoted' ? 'Quoted · ' : null, image.message),
            ),
          ),
        ),
      )
    : null;
  return [
    h(
      'div',
      { class: 'view-heading' },
      h('h1', { class: 'view-title' }, 'Evidence'),
      h('div', { class: 'toolbar' }, copyFindings),
    ),
    post ? postSource(post, true) : null,
    result.conflicts.length
      ? h('ul', { class: 'explanation' }, ...result.conflicts.map((text) => h('li', {}, text)))
      : null,
    ...leads.map((token) =>
      h(
        'section',
        { class: 'evidence-card', 'data-evidence-mint': token.mint, tabindex: '-1' },
        h('h2', {}, tokenName(token)),
        h(
          'ul',
          { class: 'evidence-list' },
          ...token.evidence.map((evidence) => {
            const url = safeHttps(evidence.url);
            return h(
              'li',
              {},
              h('span', { class: `evidence-dot ${evidence.tier}` }),
              h(
                'div',
                {},
                evidence.scope === 'quoted' ? h('span', { class: 'quote-label' }, 'Quoted post') : null,
                h('div', {}, evidence.label),
                evidence.detail ? h('small', {}, evidence.detail) : null,
              ),
              url
                ? external(
                    url,
                    { class: 'icon-button', 'aria-label': 'Open evidence link', title: 'Open evidence link' },
                    icon('external'),
                  )
                : null,
            );
          }),
        ),
      ),
    ),
    addresses,
    images,
    disclosure(
      'Copy preview',
      h('pre', { class: 'copy-preview' }, findings),
      findings.length > 280 ? h('p', { class: 'muted' }, `${findings.length} characters. An X reply fits 280.`) : null,
    ),
    disclosure(
      'Search details',
      h('p', {}, `${result.coverage.tokens.toLocaleString()} indexed tokens checked`),
      result.discovery?.ran ? h('p', {}, `${result.discovery.checked} live token profiles checked`) : null,
      filterNotes.length ? h('ul', {}, ...filterNotes) : null,
      ...status.map((item) =>
        h('p', { class: 'warn-text', title: item.message }, `${sourceNames[item.provider]} unavailable or incomplete`),
      ),
      ...result.notes.map((note) => h('p', { class: 'muted' }, note)),
    ),
  ];
}
