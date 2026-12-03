import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { ImageRejected, type ImageProcessor } from '../server/src/image-processing.ts';
import { nodeImageProcessor } from '../server/src/imaging.ts';
import { createImageServer } from '../workers/argus-api/image-container/server.ts';
import { containerImageProcessor } from '../workers/argus-api/src/container-image.ts';
import { imageContainerProxy, type ImageContainerRuntime } from '../workers/argus-api/src/image-container-proxy.ts';
import { IMAGE_CONTAINER_PORT, IMAGE_TYPE } from '../workers/argus-api/src/image-protocol.ts';
import { gate } from './helpers.ts';

const pixels = 40_000_000;

async function listenForImages(t: TestContext, images?: ImageProcessor, queueTimeoutMs?: number) {
  const server = createImageServer(images, queueTimeoutMs);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, server };
}

test('container HTTP operations reuse the native hashes and WebP resizing', async (t) => {
  const { origin } = await listenForImages(t);
  const image = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="navy"/><circle cx="70" cy="50" r="43" fill="orange"/><rect x="160" width="80" height="90" fill="green"/></svg>',
    ),
  )
    .png()
    .toBuffer();
  const client = containerImageProcessor({
    fetch(request) {
      return fetch(new Request(`${origin}${new URL(request.url).pathname}`, request));
    },
  });
  const limits = { maxPixels: pixels, postCrops: true };
  const expected = await nodeImageProcessor.hash(image, limits);
  assert.ok(expected.crops?.length);
  assert.deepEqual(await client.hash(image, limits), expected);
  assert.equal(await client.thumbnail(image, pixels), await nodeImageProcessor.thumbnail(image, pixels));
  assert.equal(await client.avatar(image), await nodeImageProcessor.avatar(image));
  await assert.rejects(client.hash(image, { maxPixels: 100 }), ImageRejected);
  await assert.rejects(client.hash(Buffer.from('not an image'), limits), ImageRejected);

  assert.equal((await fetch(`${origin}/health`)).status, 204);
  assert.equal((await fetch(`${origin}/v1/hash`)).status, 404);
  assert.equal(
    (await fetch(`${origin}/v1/avatar`, { method: 'POST', body: 'https://example.com/image.png' })).status,
    415,
  );
  assert.equal(
    (await fetch(`${origin}/v1/hash`, { method: 'POST', body: image, headers: { 'content-type': IMAGE_TYPE } })).status,
    400,
  );

  const chunked = await new Promise<number | undefined>((resolve, reject) => {
    const request = httpRequest(
      `${origin}/v1/avatar`,
      { method: 'POST', headers: { 'content-type': IMAGE_TYPE } },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    request.once('error', reject);
    request.write(Buffer.alloc(250_001));
    request.end(Buffer.alloc(250_001));
  });
  assert.equal(chunked, 413);
});

async function crowdedImageServer(t: TestContext, queueTimeoutMs?: number) {
  const first = gate();
  const second = gate();
  const busy = gate();
  const calls: number[] = [];
  let running = 0;
  let maxRunning = 0;
  t.after(() => {
    first.resolve();
    second.resolve();
  });
  const { origin, server } = await listenForImages(
    t,
    {
      ...nodeImageProcessor,
      async avatar(bytes) {
        const job = bytes[0]!;
        calls.push(job);
        maxRunning = Math.max(maxRunning, ++running);
        if (calls.length === 2) busy.resolve();
        try {
          if (job === 1) await first.promise;
          if (job === 2) await second.promise;
          return 'data:image/webp;base64,QQ==';
        } finally {
          running--;
        }
      },
    },
    queueTimeoutMs,
  );
  const submit = (job: number, signal?: AbortSignal) =>
    fetch(`${origin}/v1/avatar`, {
      method: 'POST',
      headers: { 'content-type': IMAGE_TYPE },
      body: Uint8Array.of(job),
      signal,
    });
  const started = [submit(1), submit(2)];
  await busy.promise;
  return { server, calls, submit, started, first, second, peak: () => maxRunning };
}

test('a job past the queue deadline does not decode or replay and leaves room for the next job', async (t) => {
  const { calls, first, second, started, submit, peak } = await crowdedImageServer(t, 40);
  assert.equal((await submit(3)).status, 503);
  assert.deepEqual(calls.toSorted(), [1, 2]);
  first.resolve();
  assert.equal((await started[0]!).status, 200);
  assert.equal((await submit(4)).status, 200);
  second.resolve();
  assert.equal((await started[1]!).status, 200);
  assert.deepEqual(calls.toSorted(), [1, 2, 4]);
  assert.equal(peak(), 2);
});

