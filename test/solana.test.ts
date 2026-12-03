import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  base58Decode,
  claimedStatusId,
  findAddressesInText,
  findCashtags,
  isSolanaAddressFormat,
  parseTokenLink,
  statusIdFromUrl,
  cleanSymbol,
} from '../shared/solana.ts';

test('base58 decodes known addresses to 32 bytes', () => {
  assert.equal(base58Decode('11111111111111111111111111111111')!.length, 32);
  assert.ok(base58Decode('11111111111111111111111111111111')!.every((b) => b === 0));
  assert.equal(base58Decode('EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm')!.length, 32);
  assert.equal(base58Decode('0abc'), null);
});

test('invalid addresses are flagged with a reason', () => {
  const found = findAddressesInText(
    'real EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm typo EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcj0 ' +
      'short EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopz evm 0x6982508145454Ce325dDbE47a25d4ec3d2311933 long EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjmzz',
  );
  const by = Object.fromEntries(found.map((f) => [f.value, f]));
  assert.equal(by['EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm']!.valid, true);
  assert.equal(by['EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcj0']!.valid, false);
  assert.match(by['EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcj0']!.reason!, /never use/);
  assert.equal(by['0x6982508145454Ce325dDbE47a25d4ec3d2311933']!.kind, 'evm');
  assert.equal(by['EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjmzz']!.valid, false);
  assert.equal(found.filter((f) => f.valid).length, 1);
});

test('ordinary words, hashtags and URLs are not addresses', () => {
  assert.deepEqual(findAddressesInText('#supercalifragilisticexpialidociouswordsarelong and https://example.com/abc'), []);
  assert.equal(isSolanaAddressFormat('pump'), false);
});

test('supported token and pair links', () => {
  const mint = '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump';
  const pair = 'EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx';
  const cases: [string, string | null, string | null][] = [
    [`https://pump.fun/coin/${mint}`, mint, 'token'],
    [`pump.fun/${mint}`, mint, 'token'],
    [`https://birdeye.so/token/${mint}?chain=solana`, mint, 'token'],
    [`https://solscan.io/token/${mint}`, mint, 'token'],
    [`https://jup.ag/swap/SOL-${mint}`, mint, 'token'],
    [`https://jup.ag/tokens/${mint}`, mint, 'token'],
    [`https://gmgn.ai/sol/token/abc123_${mint}`, mint, 'token'],
    [`https://raydium.io/swap/?inputMint=sol&outputMint=${mint}`, mint, 'token'],
    [`https://www.geckoterminal.com/solana/pools/${pair}`, pair, 'pair'],
    [`https://www.dextools.io/app/en/solana/pair-explorer/${pair}`, pair, 'pair'],
    [`https://dexscreener.com/solana/${pair}`, pair, 'either'],
    ['https://dexscreener.com/ethereum/0xabc', null, null],
    ['https://example.com/token/x', null, null],
  ];
  for (const [url, addr, role] of cases) {
    const r = parseTokenLink(url);
    assert.equal(r?.address ?? null, addr, url);
    assert.equal(r?.role ?? null, role, url);
  }
  const lower = parseTokenLink('https://dexscreener.com/solana/ep2ib6dydeeqd8mfe2ezhcxx3kp3k2elkkirfpm5eymx');
  assert.equal(lower?.canonical, false, 'DEX Screener lowercases addresses; must be resolved');
});

test('status URLs', () => {
  assert.equal(statusIdFromUrl('https://x.com/alice/status/1860000000000000001'), '1860000000000000001');
  assert.equal(statusIdFromUrl('https://twitter.com/alice/status/123/photo/1'), '123');
  assert.equal(statusIdFromUrl('https://x.com/i/web/status/123'), '123');
  assert.equal(statusIdFromUrl('https://x.com/alice/status/123/analytics'), null);
  assert.equal(statusIdFromUrl('https://x.com/home'), null);
  assert.equal(statusIdFromUrl('https://evil.com/alice/status/123'), null);
});

test('metadata can cite the quotes view of an exact post', () => {
  const quotes = 'https://www.x.com/alice/status/123/quotes?s=10';
  assert.equal(claimedStatusId(quotes), '123');
  assert.equal(statusIdFromUrl(quotes), null);
  assert.equal(claimedStatusId('https://x.com/alice/status/123xyz/quotes'), null);
});

test('cashtags ignore dollar amounts', () => {
  assert.deepEqual(findCashtags('$WIF to $10 then $bonk, not a$b'), ['WIF', 'BONK']);
  assert.equal(cleanSymbol('$WIF'), 'WIF');
  assert.equal(cleanSymbol('  '), null);
});
