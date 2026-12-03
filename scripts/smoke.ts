/// <reference types="chrome" />
// Chrome smoke test: loads the built (test) extension into Chrome for Testing,
// serves an x.com status page, runs a lookup through the real service worker,
// the real API and recorded provider responses, and checks the side panel.
//
//   npm run smoke            # replay recorded provider responses (offline)
//   npm run smoke -- --record   # hit live providers and refresh the recordings
import { chromium, type BrowserContext, type Locator, type Page, type Worker } from 'playwright';
import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { article, statusPage, timelinePage, link, cashtag, type FxPost } from '../test/fixtures/xpage.ts';
import { findChrome } from './chrome.ts';
import { A } from '../test/helpers.ts';
import type { TabState } from '../extension/src/controller.ts';

const ROOT = resolve(import.meta.dirname, '..');
const RECORD = process.argv.includes('--record');
const HEADED = process.argv.includes('--headed');
const OUT = join(ROOT, 'test-results', 'smoke');
mkdirSync(OUT, { recursive: true });

const { mint1: WIF, mint2: JUP, mint4: REPLY_MINT } = A;
const INLINE_ARTWORK = 'https://pbs.twimg.com/media/argus-inline-fixture?format=png&name=small';
const INLINE_POSTED_AT = Math.floor(Date.now() / 60_000) * 60_000 - 600_000;
const inlineSnowflake = (suffix: bigint) => (((BigInt(INLINE_POSTED_AT) - 1288834974657n) << 22n) + suffix).toString();
const POST: FxPost = {
  id: '1990000000000000001',
  handle: 'argus_demo',
  html: `the dog is back ${WIF} ${cashtag('WIF')}`,
  quote: { id: '1990000000000000000', handle: 'quoted_acct', html: `old news ${JUP}` },
};
const REPLY: FxPost = { id: '1990000000000000002', handle: 'reply_guy', html: `ape this instead ${REPLY_MINT}` };
const SHORT_HISTORY: FxPost = {
  id: inlineSnowflake(13n),
  handle: 'timeline_c',
  name: 'Timeline C',
  html: `just launched ${RECORD ? REPLY_MINT : JUP}`,
};
const TIMELINE: FxPost[] = [
  { id: '1990000000000000011', handle: 'timeline_a', name: 'Timeline A', html: 'gm, what are we buying today' },
  {
    id: inlineSnowflake(12n),
    handle: 'timeline_b',
    name: 'Timeline B',
    html: `the dog never left ${WIF}`,
    ...(RECORD ? {} : { photos: [INLINE_ARTWORK] }),
  },
  SHORT_HISTORY,
];
const OTHER: FxPost = {
  id: '1990000000000000009',
  handle: 'someone',
  html: `unrelated ${link('https://example.com/page')}`,
};
const SCREENED: FxPost = { id: '1990000000000000014', handle: 'argus_demo', html: `${WIF} ${JUP}` };
const FILTERED: FxPost = { id: '1990000000000000015', handle: 'argus_demo', html: JUP };
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

async function stopApi(child: ChildProcess | undefined) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

