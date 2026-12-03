import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { hashImage, hamming, ImageRejected } from '../server/src/imaging.ts';
import { matchArtwork, THRESHOLDS } from '../server/src/matcher.ts';
import type { ArtworkRow } from '../server/src/db.ts';
import { logo } from './helpers.ts';

const LIM = { maxPixels: 40_000_000 };
const row = (mint: string, h: Awaited<ReturnType<typeof hashImage>>): ArtworkRow => ({
  id: 1,
  mint,
  source: 'dexscreener-icon',
  url: '',
  status: 'hashed',
  error: null,
  width: h.width,
  height: h.height,
  exact_sha: h.exact,
  phash_full: h.phashFull,
  dhash_full: h.dhashFull,
  phash_center: h.phashCenter,
  dhash_center: h.dhashCenter,
  low_detail: h.lowDetail ? 1 : 0,
  thumb: null,
  fetched_at: '',
});

test('identical pixels give the same exact hash, even re-encoded losslessly', async () => {
  const png = await logo(3);
  const a = await hashImage(png, LIM);
  const b = await hashImage(await sharp(png).png({ compressionLevel: 0 }).toBuffer(), LIM);
  const c = await hashImage(await sharp(png).webp({ lossless: true }).toBuffer(), LIM);
  assert.equal(a.exact, b.exact);
  assert.equal(a.exact, c.exact);
  const m = matchArtwork(b, [row('M', a)]);
  assert.equal(m[0]?.kind, 'same');
});

test('resized and recompressed copies are similar, not exact', async () => {
  const png = await logo(5, 512);
  const orig = await hashImage(png, LIM);
  const variants = [
    await sharp(png).resize(200).jpeg({ quality: 55 }).toBuffer(),
    await sharp(png).resize(1000).jpeg({ quality: 80 }).toBuffer(),
    await sharp(png).resize(300).webp({ quality: 40 }).toBuffer(),
  ];
  for (const v of variants) {
    const h = await hashImage(v, LIM);
    assert.notEqual(h.exact, orig.exact);
    const m = matchArtwork(h, [row('M', orig)]);
    assert.equal(m[0]?.kind, 'similar', `distance ${hamming(h.phashFull, orig.phashFull)}`);
    assert.ok(m[0]!.phashDistance <= THRESHOLDS.phash);
  }
});

test('a centre-cropped square icon matches the wide original it was cut from', async () => {
  const sq = await logo(9, 400);
  const wide = await sharp({ create: { width: 700, height: 400, channels: 3, background: '#ffffff' } })
    .composite([{ input: sq, left: 150, top: 0 }])
    .jpeg({ quality: 85 })
    .toBuffer();
  const icon = await hashImage(await sharp(sq).resize(128).png().toBuffer(), LIM);
  const post = await hashImage(wide, LIM);
  const m = matchArtwork(post, [row('M', icon)]);
  assert.equal(m[0]?.kind, 'similar');
  assert.match(m[0]!.variant, /center/);
});

test('a square token icon can match the edge of a wider post image', async () => {
  const icon = await logo(22, 300);
  const wide = await sharp({ create: { width: 900, height: 300, channels: 3, background: '#b43050' } })
    .composite([
      { input: icon, left: 0, top: 0 },
      { input: await logo(49, 300), left: 450, top: 0 },
    ])
    .jpeg({ quality: 80 })
    .toBuffer();
  const index = [row('mint', await hashImage(icon, LIM))];
  assert.equal(matchArtwork(await hashImage(wide, LIM), index).length, 0);
  const result = matchArtwork(await hashImage(wide, { ...LIM, postCrops: true }), index);
  assert.equal(result[0]?.kind, 'similar');
  assert.equal(result[0]?.variant, 'crop:left/full');
});

test('different artwork does not match', async () => {
  const idx = await Promise.all(
    [1, 2, 4, 6, 7, 8, 10, 11].map(async (s) => row(`M${s}`, await hashImage(await logo(s), LIM))),
  );
  const probe = await hashImage(
    await sharp(await logo(3))
      .jpeg({ quality: 70 })
      .toBuffer(),
    LIM,
  );
  assert.deepEqual(matchArtwork(probe, idx), []);
});

test('malformed stored perceptual hashes do not create a match', async () => {
  const image = await hashImage(await logo(3), LIM);
  const hash = '0'.repeat(16);
  const malformed = 'x'.repeat(16);
  const stored = {
    ...row('M', image),
    exact_sha: null,
    phash_full: malformed,
    dhash_full: malformed,
    phash_center: null,
    dhash_center: null,
  };
  assert.equal(hamming(hash, malformed), 64);
  assert.deepEqual(matchArtwork({ ...image, phashFull: hash, dhashFull: hash }, [stored]), []);
});

test('near-uniform images are flagged low detail and never "similar"', async () => {
  const blank = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#fafafa' } })
    .png()
    .toBuffer();
  const h = await hashImage(blank, LIM);
  assert.equal(h.lowDetail, true);
  const other = await hashImage(
    await sharp({ create: { width: 200, height: 200, channels: 3, background: '#f0f0f0' } })
      .jpeg()
      .toBuffer(),
    LIM,
  );
  assert.deepEqual(matchArtwork(other, [row('M', h)]), []);
});

test('decoding is bounded: pixel limit, non-images and SVG are rejected', async () => {
  const big = await sharp({ create: { width: 3000, height: 3000, channels: 3, background: '#123456' } })
    .png()
    .toBuffer();
  await assert.rejects(hashImage(big, { maxPixels: 4_000_000 }), ImageRejected);
  await assert.rejects(hashImage(Buffer.from('<html>not an image</html>'), LIM), ImageRejected);
  await assert.rejects(
    hashImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), LIM),
    /Unsupported image format: svg/,
  );
  // Truncated PNG
  const png = await logo(1);
  await assert.rejects(hashImage(png.subarray(0, 200), LIM), ImageRejected);
});

test('animated GIFs hash their first frame only', async () => {
  const gif = await sharp(await logo(2))
    .gif()
    .toBuffer();
  const h = await hashImage(gif, LIM);
  assert.equal(h.width, 400);
});
