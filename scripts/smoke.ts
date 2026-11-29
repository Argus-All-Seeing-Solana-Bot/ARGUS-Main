/// <reference types="chrome" />
// Chrome smoke test: loads the built (test) extension into Chrome for Testing,
// serves an x.com status page, runs a lookup through the real service worker,
// the real API and recorded provider responses, and checks the side panel.
//
//   npm run smoke            # replay recorded provider responses (offline)
//   npm run smoke -- --record   # hit live providers and refresh the recordings
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { statusPage, timelinePage, link, cashtag, type FxPost } from '../test/fixtures/xpage.ts';
import { findChrome } from './chrome.ts';

const ROOT = resolve(import.meta.dirname, '..');
const PORT = 8788;
const API = `http://127.0.0.1:${PORT}`;
const RECORD = process.argv.includes('--record');
const HEADED = process.argv.includes('--headed');
const OUT = join(ROOT, 'test-results', 'smoke');
mkdirSync(OUT, { recursive: true });

const WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const REPLY_MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
const POST: FxPost = {
  id: '1990000000000000001',
  handle: 'argus_demo',
  html: `the dog is back ${WIF} ${cashtag('WIF')}`,
  quote: { id: '1990000000000000000', handle: 'quoted_acct', html: `old news ${JUP}` },
};
const REPLY: FxPost = { id: '1990000000000000002', handle: 'reply_guy', html: `ape this instead ${REPLY_MINT}` };
const TIMELINE: FxPost[] = [
  { id: '1990000000000000011', handle: 'timeline_a', name: 'Timeline A', html: 'gm, what are we buying today' },
  { id: '1990000000000000012', handle: 'timeline_b', name: 'Timeline B', html: `the dog never left ${WIF}` },
  { id: '1990000000000000013', handle: 'timeline_c', name: 'Timeline C', html: `nah this one ${REPLY_MINT}` },
];
const OTHER: FxPost = { id: '1990000000000000009', handle: 'someone', html: `unrelated ${link('https://example.com/page')}` };

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

