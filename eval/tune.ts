// Threshold study on the DEV split only (never the held-out test split).
// For every dev post image: distance to the expected token's artwork (positives)
// and the nearest distance to any other token's artwork (negatives).
//   node eval/tune.ts
import { evalDeps, loadPosts } from './common.ts';
import { hashImage, hamming } from '../server/src/imaging.ts';
import { fetchImageBytes, postImageUrl } from '../server/src/media.ts';

const deps = evalDeps('eval-tune');
const posts = loadPosts().filter((p) => p.split === 'dev');
const arts = deps.store.hashedArtworks();
const variants = (a: { phash_full: string | null; dhash_full: string | null; phash_center: string | null; dhash_center: string | null }) =>
  [[a.phash_full, a.dhash_full], [a.phash_center, a.dhash_center]].filter((v) => v[0] && v[1]) as [string, string][];

const pos: { p: number; d: number }[] = [];
const neg: { p: number; d: number }[] = [];
for (const post of posts) {
  for (const src of post.images) {
    const url = postImageUrl(src);
    if (!url) continue;
    let h;
    try {
      h = await hashImage(await fetchImageBytes(deps.http, url, 'post_images', deps.cfg.postImageHosts, deps.cfg.maxImageBytes), { maxPixels: deps.cfg.maxImagePixels });
    } catch (e) {
      console.log(`skip image ${src}: ${(e as Error).message}`);
      continue;
    }
    const mine: [string, string][] = [[h.phashFull, h.dhashFull], [h.phashCenter, h.dhashCenter]];
    let bestNeg = { p: 64, d: 64 };
    for (const a of arts) {
      let best = { p: 64, d: 64 };
      for (const [mp, md] of mine) for (const [ap, ad] of variants(a)) {
        const p = hamming(mp, ap), d = hamming(md, ad);
        if (p + d < best.p + best.d) best = { p, d };
      }
      if (post.expectedMints.includes(a.mint)) pos.push(best);
      else if (best.p + best.d < bestNeg.p + bestNeg.d) bestNeg = best;
    }
    neg.push(bestNeg);
  }
}
const hist = (xs: { p: number; d: number }[]) => {
  const out: Record<string, number> = {};
  for (const x of xs) out[String(Math.min(30, x.p)).padStart(2, '0')] = (out[String(Math.min(30, x.p)).padStart(2, '0')] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort());
};
console.log(`dev posts ${posts.length}; positive pairs ${pos.length}; images (nearest negative) ${neg.length}`);
console.log('positives  pHash distance histogram:', hist(pos));
console.log('negatives  nearest pHash distance histogram:', hist(neg));
for (const [P, D] of [[6, 10], [8, 12], [10, 14], [12, 16], [14, 18]] as const) {
  const tp = pos.filter((x) => x.p <= P && x.d <= D).length;
  const fp = neg.filter((x) => x.p <= P && x.d <= D).length;
  console.log(`pHash<=${P} & dHash<=${D}: positives caught ${tp}/${pos.length}, images with a non-expected match ${fp}/${neg.length}`);
}