async function startApi(
  dbPath: string,
  mode: 'replay' | 'record' | 'inline' | 'screened',
  { port = 0, delayMs = 0 } = {},
) {
  const child = fork(join(ROOT, 'scripts/smoke-api.ts'), [mode, String(port), String(INLINE_POSTED_AT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      ...(mode === 'record' ? {} : { ARGUS_SKIP_DOTENV: '1' }),
      ARGUS_HOST: '127.0.0.1',
      ARGUS_ALLOWED_ORIGINS: '',
      ARGUS_DB: dbPath,
      ARGUS_HTTP_MODE: mode === 'record' ? 'record' : 'replay',
      ARGUS_FIXTURE_DIR: 'fixtures/http',
      ARGUS_TEST_DELAY_MS: String(delayMs),
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  child.stderr!.on('data', (data) => process.stderr.write(`[api] ${data}`));
  const stopped = new AbortController();
  child.once('exit', () => stopped.abort());
  try {
    const [bound] = await once(child, 'message', {
      signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(10_000)]),
    });
    if (typeof bound !== 'number') throw new Error('API did not report its port');
    return { child, port: bound };
  } catch (error) {
    await stopApi(child);
    throw new Error(`Could not start smoke API in ${mode} mode`, { cause: error });
  }
}

async function serveX(context: BrowserContext) {
  const profile = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
    body { margin: 0; background: #000; color: #e7e9ea; font: 15px/1.4 system-ui, sans-serif; }
    main { max-width: 600px; margin: auto; }
    header, section[data-profile-feed] { padding: 12px 16px; border-bottom: 1px solid #2f3336; overflow-wrap: anywhere; }
  </style></head><body><main role="main"><div data-testid="primaryColumn">
    <header><button data-testid="userActions">More</button><div data-testid="UserName">@argus_profile</div>
    <div data-testid="UserDescription">Bio contract ${WIF}</div></header>
    <nav aria-label="Profile timelines"><a href="/argus_profile">Posts</a></nav>
    <section data-profile-feed aria-label="Timeline: Profile posts">${article({ ...OTHER, html: REPLY_MINT })}</section>
  </div></main></body></html>`;
  const pages: Record<string, string> = {
    [`/argus_demo/status/${POST.id}`]: statusPage({ focal: POST, replies: [REPLY] }),
    [`/someone/status/${OTHER.id}`]: statusPage({ focal: OTHER }),
    ...Object.fromEntries(
      [SCREENED, FILTERED].map((post) => [`/${post.handle}/status/${post.id}`, statusPage({ focal: post })]),
    ),
    '/argus_profile': profile,
  };
  await context.route('https://x.com/**', (route) => {
    const path = new URL(route.request().url()).pathname.toLowerCase();
    const html = pages[path];
    return html
      ? route.fulfill({ status: 200, contentType: 'text/html', body: html })
      : route.fulfill({ status: 404, body: '' });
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

async function waitForLookup(sw: Worker, tabId: number, ready: (state: TabState) => boolean) {
  let state: TabState | undefined;
  for (let i = 0; i < 60; i++) {
    state = await sw.evaluate(async (id) => {
      const key = `tab:${id}`;
      return (await chrome.storage.session.get(key))[key] as TabState | undefined;
    }, tabId);
    if (state && ready(state)) return state;
    await new Promise((done) => setTimeout(done, 150));
  }
  return state;
}

function hudFits(panel: Page) {
  return panel.evaluate(() => {
    const content = document.querySelector('main')!;
    const nav = document.querySelector('nav')!.getBoundingClientRect();
    return (
      document.documentElement.scrollWidth <= innerWidth &&
      content.scrollWidth <= content.clientWidth &&
      nav.bottom === innerHeight &&
      content.getBoundingClientRect().bottom <= nav.top
    );
  });
}

function tideFrame(canvas: Locator) {
  return canvas.evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas;
    const bounds = canvas.getBoundingClientRect();
    const context = canvas.getContext('2d');
    const data = width && height ? context?.getImageData(0, 0, width, height).data : undefined;
    let violet = 0;
    if (data) {
      for (let y = 0; y < height; y += Math.max(1, Math.floor(height / 33))) {
        for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 29))) {
          const offset = (y * width + x) * 4;
          const red = data[offset]!;
          const green = data[offset + 1]!;
          const blue = data[offset + 2]!;
          const alpha = data[offset + 3]!;
          if (alpha > 10 && red > green + 2 && blue > green + 5) violet++;
        }
      }
    }
    return {
      viewportCovered: bounds.width >= innerWidth && bounds.height >= innerHeight,
      decorative: canvas.getAttribute('aria-hidden') === 'true' && getComputedStyle(canvas).pointerEvents === 'none',
      width,
      height,
      violet,
    };
  });
}

function tideDraws(canvas: Locator) {
  return canvas.evaluate(async (canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d');
    if (!context) return -1;
    const descriptor = Object.getOwnPropertyDescriptor(context, 'drawImage');
    let count = 0;
    context.drawImage = new Proxy(context.drawImage, {
      apply(draw, receiver, args) {
        count++;
        return Reflect.apply(draw, receiver, args);
      },
    });
    try {
      await new Promise<void>((done) => setTimeout(done, 250));
      return count;
    } finally {
      if (descriptor) Object.defineProperty(context, 'drawImage', descriptor);
      else Reflect.deleteProperty(context, 'drawImage');
    }
  });
}

async function checkFirstRun(panel: Page) {
  const guide = panel.locator('#app[data-phase="empty"]');
  await guide.getByRole('heading', { name: 'Check an X post' }).waitFor();
  check(
    'first-run Matches offers a way to check X and the in-page button switch',
    (await guide.getByRole('link', { name: 'Open X' }).isVisible()) &&
      (await guide.getByRole('switch', { name: 'Argus buttons on X' }).isVisible()),
  );
  const canvas = panel.locator('canvas#tide-background');
  await canvas.waitFor();
  const mounted = await canvas.elementHandle();
  const original = await tideFrame(canvas);
  check(
    'the decorative background paints violet across the viewport without intercepting pointer input',
    original.decorative && original.viewportCovered && original.width > 0 && original.height > 0 && original.violet > 0,
    `${original.width}×${original.height}, ${original.violet} violet samples`,
  );

  const menu = panel.getByRole('navigation', { name: 'Argus navigation' });
  for (const label of ['Evidence', 'Settings', 'Matches']) {
    await menu.getByRole('button', { name: label }).click();
    await panel.locator(`body[data-view="${label.toLowerCase()}"]`).waitFor();
    check(
      `the background stays mounted when opening ${label}`,
      await canvas.evaluate((node, previous) => node === previous, mounted),
    );
  }
  check('normal motion redraws the background over time', (await tideDraws(canvas)) > 1);

  await panel.setViewportSize({ width: 320, height: 720 });
  await panel.waitForFunction(({ width, height }) => {
    const resized = document.querySelector<HTMLCanvasElement>('#tide-background');
    return resized && (resized.width !== width || resized.height !== height);
  }, original);
  check(
    'the first-run layout and background fit at 320px',
    (await hudFits(panel)) && (await tideFrame(canvas)).viewportCovered,
  );

  await panel.emulateMedia({ reducedMotion: 'reduce' });
  await panel.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  const still = await tideFrame(canvas);
  check('reduced motion keeps a still violet background', still.violet > 0 && (await tideDraws(canvas)) === 0);
  await panel.emulateMedia({ reducedMotion: 'no-preference' });
  await panel.setViewportSize({ width: 400, height: 900 });
}

function tradeUrls(trade: Locator) {
  return trade
    .locator('a.trade-link')
    .evaluateAll((elements) => elements.map((element) => (element as HTMLAnchorElement).href));
}

async function checkLoadingMark(panel: Page) {
  const mark = panel.locator('.argus-loader .argus-mark.is-loading');
  await mark.waitFor({ timeout: 5000 });
  const parts = await mark.evaluate((svg) => {
    const triangle = svg.querySelector('.argus-mark__triangle')!;
    const eye = svg.querySelector('.argus-mark__eye')!;
    return {
      triangleSpins: triangle.getAnimations().some((animation) => animation.playState === 'running'),
      eyeStill:
        svg.parentElement!.getAnimations().length === 0 &&
        svg.getAnimations().length === 0 &&
        eye.getAnimations({ subtree: true }).length === 0,
    };
  });
  check('loading spins only the triangle around the fixed eye', parts.triangleSpins && parts.eyeStill);
  check(
    'the header mark stays still during lookup',
    await panel.locator('.brand .argus-mark').evaluate((svg) => svg.getAnimations({ subtree: true }).length === 0),
  );
}

async function checkTradeMenu(panel: Page, trade: Locator) {
  const axiom = trade.getByRole('link', { name: 'Open on Axiom' });
  const options = trade.getByRole('button', { name: 'More trade destinations' });
  const gmgn = trade.getByRole('link', { name: 'Open on GMGN' });
  check(
    'Axiom is the primary action and the alternatives start hidden',
    (await axiom.isVisible()) && (await options.getAttribute('aria-expanded')) === 'false' && !(await gmgn.isVisible()),
  );
  await options.click();
  const open =
    (await options.getAttribute('aria-expanded')) === 'true' &&
    (await gmgn.isVisible()) &&
    (await trade.getByRole('link', { name: 'Open on pump.fun' }).isVisible()) &&
    (await trade.getByRole('link', { name: 'Open on Jupiter' }).isVisible());
  check('the trade dropdown reveals all three alternatives', open);
  await panel.setViewportSize({ width: 320, height: 720 });
  check('open trade choices fit in the narrow panel', await hudFits(panel));
  await panel.setViewportSize({ width: 400, height: 900 });
  await options.click();
  check(
    'the trade dropdown collapses and hides its links',
    (await options.getAttribute('aria-expanded')) === 'false' && !(await gmgn.isVisible()),
  );
}

async function checkRemovedAppearance(panel: Page, navigation: Locator) {
  await panel.evaluate(() => chrome.storage.local.set({ 'argus-theme': 'daybreak' }));
  await panel.reload();
  await navigation.getByRole('button', { name: 'Settings' }).click();
  check(
    'a saved Daybreak preference leaves the panel dark after reload',
    (await panel.locator('html').evaluate((root) => getComputedStyle(root).colorScheme)) === 'dark',
  );
  check('Settings has no theme picker', (await panel.getByText(/^(Appearance|Daybreak|Nocturne)$/).count()) === 0);
  await navigation.getByRole('button', { name: 'Matches' }).click();
}

async function copyCallReceipt(home: Page, receipt: Locator) {
  await home.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(home.url()).origin });
  await receipt.getByRole('button', { name: 'Copy receipt' }).click();
  await receipt.getByText('Receipt copied.', { exact: true }).waitFor({ timeout: 5_000 });
  return home.evaluate(async () => ({
    text: await navigator.clipboard.readText(),
    types: (await navigator.clipboard.read()).flatMap(({ types }) => types),
  }));
}

async function downloadReceipt(home: Page, receipt: Locator) {
  const pending = home.waitForEvent('download', { timeout: 5_000 });
  await receipt.getByRole('button', { name: 'Download PNG' }).click();
  return pending;
}

async function checkCallReceipt(home: Page, host: Locator, target: string) {
  const receipt = host.getByRole('region', { name: 'Call receipt' });
  const sourceUrl = `https://x.com/timeline_b/status/${target}`;
  await receipt.waitFor({ timeout: 8_000 });
  check(
    'a verified contract shows the hour before a post and the live change after it',
    (await receipt.getByText('1 hour before', { exact: true }).isVisible()) &&
      (await receipt.getByText('+100%', { exact: true }).isVisible()) &&
      (await receipt.getByText('Since the post', { exact: true }).isVisible()) &&
      (await receipt.getByText('+50%', { exact: true }).isVisible()),
  );
  check(
    'the receipt links to the original post',
    (await receipt.getByRole('link', { name: 'View original post' }).getAttribute('href')) === sourceUrl,
  );

  const clipboard = await copyCallReceipt(home, receipt);
  check(
    'Copy receipt places the PNG, contract and original post link on the clipboard',
    clipboard.types.includes('image/png') && clipboard.text.includes(WIF) && clipboard.text.includes(sourceUrl),
  );

  const download = await downloadReceipt(home, receipt);
  const bytes = readFileSync(await download.path());
  check(
    'Download PNG saves the receipt as an image',
    download.suggestedFilename().endsWith('.png') &&
      bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      bytes.readUInt32BE(16) === 1200 &&
      bytes.readUInt32BE(20) === 675,
  );
  await download.saveAs(join(OUT, 'receipt-signal.png'));
  await receipt.getByRole('combobox', { name: 'Share card style' }).selectOption('sticker');
  const sticker = await downloadReceipt(home, receipt);
  const stickerBytes = readFileSync(await sticker.path());
  const stickerClipboard = await copyCallReceipt(home, receipt);
  check(
    'Sticker changes the PNG artwork and preserves the figures and the source text',
    !stickerBytes.equals(bytes) &&
      stickerBytes.subarray(0, 24).equals(bytes.subarray(0, 24)) &&
      stickerClipboard.types.includes('image/png') &&
      stickerClipboard.text === clipboard.text,
  );
  await sticker.saveAs(join(OUT, 'receipt-sticker.png'));
}

async function checkShortCallReceipt(home: Page, post: Locator) {
  await post.scrollIntoViewIfNeeded();
  const receipt = post
    .locator(`[data-argus-inline="${SHORT_HISTORY.id}"]`)
    .getByRole('region', { name: 'Call receipt' });
  await receipt.waitFor({ timeout: 8_000 });
  check(
    'a launch with four minutes of pre-post prices has a receipt with the measured window',
    (await receipt.getByText('4 min before', { exact: true }).isVisible()) &&
      (await receipt.getByText('+100%', { exact: true }).isVisible()) &&
      (await receipt.getByText(/Limited pre-post history/).isVisible()) &&
      (await receipt.getByText('1 hour before', { exact: true }).count()) === 0,
  );
  const clipboard = await copyCallReceipt(home, receipt);
  check(
    'the short-window receipt shares the measured interval, verified contract and source',
    clipboard.types.includes('image/png') &&
      clipboard.text.includes('4 min before: +100%') &&
      clipboard.text.includes('Limited pre-post history') &&
      clipboard.text.includes(JUP) &&
      clipboard.text.includes(`https://x.com/${SHORT_HISTORY.handle}/status/${SHORT_HISTORY.id}`),
  );
}

async function checkKols(card: Locator, surface: 'inline' | 'side panel') {
  const disclosure = card.locator('details.argus-kols');
  await disclosure.locator('summary').click();
  await disclosure.getByText('Holding Fixture', { exact: true }).waitFor({ timeout: 8_000 });
  const avatar = await disclosure.locator('img.argus-kol-avatar').getAttribute('src');
  check(
    `the ${surface} token view shows KOL positions with a profile, avatar, and separate PnL`,
    (await disclosure.getByRole('link', { name: '@holdingfixture' }).getAttribute('href')) ===
      'https://x.com/holdingfixture' &&
      avatar?.startsWith('data:image/webp;base64,') === true &&
      (await disclosure.getByText('Holding', { exact: true }).count()) === 1 &&
      (await disclosure.getByText('Exited', { exact: true }).count()) === 1 &&
      (await disclosure.getByText('Realized PnL', { exact: true }).count()) === 2 &&
      (await disclosure.getByText('Unrealized PnL', { exact: true }).count()) === 2 &&
      (await disclosure.getByText(/Checked 2 of 2 directory wallets/).isVisible()),
  );
  check(
    `the ${surface} token view compares both first buys with the original post`,
    (await disclosure.getByText('First buy before this post', { exact: true }).isVisible()) &&
      (await disclosure.getByText('First buy after this post', { exact: true }).isVisible()),
  );
  const track = disclosure.getByRole('button', { name: "Track Holding Fixture's wallet" });
  if (surface === 'side panel') await track.click();
  await disclosure.getByRole('button', { name: 'Tracked', exact: true }).click();
  check(
    `the ${surface} tracked filter keeps the tracked wallet visible`,
    (await track.getAttribute('aria-pressed')) === 'true' &&
      (await disclosure.getByText('Holding Fixture', { exact: true }).isVisible()) &&
      !(await disclosure.getByText('Exited Fixture', { exact: true }).isVisible()),
  );
  await disclosure.getByRole('button', { name: 'All', exact: true }).click();
}

async function checkInlinePreviews(panel: Page, home: Page, target: string, apiOrigin: string) {
  const host = home.locator(`[data-argus-inline="${target}"]`);
  const post = home.locator('article').filter({ has: home.locator(`[data-argus-btn="${target}"]`) });
  const shortPost = home.locator(`article[aria-labelledby="a${SHORT_HISTORY.id}"]`);
  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Settings' }).click();
  const setting = panel.getByRole('switch', { name: 'Inline token previews' });
  check(
    'inline previews are off before explicit opt-in',
    (await setting.getAttribute('aria-checked')) === 'false' &&
      (await home.locator('[data-argus-inline]').count()) === 0,
  );
  for (const fixture of [post, shortPost]) {
    await fixture.locator('time').evaluate((time, postedAt) => {
      time.setAttribute('datetime', new Date(postedAt).toISOString());
    }, INLINE_POSTED_AT);
  }
  await setting.click();
  await home.bringToFront();
  const trigger = host.getByLabel('$WIF token preview', { exact: true });
  await trigger.waitFor({ timeout: 10_000 });
  check(
    'the inline preview stays in its own tweet',
    (await post.locator('[data-argus-inline]').count()) === 1 &&
      (await home.locator(`[aria-labelledby="a${TIMELINE[0]!.id}"] [data-argus-inline]`).count()) === 0,
  );
  check('inline details start collapsed', !(await host.locator('.figures').isVisible()));
  if (!RECORD) {
    const inlineChart = host.locator('.plot canvas').first();
    await inlineChart.waitFor({ timeout: 8_000 });
    check('an exact contract renders an inline chart without expanding details', await inlineChart.isVisible());
    await host.getByText('Post published', { exact: true }).first().waitFor();
    check('the inline chart shows the post marker and return', await host.getByText('+50% since post').isVisible());
    await checkCallReceipt(home, host, target);
  }
  await trigger.click();
  await host.locator('.figures').waitFor();
  check('expanding in the feed shows token metrics', await host.locator('.figures').isVisible());
  check('the large artwork button is absent', (await host.getByText(/Check artwork|Find token/).count()) === 0);
  await host.getByRole('button', { name: 'Save call', exact: true }).click();
  await host.getByRole('button', { name: 'Call saved', exact: true }).waitFor();
  if (!RECORD) {
    await host.getByText('Holder profile', { exact: true }).click();
    await host.getByText('Fixture wallet', { exact: true }).waitFor({ timeout: 8_000 });
    check(
      'inline holder expansion shows the reported distribution',
      await host.getByText('21%', { exact: true }).isVisible(),
    );
    await checkKols(host, 'inline');
    await host.screenshot({ path: join(OUT, 'timeline-inline.png') });
    await panel.bringToFront();
    await checkSavedCalls(panel, target);
    await home.bringToFront();
    const saveAgain = host.getByRole('button', { name: 'Save call', exact: true });
    await saveAgain.waitFor();
    check('removing a call in the panel makes Save call available in the open X card', await saveAgain.isEnabled());
  }
  const text = post.locator('[data-testid="tweetText"]');
  await text.evaluate((node) => {
    node.textContent = 'Nothing to preview yet';
  });
  await host.waitFor({ state: 'detached' });
  check('artwork alone adds no inline control', (await host.count()) === 0);
  if (!RECORD) {
    const raw = await fetch(`${apiOrigin}/v1/inline/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        references: [],
        cashtags: ['WIF'],
        post: {
          postId: target,
          author: 'timeline_b',
          url: `https://x.com/timeline_b/status/${target}`,
        },
      }),
    }).then((response) => response.json());
    check('the cashtag fixture resolves through the real API', raw.status === 'matched' && raw.tokens[0]?.mint === WIF);
    await text.evaluate((node) => {
      const anchor = document.createElement('a');
      anchor.href = 'https://x.com/search?q=%24WIF&src=ctag';
      anchor.textContent = 'WIF';
      node.append(anchor);
    });
    await post.scrollIntoViewIfNeeded();
    await trigger.waitFor({ timeout: 8_000 });
    await host.locator('.plot canvas').waitFor({ timeout: 8_000 });
    check(
      'a cashtag chip opens the same chart without a contract in the post',
      await host.locator('.plot canvas').isVisible(),
    );
    check(
      'a cashtag-only match never shows a Call Receipt',
      (await host.getByRole('region', { name: 'Call receipt' }).count()) === 0,
    );
    await trigger.click();
    check(
      'a cashtag-only match cannot be saved as a verified call',
      (await host.getByRole('button', { name: 'Save call', exact: true }).count()) === 0,
    );
    await checkShortCallReceipt(home, shortPost);
  }
  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Settings' }).click();
  await setting.click();
  await host.waitFor({ state: 'detached', timeout: 5_000 });
  check(
    'opting out removes inline previews while keeping post shortcuts',
    (await home.locator('[data-argus-btn]').count()) === TIMELINE.length,
  );
}

