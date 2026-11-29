// Image normalisation and hashing. Post images and indexed token artwork go
// through exactly the same function so their hashes are comparable.
import sharp, { type Metadata, type OutputInfo, type Sharp } from 'sharp';
import { createHash } from 'node:crypto';

sharp.concurrency(2);
sharp.cache(false);

export interface ImageHashes {
  width: number;
  height: number;
  /** sha256 over decoded, orientation-corrected, alpha-flattened sRGB pixels. Identical artwork => identical value. */
  exact: string;
  /** 64-bit DCT perceptual hash and 64-bit gradient hash, for the whole image squashed to a square... */
  phashFull: string;
  dhashFull: string;
  /** ...and for the centred square crop (token icons are usually centre-cropped squares). */
  phashCenter: string;
  dhashCenter: string;
  /** Near-uniform images (blank, solid colour) carry too little signal for perceptual matching. */
  lowDetail: boolean;
  thumb: string;
}

export class ImageRejected extends Error {}

const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);

export interface ImageLimits {
  maxPixels: number;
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

export function hashImage(buf: Buffer, limits: ImageLimits): Promise<ImageHashes> {
  return slot(() => hashImageInner(buf, limits));
}

async function hashImageInner(buf: Buffer, limits: ImageLimits): Promise<ImageHashes> {
  const opts = { limitInputPixels: limits.maxPixels, failOn: 'error' as const, pages: 1, sequentialRead: true };
  let meta: Metadata;
  try {
    meta = await sharp(buf, opts).metadata();
  } catch (e) {
    throw new ImageRejected(`Not a decodable image: ${(e as Error).message}`);
  }
  if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) throw new ImageRejected(`Unsupported image format: ${meta.format ?? 'unknown'}`);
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
  const crop = { left: Math.floor((width - side) / 2), top: Math.floor((height - side) / 2), width: side, height: side };

  const gray = async (img: Sharp, w: number, h: number) =>
    (await img.greyscale().resize(w, h, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer()) as Buffer;

  const [g32full, g32center, g9full, g9center, thumbBuf] = await Promise.all([
    gray(src(), 32, 32),
    gray(src().extract(crop), 32, 32),
    gray(src(), 9, 8),
    gray(src().extract(crop), 9, 8),
    src().resize(72, 72, { fit: 'cover' }).webp({ quality: 60 }).toBuffer(),
  ]);

  return {
    width,
    height,
    exact,
    phashFull: phash(g32full),
    dhashFull: dhash(g9full),
    phashCenter: phash(g32center),
    dhashCenter: dhash(g9center),
    lowDetail: stddev(g32full) < 6,
    thumb: `data:image/webp;base64,${thumbBuf.toString('base64')}`,
  };
}

const N = 32;
const COS: number[][] = Array.from({ length: 8 }, (_, u) => Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N))));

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

function popcount32(n: number): number {
  n = n - ((n >>> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hamming(a: string, b: string): number {
  if (a.length !== 16 || b.length !== 16) return 64;
  return (
    popcount32((parseInt(a.slice(0, 8), 16) ^ parseInt(b.slice(0, 8), 16)) >>> 0) +
    popcount32((parseInt(a.slice(8), 16) ^ parseInt(b.slice(8), 16)) >>> 0)
  );
}
