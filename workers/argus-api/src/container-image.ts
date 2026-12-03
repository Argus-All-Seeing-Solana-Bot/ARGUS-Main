import { ImageRejected, type ImageHashes, type ImageProcessor } from '../../../server/src/image-processing.ts';
import { waitForTask } from '../../../server/src/request-task.ts';
import { readBoundedJson } from '../../launch-watcher/src/json-response.ts';
import {
  CONTAINER_MAX_IMAGE_PIXELS,
  CONTAINER_MAX_IMAGE_RESPONSE,
  IMAGE_CONTAINER_ORIGIN,
  IMAGE_CROPS_HEADER,
  IMAGE_TYPE,
  MAX_IMAGE_PIXELS_HEADER,
  imageByteLimit,
  type ImageOperation,
} from './image-protocol.ts';

export interface ContainerImageTransport {
  fetch(request: Request): Promise<Response>;
}

const WEBP = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;
const HASH = /^[a-f0-9]{16}$/;
const EXACT = /^[a-f0-9]{64}$/;
const CROPS = new Set(['left', 'right', 'top', 'bottom', 'center-zoom']);

function webp(value: unknown): value is string {
  return typeof value === 'string' && WEBP.test(value);
}

function crop(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { name, phash, dhash } = value as Record<string, unknown>;
  return typeof name === 'string' && CROPS.has(name) && imageHash(phash) && imageHash(dhash);
}

function imageHash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value);
}

function hashes(value: unknown, maxPixels: number, postCrops: boolean): value is ImageHashes {
  if (!value || typeof value !== 'object') return false;
  const h = value as Partial<ImageHashes>;
  return (
    typeof h.width === 'number' &&
    typeof h.height === 'number' &&
    Number.isInteger(h.width) &&
    Number.isInteger(h.height) &&
    h.width > 0 &&
    h.height > 0 &&
    h.width * h.height <= maxPixels &&
    typeof h.exact === 'string' &&
    EXACT.test(h.exact) &&
    [h.phashFull, h.dhashFull, h.phashCenter, h.dhashCenter].every(imageHash) &&
    typeof h.lowDetail === 'boolean' &&
    webp(h.thumb) &&
    (h.crops === undefined || (postCrops && Array.isArray(h.crops) && h.crops.length <= 3 && h.crops.every(crop)))
  );
}

function pixelLimit(maxPixels: number): number {
  if (!Number.isSafeInteger(maxPixels) || maxPixels < 1) throw new RangeError('Invalid image pixel limit');
  return Math.min(maxPixels, CONTAINER_MAX_IMAGE_PIXELS);
}

export function containerImageProcessor(transport: ContainerImageTransport): ImageProcessor {
  async function process(
    operation: ImageOperation,
    bytes: Uint8Array,
    options: { maxPixels?: number; postCrops?: boolean; signal?: AbortSignal },
  ): Promise<unknown> {
    options.signal?.throwIfAborted();
    if (!bytes.byteLength || bytes.byteLength > imageByteLimit(operation)) {
      throw new ImageRejected('Image exceeds the allowed size or is empty');
    }
    const deadline = AbortSignal.timeout(15_000);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const headers = new Headers({ 'content-type': IMAGE_TYPE });
    if (options.maxPixels !== undefined) headers.set(MAX_IMAGE_PIXELS_HEADER, String(options.maxPixels));
    if (options.postCrops) headers.set(IMAGE_CROPS_HEADER, '1');
    const body = bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
    const request = new Request(`${IMAGE_CONTAINER_ORIGIN}/v1/${operation}`, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal,
    });
    const work = async () => {
      const response = await transport.fetch(request);
      if (signal.aborted || !response.ok) {
        await response.body?.cancel().catch(() => undefined);
        signal.throwIfAborted();
        if (response.status === 413 || response.status === 422) throw new ImageRejected('Image could not be decoded');
        throw new Error('Image processing service is unavailable');
      }
      return readBoundedJson(response, CONTAINER_MAX_IMAGE_RESPONSE);
    };
    return waitForTask(work(), signal);
  }

  async function thumbnail(
    operation: 'thumbnail' | 'avatar',
    bytes: Uint8Array,
    maxPixels?: number,
    signal?: AbortSignal,
  ) {
    const value = await process(operation, bytes, { maxPixels, signal });
    if (!webp(value)) throw new Error('Image processing service returned an invalid thumbnail');
    return value;
  }

  return {
    async hash(bytes, limits, signal) {
      const maxPixels = pixelLimit(limits.maxPixels);
      const postCrops = limits.postCrops === true;
      const value = await process('hash', bytes, { maxPixels, postCrops, signal });
      if (!hashes(value, maxPixels, postCrops)) throw new Error('Image processing service returned invalid hashes');
      return value;
    },
    avatar: (bytes, signal) => thumbnail('avatar', bytes, undefined, signal),
    thumbnail: (bytes, maxPixels, signal) => thumbnail('thumbnail', bytes, pixelLimit(maxPixels), signal),
  };
}
