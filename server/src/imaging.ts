// Image normalisation and hashing. Post images and indexed token artwork go
// through exactly the same function so their hashes are comparable.
import sharp, { type Metadata, type OutputInfo, type Sharp } from 'sharp';
import { createHash } from 'node:crypto';
import { ImageRejected, type ImageHashes, type ImageLimits, type ImageProcessor } from './image-processing.ts';
export { hamming } from './hash-distance.ts';
export { artworkRecord, ImageRejected, type ImageHashes, type ImageLimits } from './image-processing.ts';

sharp.concurrency(2);
sharp.cache(false);

const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);
const MAX_AVATAR_PIXELS = 1_000_000;

function extraCrops(width: number, height: number) {
  const side = Math.min(width, height);
  const horizontal = width > height;
  const span = Math.max(width, height) - side;
  const square = (left: number, top: number, size: number) => ({ left, top, width: size, height: size });
  const crops = [];
  if (span >= side / 4) {
    const end = horizontal ? square(span, 0, side) : square(0, span, side);
    crops.push(
      { name: horizontal ? 'left' : 'top', region: square(0, 0, side) },
      { name: horizontal ? 'right' : 'bottom', region: end },
    );
  }
  if (side >= 96) {
    const size = Math.floor(side * 0.72);
    crops.push({
      name: 'center-zoom',
      region: square(Math.floor((width - size) / 2), Math.floor((height - size) / 2), size),
    });
  }
  return crops;
}

// Bound concurrent decodes across the whole process.
let active = 0;
const waiters: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 3) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

async function decode<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  return slot(async () => {
    signal?.throwIfAborted();
    const result = await fn();
    signal?.throwIfAborted();
    return result;
  });
}

export function hashImage(buf: Uint8Array, limits: ImageLimits, signal?: AbortSignal): Promise<ImageHashes> {
  return decode(() => hashImageInner(buf, limits), signal);
}

function webpDataUrl(bytes: Buffer): string {
  return `data:image/webp;base64,${bytes.toString('base64')}`;
}

async function imageResize(image: Sharp, side: number, quality: number): Promise<string> {
  return webpDataUrl(await image.resize(side, side, { fit: 'cover' }).webp({ quality }).toBuffer());
}

export const nodeImageProcessor: ImageProcessor = {
  hash: hashImage,
  avatar(bytes, signal) {
    return decode(async () => {
      const avatar = sharp(bytes, { limitInputPixels: MAX_AVATAR_PIXELS, pages: 1 });
      const { format } = await avatar.metadata();
      if (!format || !ALLOWED_FORMATS.has(format)) throw new ImageRejected('Unsupported avatar format');
      return imageResize(avatar.rotate(), 48, 72);
    }, signal);
  },
  thumbnail(bytes, maxPixels, signal) {
    return decode(() => imageResize(sharp(bytes, { limitInputPixels: maxPixels, pages: 1 }), 72, 70), signal);
  },
};

async function hashImageInner(buf: Uint8Array, limits: ImageLimits): Promise<ImageHashes> {
  const opts = { limitInputPixels: limits.maxPixels, failOn: 'error' as const, pages: 1, sequentialRead: true };
  let meta: Metadata;
  try {
    meta = await sharp(buf, opts).metadata();
  } catch (e) {
    throw new ImageRejected(`Not a decodable image: ${(e as Error).message}`);
  }
  if (!meta.format || !ALLOWED_FORMATS.has(meta.format))
    throw new ImageRejected(`Unsupported image format: ${meta.format ?? 'unknown'}`);
  if (!meta.width || !meta.height) throw new ImageRejected('Image has no dimensions');
  if (meta.width * meta.height > limits.maxPixels)
    throw new ImageRejected(`Image is ${meta.width}x${meta.height}; limit is ${limits.maxPixels} pixels`);

  let raw: { data: Buffer; info: OutputInfo };
  try {
    raw = await sharp(buf, opts)
      .rotate()
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch (e) {
    throw new ImageRejected(`Decode failed: ${(e as Error).message}`);
  }
  const { width, height, channels } = raw.info;
  const exact = createHash('sha256').update(`${width}x${height}x${channels}:`).update(raw.data).digest('hex');
  const src = () => sharp(raw.data, { raw: { width, height, channels } });

  const side = Math.min(width, height);
  const crop = {
    left: Math.floor((width - side) / 2),
    top: Math.floor((height - side) / 2),
    width: side,
    height: side,
  };

  const gray = async (img: Sharp, w: number, h: number) =>
    (await img.greyscale().resize(w, h, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer()) as Buffer;

  const [g32full, g32center, g9full, g9center, thumbBuf] = await Promise.all([
    gray(src(), 32, 32),
    gray(src().extract(crop), 32, 32),
    gray(src(), 9, 8),
    gray(src().extract(crop), 9, 8),
    src().resize(72, 72, { fit: 'cover' }).webp({ quality: 60 }).toBuffer(),
  ]);
  const lowDetail = stddev(g32full) < 6;
  const crops: NonNullable<ImageHashes['crops']> = [];
  if (limits.postCrops && !lowDetail) {
    for (const { name, region } of extraCrops(width, height)) {
      const small = await gray(src().extract(region), 32, 32);
      if (stddev(small) < 12) continue;
      const edges = await gray(src().extract(region), 9, 8);
      crops.push({ name, phash: phash(small), dhash: dhash(edges) });
    }
  }

  return {
    width,
    height,
    exact,
    phashFull: phash(g32full),
    dhashFull: dhash(g9full),
    phashCenter: phash(g32center),
    dhashCenter: dhash(g9center),
    lowDetail,
    ...(crops.length ? { crops } : {}),
    thumb: webpDataUrl(thumbBuf),
  };
}

const N = 32;
const COS: number[][] = Array.from({ length: 8 }, (_, u) =>
  Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N))),
);

/** DCT-II of a 32x32 grey image, low-frequency 8x8 block thresholded at its median (DC excluded). */
export function phash(gray: Buffer): string {
  // Rows: only the first 8 frequencies are needed.
  const rows: number[][] = [];
  for (let y = 0; y < N; y++) {
    const r: number[] = [];
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let x = 0; x < N; x++) s += gray[y * N + x]! * COS[u]![x]!;
      r.push(s);
    }
    rows.push(r);
  }
  const coeffs: number[] = [];
  for (let v = 0; v < 8; v++)
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let y = 0; y < N; y++) s += rows[y]![u]! * COS[v]![y]!;
      coeffs.push(s);
    }
  const ac = coeffs.slice(1).sort((a, b) => a - b);
  const median = (ac[31]! + ac[32]!) / 2;
  return bitsToHex(coeffs.map((c) => c > median));
}

/** Horizontal gradient hash over a 9x8 grey image. */
export function dhash(gray: Buffer): string {
  const bits: boolean[] = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits.push(gray[y * 9 + x]! > gray[y * 9 + x + 1]!);
  return bitsToHex(bits);
}

function bitsToHex(bits: boolean[]): string {
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) {
    const n = (bits[i] ? 8 : 0) | (bits[i + 1] ? 4 : 0) | (bits[i + 2] ? 2 : 0) | (bits[i + 3] ? 1 : 0);
    hex += n.toString(16);
  }
  return hex;
}

function stddev(b: Buffer): number {
  let s = 0;
  for (const v of b) s += v;
  const m = s / b.length;
  let q = 0;
  for (const v of b) q += (v - m) ** 2;
  return Math.sqrt(q / b.length);
}