async function checkSavedCalls(panel: Page, target: string) {
  const nav = panel.getByRole('navigation', { name: 'Argus navigation' });
  await nav.getByRole('button', { name: 'Matches', exact: true }).click();
  const direct = panel.locator(`[data-mint="${WIF}"]`);
  const save = direct.getByRole('button', { name: 'Save call', exact: true });
  if (await save.isVisible()) await save.click();
  await nav.getByRole('button', { name: 'Saved', exact: true }).click();
  const row = panel.locator('.saved-call').filter({ hasText: WIF });
  await row.waitFor();
  check(
    'a saved call in the feed is shared with the side panel without creating a duplicate',
    (await row.count()) === 1 &&
      (await row.getByRole('link', { name: /^Open original post/ }).getAttribute('href')) ===
        `https://x.com/timeline_b/status/${target}`,
  );
  await panel.reload();
  await nav.getByRole('button', { name: 'Saved', exact: true }).click();
  await row.waitFor();
  await panel.setViewportSize({ width: 320, height: 720 });
  const followUp = row.getByRole('button', { name: /Check price move/ });
  await followUp.click();
  await row.getByText('+50%', { exact: true }).waitFor({ timeout: 8_000 });
  check('a saved call survives reload and checks the price move at 320px', await hudFits(panel));
  await panel.screenshot({ path: join(OUT, 'panel-saved-calls.png'), fullPage: true });
  await row.getByRole('button', { name: /^Remove saved call/ }).click();
  await row.waitFor({ state: 'detached' });
  check('removing the saved call restores its empty state', await panel.getByText(/Use Save call/).isVisible());
  await panel.setViewportSize({ width: 400, height: 900 });
}

