// Held-out evaluation of image matching on real public X posts.
//   node eval/run.ts               image matching against the frozen index -> eval/results.json, eval/REPORT.md
//   node eval/run.ts --discovery   the same, plus live search beyond the index (image evidence only)
//                                  -> eval/results-discovery.json, eval/REPORT-discovery.md
//
// Linked-post evidence (a token's metadata linking the post) is always OFF here:
// the ground truth is exactly that link, so using it would grade Argus against its own answer key.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evalDeps, loadPosts, toExtracted, ROOT, HELD_OUT, TEST_SIZE } from './common.ts';
import { lookup } from '../server/src/lookup.ts';
import { THRESHOLDS } from '../server/src/matcher.ts';
import { CachingHttp } from '../server/src/http.ts';
import type { LookupResult } from '../shared/types.ts';

const DISCOVERY = process.argv.includes('--discovery');
const deps = evalDeps(DISCOVERY ? 'eval-run-discovery' : 'eval-run');
const LOOKUP_OPTS = { linkedPosts: false, liveDiscovery: DISCOVERY, enrich: false };
const suffix = DISCOVERY ? '-discovery' : '';
const all = loadPosts();
const pool = all.filter((p) => p.split === 'test');
const test = pool.slice(0, TEST_SIZE);
if (test.length < TEST_SIZE) console.warn(`Only ${test.length} test posts available (wanted ${TEST_SIZE}).`);
const heldOut = new Set(test.slice(0, HELD_OUT).map((p) => p.postId));

// Remove held-out posts' expected tokens from the index for this run.
const hide = deps.store.db.prepare("UPDATE tokens SET index_status='heldout' WHERE mint = ?");
for (const p of test) if (heldOut.has(p.postId)) for (const m of p.expectedMints) hide.run(m);
const hasArt = deps.store.db.prepare("SELECT 1 FROM artworks a JOIN tokens t ON t.mint=a.mint WHERE a.mint=? AND t.index_status='ok' AND a.status IN ('hashed','low_detail') LIMIT 1");
const sym = deps.store.db.prepare('SELECT symbol FROM tokens WHERE mint=?');
const symOf = (m: string) => (sym.get(m) as { symbol: string | null } | undefined)?.symbol ?? m.slice(0, 4) + '…';

type Category = 'answerable' | 'held_out' | 'expected_without_artwork';
interface Row {
  postId: string;
  url: string;
  category: Category;
  multiExpected: boolean;
  expected: string[];
  answerable: string[];
  verdict: LookupResult['verdict'];
  status: LookupResult['status'];
  returned: { mint: string; symbol: string | null; evidence: string; distance: number | null }[];
  top3Hit: boolean;
  abstained: boolean;
  strongIncorrect: boolean;
  wrongCandidatesOnly: boolean;
  imagesHashed: number;
  imagesFailed: number;
}

