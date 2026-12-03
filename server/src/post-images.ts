import type { EvidenceScope, PostImageReport } from '../../shared/types.ts';
import { pool } from '../../shared/pool.ts';
import { ProviderError } from './live-http.ts';
import { ImageRejected, type ImageHashes } from './image-processing.ts';
import type { Deps } from './lookup.ts';
import { fetchImageBytes, postImageUrl } from './media.ts';
import type { Section } from './post-links.ts';

interface ScannedImage {
  report: PostImageReport;
  hash?: ImageHashes;
  providerFailed?: boolean;
}

async function postHash(deps: Deps, url: string, signal?: AbortSignal): Promise<ImageHashes> {
  const key = `posthash:crops-v1:${url}`;
  const cached = await deps.store.cacheGet<ImageHashes>(key);
  if (cached) return cached;
  const bytes = await fetchImageBytes(
    deps.http,
    url,
    'post_images',
    deps.cfg.postImageHosts,
    deps.cfg.maxImageBytes,
    signal,
  );
  const hash = await deps.images.hash(bytes, { maxPixels: deps.cfg.maxImagePixels, postCrops: true }, signal);
  await deps.store.cacheSet(key, hash, 86_400_000);
  return hash;
}

export async function scanPostImages(sections: Section[], deps: Deps, signal?: AbortSignal): Promise<ScannedImage[]> {
  const images = sections.flatMap(({ scope, s }) =>
    s.images.slice(0, deps.cfg.maxPostImages).map((img) => ({ src: img.src, scope })),
  );
  const out: ScannedImage[] = [];
  const pending = new Map<string, Promise<ImageHashes>>();
  const scan = async (src: string, scope: EvidenceScope, index: number): Promise<ScannedImage> => {
    const url = postImageUrl(src);
    if (!url)
      return { report: { index, scope, state: 'skipped', message: 'Image host is not supported.', thumb: null } };
    try {
      const request = pending.get(url) ?? postHash(deps, url, signal);
      pending.set(url, request);
      const hash = await request;
      const message = hash.lowDetail
        ? 'Too little detail for similarity matching; exact match only.'
        : `Hashed ${hash.width}×${hash.height}.`;
      return {
        report: { index, scope, state: hash.lowDetail ? 'low_detail' : 'hashed', message, thumb: hash.thumb },
        hash,
      };
    } catch (error) {
      const rejected =
        error instanceof ImageRejected ||
        (error instanceof ProviderError && ['too_large', 'blocked_host', 'bad_content'].includes(error.kind));
      return {
        report: {
          index,
          scope,
          state: 'failed',
          message: error instanceof Error ? error.message : 'Image could not be read.',
          thumb: null,
        },
        providerFailed: !rejected,
      };
    }
  };
  await pool(
    images.map((image, index) => ({ ...image, index })),
    2,
    async ({ src, scope, index }) => {
      out[index] = await scan(src, scope, index);
    },
  );
  return out;
}