async function checkProfileTokens(home: Page) {
  await home.goto('https://x.com/Argus_Profile');
  const control = home.getByRole('button', { name: 'Check profile tokens with Argus' });
  const host = home.locator('[data-argus-profile-tokens]');
  await control.waitFor();
  check('the X profile displays a profile check and waits for a click', (await host.count()) === 0);
  if (RECORD) return;

  await control.click();
  const result = host.getByRole('region', { name: 'Argus profile tokens' });
  const chart = result.locator('figure.history canvas');
  await chart.waitFor({ timeout: 10_000 });
  const chooser = result.getByRole('combobox', { name: 'Choose profile token' });
  check(
    'the clicked profile prioritizes its bio contract and includes an independently linked token',
    (await chooser.inputValue()) === WIF &&
      (await result
        .getByText('Contract or token link from this profile’s bio or website.', { exact: true })
        .isVisible()) &&
      (
        await chooser
          .locator('option')
          .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value))
      ).join(',') === `${WIF},${JUP}`,
  );
  const belowHeader = await host.evaluate((node) => {
    const header = document.querySelector('header')?.getBoundingClientRect();
    const feed = document.querySelector('[data-profile-feed]')?.getBoundingClientRect();
    const card = node.getBoundingClientRect();
    return !!header && !!feed && card.top >= header.bottom && feed.top >= card.bottom;
  });
  check('the profile chart sits below the profile header and above its posts', belowHeader);
  check(
    'the profile uses recent prices and token controls with inline previews off',
    (await result.locator('figure.history').getAttribute('aria-label'))?.startsWith('Recent USD price history') ===
      true &&
      (await result.getByRole('group', { name: 'Trade links' }).isVisible()) &&
      (await result.getByRole('region', { name: 'Call receipt' }).count()) === 0 &&
      (await result.getByRole('button', { name: 'Save call', exact: true }).count()) === 0 &&
      (await result.getByText('Post published', { exact: true }).count()) === 0,
  );
  await chooser.selectOption(JUP);
  await result.getByText('The token listing links to this X profile.', { exact: true }).waitFor();
  await chart.waitFor();
  check(
    'switching profile matches updates the mint and keeps its chart visible',
    (await chooser.inputValue()) === JUP && (await result.getByLabel('$JUP token preview').isVisible()),
  );
  await home.setViewportSize({ width: 320, height: 720 });
  check(
    'the profile results fit a 320px viewport',
    await host.evaluate(
      (node) => node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await result.screenshot({ path: join(OUT, 'profile-token-chart.png') });
  await home.evaluate(() => {
    history.pushState({}, '', '/argus_empty');
    document.querySelector('[data-testid="UserName"]')!.textContent = '@argus_empty';
    document.querySelector('[data-testid="UserDescription"]')!.textContent = 'No contract here';
  });
  await host.waitFor({ state: 'detached' });
  await control.click();
  const empty = result.getByText('No verified tokens found for this profile.', { exact: true });
  const unavailable = result.getByText('Could not check this profile for tokens.', { exact: true });
  await empty.or(unavailable).waitFor({ timeout: 10_000 });
  check(
    'an X profile change clears the prior matches and ignores contract text in posts',
    (await result.getByRole('heading', { name: 'Tokens for @argus_empty' }).isVisible()) &&
      (await empty.isVisible()) &&
      (await chart.count()) === 0,
    await result.innerText(),
  );
  await home.setViewportSize({ width: 640, height: 700 });
}

async function checkScreening(panel: Page, x: Page, sw: Worker, tabId: number) {
  async function lookup(post: FxPost) {
    const url = `https://x.com/${post.handle}/status/${post.id}`;
    await x.goto(url);
    return (await sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [
      tabId,
      url,
    ] as const)) as TabState;
  }

  const screened = await lookup(SCREENED);
  const result = screened.result;
  check(
    'the default API accepts a contract at the real-reserve minimum and excludes a shallower one',
    screened.phase === 'done' &&
      result?.verdict === 'match' &&
      result.candidates.length === 1 &&
      result.candidates[0]?.mint === WIF &&
      result.candidates[0].screenedLiquidityUsd === 1_000 &&
      result.screening?.excluded.liquidity === 1,
    `phase=${screened.phase} verdict=${result?.verdict}`,
  );
  const navigation = panel.getByRole('navigation', { name: 'Argus navigation' });
  await navigation.getByRole('button', { name: 'Matches' }).click();
  await panel.locator('#verdict').filter({ hasText: '2 contracts in post · 1 eligible' }).waitFor();
  check(
    'Matches shows the eligible contract and withholds the shallow token’s trade links',
    (await panel.locator(`[data-mint="${WIF}"]`).isVisible()) &&
      (await panel.locator(`[data-mint="${JUP}"], a.trade-link[href*="${JUP}"]`).count()) === 0,
  );
  await navigation.getByRole('button', { name: 'Evidence' }).click();
  await panel.getByText('Search details', { exact: true }).click();
  const exclusion = panel.getByText('1 below the $1,000 liquidity minimum', { exact: true });
  await exclusion.waitFor();
  check('Evidence explains the screened exclusion', await exclusion.isVisible());
  const filtered = await lookup(FILTERED);
  await navigation.getByRole('button', { name: 'Matches' }).click();
  await panel.getByText('The named token did not pass the launch, liquidity, or risk filters.').waitFor();
  check(
    'an excluded-only post reports the contract without offering a trade',
    filtered.result?.directCheck === 'filtered' &&
      (await panel.getByRole('group', { name: 'Trade links' }).count()) === 0,
  );
}