const rows: Row[] = [];
for (const p of test) {
  const answerable = p.expectedMints.filter((m) => hasArt.get(m));
  const category: Category = heldOut.has(p.postId) ? 'held_out' : answerable.length ? 'answerable' : 'expected_without_artwork';
  const r = await lookup({ post: toExtracted(p) }, deps, undefined, LOOKUP_OPTS);
  const reliable = r.candidates.filter((c) => c.tier !== 'weak');
  const top3 = reliable.slice(0, 3).map((c) => c.mint);
  const abstained = reliable.length === 0;
  rows.push({
    postId: p.postId,
    url: p.url,
    category,
    multiExpected: p.expectedMints.length > 1,
    expected: p.expectedMints,
    answerable,
    verdict: r.verdict,
    status: r.status,
    returned: reliable.map((c) => ({ mint: c.mint, symbol: c.symbol, evidence: c.evidence[0]!.kind, distance: c.evidence[0]!.distance ?? null })),
    top3Hit: top3.some((m) => p.expectedMints.includes(m)),
    abstained,
    strongIncorrect: r.verdict === 'match' && !p.expectedMints.includes(reliable[0]!.mint),
    wrongCandidatesOnly: !abstained && !reliable.some((c) => p.expectedMints.includes(c.mint)),
    imagesHashed: r.images.filter((i) => i.state === 'hashed' || i.state === 'low_detail').length,
    imagesFailed: r.images.filter((i) => i.state === 'failed').length,
  });
  const last = rows[rows.length - 1]!;
  console.log(`${p.postId} ${category.padEnd(24)} ${r.verdict.padEnd(18)} top3=${last.top3Hit ? 'HIT ' : '----'} returned=${reliable.length}`);
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(0)}% (${n}/${d})` : 'n/a (0)');
const by = (c: Category) => rows.filter((r) => r.category === c);
const ans = by('answerable');
const unans = rows.filter((r) => r.category !== 'answerable');
const metrics = {
  sampleSize: rows.length,
  categories: { answerable: ans.length, held_out: by('held_out').length, expected_without_artwork: by('expected_without_artwork').length, multiExpected: rows.filter((r) => r.multiExpected).length },
  top3_all: { n: rows.filter((r) => r.top3Hit).length, d: rows.length },
  top3_answerable: { n: ans.filter((r) => r.top3Hit).length, d: ans.length },
  strongIncorrect_all: { n: rows.filter((r) => r.strongIncorrect).length, d: rows.length },
  wrongCandidatesOnly_all: { n: rows.filter((r) => r.wrongCandidatesOnly).length, d: rows.length },
  abstain_all: { n: rows.filter((r) => r.abstained).length, d: rows.length },
  precision: { n: rows.filter((r) => !r.abstained && !r.wrongCandidatesOnly).length, d: rows.filter((r) => !r.abstained).length },
  abstain_answerable: { n: ans.filter((r) => r.abstained).length, d: ans.length },
  abstain_unanswerable: { n: unans.filter((r) => r.abstained).length, d: unans.length },
  verdicts: rows.reduce<Record<string, number>>((o, r) => ((o[r.verdict] = (o[r.verdict] ?? 0) + 1), o), {}),
  partialLookups: rows.filter((r) => r.status === 'partial').length,
  thresholds: THRESHOLDS,
  fetches: (deps.http as CachingHttp).stats,
  coverage: deps.store.coverage(),
  poolSizes: { collected: all.length, dev: all.filter((p) => p.split === 'dev').length, testPool: pool.length },
  ranAt: new Date().toISOString(),
};
writeFileSync(join(ROOT, `eval/results${suffix}.json`), JSON.stringify({ metrics, rows }, null, 1));

const m = metrics;
const f = (x: { n: number; d: number }) => pct(x.n, x.d);
const md = `# Argus image-matching evaluation${DISCOVERY ? ': with live search beyond the index' : ''}

