import { isSolanaAddressFormat } from '../../shared/solana.ts';
import type { MarketContext } from '../../shared/types.ts';

export type TradeMarket = Pick<MarketContext, 'pairAddress' | 'baseMint'>;

export function tradeLinks(mint: string, market?: TradeMarket | null) {
  if (!isSolanaAddressFormat(mint)) return [];
  const pair = market?.baseMint === mint && isSolanaAddressFormat(market.pairAddress) ? market.pairAddress : mint;
  return [
    { id: 'axiom', name: 'Axiom', href: `https://axiom.trade/meme/${pair}?chain=sol` },
    { id: 'gmgn', name: 'GMGN', href: `https://gmgn.ai/sol/token/${mint}` },
    { id: 'pumpfun', name: 'pump.fun', href: `https://pump.fun/coin/${mint}` },
    { id: 'jupiter', name: 'Jupiter', href: `https://jup.ag/swap/SOL-${mint}` },
  ] as const;
}
