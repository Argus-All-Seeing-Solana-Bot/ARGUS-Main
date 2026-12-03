/// <reference types="chrome" />
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import type { TabState } from '../extension/src/controller.ts';
import type { ExtractedPost, LookupResult } from '../shared/types.ts';
import { findChrome } from './chrome.ts';

const ROOT = resolve(import.meta.dirname, '..');
const API = 'https://api.argus-smoke.test';
const CONSENT = 'argus-hosted-lookup-consent:v1';
const X_ORIGINS = ['https://x.com/*', 'https://twitter.com/*'];
const POST: ExtractedPost = {
  postId: '1990000000000000010',
  url: 'https://x.com/argus_fixture/status/1990000000000000010',
  author: 'argus_fixture',
  text: 'Public post consent smoke fixture',
  links: [],
  images: [],
  cashtags: [],
  quoted: null,
};
const RESULT: LookupResult = {
  postId: POST.postId,
  status: 'complete',
  verdict: 'no_reliable_match',
  headline: 'No match in the fixture',
  candidates: [],
  weakLeads: [],
  addresses: [],
  conflicts: [],
  images: [],
  providers: [],
  coverage: {
    tokens: 0,
    artworks: 0,
    tokensWithArtwork: 0,
    artworkSources: {},
    oldestRefresh: null,
    newestRefresh: null,
    lastIndexRun: null,
  },
  notes: [],
  discovery: null,
  elapsedMs: 0,
  generatedAt: '2026-01-01T00:00:00.000Z',
};

function isolatedBuild(scratch: string) {
  for (const dir of ['extension', 'shared']) cpSync(join(ROOT, dir), join(scratch, dir), { recursive: true });
  for (const file of ['package.json', 'tsconfig.base.json']) copyFileSync(join(ROOT, file), join(scratch, file));
  symlinkSync(join(ROOT, 'node_modules'), join(scratch, 'node_modules'), 'junction');
  execFileSync(process.execPath, ['extension/build.mjs', '--web-store'], {
    cwd: scratch,
    env: { ...process.env, ARGUS_SKIP_DOTENV: '1', ARGUS_API_ORIGIN: API },
    stdio: 'inherit',
  });
  return join(scratch, 'dist', 'extension-web-store');
}

async function interceptNetwork(context: BrowserContext) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  await context.route(/^https?:\/\//, async (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin === API) {
      const method = request.method();
      calls.push({ method, path: pathname, body: request.postData() === null ? null : request.postDataJSON() });
      if (method === 'GET' && pathname === '/v1/health') return route.fulfill({ json: { ok: true } });
      if (method === 'POST' && pathname === '/v1/lookup') return route.fulfill({ json: RESULT });
      return route.fulfill({ status: 404 });
    }
    if (request.url() === POST.url)
      return route.fulfill({ contentType: 'text/html', body: '<title>Fixture X post</title>' });
    return route.abort();
  });
  return calls;
}

async function verifyExtensionPermissions(worker: Worker) {
  const state = await worker.evaluate(async () => ({
    manifest: chrome.runtime.getManifest(),
    grants: (await chrome.permissions.getAll()).origins ?? [],
    scripts: await chrome.scripting.getRegisteredContentScripts(),
    testHook: 'argusTestStart' in globalThis,
  }));
  assert.deepEqual(state.manifest.host_permissions, [`${API}/*`]);
  assert.deepEqual(state.manifest.optional_host_permissions, X_ORIGINS);
  assert.deepEqual(state.grants, [`${API}/*`]);
  assert.deepEqual(state.scripts, []);
  assert.equal(state.testHook, false);
}

async function replaceNativeTabReads(worker: Worker, tabId: number) {
  // The smoke test cannot click Chrome's toolbar to get activeTab access.
  await worker.evaluate(
    ({ tabId, post }) => {
      const scripting = chrome.scripting as {
        executeScript: (
          injection: chrome.scripting.ScriptInjection<unknown[], unknown>,
        ) => Promise<chrome.scripting.InjectionResult<unknown>[]>;
      };
      const smoke = globalThis as typeof globalThis & { argusSmokeNativeReads: number };
      smoke.argusSmokeNativeReads = 0;
      const execute = scripting.executeScript.bind(scripting);
      scripting.executeScript = (injection) => {
        if (injection.target.tabId !== tabId) return execute(injection);
        smoke.argusSmokeNativeReads++;
        const result = 'args' in injection && injection.args?.length ? { ok: true, post } : post.url;
        return Promise.resolve([{ documentId: 'smoke-fixture', frameId: 0, result }]);
      };
    },
    { tabId, post: POST },
  );
}

