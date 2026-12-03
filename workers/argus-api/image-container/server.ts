import { createServer, type IncomingMessage } from 'node:http';
import { RequestError, clientSignal, requestUrl, sendJson } from '../../../server/src/api-request.ts';
import { ImageRejected, type ImageProcessor } from '../../../server/src/image-processing.ts';
import { nodeImageProcessor } from '../../../server/src/imaging.ts';
import {
  CONTAINER_MAX_IMAGE_PIXELS,
  IMAGE_CONTAINER_PORT,
  IMAGE_CROPS_HEADER,
  IMAGE_TYPE,
  MAX_IMAGE_PIXELS_HEADER,
  imageByteLimit,
  imageOperation,
} from '../src/image-protocol.ts';

const MAX_ACTIVE = 2;
const MAX_WAITING = 8;
const QUEUE_TIMEOUT_MS = 2000;

function imageSlots(queueTimeoutMs: number) {
  let active = 0;
  const waiters: (() => void)[] = [];

  return {
    async acquire(client: AbortSignal) {
      client.throwIfAborted();
      if (active < MAX_ACTIVE) {
        active++;
        return;
      }
      if (waiters.length >= MAX_WAITING) throw new RequestError(503, 'Image processor is busy');

      const deadline = AbortSignal.timeout(queueTimeoutMs);
      const signal = AbortSignal.any([client, deadline]);
      await new Promise<void>((resolve, reject) => {
        const admit = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          const index = waiters.indexOf(admit);
          if (index >= 0) waiters.splice(index, 1);
          signal.removeEventListener('abort', abort);
          reject(client.aborted ? client.reason : new RequestError(503, 'Image processor is busy'));
        };
        waiters.push(admit);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    },
    release() {
      const next = waiters.shift();
      if (next) next();
      else active--;
    },
  };
}

async function readImage(request: IncomingMessage, limit: number, signal: AbortSignal): Promise<Buffer> {
  if (Number(request.headers['content-length'] ?? 0) > limit) throw new RequestError(413, 'Image is too large');
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    signal.throwIfAborted();
    length += chunk.byteLength;
    if (length > limit) throw new RequestError(413, 'Image is too large');
    chunks.push(chunk);
  }
  if (!length) throw new RequestError(422, 'Missing image');
  return Buffer.concat(chunks, length);
}

function maxPixels(request: IncomingMessage): number {
  const value = request.headers[MAX_IMAGE_PIXELS_HEADER];
  const max = typeof value === 'string' && /^[1-9]\d{0,7}$/.test(value) ? Number(value) : 0;
  if (max < 1 || max > CONTAINER_MAX_IMAGE_PIXELS) throw new RequestError(400, 'Invalid image pixel limit');
  return max;
}

export function createImageServer(images: ImageProcessor = nodeImageProcessor, queueTimeoutMs = QUEUE_TIMEOUT_MS) {
  const slots = imageSlots(queueTimeoutMs);
  return createServer(
    { headersTimeout: 5_000, requestTimeout: 12_000, connectionsCheckingInterval: 1000 },
    async (request, response) => {
      try {
        const url = requestUrl(request.url);
        if (request.method === 'GET' && url.pathname === '/health' && !url.search) {
          response.writeHead(204, { 'cache-control': 'no-store' }).end();
          return;
        }
        const operation = request.method === 'POST' && !url.search ? imageOperation(url.pathname) : null;
        if (!operation) throw new RequestError(404, 'Not found');
        if (request.headers['content-type'] !== IMAGE_TYPE || request.headers['content-encoding']) {
          throw new RequestError(415, 'Expected uncompressed image bytes');
        }
        const pixels = operation === 'avatar' ? 0 : maxPixels(request);
        const crops = request.headers[IMAGE_CROPS_HEADER];
        if (crops !== undefined && (operation !== 'hash' || crops !== '1')) {
          throw new RequestError(400, 'Invalid image crop setting');
        }
        const client = clientSignal(response);
        await slots.acquire(client);
        try {
          const signal = AbortSignal.any([client, AbortSignal.timeout(12_000)]);
          signal.throwIfAborted();
          const bytes = await readImage(request, imageByteLimit(operation), signal);
          const body =
            operation === 'hash'
              ? await images.hash(bytes, { maxPixels: pixels, postCrops: crops === '1' }, signal)
              : operation === 'avatar'
                ? await images.avatar(bytes, signal)
                : await images.thumbnail(bytes, pixels, signal);
          signal.throwIfAborted();
          sendJson(response, 200, body);
        } finally {
          slots.release();
        }
      } catch (error) {
        if (response.destroyed || response.writableEnded) return;
        response.shouldKeepAlive = false;
        if (error instanceof RequestError) sendJson(response, error.status, { error: error.message });
        else if (error instanceof ImageRejected) sendJson(response, 422, { error: 'Image could not be decoded' });
        else if (error instanceof DOMException && error.name === 'TimeoutError') {
          sendJson(response, 504, { error: 'Image processing timed out' });
        } else sendJson(response, 500, { error: 'Image processing failed' });
      }
    },
  );
}

if (import.meta.main) createImageServer().listen(IMAGE_CONTAINER_PORT, '0.0.0.0');
