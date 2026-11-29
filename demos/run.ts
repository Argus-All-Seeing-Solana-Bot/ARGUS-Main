/// <reference types="chrome" />
// Three reproducible demos on real public X posts, run through the real HTTP API
// against the frozen evaluation index, then rendered in the real side panel.
//
//   npm run demo     replays recorded provider responses; fetches and caches anything missing
//                    (images are not committed, so a fresh clone downloads them on the first run)
//
// Output: demos/output/<name>.json, demos/output/<name>.png
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { createApi } from '../server/src/server.ts';
import { evalDeps, ROOT } from '../eval/common.ts';
import type { ExtractedPost, LookupResult } from '../shared/types.ts';
import { formatFindings } from '../extension/src/findings.ts';
import { findChrome } from '../scripts/chrome.ts';

interface Demo {
  name: string;
  title: string;
  post: { postId: string; url: string; author: string; text: string; images: string[] };
  /** Tokens removed from the demo index (to show an unknown meme honestly). */
  hideMints?: string[];
  expect: { verdict: LookupResult['verdict'][]; minCandidates?: number; evidence?: string; mint?: string };
}

const OUT = join(ROOT, 'demos/output');
mkdirSync(OUT, { recursive: true });
const demos = JSON.parse(readFileSync(join(ROOT, 'demos/demos.json'), 'utf8')) as Demo[];
// Replays recorded responses; anything not recorded yet (e.g. images, which are not committed) is fetched once and cached.
const deps = evalDeps('demo');
const server = createApi(deps);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

let failed = 0;
const rendered: { demo: Demo; post: ExtractedPost; result: LookupResult }[] = [];
for (const d of demos) {
  const hide = deps.store.db.prepare("UPDATE tokens SET index_status = ? WHERE mint = ?");
  for (const m of d.hideMints ?? []) hide.run('heldout', m);
  deps.store.invalidate();

  const post: ExtractedPost = {
    postId: d.post.postId, url: d.post.url, author: d.post.author, text: d.post.text, links: [], cashtags: [], quoted: null,
    images: d.post.images.map((src) => ({ src, alt: null, kind: 'photo' as const })),
  };
  const res = await fetch(`${api}/v1/lookup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ post }) });
  const result = (await res.json()) as LookupResult;
  for (const m of d.hideMints ?? []) hide.run('ok', m);
  deps.store.invalidate();

  const problems: string[] = [];
  if (!d.expect.verdict.includes(result.verdict)) problems.push(`verdict ${result.verdict}, expected ${d.expect.verdict.join('|')}`);
  if (d.expect.minCandidates && result.candidates.length < d.expect.minCandidates) problems.push(`${result.candidates.length} candidates, expected >= ${d.expect.minCandidates}`);
  if (d.expect.evidence && result.candidates[0]?.evidence[0]?.kind !== d.expect.evidence) problems.push(`top evidence ${result.candidates[0]?.evidence[0]?.kind}`);
  if (d.expect.mint && result.candidates[0]?.mint !== d.expect.mint) problems.push(`top mint ${result.candidates[0]?.mint}`);
  failed += problems.length ? 1 : 0;

  console.log(`\n=== ${d.title} ===\n${d.post.url}`);
  console.log(`${problems.length ? 'FAIL' : 'PASS'}  ${result.verdict}: ${result.headline}${problems.length ? `  [${problems.join('; ')}]` : ''}`);
  for (const c of result.candidates.slice(0, 6)) console.log(`  ${c.symbol ? '$' + c.symbol : '?'} ${c.mint}  ${c.evidence.map((e) => e.kind).join(', ')}`);
  console.log(`  Copy findings:\n    ${formatFindings(result).replace(/\n/g, '\n    ')}`);
  writeFileSync(join(OUT, `${d.name}.json`), JSON.stringify({ demo: d, result }, null, 1));
  rendered.push({ demo: d, post, result });
}
// Render each result in the real side panel (pointed at this API so its status pill is accurate).
execFileSync(process.execPath, ['extension/build.mjs', '--test'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ARGUS_API_ORIGIN: api } });
const ext = join(ROOT, 'dist/extension-test');
const ctx = await chromium.launchPersistentContext('', {
  executablePath: findChrome(),
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 400, height: 900 },
});
try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  for (const [i, r] of rendered.entries()) {
    const tabId = 900 + i;
    await sw.evaluate(
      ([k, v]) => chrome.storage.session.set({ [k as string]: v }),
      [`tab:${tabId}`, { tabId, lookupId: 'demo', phase: 'done', trigger: 'toolbar', postId: r.post.postId, url: r.post.url, post: r.post, result: r.result, startedAt: 0 }] as const,
    );
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
    await page.waitForSelector('#verdict');
    await page.waitForTimeout(450);
    await page.screenshot({ path: join(OUT, `${r.demo.name}.png`), fullPage: true });
    await page.close();
  }
} finally {
  await ctx.close();
  server.close();
}
console.log(`\n${failed ? `${failed} demo(s) did not behave as expected` : 'All demos behaved as expected'}. Screenshots and JSON in demos/output/.`);
deps.store.close();
process.exit(failed ? 1 : 0);
