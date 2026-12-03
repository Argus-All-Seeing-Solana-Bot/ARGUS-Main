import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const worker = join(root, 'workers', 'argus-api');
const wrangler = join(root, 'workers', 'launch-watcher', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const scratch = mkdtempSync(join(tmpdir(), 'argus-worker-smoke-'));
const fixture = join(scratch, 'project');
const config = join(fixture, 'workers', 'argus-api', 'wrangler.json');
const state = join(scratch, 'state');
const extensionOrigin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const mint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(scratch, 'wrangler.log') };
let child;

async function localAddress() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

function cli(args) {
  return execFileSync(process.execPath, [wrangler, ...args, '--config', config], { cwd: fixture, env, stdio: 'pipe' });
}

async function check(port) {
  const url = `http://127.0.0.1:${port}`;
  let health;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error('Local Cloudflare Worker exited during startup');
    health = await fetch(`${url}/v1/health`, { signal: AbortSignal.timeout(600) }).catch(() => null);
    if (health?.ok) break;
    await delay(150);
  }
  assert.ok(health?.ok, 'Local Cloudflare Worker became ready');
  assert.deepEqual(await health.json(), { ok: true, mode: 'live' });
  const response = await fetch(`${url}/v1/coverage`, { headers: { origin: extensionOrigin } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), extensionOrigin);
  assert.equal((await response.json()).tokens, 1);
  const denied = await fetch(`${url}/v1/coverage`, { headers: { origin: 'https://x.com' } });
  assert.equal(denied.status, 403);
  const chart = await fetch(`${url}/v1/profile/history?mint=${mint}`, { headers: { origin: extensionOrigin } });
  assert.equal(chart.status, 200);
  assert.deepEqual(await chart.json(), { points: [] });
  const bad = await fetch(`${url}/v1/profile/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ handle: 'not/a/profile' }),
  });
  assert.equal(bad.status, 400);
  console.log('PASS  Cloudflare Worker starts against migrated D1 and serves scoped API responses.');
}

try {
  const source = join(worker, 'wrangler.jsonc');
  const parsed = ts.parseConfigFileTextToJson(source, readFileSync(source, 'utf8'));
  if (parsed.error) throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n'));
  const { containers: _containers, $schema: _schema, ...settings } = parsed.config;
  mkdirSync(join(fixture, 'workers', 'argus-api'), { recursive: true });
  for (const dir of [
    'server/src',
    'shared',
    'workers/argus-api/src',
    'workers/argus-api/migrations',
    'workers/launch-watcher/src',
  ]) {
    cpSync(join(root, dir), join(fixture, dir), { recursive: true });
  }
  copyFileSync(join(root, 'package.json'), join(fixture, 'package.json'));
  symlinkSync(join(root, 'node_modules'), join(fixture, 'node_modules'), 'junction');
  const database = randomUUID();
  writeFileSync(
    config,
    JSON.stringify({
      ...settings,
      workers_dev: false,
      d1_databases: [{ binding: 'DB', database_name: 'argus-smoke', database_id: database }],
      vars: { ARGUS_ALLOWED_ORIGINS: extensionOrigin, MOBULA_API_KEY: '' },
    }),
    { flag: 'wx' },
  );
  cli(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state]);
  cli([
    'd1',
    'execute',
    'DB',
    '--local',
    '--persist-to',
    state,
    '--command',
    `INSERT INTO tokens (mint, index_status, first_indexed_at, refreshed_at) VALUES ('${mint}', 'ok', '2026-01-01', '2026-01-01')`,
  ]);
  const port = await localAddress();
  child = spawn(
    process.execPath,
    [
      wrangler,
      'dev',
      '--local',
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--persist-to',
      state,
      '--config',
      config,
    ],
    { cwd: fixture, env, stdio: ['ignore', 'inherit', 'inherit'] },
  );
  await check(port);
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  rmSync(scratch, { recursive: true, force: true });
}
