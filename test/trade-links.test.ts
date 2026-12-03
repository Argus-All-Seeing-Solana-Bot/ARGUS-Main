import assert from 'node:assert/strict';
import test from 'node:test';
import { tradeLinks } from '../extension/src/trade-links.ts';

const mint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const pair = 'EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx';
const other = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

test('trade links use the match mint and only route Axiom through a base-side market', () => {
  const links = tradeLinks(mint, { pairAddress: pair, baseMint: mint });
  assert.deepEqual(
    links.map(({ href }) => href),
    [
      `https://axiom.trade/meme/${pair}?chain=sol`,
      `https://gmgn.ai/sol/token/${mint}`,
      `https://pump.fun/coin/${mint}`,
      `https://jup.ag/swap/SOL-${mint}`,
    ],
  );
  for (const market of [undefined, { pairAddress: pair }, { pairAddress: pair, baseMint: other }])
    assert.equal(tradeLinks(mint, market)[0]?.href, `https://axiom.trade/meme/${mint}?chain=sol`);
});

test('trade destinations reject malformed addresses', () => {
  assert.deepEqual(tradeLinks(`${mint}/explore`), []);
  assert.equal(
    tradeLinks(mint, { pairAddress: 'https://example.com/', baseMint: mint })[0]?.href,
    `https://axiom.trade/meme/${mint}?chain=sol`,
  );
});
