import { QUOTE_MINTS, type TokenLink } from '../../shared/solana.ts';
import type { Deps } from './lookup.ts';
import { memeSide } from './pairs.ts';
import type { Classified, DsPair } from './providers.ts';

type Reference = Pick<TokenLink, 'address' | 'role' | 'canonical'>;

function matchesAddress(input: Reference, actual: string) {
  return input.canonical ? input.address === actual : input.address === actual.toLowerCase();
}

export async function canonicalReference(
  input: Reference,
  deps: Deps,
  signal?: AbortSignal,
): Promise<{ reference: Reference; pair?: DsPair } | null> {
  if (input.canonical) return { reference: input };
  if (input.role !== 'token') {
    const pair = await deps.ds.pair(input.address, signal);
    if (pair && matchesAddress(input, pair.pairAddress)) {
      return { reference: { address: pair.pairAddress, role: 'pair', canonical: true }, pair };
    }
  }
  if (input.role !== 'pair') {
    const pairs = await deps.ds.tokenPairs([input.address], signal);
    const mints = new Set(
      pairs
        .flatMap(({ baseToken, quoteToken }) => [baseToken.address, quoteToken.address])
        .filter((mint) => matchesAddress(input, mint)),
    );
    if (mints.size === 1) {
      return { reference: { address: [...mints][0]!, role: 'token', canonical: true } };
    }
  }
  return null;
}

export function isPoolAccount(info: Classified | undefined) {
  return info?.classification === 'pool' || info?.classification === 'other_account';
}

export async function resolvePairMint(
  address: string,
  deps: Deps,
  signal?: AbortSignal,
  resolvedPair?: DsPair,
): Promise<{ mint: string; dexId: string } | null> {
  if (!resolvedPair) {
    const known = await deps.store.getPair(address);
    if (known?.quote_mint && QUOTE_MINTS.has(known.quote_mint) && !QUOTE_MINTS.has(known.mint)) {
      return { mint: known.mint, dexId: known.dex_id ?? 'DEX Screener' };
    }
  }
  const pair = resolvedPair ?? (await deps.ds.pair(address, signal));
  if (
    !pair ||
    pair.pairAddress !== address ||
    QUOTE_MINTS.has(pair.baseToken.address) === QUOTE_MINTS.has(pair.quoteToken.address)
  ) {
    return null;
  }
  const mint = memeSide(pair);
  return mint ? { mint, dexId: pair.dexId } : null;
}
