import type { ArtworkRow } from './store-types.ts';

export interface ImageHashes {
  width: number;
  height: number;
  /** sha256 of decoded, orientation-corrected, alpha-flattened sRGB pixels. */
  exact: string;
  /** 64-bit DCT and gradient hashes of the full image and centred square. */
  phashFull: string;
  dhashFull: string;
  phashCenter: string;
  dhashCenter: string;
  crops?: { name: string; phash: string; dhash: string }[];
  /** Near-uniform pixels carry too little signal for perceptual matching. */
  lowDetail: boolean;
  thumb: string;
}

export interface ImageLimits {
  maxPixels: number;
  postCrops?: boolean;
}

export interface ImageProcessor {
  hash(bytes: Uint8Array, limits: ImageLimits, signal?: AbortSignal): Promise<ImageHashes>;
  avatar(bytes: Uint8Array, signal?: AbortSignal): Promise<string>;
  thumbnail(bytes: Uint8Array, maxPixels: number, signal?: AbortSignal): Promise<string>;
}

export class ImageRejected extends Error {}

export function artworkRecord(mint: string, source: string, url: string, h: ImageHashes): Omit<ArtworkRow, 'id'> {
  return {
    mint,
    source,
    url,
    status: h.lowDetail ? 'low_detail' : 'hashed',
    error: null,
    width: h.width,
    height: h.height,
    exact_sha: h.exact,
    phash_full: h.phashFull,
    dhash_full: h.dhashFull,
    phash_center: h.phashCenter,
    dhash_center: h.dhashCenter,
    low_detail: h.lowDetail ? 1 : 0,
    thumb: h.thumb,
    fetched_at: new Date().toISOString(),
  };
}
