import type { AddressFinding, Evidence, EvidenceScope, Tier } from '../../shared/types.ts';
import { ADDRESS_IN_POST, ADDRESS_IN_QUOTE } from '../../shared/types.ts';
import { pool } from '../../shared/pool.ts';
import { findAddressesInText, shortMint } from '../../shared/solana.ts';
import type { Classified, DsPair } from './providers.ts';
import type { Deps } from './lookup.ts';
import type { ProviderHealth } from './provider-status.ts';
import { postTokenLinks, type LinkHit, type Section } from './post-links.ts';
import { canonicalReference, isPoolAccount, resolvePairMint } from './token-reference.ts';

async function canonicalLinks(
  hits: LinkHit[],
  addresses: AddressFinding[],
  deps: Deps,
  providers: ProviderHealth,
  signal?: AbortSignal,
) {
  const resolved: (LinkHit & { pair?: DsPair })[] = [];
  const pending = new Map<string, ReturnType<typeof canonicalReference>>();
  await pool([...hits.entries()], 4, async ([index, hit]) => {
    const { link, scope } = hit;
    if (link.canonical) {
      resolved[index] = hit;
      return;
    }
    const key = `${link.role}:${link.address}`;
    const request = pending.get(key) ?? canonicalReference(link, deps, signal);
    pending.set(key, request);
    try {
      const found = await request;
      providers.ok('dexscreener');
      if (found) {
        resolved[index] = { scope, link: { ...link, ...found.reference }, pair: found.pair };
        return;
      }
    } catch (error) {
      signal?.throwIfAborted();
      providers.fail('dexscreener', error, true);
    }
    addresses.push({
      address: link.address,
      scope,
      origin: 'link',
      linkUrl: link.url,
      classification: 'unverified',
      message: 'DEX Screener link could not be resolved to a pair or token.',
    });
  });
  const seen = new Set<string>();
  return resolved.filter(({ scope, link }) => {
    const key = `${scope}:${link.address}:${link.role}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function collectAddressEvidence(
  sections: Section[],
  deps: Deps,
  providers: ProviderHealth,
  add: (mint: string, evidence: Evidence) => void,
  signal?: AbortSignal,
) {
  const { rpc, store } = deps;
  const addresses: AddressFinding[] = [];
  const notes: string[] = [];
  const { hits, attempted: shortLinks, failed: linkFailures } = await postTokenLinks(sections, deps, signal);
  if (linkFailures)
    providers.fail('link_resolver', new Error(`${linkFailures} shortened X link(s) could not be checked.`), true);
  else if (shortLinks) providers.ok('link_resolver');

  const linkHits = await canonicalLinks(hits, addresses, deps, providers, signal);

  // ---- 2. Addresses written in the text ----
  type TextHit = { scope: EvidenceScope; address: string };
  const textHits: TextHit[] = [];
  for (const { scope, s } of sections) {
    for (const a of findAddressesInText(s.text)) {
      if (!a.valid) {
        addresses.push({
          address: a.value,
          scope,
          origin: 'text',
          classification: a.kind === 'evm' ? 'not_solana' : 'invalid',
          message: a.reason ?? 'Not a valid Solana address.',
        });
        continue;
      }
      if (!textHits.some((h) => h.scope === scope && h.address === a.value)) textHits.push({ scope, address: a.value });
    }
  }

  // ---- 3. Classify every address on chain ----
  const toClassify = [...new Set([...textHits.map((h) => h.address), ...linkHits.map((h) => h.link.address)])];
  let classes = new Map<string, Classified>();
  if (toClassify.length) {
    try {
      classes = await rpc.classify(toClassify, signal);
      providers.ok('solana_rpc');
    } catch (e) {
      if (signal?.aborted) throw e;
      providers.fail('solana_rpc', e);
      // Fall back to what the index verified earlier.
      for (const a of toClassify) {
        const t = await store.getToken(a);
        if (t?.index_status === 'ok' && (t.program === 'spl-token' || t.program === 'token-2022'))
          classes.set(a, { classification: 'mint', program: t.program });
      }
      notes.push(
        'Solana RPC was unavailable; addresses already in the index were treated as mints verified at index time.',
      );
    }
  }

  const pairToMint = async (address: string, pair?: DsPair) => {
    try {
      const market = await resolvePairMint(address, deps, signal, pair);
      providers.ok('dexscreener');
      return market;
    } catch (e) {
      if (signal?.aborted) throw e;
      providers.fail('dexscreener', e, true);
      return null;
    }
  };

  for (const h of textHits) {
    const c = classes.get(h.address);
    if (
      linkHits.some(
        ({ scope, link }) =>
          scope === h.scope &&
          link.address === h.address &&
          (link.role === 'either' ||
            (link.role === 'token' && !isPoolAccount(c)) ||
            (link.role === 'pair' && c?.classification !== 'mint')),
      )
    ) {
      continue;
    }
    const base = { address: h.address, scope: h.scope, origin: 'text' as const };
    if (!c) {
      addresses.push({ ...base, classification: 'unverified', message: 'Could not verify: Solana RPC unavailable.' });
      continue;
    }
    switch (c.classification) {
      case 'mint':
        addresses.push({
          ...base,
          classification: 'mint',
          program: c.program,
          message: `Token mint (${c.program === 'token-2022' ? 'Token-2022' : 'SPL Token'}).`,
        });
        add(h.address, {
          kind: 'explicit_address',
          scope: h.scope,
          tier: h.scope === 'post' ? 'strong' : 'moderate',
          label: h.scope === 'post' ? ADDRESS_IN_POST : ADDRESS_IN_QUOTE,
        });
        break;
      case 'pool': {
        const r = await pairToMint(h.address);
        addresses.push({
          ...base,
          classification: 'pool',
          resolvedMint: r?.mint,
          message: r
            ? `Pool account (${c.ownerLabel}) trading ${shortMint(r.mint)}; not a mint.`
            : `Pool account (${c.ownerLabel}); not a mint.`,
        });
        if (r)
          add(r.mint, {
            kind: 'explicit_address',
            scope: h.scope,
            tier: h.scope === 'post' ? 'strong' : 'moderate',
            label: `A pool address for this token appears in the ${h.scope === 'post' ? 'post' : 'quoted post'}.`,
            detail: `Pool ${shortMint(h.address)} (${c.ownerLabel}) resolved via DEX Screener.`,
          });
        break;
      }
      case 'wallet':
        addresses.push({ ...base, classification: 'wallet', message: 'Wallet (system account), not a token.' });
        break;
      case 'token_account':
        addresses.push({
          ...base,
          classification: 'token_account',
          resolvedMint: c.mint,
          message: `Token account holding ${c.mint ? shortMint(c.mint) : 'a token'}; not a mint.`,
        });
        break;
      case 'program':
        addresses.push({ ...base, classification: 'program', message: 'Executable program, not a token.' });
        break;
      case 'not_found':
        addresses.push({
          ...base,
          classification: 'not_found',
          message: 'No account exists at this address (typo, or an unused address).',
        });
        break;
      default: {
        const r = await pairToMint(h.address);
        addresses.push({
          ...base,
          classification: r ? 'pool' : 'other_account',
          resolvedMint: r?.mint,
          message: r
            ? `DEX Screener lists this as a pair for ${shortMint(r.mint)}.`
            : `Account owned by ${c.ownerLabel ?? 'another program'}; not a mint.`,
        });
        if (r)
          add(r.mint, {
            kind: 'explicit_address',
            scope: h.scope,
            tier: h.scope === 'post' ? 'strong' : 'moderate',
            label: `A pair address for this token appears in the ${h.scope === 'post' ? 'post' : 'quoted post'}.`,
          });
      }
    }
  }

  for (const { scope, link, pair } of linkHits) {
    const c = classes.get(link.address);
    const base = { address: link.address, scope, origin: 'link' as const, linkUrl: link.url };
    const tier: Tier = scope === 'post' ? 'strong' : 'moderate';
    const where = scope === 'post' ? 'this post' : 'the quoted post';
    if (c?.classification === 'mint' && link.role !== 'pair') {
      addresses.push({
        ...base,
        classification: 'mint',
        program: c.program,
        message: `${link.site} link to a token mint.`,
      });
      add(link.address, {
        kind: 'token_link',
        scope,
        tier,
        label: `${link.site} token link in ${where}.`,
        url: link.url,
      });
      continue;
    }
    if (c && link.role === 'token') {
      addresses.push({
        ...base,
        classification: c.classification,
        message: `${link.site} link, but the address is not a mint (${c.classification.replace('_', ' ')}).`,
      });
      continue;
    }
    const r = isPoolAccount(c) ? await pairToMint(link.address, pair) : null;
    if (r) {
      addresses.push({
        ...base,
        classification: 'pool',
        resolvedMint: r.mint,
        message: `${link.site} pair link; the pair trades ${shortMint(r.mint)}.`,
      });
      add(r.mint, {
        kind: 'token_link',
        scope,
        tier,
        label: `${link.site} pair link in ${where}; the pair trades this token.`,
        url: link.url,
        detail: `Pair ${shortMint(link.address)} on ${r.dexId}.`,
      });
    } else if (!c) {
      addresses.push({
        ...base,
        classification: 'unverified',
        message: `${link.site} link could not be resolved (providers unavailable).`,
      });
    } else {
      addresses.push({
        ...base,
        classification: c.classification,
        message: `${link.site} link; address is not a known mint or pair.`,
      });
    }
  }
  return { addresses, classes, notes };
}
