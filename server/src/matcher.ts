import type { ArtworkRow } from './db.ts';
import { hamming, type ImageHashes } from './imaging.ts';

/**
 * Matching thresholds. Frozen before the held-out evaluation was run; see
 * eval/README.md for how they were chosen (dev split + synthetic transforms).
 */
export const THRESHOLDS = {
  /** Max pHash distance (of 64 bits) for "similar artwork". */
  phash: Number(process.env.ARGUS_PHASH_MAX ?? 10),
  /** The same variant pair must also agree on the gradient hash. */
  dhash: Number(process.env.ARGUS_DHASH_MAX ?? 14),
};

export interface ArtworkMatch {
  artwork: ArtworkRow;
  kind: 'same' | 'similar';
  phashDistance: number;
  dhashDistance: number;
  variant: string;
}

type Variant = { name: string; p: string; d: string };
function variants(h: { phashFull: string | null; dhashFull: string | null; phashCenter: string | null; dhashCenter: string | null }): Variant[] {
  const out: Variant[] = [];
  if (h.phashFull && h.dhashFull) out.push({ name: 'full', p: h.phashFull, d: h.dhashFull });
  if (h.phashCenter && h.dhashCenter) out.push({ name: 'center', p: h.phashCenter, d: h.dhashCenter });
  return out;
}

export function matchArtwork(img: ImageHashes, index: ArtworkRow[]): ArtworkMatch[] {
  const mine = variants(img);
  const out: ArtworkMatch[] = [];
  for (const a of index) {
    if (a.exact_sha && a.exact_sha === img.exact) {
      out.push({ artwork: a, kind: 'same', phashDistance: 0, dhashDistance: 0, variant: 'exact' });
      continue;
    }
    if (img.lowDetail || a.low_detail) continue;
    let best: { p: number; d: number; v: string } | null = null;
    for (const x of mine)
      for (const y of variants({ phashFull: a.phash_full, dhashFull: a.dhash_full, phashCenter: a.phash_center, dhashCenter: a.dhash_center })) {
        const p = hamming(x.p, y.p);
        const d = hamming(x.d, y.d);
        if (p <= THRESHOLDS.phash && d <= THRESHOLDS.dhash && (!best || p + d < best.p + best.d)) best = { p, d, v: `${x.name}/${y.name}` };
      }
    if (best) out.push({ artwork: a, kind: 'similar', phashDistance: best.p, dhashDistance: best.d, variant: best.v });
  }
  return out.sort((a, b) => a.phashDistance + a.dhashDistance - (b.phashDistance + b.dhashDistance));
}