async function startApi(delayMs: number): Promise<ChildProcess> {
  const env = {
    ...process.env,
    ...(RECORD ? {} : { ARGUS_SKIP_DOTENV: '1' }),
    ARGUS_PORT: String(PORT),
    ARGUS_DB: 'data/smoke.sqlite',
    ARGUS_HTTP_MODE: RECORD ? 'record' : 'replay',
    ARGUS_FIXTURE_DIR: 'fixtures/http',
    ARGUS_TEST_DELAY_MS: String(delayMs),
  };
  const p = spawn(process.execPath, ['server/src/server.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr!.on('data', (d) => process.stderr.write(`[api] ${d}`));
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${API}/v1/health`)).ok) return p;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('API did not start');
}

async function serveX(context: BrowserContext) {
  const pages: Record<string, string> = {
    [`/argus_demo/status/${POST.id}`]: statusPage({ focal: POST, replies: [REPLY] }),
    [`/someone/status/${OTHER.id}`]: statusPage({ focal: OTHER }),
  };
  await context.route('https://x.com/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const html = pages[path];
    return html ? route.fulfill({ status: 200, contentType: 'text/html', body: html }) : route.fulfill({ status: 404, body: '' });
  });
  await context.route('https://pbs.twimg.com/**', (r) => r.fulfill({ status: 404, body: '' }));
  await context.route('https://abs-0.twimg.com/**', (r) => r.fulfill({ status: 404, body: '' }));
}

async function tabIdFor(sw: Worker, urlPrefix: string): Promise<number> {
  return sw.evaluate(async (prefix) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((t) => t.url?.startsWith(prefix))?.id ?? -1;
  }, urlPrefix);
}

async function main() {
  execFileSync(process.execPath, ['extension/build.mjs', '--test'], { cwd: ROOT, env: { ...process.env, ARGUS_API_ORIGIN: API }, stdio: 'inherit' });
  rmSync(join(ROOT, 'data/smoke.sqlite'), { force: true });
  const extPath = join(ROOT, 'dist/extension-test');
  const api = await startApi(1500);
  let api2: ChildProcess | undefined;
  const context = await chromium.launchPersistentContext('', {
    executablePath: findChrome(),
    headless: !HEADED,
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, '--no-first-run'],
    viewport: { width: 1100, height: 900 },
  });
  try {
    await serveX(context);
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
    const extId = new URL(sw.url()).host;
    check('extension service worker loaded', !!extId, extId);

    const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
    check('manifest has no content scripts', !('content_scripts' in manifest));
    check('permissions limited', JSON.stringify(manifest.permissions) === JSON.stringify(['activeTab', 'scripting', 'sidePanel', 'contextMenus', 'storage']), JSON.stringify(manifest.permissions));

    const x: Page = await context.newPage();
    const postUrl = `https://x.com/argus_demo/status/${POST.id}`;
    await x.goto(postUrl);
    const tabId = await tabIdFor(sw, postUrl);
    check('x.com tab found', tabId > 0, `tab ${tabId}`);

    const panel = await context.newPage();
    await panel.setViewportSize({ width: 400, height: 900 });
    await panel.goto(`chrome-extension://${extId}/sidepanel.html?tab=${tabId}`);

    // 1. End-to-end lookup on the post.
    const state = (await sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [tabId, postUrl] as const)) as any;
    check('lookup finished', state.phase === 'done', `phase=${state.phase} ${state.message ?? ''}`);
    const r = state.result;
    check('extracted the focal post text', state.post?.text?.includes(WIF) && !state.post.text.includes(REPLY_MINT));
    check('quote kept separate', state.post?.quoted?.text?.includes(JUP) && !state.post.text.includes(JUP));
    check('WIF is the top candidate', r?.candidates?.[0]?.mint === WIF, r?.candidates?.[0]?.mint);
    check('evidence label is "Address appears in this post."', r?.candidates?.[0]?.evidence?.[0]?.label === 'Address appears in this post.');
    check('reply mint not reported', !JSON.stringify(r).includes(REPLY_MINT));
    check('quoted mint labelled as quoted', r?.candidates?.some((c: any) => c.mint === JUP && c.evidence.every((e: any) => e.scope === 'quoted')));
    await panel.waitForSelector('#verdict', { timeout: 5000 });
    const panelText = await panel.textContent('#app');
    check('side panel shows the evidence label', !!panelText?.includes('Address appears in this post.'));
    check('side panel shows the mint', !!panelText?.includes(WIF));
    check('side panel has Copy findings', (await panel.locator('#copy-findings').count()) === 1);
    await panel.waitForTimeout(450); await panel.screenshot({ path: join(OUT, 'panel-explicit-mint.png'), fullPage: true });

    // 2. Navigation during lookup: results must not land on the wrong post.
    const pending = sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [tabId, postUrl] as const);
    await new Promise((res) => setTimeout(res, 400));
    await x.goto(`https://x.com/someone/status/${OTHER.id}`);
    const after = (await pending) as any;
    const stored = await sw.evaluate((id) => chrome.storage.session.get(`tab:${id}`), tabId);
    const s2 = (stored as any)[`tab:${tabId}`];
    check('navigation during lookup discards the late result', s2?.phase === 'stale' && !s2?.result, `phase=${s2?.phase}`);
    check('controller did not report done', after.phase !== 'done', `phase=${after.phase}`);
    await panel.reload();
    await panel.waitForSelector('.v-stale', { timeout: 5000 });
    check('side panel shows the discarded notice', !!(await panel.textContent('#app'))?.includes('discarded') || !!(await panel.textContent('#app'))?.includes('cancelled'));
    await panel.waitForTimeout(450); await panel.screenshot({ path: join(OUT, 'panel-navigated.png'), fullPage: true });

    // 3. API down is reported as such, not as "no match".
    api.kill();
    await new Promise((res) => setTimeout(res, 300));
    await x.goto(postUrl);
    const down = (await sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [tabId, postUrl] as const)) as any;
    check('API outage shown as unreachable', down.phase === 'error' && down.errorKind === 'api_unreachable', `${down.phase}/${down.errorKind}`);
    await panel.reload();
    await panel.waitForSelector('.v-error', { timeout: 5000 });
    await panel.waitForTimeout(450); await panel.screenshot({ path: join(OUT, 'panel-api-down.png'), fullPage: true });

    // 4. Timeline: no post open. The toolbar flow explains what to do...
    const home = await context.newPage();
    await home.setViewportSize({ width: 640, height: 700 });
    await home.route('https://x.com/home', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: timelinePage(TIMELINE) }));
    await home.goto('https://x.com/home');
    const homeTab = await tabIdFor(sw, 'https://x.com/home');
    const hs = (await sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [homeTab, 'https://x.com/home'] as const)) as any;
    check('timeline without a chosen post shows the guide', hs.phase === 'unsupported');
    await panel.goto(`chrome-extension://${extId}/sidepanel.html?tab=${homeTab}`);
    await panel.waitForSelector('#inpage-switch', { timeout: 5000 });
    check('guide offers the in-page button switch', (await panel.locator('#inpage-switch').count()) === 1);
    await panel.waitForTimeout(450);
    await panel.screenshot({ path: join(OUT, 'panel-guide.png'), fullPage: true });

    // 5. ...and the in-page Argus button checks exactly the post it sits under.
    api2 = await startApi(0);
    const target = TIMELINE[1]!.id;
    const btnSel = `[data-argus-btn="${target}"]`;
    await home.waitForSelector(btnSel, { timeout: 8000 });
    check('Argus button injected into each timeline post', (await home.locator('[data-argus-btn]').count()) === TIMELINE.length);
    await home.locator(btnSel).scrollIntoViewIfNeeded();
    await home.screenshot({ path: join(OUT, 'timeline-button.png'), clip: { x: 0, y: 0, width: 640, height: 420 } });
    await home.click(btnSel);
    let st: any = null;
    for (let i = 0; i < 60; i++) {
      st = ((await sw.evaluate((id) => chrome.storage.session.get(`tab:${id}`), homeTab)) as any)[`tab:${homeTab}`];
      if (st?.postId === target && (st.phase === 'done' || st.phase === 'error')) break;
      await new Promise((res) => setTimeout(res, 150));
    }
    check('in-page button lookup finished for that post', st?.phase === 'done' && st?.trigger === 'inpage', `phase=${st?.phase} post=${st?.postId} ${st?.message ?? ''}`);
    check('it checked the clicked post, not its neighbours', st?.result?.candidates?.[0]?.mint === WIF && !JSON.stringify(st?.result ?? {}).includes(REPLY_MINT));
    check('page did not navigate away on click', home.url() === 'https://x.com/home');
    await panel.reload();
    await panel.waitForSelector('#verdict', { timeout: 5000 });
    await panel.waitForTimeout(450);
    await panel.screenshot({ path: join(OUT, 'panel-from-timeline.png'), fullPage: true });
  } finally {
    await context.close();
    api.kill();
    api2?.kill();
  }
  console.log(failures ? `\n${failures} smoke check(s) failed` : '\nAll smoke checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
