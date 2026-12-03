import assert from 'node:assert/strict';
import test from 'node:test';
import { lookup } from '../server/src/lookup.ts';
import { A, FakeHttp, post, testDeps } from './helpers.ts';

const options = { liveDiscovery: false };

function addToken(http: FakeHttp, mint: string, pair: string, link: string, ticker = 'TICK') {
  http.mint(mint);
  http.pair(pair, mint, ticker);
  http.pairs.at(-1)!.info = { socials: [{ type: 'twitter', url: link }] };
}

function source(fields: Parameters<typeof post>[0] = {}) {
  return post({ author: 'ProjectX', url: 'https://x.com/ProjectX/status/1', text: 'Our $Tick', ...fields });
}

test('a project account and exact cashtag identify a related token among duplicate tickers', async (t) => {
  const http = new FakeHttp();
  addToken(http, A.mint1, A.pool, 'https://twitter.com/projectx/?ref=share');
  addToken(http, A.mint2, A.pair2, 'https://x.com/OtherProject');
  const deps = testDeps(http);
  t.after(() => deps.store.close());

  const result = await lookup({ post: source() }, deps, undefined, options);
  assert.equal(result.verdict, 'match');
  assert.deepEqual(
    result.candidates.map(({ mint }) => mint),
    [A.mint1],
  );
  assert.deepEqual(result.candidates[0]?.evidence[0], {
    kind: 'account_ticker',
    scope: 'post',
    tier: 'moderate',
    url: 'https://x.com/ProjectX',
    label: '@ProjectX posted $TICK, and this token lists that account.',
    detail: 'The account link comes from the token’s metadata or market listing.',
  });
  assert.deepEqual(
    result.weakLeads.map(({ mint }) => mint),
    [A.mint2],
  );
});

test('an unrelated status author, quoted ticker or misleading social URL does not upgrade a ticker lead', async (t) => {
  const http = new FakeHttp();
  addToken(http, A.mint1, A.pool, 'https://x.com/ProjectX');
  addToken(http, A.mint2, A.pair2, 'https://x.com.evil.example/ProjectX');
  http.mint(A.mint3);
  const deps = testDeps(http);
  t.after(() => deps.store.close());

  const tests = [
    source({ author: 'Another', url: 'https://x.com/Another/status/1' }),
    source({ url: 'https://x.com/Another/status/1' }),
    source({ url: 'https://x.com/ProjectX/status/2' }),
    source({ url: 'https://x.com/i/web/status/1' }),
    source({
      text: 'Read this',
      quoted: { postId: '4', author: 'ProjectX', text: '$TICK', images: [], links: [], cashtags: [] },
    }),
  ];
  for (const post of tests) {
    const result = await lookup({ post }, deps, undefined, options);
    assert.equal(result.verdict, 'no_reliable_match');
    assert.equal(result.candidates.length, 0);
    assert.ok(result.weakLeads.length > 0);
  }
  const actualAuthor = await lookup({ post: source() }, deps, undefined, options);
  assert.deepEqual(
    actualAuthor.candidates.map(({ mint }) => mint),
    [A.mint1],
  );
  assert.ok(actualAuthor.weakLeads.some(({ mint }) => mint === A.mint2));
});

test('multiple same-ticker tokens listing the account are ambiguous, and direct contract evidence keeps precedence', async (t) => {
  const http = new FakeHttp();
  addToken(http, A.mint1, A.pool, 'https://x.com/ProjectX');
  addToken(http, A.mint2, A.pair2, 'https://x.com/ProjectX');
  const deps = testDeps(http);
  t.after(() => deps.store.close());

  const ambiguous = await lookup({ post: source() }, deps, undefined, options);
  assert.equal(ambiguous.verdict, 'ambiguous');
  assert.equal(ambiguous.candidates.length, 2);

  const named = await lookup({ post: source({ text: `$TICK. Official CA ${A.mint2}` }) }, deps, undefined, options);
  assert.equal(named.verdict, 'match');
  assert.equal(named.candidates[0]?.mint, A.mint2);
  assert.equal(named.candidates[0]?.evidence[0]?.kind, 'explicit_address');
  assert.equal(named.candidates.length, 1);
});
