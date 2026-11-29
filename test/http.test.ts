import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LiveHttp, ProviderError, hostAllowed, redactUrl } from '../server/src/http.ts';
import { RateLimiter } from '../server/src/ratelimit.ts';
import { postImageUrl, ipfsAlternatives } from '../server/src/media.ts';

const srv = createServer((req, res) => {
  const u = new URL(req.url!, 'http://x');
  if (u.pathname === '/big-declared') return res.writeHead(200, { 'content-length': '50000000' }).end();
  if (u.pathname === '/big-chunked') {
    res.writeHead(200, { 'content-type': 'image/png' });
    const chunk = Buffer.alloc(64 * 1024, 1);
    let n = 0;
    const iv = setInterval(() => {
      if (n++ > 40 || res.destroyed) return clearInterval(iv), res.end();
      res.write(chunk);
    }, 1);
    return;
  }
  if (u.pathname === '/redirect-out') return res.writeHead(302, { location: 'https://evil.example/x' }).end();
  if (u.pathname === '/redirect-in') return res.writeHead(302, { location: '/ok' }).end();
  if (u.pathname === '/slow') return setTimeout(() => res.end('late'), 2000);
  res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
after(() => srv.close());

const http = new LiveHttp();
const req = (path: string, extra: object = {}) => http.request({ url: base + path, provider: 'test', maxBytes: 1_000_000, timeoutMs: 1000, allowHosts: ['127.0.0.1'], ...extra });

test('allowlisted host and same-host redirects work', async () => {
  assert.equal((await req('/ok')).body.toString(), 'ok');
  assert.equal((await req('/redirect-in')).body.toString(), 'ok');
});

test('hosts outside the allowlist are refused, including via redirect', async () => {
  await assert.rejects(http.request({ url: 'https://example.com/', provider: 't', maxBytes: 10, timeoutMs: 100, allowHosts: ['pbs.twimg.com'] }), (e: ProviderError) => e.kind === 'blocked_host');
  await assert.rejects(req('/redirect-out'), (e: ProviderError) => e.kind === 'blocked_host');
  await assert.rejects(http.request({ url: 'http://pbs.twimg.com/media/x', provider: 't', maxBytes: 10, timeoutMs: 100, allowHosts: ['pbs.twimg.com'] }), /Only https/);
});

test('downloads are size-bounded whether or not the size is declared', async () => {
  await assert.rejects(req('/big-declared'), (e: ProviderError) => e.kind === 'too_large');
  await assert.rejects(req('/big-chunked'), (e: ProviderError) => e.kind === 'too_large');
});

test('requests time out', async () => {
  await assert.rejects(req('/slow', { timeoutMs: 200 }), (e: ProviderError) => e.kind === 'timeout');
});

test('wildcard host rules match subdomains only', () => {
  assert.ok(hostAllowed('abc.mypinata.cloud', ['*.mypinata.cloud']));
  assert.ok(!hostAllowed('mypinata.cloud.evil.com', ['*.mypinata.cloud']));
  assert.ok(!hostAllowed('evilmypinata.cloud', ['*.mypinata.cloud']));
});

test('RPC credentials are redacted', () => {
  assert.equal(redactUrl('https://mainnet.helius-rpc.com/?api-key=secret'), 'https://mainnet.helius-rpc.com/?api-key=REDACTED');
});

test('rate limiter spaces requests and refuses waits beyond the budget', async () => {
  const l = new RateLimiter('t', 10, 1);
  const t0 = Date.now();
  await l.acquire();
  await l.acquire();
  await l.acquire();
  assert.ok(Date.now() - t0 >= 150);
  l.pause(5_000);
  await assert.rejects(l.acquire(100), /rate limit/);
});

test('only attached X media is fetched, at a bounded size', () => {
  assert.equal(postImageUrl('https://pbs.twimg.com/media/GabC1?format=jpg&name=small'), 'https://pbs.twimg.com/media/GabC1?format=jpg&name=large');
  assert.equal(postImageUrl('https://pbs.twimg.com/media/GabC1.png'), 'https://pbs.twimg.com/media/GabC1?format=png&name=large');
  assert.equal(postImageUrl('https://pbs.twimg.com/profile_images/1/x_normal.jpg'), null);
  assert.equal(postImageUrl('https://evil.com/media/x'), null);
  assert.ok(postImageUrl('https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg'));
});

test('IPFS URLs get gateway alternatives', () => {
  const alts = ipfsAlternatives('https://ipfs.io/ipfs/bafkreihwqhounu3cdwgvk2gc2dqcinpntlccbo3xcy4xuerd24yndldl5q');
  assert.ok(alts.length > 2);
  assert.ok(alts.every((a) => a.endsWith('/ipfs/bafkreihwqhounu3cdwgvk2gc2dqcinpntlccbo3xcy4xuerd24yndldl5q')));
  const sub = ipfsAlternatives('https://bafkreihwqhounu3cdwgvk2gc2dqcinpntlccbo3xcy4xuerd24yndldl5q.ipfs.nftstorage.link');
  assert.ok(sub[1]!.includes('/ipfs/bafkrei'));
  assert.deepEqual(ipfsAlternatives('https://cdn.dexscreener.com/a.png'), ['https://cdn.dexscreener.com/a.png']);
});
