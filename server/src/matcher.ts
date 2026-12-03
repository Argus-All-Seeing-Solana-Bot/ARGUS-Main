import type { ArtworkHashes } from './db.ts';
import { hammingWords, hashWords, type HashWords } from './hash-distance.ts';
import type { ImageHashes } from './imaging.ts';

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
  artwork: ArtworkHashes;
  kind: 'same' | 'similar';
  phashDistance: number;
  dhashDistance: number;
  variant: string;
}

type Variant = { name: string; p: HashWords; d: HashWords };

function variant(name: string, phash: string | null, dhash: string | null): Variant | null {
  const p = phash && hashWords(phash);
  const d = dhash && hashWords(dhash);
  return p && d ? { name, p, d } : null;
}

function variants(h: {
  phashFull: string | null;
  dhashFull: string | null;
  phashCenter: string | null;
  dhashCenter: string | null;
}): Variant[] {
  return [variant('full', h.phashFull, h.dhashFull), variant('center', h.phashCenter, h.dhashCenter)].filter(
    (item) => item !== null,
  );
}

const artworkVariants = new WeakMap<ArtworkHashes, Variant[]>();

function variantsOf(art: ArtworkHashes): Variant[] {
  const cached = artworkVariants.get(art);
  if (cached) return cached;
  const result = variants({
    phashFull: art.phash_full,
    dhashFull: art.dhash_full,
    phashCenter: art.phash_center,
    dhashCenter: art.dhash_center,
  });
  artworkVariants.set(art, result);
  return result;
}

function nearest(post: Variant[], art: Variant[], pMax: number, dMax: number) {
  let best: { p: number; d: number; v: string } | null = null;
  for (const x of post) {
    for (const y of art) {
      const p = hammingWords(x.p, y.p);
      if (p > pMax) continue;
      const d = hammingWords(x.d, y.d);
      if (d <= dMax && (!best || p + d < best.p + best.d)) best = { p, d, v: `${x.name}/${y.name}` };
    }
  }
  return best;
}

export function matchArtwork(img: ImageHashes, index: ArtworkHashes[]): ArtworkMatch[] {
  const mine = variants(img);
  const crops = (img.crops ?? [])
    .map(({ name, phash, dhash }) => variant(`crop:${name}`, phash, dhash))
    .filter((item) => item !== null);
  const out: ArtworkMatch[] = [];
  for (const a of index) {
    if (a.exact_sha && a.exact_sha === img.exact) {
      out.push({ artwork: a, kind: 'same', phashDistance: 0, dhashDistance: 0, variant: 'exact' });
      continue;
    }
    if (img.lowDetail || a.low_detail) continue;
    const theirs = variantsOf(a);
    const best = nearest(mine, theirs, THRESHOLDS.phash, THRESHOLDS.dhash) ?? nearest(crops, theirs, 6, 8);
    if (best) out.push({ artwork: a, kind: 'similar', phashDistance: best.p, dhashDistance: best.d, variant: best.v });
  }
  return out.sort((a, b) => a.phashDistance + a.dhashDistance - (b.phashDistance + b.dhashDistance));
}