test('disconnecting a queued job frees its place and the bounded queue admits later jobs in order', async (t) => {
  const { server, calls, first, second, started, submit, peak } = await crowdedImageServer(t, 4_000);
  const controller = new AbortController();
  const observed = once(server, 'request');
  const cancelled = assert.rejects(submit(3, controller.signal), { name: 'AbortError' });
  const [, waitingResponse] = await observed;
  const disconnected = once(waitingResponse, 'close');
  const waiting = [];
  for (let job = 4; job <= 10; job++) {
    const queued = once(server, 'request');
    waiting.push(submit(job));
    await queued;
  }
  assert.equal((await submit(11)).status, 503);
  assert.deepEqual(calls.toSorted(), [1, 2]);

  controller.abort();
  await cancelled;
  await disconnected;
  const replacement = once(server, 'request');
  waiting.push(submit(12));
  await replacement;

  first.resolve();
  const replies = await Promise.all(waiting);
  assert.deepEqual(
    replies.map((response) => response.status),
    Array(8).fill(200),
  );
  second.resolve();
  assert.deepEqual(
    (await Promise.all(started)).map((response) => response.status),
    [200, 200],
  );
  assert.deepEqual(calls.slice(2), [4, 5, 6, 7, 8, 9, 10, 12]);
  assert.equal(peak(), 2);
});

test('container client rejects unavailable, oversized and malformed responses and abandons cancelled jobs', async () => {
  const small = Uint8Array.of(1);
  const unavailable = containerImageProcessor({ fetch: async () => new Response(null, { status: 503 }) });
  await assert.rejects(unavailable.avatar(small), /service is unavailable/);
  await assert.rejects(unavailable.avatar(new Uint8Array(500_001)), ImageRejected);

  const oversized = containerImageProcessor({ fetch: async () => Response.json('a'.repeat(65_000)) });
  await assert.rejects(oversized.avatar(small), /too large/);
  const malformed = containerImageProcessor({ fetch: async () => Response.json({ width: 1, height: 1 }) });
  await assert.rejects(malformed.hash(small, { maxPixels: pixels }), /invalid hashes/);
  await assert.rejects(malformed.avatar(small), /invalid thumbnail/);

  let observed: AbortSignal | undefined;
  let resolveResponse!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    resolveResponse = resolve;
  });
  const client = containerImageProcessor({
    fetch(request) {
      observed = request.signal;
      return pending;
    },
  });
  const controller = new AbortController();
  const result = client.avatar(small, controller.signal);
  controller.abort(new Error('request ended'));
  await assert.rejects(result, /request ended/);
  assert.equal(observed?.aborted, true);
  const late = Response.json('data:image/webp;base64,QQ==');
  resolveResponse(late);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(late.bodyUsed, true);
});

const imageRequest = (signal?: AbortSignal) =>
  new Request('http://internal/v1/avatar', { method: 'POST', body: 'bytes', signal });

test('shared Container startup survives cancellation of one request and uses a private, fixed port', async () => {
  let running = false;
  let starts = 0;
  let probes = 0;
  let operations = 0;
  const runtime: ImageContainerRuntime = {
    get running() {
      return running;
    },
    images: { base: 'test-image' },
    start(options) {
      assert.deepEqual(options, { image: 'test-image', instance: 'basic', enableInternet: false });
      starts++;
      running = true;
    },
    async setInactivityTimeout(ms) {
      assert.equal(ms, 60_000);
    },
    getTcpPort(port) {
      assert.equal(port, IMAGE_CONTAINER_PORT);
      return {
        async fetch(request) {
          const url = new URL(request.url);
          assert.equal(url.origin, 'http://argus-image');
          if (url.pathname === '/health') {
            if (++probes === 1) throw new Error('port not ready');
            return new Response(null, { status: 204 });
          }
          operations++;
          assert.equal(await request.text(), 'bytes');
          return new Response('ok');
        },
      };
    },
  };
  const proxy = imageContainerProxy(runtime);
  assert.equal((await proxy.fetch(new Request('http://internal/health'))).status, 404);
  const controller = new AbortController();
  const cancelled = proxy.fetch(imageRequest(controller.signal));
  const waiting = proxy.fetch(imageRequest());
  controller.abort();
  assert.equal((await cancelled).status, 504);
  assert.equal(await (await waiting).text(), 'ok');
  assert.equal(starts, 1);
  assert.equal(operations, 1);
});

test('Container crash and a lost job acknowledgement permit a fresh request without replaying the old job', async () => {
  let running = false;
  let starts = 0;
  let operations = 0;
  const proxy = imageContainerProxy({
    get running() {
      return running;
    },
    images: { base: 'test-image' },
    start() {
      running = true;
      starts++;
    },
    async setInactivityTimeout() {},
    getTcpPort() {
      return {
        async fetch(request) {
          if (new URL(request.url).pathname === '/health') {
            if (starts === 1) {
              running = false;
              throw new Error('crash on startup');
            }
            return new Response(null, { status: 204 });
          }
          operations++;
          if (operations === 1) {
            running = false;
            throw new Error('acknowledgement lost');
          }
          return new Response('ok');
        },
      };
    },
  });

  assert.equal((await proxy.fetch(imageRequest())).status, 503);
  assert.equal(operations, 0);
  assert.equal((await proxy.fetch(imageRequest())).status, 503);
  assert.equal(operations, 1);
  assert.equal(await (await proxy.fetch(imageRequest())).text(), 'ok');
  assert.equal(starts, 3);
  assert.equal(operations, 2);
});