Generated by \`${DISCOVERY ? 'node eval/run.ts --discovery' : 'npm run eval'}\` on ${m.ranAt.slice(0, 10)}. Raw data: [results${suffix}.json](results${suffix}.json); posts: [posts.json](posts.json).

${DISCOVERY
  ? '**Mode:** image evidence only, plus live search: Argus searches DEX Screener with phrases and tickers from the post, fetches candidate tokens\' artwork through Helius, and compares it with the post images. Tokens found this way count like indexed ones. Linked-post evidence stays off (it is the ground truth). Live search depends on what DEX Screener returns on the day, so this run is recorded but not frozen like the index.'
  : '**Mode:** image evidence against the frozen index only. Linked-post evidence and live search are off, so this measures image matching alone. See [REPORT-discovery.md](REPORT-discovery.md) for the run with live search.'}

## What was measured

* **Sample:** ${m.sampleSize} real, public X posts (the held-out test split). None has a Solana address or a token/pair link in its text; every one has at least one image.
* **Ground truth** comes from outside the matcher: the expected mint is the token whose own on-chain metadata (\`twitter\` field) or DEX Screener profile links that exact post. ${m.categories.multiExpected} posts are linked by more than one token, so they have several expected mints (ambiguous by construction).
* **Index:** a frozen snapshot of 2,029 Solana tokens discovered through 181 DEX Screener searches (\`eval/queries.txt\`). With the held-out tokens hidden, this run searched ${m.coverage.tokens} tokens, ${m.coverage.tokensWithArtwork} with hashed artwork (${m.coverage.artworks} images: ${JSON.stringify(m.coverage.artworkSources)}).
* **Unknown memes:** for ${m.categories.held_out} test posts, every expected token was removed from the index before the run, so the right behaviour is to abstain. ${m.categories.expected_without_artwork} more posts point at tokens that are indexed but whose artwork could not be fetched (host not allowlisted, gateway failures); image matching cannot find those either.
* **Thresholds** (pHash ≤ ${m.thresholds.phash}, dHash ≤ ${m.thresholds.dhash}) were fixed from the dev split (${m.poolSizes.dev} posts, \`node eval/tune.ts\`) before this run. The test split was not used for tuning.

## Results

| Metric | Value |
|---|---|
| Expected mint in Argus's top 3, all ${m.sampleSize} posts | ${f(m.top3_all)} |
| Expected mint in top 3, posts whose token is indexed with artwork | ${f(m.top3_answerable)} |
| Strong but incorrect: Argus gave a single match and it is not an expected mint | ${f(m.strongIncorrect_all)} |
| Argus returned candidates, none of them expected (includes ambiguous answers) | ${f(m.wrongCandidatesOnly_all)} |
| When Argus answered (did not abstain), an expected mint was among its candidates | ${f(m.precision)} |
| Abstained ("No reliable match in the current index."), all posts | ${f(m.abstain_all)} |
| Abstained where the answer was in the index (missed) | ${f(m.abstain_answerable)} |
| Abstained where the answer was not findable (correct abstention) | ${f(m.abstain_unanswerable)} |

Verdicts: ${Object.entries(m.verdicts).map(([k, v]) => `${k} ${v}`).join(', ')}. Lookups with a degraded provider: ${m.partialLookups}.

## Why Argus misses most answerable posts

Argus abstains far more often than it errs. The dev split (\`node eval/tune.ts\`) shows why: of 25 dev post/expected-token artwork pairs, 4 were near-identical (pHash distance 0) and the rest were 16 or more bits apart, most of them 30 or more. Looking at the 16 to 22 cases, the token's logo is a zoomed crop, a cut-out on a new background, or a colour-graded edit of the post image, not a resize or re-encode of it. In most other cases the token's artwork is simply a different picture from the post it links (the post is the token's narrative, not its logo). Exact and perceptual hashing, as specified, catch the first kind and correctly decline the rest; crop-tolerant matching would be the next step, measured against a larger dev set.

## Live versus recorded

* Posts were fetched **live** from X's public embed endpoint during collection; their JSON is recorded under \`eval/fixtures/http/x_syndication\`.
* Requests during this run, by provider (replayed from recordings / fetched live): ${Object.entries(m.fetches).map(([k, v]) => `${k}: ${v.replayed} replayed / ${v.live} live`).join('; ')}.
* Artwork in the index was fetched live by \`npm run index\` and is frozen in \`eval/index-snapshot.sqlite\`, so reruns are repeatable offline.
* No result in this table comes from synthetic fixtures. The synthetic images in \`test/\` exercise the code paths only and are not counted here.

## Per post

| Post | Category | Expected | Verdict | Returned (top 3) | Top-3 hit |
|---|---|---|---|---|---|
${rows
  .map(
    (r) =>
      `| [${r.postId}](${r.url}) | ${r.category}${r.multiExpected ? ' (multi)' : ''} | ${r.expected.map((x) => '$' + symOf(x)).join(', ')} | ${r.verdict} | ${r.returned.slice(0, 3).map((c) => `$${c.symbol ?? '?'} (${c.evidence.replace('_artwork', '')}${c.distance != null ? ` d=${c.distance}` : ''})`).join(', ') || '—'} | ${r.top3Hit ? 'yes' : 'no'} |`,
  )
  .join('\n')}

## Caveats

* ${m.sampleSize} posts is a small sample; one post moves a rate by ${(100 / Math.max(1, m.sampleSize)).toFixed(0)} points.
* Ground truth says which token linked the post, not which token the artist endorsed. A "wrong" match can be another token that copied the same image, which Argus reports as shared artwork rather than endorsement.
* Posts come from tokens that DEX Screener search surfaced on the collection day, so they lean toward recent pump.fun launches.
`;
writeFileSync(join(ROOT, `eval/REPORT${suffix}.md`), md);
console.log('\n' + JSON.stringify({ ...metrics, coverage: undefined }, null, 1));
deps.store.close();