const nativeReadCount = (worker: Worker) =>
  worker.evaluate(() => (globalThis as typeof globalThis & { argusSmokeNativeReads: number }).argusSmokeNativeReads);

async function waitForConsent(panel: Page) {
  await panel.getByRole('heading', { name: 'Enable Argus lookups' }).waitFor();
  await panel.getByText('Lookups off', { exact: true }).waitFor();
  assert.equal(await panel.locator('#navigation').isVisible(), false);
}

const relookup = (panel: Page, tabId: number) =>
  panel.evaluate((id) => chrome.runtime.sendMessage({ type: 'relookup', tabId: id }), tabId) as Promise<{
    ok: boolean;
  }>;

const storage = (panel: Page) =>
  panel.evaluate((key) => chrome.storage.local.get(key), CONSENT) as Promise<Record<string, unknown>>;

async function verifyConsent(context: BrowserContext) {
  context.setDefaultTimeout(10_000);
  const calls = await interceptNetwork(context);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
  await verifyExtensionPermissions(worker);
  const origin = `chrome-extension://${new URL(worker.url()).host}`;
  const x = await context.newPage();
  await x.goto(POST.url);
  await x.bringToFront();
  const tabId = await worker.evaluate(
    async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  );
  assert.ok(tabId !== undefined, 'Chrome must have a fixture X tab');
  await replaceNativeTabReads(worker, tabId);
  const panel = await context.newPage();
  await panel.goto(`${origin}/sidepanel.html`);

  await waitForConsent(panel);
  assert.equal((await storage(panel))[CONSENT], undefined);
  assert.match(
    (await panel.locator('[aria-labelledby="lookup-access-title"]').textContent()) ?? '',
    /post.*text.*links.*image URLs/,
  );
  assert.equal((await relookup(panel, tabId)).ok, false);
  const enable = await context.newPage();
  await enable.goto(`${origin}/enable.html`);
  await enable.getByText('Enable lookups in the Argus side panel first.').waitFor();
  assert.equal(await enable.locator('#allow').isEnabled(), false);
  assert.equal(await nativeReadCount(worker), 0);
  assert.deepEqual(calls, [], 'Clean install must send no traffic to the hosted API');

  await panel.evaluate((key) => chrome.storage.local.set({ [key]: 'https://old-api.argus-smoke.test' }), CONSENT);
  await panel.reload();
  await waitForConsent(panel);
  assert.equal((await relookup(panel, tabId)).ok, false);
  assert.equal(await nativeReadCount(worker), 0);
  assert.deepEqual(calls, [], 'An earlier API origin needs fresh consent');

  await panel.getByRole('button', { name: 'Enable lookups', exact: true }).click();
  await panel.getByText('Connected', { exact: true }).waitFor();
  assert.equal((await storage(panel))[CONSENT], API);
  await verifyExtensionPermissions(worker);
  await enable.reload();
  await enable.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#allow')?.disabled);
  assert.equal((await relookup(panel, tabId)).ok, true);
  const readsAfterLookup = await nativeReadCount(worker);
  assert.ok(readsAfterLookup > 0, 'An allowed lookup must read the selected post');
  const state = await worker.evaluate(async (id) => {
    const key = `tab:${id}`;
    return (await chrome.storage.session.get(key))[key] as TabState;
  }, tabId);
  assert.equal(state.phase, 'done');
  assert.deepEqual(state.result, RESULT);
  assert.deepEqual(
    calls.filter(({ path }) => path !== '/v1/health'),
    [{ method: 'POST', path: '/v1/lookup', body: { post: POST } }],
  );

  await panel.reload();
  await panel.getByText('Connected', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Settings', exact: true }).click();
  await panel.getByRole('button', { name: 'Turn off lookups', exact: true }).click();
  await waitForConsent(panel);
  assert.equal((await storage(panel))[CONSENT], undefined);
  const prior = calls.length;
  assert.equal((await relookup(panel, tabId)).ok, false);
  assert.equal(await nativeReadCount(worker), readsAfterLookup);
  await panel.reload();
  await waitForConsent(panel);
  assert.equal(calls.length, prior, 'Revoked consent must stop hosted requests');
  await verifyExtensionPermissions(worker);
}

const scratch = mkdtempSync(join(tmpdir(), 'argus-web-store-smoke-'));
let context: BrowserContext | undefined;
try {
  const extension = isolatedBuild(scratch);
  context = await chromium.launchPersistentContext(join(scratch, 'profile'), {
    executablePath: findChrome(),
    headless: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--no-proxy-server',
    ],
  });
  await verifyConsent(context);
  console.log('PASS  Web Store build keeps X optional and sends lookups only with hosted consent.');
} finally {
  try {
    await context?.close();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
