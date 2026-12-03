import { readFileSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createDeps } from '../server/src/app.ts';
import type { ExtractedPost } from '../shared/types.ts';
import type { EvalPost } from './collect.ts';

export const ROOT = join(import.meta.dirname, '..');
export const SNAPSHOT = join(ROOT, 'eval/index-snapshot.sqlite');
/** How many test posts have their expected tokens removed from the index ("unknown meme" cases). */
export const HELD_OUT = 10;
export const TEST_SIZE = 50;

export function loadPosts(): EvalPost[] {
  return JSON.parse(readFileSync(join(ROOT, 'eval/posts.json'), 'utf8')) as EvalPost[];
}

/** A private working copy of the frozen index so evaluation never mutates the snapshot. */
export function evalDeps(workName: string) {
  const src = existsSync(SNAPSHOT) ? SNAPSHOT : join(ROOT, 'data/eval.sqlite');
  const work = join(ROOT, 'data', `${workName}.sqlite`);
  for (const ext of ['', '-wal', '-shm']) rmSync(work + ext, { force: true });
  copyFileSync(src, work);
  // No live launch watcher here: demos and the evaluation must replay identically.
  return createDeps({
    dbPath: work,
    httpMode: 'cache',
    fixtureDir: join(ROOT, 'eval/fixtures/http'),
    watcherUrl: '',
    watcherToken: '',
    mobulaApiKey: '',
    screenTokens: false,
  });
}

export function toExtracted(p: EvalPost): ExtractedPost {
  return {
    postId: p.postId,
    url: p.url,
    author: p.author,
    text: p.text,
    links: [],
    images: p.images.map((src) => ({ src, alt: null, kind: 'photo' as const })),
    cashtags: [],
    quoted: p.quoted
      ? {
          postId: p.quoted.postId,
          author: p.quoted.author,
          text: p.quoted.text,
          links: [],
          images: p.quoted.images.map((src) => ({ src, alt: null, kind: 'photo' as const })),
          cashtags: [],
        }
      : null,
  };
}