async function main() {
  const dbDir = mkdtempSync(join(tmpdir(), 'argus-smoke-'));
  const dbPath = join(dbDir, 'smoke.sqlite');
  let api: ChildProcess | undefined;
  let context: BrowserContext | undefined;
  try {
    const initial = await startApi(dbPath, RECORD ? 'record' : 'replay', { delayMs: 1500 });
    api = initial.child;
    const port = initial.port;
    const apiOrigin = `http://127.0.0.1:${port}`;
    execFileSync(process.execPath, ['extension/build.mjs', '--test'], {
      cwd: ROOT,
      env: { ...process.env, ARGUS_SKIP_DOTENV: '1', ARGUS_API_ORIGIN: apiOrigin },
      stdio: 'inherit',
    });
    const extPath = join(ROOT, 'dist/extension-test');
    context = await chromium.launchPersistentContext('', {
      executablePath: findChrome(),
      headless: !HEADED,
      args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, '--no-first-run'],
      viewport: { width: 1100, height: 900 },
    });
    await serveX(context);
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
    const extId = new URL(sw.url()).host;
    check('extension service worker loaded', !!extId, extId);

    const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
    check('manifest has no content scripts', !('content_scripts' in manifest));
    check(
      'permissions limited',
      JSON.stringify(manifest.permissions) ===
        JSON.stringify(['activeTab', 'scripting', 'sidePanel', 'contextMenus', 'storage']),
      JSON.stringify(manifest.permissions),
    );

    const x: Page = await context.newPage();
    const postUrl = `https://x.com/argus_demo/status/${POST.id}`;
    await x.goto(postUrl);
    const tabId = await tabIdFor(sw, postUrl);
    check('x.com tab found', tabId > 0, `tab ${tabId}`);

    const home = await context.newPage();
    await home.setViewportSize({ width: 640, height: 700 });
    await home.route('https://x.com/home', (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: timelinePage(TIMELINE) }),
    );
    await home.goto('https://x.com/home');
    const homeTab = await tabIdFor(sw, 'https://x.com/home');

    const panel = await context.newPage();
    await panel.setViewportSize({ width: 400, height: 900 });
    await panel.emulateMedia({ reducedMotion: 'no-preference' });
    await panel.goto(`chrome-extension://${extId}/sidepanel.html?tab=${homeTab}`);
    await panel.locator('#api-status[data-state="online"]').waitFor();
    await checkFirstRun(panel);
    await panel.goto(`chrome-extension://${extId}/sidepanel.html?tab=${tabId}`);
    const brand = panel.locator('header.brand');
    await brand.locator('.argus-mark').waitFor();
    await brand.locator('#api-status[data-state="online"]').waitFor();
    const brandFits = await brand.evaluate((header) => {
      const bounds = header.getBoundingClientRect();
      const status = header.querySelector('#api-status')!.getBoundingClientRect();
      return bounds.height <= 56 && status.left > bounds.left + bounds.width / 2;
    });
    check(
      'the compact header shows ARGUS with the status on the right',
      brandFits && (await brand.innerText()).includes('ARGUS'),
    );

    // 1. End-to-end lookup on the post.
    const initialLookup = sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [
      tabId,
      postUrl,
    ] as const);
    await checkLoadingMark(panel);
    const state = (await initialLookup) as any;
    check('lookup finished', state.phase === 'done', `phase=${state.phase} ${state.message ?? ''}`);
    const r = state.result;
    check('extracted the focal post text', state.post?.text?.includes(WIF) && !state.post.text.includes(REPLY_MINT));
    check('quote kept separate', state.post?.quoted?.text?.includes(JUP) && !state.post.text.includes(JUP));
    check('WIF is the top candidate', r?.candidates?.[0]?.mint === WIF, r?.candidates?.[0]?.mint);
    check(
      'evidence label is "Address appears in this post."',
      r?.candidates?.[0]?.evidence?.[0]?.label === 'Address appears in this post.',
    );
    check('reply mint not reported', !JSON.stringify(r).includes(REPLY_MINT));
    check(
      'quoted mint labelled as quoted',
      r?.candidates?.some((c: any) => c.mint === JUP && c.evidence.every((e: any) => e.scope === 'quoted')),
    );
    await panel.waitForSelector('#verdict', { timeout: 5000 });
    check('the loading mark clears when results arrive', (await panel.locator('.argus-loader').count()) === 0);
    const panelText = await panel.textContent('#app');
    check('side panel shows an exact address match', !!panelText?.includes('Exact address match'));
    check('side panel shows the mint', !!panelText?.includes(WIF));
    const navigation = panel.getByRole('navigation', { name: 'Argus navigation' });
    const wifCard = panel.locator(`[data-mint="${WIF}"]`);
    const sourceBelow = await wifCard.evaluate((card) => {
      const source = document.querySelector('.source-section');
      return !!source && card.getBoundingClientRect().bottom <= source.getBoundingClientRect().top;
    });
    check('the source post is below the token result', sourceBelow);
    const trade = wifCard.getByRole('group', { name: 'Trade links' });
    const platformImages = await trade.locator('img').evaluateAll(async (elements) =>
      Promise.all(
        elements.map(async (element) => {
          const image = element as HTMLImageElement;
          await image.decode();
          const url = new URL(image.src);
          return image.naturalWidth > 0 && url.protocol === 'chrome-extension:' ? url.pathname : null;
        }),
      ),
    );
    check(
      'trade controls render the bundled platform marks',
      platformImages.join(',') === '/brands/axiom.png,/brands/gmgn.png,/brands/pumpfun.png,/brands/jupiter.png',
    );
    const wifMarket = r.candidates[0]?.market;
    const axiomAddress = wifMarket?.baseMint === WIF ? wifMarket.pairAddress : WIF;
    const links = await tradeUrls(trade);
    check(
      'token card links directly to the correct Solana mint and market',
      JSON.stringify(links) ===
        JSON.stringify([
          `https://axiom.trade/meme/${axiomAddress}?chain=sol`,
          `https://gmgn.ai/sol/token/${WIF}`,
          `https://pump.fun/coin/${WIF}`,
          `https://jup.ag/swap/SOL-${WIF}`,
        ]),
    );
    const quoted = panel.locator(`[data-mint="${JUP}"]`);
    check('the exact contract stays primary and quoted evidence starts collapsed', !(await quoted.isVisible()));
    const related = panel.getByText(/^Related evidence/);
    await related.click();
    check(
      'related tokens can be expanded to inspect their own trade links',
      (await quoted.isVisible()) && (await quoted.locator('.trade-link').count()) === 4,
    );
    await related.click();
    await checkTradeMenu(panel, trade);
    await context.route('https://gmgn.ai/sol/token/**', (route) => route.fulfill({ body: 'Trade page' }));
    await trade.getByRole('button', { name: 'More trade destinations' }).click();
    const [destination] = await Promise.all([
      context.waitForEvent('page'),
      trade.getByRole('link', { name: 'Open on GMGN' }).click(),
    ]);
    await destination.waitForURL(`https://gmgn.ai/sol/token/${WIF}`);
    check('a trade link opens in a separate tab', destination.url() === `https://gmgn.ai/sol/token/${WIF}`);
    await destination.close();
    await wifCard.getByRole('button', { name: 'Copy contract address' }).click();
    await panel.getByRole('status').filter({ hasText: 'Contract address copied' }).waitFor();
    await wifCard.getByRole('button', { name: 'Exact address match' }).click();
    check(
      'the token reason opens its own evidence',
      await panel.locator(`[data-evidence-mint="${WIF}"]`).evaluate((el) => el === document.activeElement),
    );
    check('Evidence has Copy findings', await panel.locator('#copy-findings').isVisible());
    await navigation.getByRole('button', { name: 'Settings' }).click();
    check(
      'settings retains the in-page button switch',
      (await panel.getByRole('switch', { name: 'Argus buttons on X' }).count()) === 1,
    );
    await navigation.getByRole('button', { name: 'Matches' }).click();
    for (const width of [320, 400, 500]) {
      await panel.setViewportSize({ width, height: 720 });
      check(`the HUD fits and navigation stays accessible at ${width}px`, await hudFits(panel));
    }
    await panel.setViewportSize({ width: 400, height: 900 });
    const labels = await panel.locator(`[data-mint="${WIF}"] .stat .k`).allTextContents();
    check(
      'side panel shows market cap, holders, 24h volume and token age',
      labels.length === 4 &&
        labels.includes('Market cap') &&
        labels.includes('Holders') &&
        labels.some((label) => label.startsWith('24h ')) &&
        labels.includes('Token age'),
      labels.join(', '),
    );
    if (!RECORD) {
      const stats = await panel.locator(`[data-mint="${WIF}"] .stat`).allTextContents();
      check(
        'offline results label pair volume and leave unknown token age blank',
        stats.some((stat) => stat.startsWith('24h pair vol.$')) && stats.includes('Token age—'),
        stats.join(', '),
      );
    }
    await panel.waitForTimeout(450);
    await panel.screenshot({ path: join(OUT, 'panel-explicit-mint.png'), fullPage: true });
    await checkRemovedAppearance(panel, navigation);

    // 2. Navigation during lookup: results must not land on the wrong post.
    const pending = sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [tabId, postUrl] as const);
    await new Promise((res) => setTimeout(res, 400));
    await x.goto(`https://x.com/someone/status/${OTHER.id}`);
    const after = (await pending) as any;
    const stored = await sw.evaluate((id) => chrome.storage.session.get(`tab:${id}`), tabId);
    const s2 = (stored as any)[`tab:${tabId}`];
    check(
      'navigation during lookup discards the late result',
      s2?.phase === 'stale' && !s2?.result,
      `phase=${s2?.phase}`,
    );
    check('controller did not report done', after.phase !== 'done', `phase=${after.phase}`);
    await panel.reload();
    await panel.waitForSelector('.v-stale', { timeout: 5000 });
    check(
      'side panel shows the discarded notice',
      !!(await panel.textContent('#app'))?.includes('discarded') ||
        !!(await panel.textContent('#app'))?.includes('cancelled'),
    );
    await panel.waitForTimeout(450);
    await panel.screenshot({ path: join(OUT, 'panel-navigated.png'), fullPage: true });

    // 3. API down is reported as such, not as "no match".
    await stopApi(api);
    api = undefined;
    await x.goto(postUrl);
    const down = (await sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [
      tabId,
      postUrl,
    ] as const)) as any;
    check(
      'API outage shown as unreachable',
      down.phase === 'error' && down.errorKind === 'api_unreachable',
      `${down.phase}/${down.errorKind}`,
    );
    await panel.reload();
    await panel.waitForSelector('.v-error', { timeout: 5000 });
    await panel.waitForTimeout(450);
    await panel.screenshot({ path: join(OUT, 'panel-api-down.png'), fullPage: true });

    // 4. Timeline: no post open. The toolbar flow explains what to do...
    const hs = (await sw.evaluate(([id, url]) => (globalThis as any).argusTestStart(id, url), [
      homeTab,
      'https://x.com/home',
    ] as const)) as any;
    check('timeline without a chosen post shows the guide', hs.phase === 'unsupported');
    await panel.goto(`chrome-extension://${extId}/sidepanel.html?tab=${homeTab}`);
    await panel.locator('#app[data-phase="unsupported"]').getByRole('heading', { name: 'Check an X post' }).waitFor();
    check('guide offers the in-page button switch', (await panel.locator('#inpage-switch').count()) === 1);
    await panel.waitForTimeout(450);
    await panel.screenshot({ path: join(OUT, 'panel-guide.png'), fullPage: true });

    // 5. ...and the in-page Argus button checks exactly the post it sits under.
    api = (await startApi(dbPath, RECORD ? 'record' : 'inline', { port })).child;
    const target = TIMELINE[1]!.id;
    const btnSel = `[data-argus-btn="${target}"]`;
    await home.waitForSelector(btnSel, { timeout: 8000 });
    check(
      'Argus button injected into each timeline post',
      (await home.locator('[data-argus-btn]').count()) === TIMELINE.length,
    );
    await home.locator(btnSel).scrollIntoViewIfNeeded();
    await home.screenshot({ path: join(OUT, 'timeline-button.png'), clip: { x: 0, y: 0, width: 640, height: 420 } });
    await home.click(btnSel);
    const st = await waitForLookup(
      sw,
      homeTab,
      (s) => s.postId === target && (s.phase === 'done' || s.phase === 'error'),
    );
    check(
      'in-page button lookup finished for that post',
      st?.phase === 'done' && st?.trigger === 'inpage',
      `phase=${st?.phase} post=${st?.postId} ${st?.message ?? ''}`,
    );
    check(
      'it checked the clicked post, not its neighbours',
      st?.result?.candidates?.[0]?.mint === WIF && !JSON.stringify(st?.result ?? {}).includes(REPLY_MINT),
    );
    check('page did not navigate away on click', home.url() === 'https://x.com/home');
    await panel.reload();
    await panel.waitForSelector('#verdict', { timeout: 5000 });
    await panel.waitForTimeout(450);
    await panel.screenshot({ path: join(OUT, 'panel-from-timeline.png'), fullPage: true });
    await panel.getByRole('button', { name: 'Look up again' }).click();
    const refreshed = await waitForLookup(
      sw,
      homeTab,
      (s) => s.lookupId !== st?.lookupId && s.phase !== 'extracting' && s.phase !== 'searching',
    );
    check(
      'refresh reruns the same timeline post',
      refreshed?.phase === 'done' && refreshed.trigger === 'panel' && refreshed.postId === target,
      `phase=${refreshed?.phase} trigger=${refreshed?.trigger} post=${refreshed?.postId}`,
    );
    if (!RECORD) await checkKols(panel.locator(`[data-mint="${WIF}"]`), 'side panel');
    await checkInlinePreviews(panel, home, target, apiOrigin);
    await checkProfileTokens(home);
    if (!RECORD) {
      await stopApi(api);
      api = (await startApi(dbPath, 'screened', { port })).child;
      await panel.goto(`chrome-extension://${extId}/sidepanel.html?tab=${tabId}`);
      await checkScreening(panel, x, sw, tabId);
    }
  } finally {
    try {
      await context?.close();
    } finally {
      await stopApi(api);
      rmSync(dbDir, { recursive: true, force: true });
    }
  }
  console.log(failures ? `\n${failures} smoke check(s) failed` : '\nAll smoke checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
