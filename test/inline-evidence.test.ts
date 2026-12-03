import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { inlinePostUrl, inspectInlinePost } from '../extension/src/inline-evidence.ts';

const mint = 'Cm6fNnMk7NfzStP9CZpsQA2v3jjzbcYGAxdJySmHpump';
const pairLowercase = 'ffcygssgwhfora9rxxka48p8yfoz8tsw85jpo3cqhdys';

function inspect(text: string, quote = '', href = '/ButtCoin/status/42') {
  const dom = new JSDOM(
    `<article><div data-testid="tweetText">${text}</div><div class="quoted"><div data-testid="tweetText">${quote}</div></div></article>`,
    { url: 'https://x.com/home' },
  );
  const article = dom.window.document.querySelector('article')!;
  try {
    return inspectInlinePost(article, { id: '42', href, quotes: [article.querySelector('.quoted')!] });
  } finally {
    dom.window.close();
  }
}

test('inline lookup requests explicit CA and omits unrelated cashtag, quoted CA and author data', () => {
  assert.deepEqual(inspect(`CA<br>${mint}<br>from the launch $ALIAS`, 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm'), {
    references: [{ address: mint, role: 'either', canonical: true }],
    cashtags: [],
    post: null,
  });
});

test('inline cashtags include X search links without a displayed dollar sign', () => {
  assert.deepEqual(inspect(`Read <a href="/search?q=%24BUTTCOIN&amp;src=ctag">Buttcoin</a> and $NEXT`, '$QUOTE'), {
    references: [],
    cashtags: ['NEXT', 'BUTTCOIN'],
    post: { postId: '42', author: 'ButtCoin', url: 'https://x.com/ButtCoin/status/42' },
  });
  assert.deepEqual(inspect(`Read <a href="https://example.com/search?q=%24SPOOF">spoof</a>`), {
    references: [],
    cashtags: [],
    post: null,
  });
  assert.equal(inspect('$TICKER', '', 'https://example.com/ButtCoin/status/42').post, null);
});

test('inline previews recognize a shortened trading link with a published destination', () => {
  const result = inspect(
    `<a href="https://t.co/AbCdE" title="https://dexscreener.com/solana/${pairLowercase}">Chart</a>`,
  );
  assert.deepEqual(result.references, [{ address: pairLowercase, role: 'either', canonical: false }]);
  assert.deepEqual(inspect('Visual story <img src="illustration.png">'), { references: [], cashtags: [], post: null });
});

test('a Call Receipt permalink must point to the source X post', () => {
  const base = 'https://x.com/home';
  assert.equal(inlinePostUrl('/caller/status/42/photo/1?ref=timeline', base, '42'), 'https://x.com/caller/status/42');
  assert.equal(
    inlinePostUrl('https://twitter.com/i/web/status/42?ref=timeline', base, '42'),
    'https://x.com/i/web/status/42',
  );
  assert.equal(inlinePostUrl('https://example.com/caller/status/42', base, '42'), null);
  assert.equal(inlinePostUrl('/caller/status/43', base, '42'), null);
});

test('inline references retain text addresses and prefer the actual trade link destination', () => {
  const otherMint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
  const result = inspect(
    `CA ${mint} <a href="https://www.geckoterminal.com/solana/pools/${mint}">Pool</a>` +
      ` <a href="https://pump.fun/coin/${otherMint}" title="https://pump.fun/coin/${mint}">Token</a>`,
  );
  assert.deepEqual(result.references, [
    { address: mint, role: 'either', canonical: true },
    { address: otherMint, role: 'token', canonical: true },
  ]);
});
