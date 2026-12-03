import type { Candidate, MarketContext } from '../../shared/types.ts';
import { cleanSymbol } from '../../shared/solana.ts';
import { tokenSocialLinks, type StoreBackend, type TokenRow } from './store-types.ts';
import { categorizeLinks, type Profile } from './enrich.ts';
import { compareEvidence, type PendingEvidence } from './evidence.ts';
import { fallbackMetrics, nonnegativeNumber } from './metrics.ts';
import { pairCreatedAt, pairInfoLinks, pairPriceUsd, pairToken, preferredPair } from './pairs.ts';
import type { Classified, DsPair } from './providers.ts';

export function candidateLinks(mint: string, pairs: DsPair[], profile?: Profile, token?: TokenRow): string[] {
  const known = profile?.links ?? tokenSocialLinks(token);
  const externalUrl = profile?.das?.externalUrl;
  return [
    ...new Set([
      ...known,
      ...pairs.flatMap((pair) => pairInfoLinks(pair, mint)),
      ...(externalUrl ? [externalUrl] : []),
    ]),
  ];
}

export async function buildCandidate(
  p: PendingEvidence,
  store: StoreBackend,
  tok: TokenRow | undefined,
  classified: Classified | undefined,
  pairs: DsPair[],
  prof?: Profile,
  allowStoredMarket = true,
): Promise<Candidate> {
  const c = classified ?? prof?.cls;
  const das = prof?.das ?? null;
  const best = preferredPair(pairs, p.mint);
  const [stored, thumb] = await Promise.all([
    !allowStoredMarket || best ? undefined : store.bestPair(p.mint),
    store.artworkThumb(p.mint),
  ]);
  const market: MarketContext | null = best
    ? {
        pairAddress: best.pairAddress,
        baseMint: best.baseToken.address,
        pairUrl: best.url,
        dexId: best.dexId,
        quoteSymbol: (best.baseToken.address === p.mint ? best.quoteToken : best.baseToken).symbol ?? null,
        priceUsd: pairPriceUsd(best, p.mint),
        liquidityUsd: nonnegativeNumber(best.liquidity?.usd),
        fdv: best.baseToken.address === p.mint ? nonnegativeNumber(best.fdv) : null,
        pairCreatedAt: pairCreatedAt(best),
        fetchedAt: new Date().toISOString(),
      }
    : stored
      ? {
          pairAddress: stored.pair_address,
          pairUrl: stored.url ?? `https://dexscreener.com/solana/${stored.pair_address}`,
          dexId: stored.dex_id ?? '',
          quoteSymbol: stored.quote_symbol,
          priceUsd: stored.price_usd,
          liquidityUsd: stored.liquidity_usd,
          fdv: stored.fdv,
          pairCreatedAt: stored.pair_created_at,
          fetchedAt: stored.refreshed_at,
        }
      : null;
  const dsTok = best ? pairToken(best, p.mint) : undefined;
  const evidence = [...p.evidence].sort(compareEvidence);
  const verified = c
    ? c.classification === 'mint'
    : tok?.index_status === 'ok' && (tok.program === 'spl-token' || tok.program === 'token-2022');
  return {
    mint: p.mint,
    program: (c?.program ?? (tok?.program as Candidate['program']) ?? null) || null,
    name: tok?.name ?? das?.name ?? dsTok?.name ?? c?.token2022Metadata?.name ?? null,
    symbol: cleanSymbol(tok?.symbol ?? das?.symbol ?? dsTok?.symbol ?? c?.token2022Metadata?.symbol),
    verifiedMint: verified,
    tier: evidence[0]?.tier ?? 'weak',
    evidence,
    sourceUrl: market?.pairUrl ?? `https://solscan.io/token/${p.mint}`,
    sourceLabel: market ? 'DEX Screener' : 'Solscan',
    market,
    metrics: fallbackMetrics(p.mint, best, tok?.launch_created_at),
    artworkThumb: thumb ?? prof?.thumb ?? null,
    indexed: !!tok && tok.index_status === 'ok',
    description: das?.description ?? tok?.description ?? null,
    links: categorizeLinks(candidateLinks(p.mint, pairs, prof, tok)),
    mintAuthority:
      c?.classification === 'mint' && c.mintAuthority !== undefined ? (c.mintAuthority ? 'active' : 'renounced') : null,
    freezeAuthority:
      c?.classification === 'mint' && c.freezeAuthority !== undefined
        ? c.freezeAuthority
          ? 'active'
          : 'renounced'
        : null,
    supply: c?.supply ?? das?.supply ?? null,
    priceUsd: market?.priceUsd ?? das?.priceUsd ?? null,
  };
}
