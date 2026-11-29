// Builds the evaluation dataset from real public X posts.
//
// Source of posts and ground truth (independent of the image matcher):
//   a token's own on-chain metadata ("twitter" field) or its DEX Screener
//   profile links a specific X post. That post's expected mint(s) are the
//   token(s) that link it. Posts are fetched live from X's public embed
//   endpoint (cdn.syndication.twimg.com) and cached under eval/fixtures/http.
//
// Kept: posts with at least one image and no Solana address or supported
// token/pair link anywhere in their text (URLs expanded).
//
//   node eval/collect.ts [--db data/eval.sqlite]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { CachingHttp } from '../server/src/http.ts';
import { findAddressesInText, parseTokenLink } from '../shared/solana.ts';

const { values } = parseArgs({ options: { db: { type: 'string', default: 'data/eval.sqlite' } } });
const ROOT = join(import.meta.dirname, '..');
const http = new CachingHttp(join(ROOT, 'eval/fixtures/http'));
const db = new DatabaseSync(join(ROOT, values.db!), { readOnly: true });

const rows = db.prepare("SELECT mint, symbol, social_links FROM tokens WHERE index_status='ok' AND social_links LIKE '%/status/%'").all() as {
  mint: string; symbol: string | null; social_links: string;
}[];
const byPost = new Map<string, Set<string>>();
for (const r of rows)
  for (const l of JSON.parse(r.social_links) as string[]) {
    const m = l.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i)\/(?:web\/)?status\/(\d{5,25})/);
    if (m) byPost.set(m[1]!, (byPost.get(m[1]!) ?? new Set()).add(r.mint));
  }
console.log(`${rows.length} indexed tokens link ${byPost.size} distinct X posts.`);

const synToken = (id: string) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');

interface SynTweet {
  __typename?: string;
  id_str: string;
  text: string;
  created_at: string;
  user: { screen_name: string };
  entities?: { urls?: { expanded_url: string; display_url: string; url: string }[] };
  mediaDetails?: { type: string; media_url_https: string }[];
  photos?: { url: string }[];
  quoted_tweet?: SynTweet;
}

export interface EvalPost {
  postId: string;
  url: string;
  author: string;
  createdAt: string;
  text: string;
  images: string[];
  quoted: { postId: string; author: string; text: string; images: string[] } | null;
  expectedMints: string[];
  split: 'dev' | 'test';
  /** Stable pseudo-random value used for splits and held-out selection. */
  key: number;
}

const kept: EvalPost[] = [];
const withAddress: { postId: string; url: string; text: string; images: string[]; expectedMints: string[] }[] = [];
const reasons: Record<string, number> = {};
const skip = (r: string) => (reasons[r] = (reasons[r] ?? 0) + 1);

for (const [postId, mints] of byPost) {
  let tw: SynTweet;
  try {
    const res = await http.request({
      url: `https://cdn.syndication.twimg.com/tweet-result?id=${postId}&token=${synToken(postId)}&lang=en`,
      provider: 'x_syndication',
      maxBytes: 2_000_000,
      timeoutMs: 10_000,
      allowHosts: ['cdn.syndication.twimg.com'],
    });
    if (res.status !== 200 || res.body.length < 20) {
      skip(`unavailable (HTTP ${res.status})`);
      continue;
    }
    tw = JSON.parse(res.body.toString('utf8'));
  } catch (e) {
    skip(`fetch failed: ${(e as Error).message.slice(0, 40)}`);
    continue;
  }
  if (tw.__typename && tw.__typename !== 'Tweet') {
    skip(`not a public tweet (${tw.__typename})`);
    continue;
  }
  const images = (tw.mediaDetails ?? []).map((m) => m.media_url_https).filter((u) => u?.startsWith('https://pbs.twimg.com/'));
  if (!images.length) {
    skip('no image');
    continue;
  }
  const expanded = (tw.entities?.urls ?? []).map((u) => u.expanded_url);
  const fullText = [tw.text, ...expanded].join(' ');
  if (findAddressesInText(fullText).some((a) => a.valid)) {
    withAddress.push({ postId, url: `https://x.com/${tw.user.screen_name}/status/${postId}`, text: tw.text, images, expectedMints: [...mints] });
    skip('address in text');
    continue;
  }
  if (expanded.some((u) => parseTokenLink(u))) {
    skip('token link in text');
    continue;
  }
  const key = createHash('sha256').update(`argus-eval-v1:${postId}`).digest().readUInt32BE(0) / 2 ** 32;
  const q = tw.quoted_tweet;
  kept.push({
    postId,
    url: `https://x.com/${tw.user.screen_name}/status/${postId}`,
    author: tw.user.screen_name,
    createdAt: tw.created_at,
    text: tw.text,
    images: images.slice(0, 4),
    quoted: q ? { postId: q.id_str, author: q.user?.screen_name ?? '', text: q.text ?? '', images: (q.mediaDetails ?? []).map((m) => m.media_url_https) } : null,
    expectedMints: [...mints].sort(),
    split: key < 0.3 ? 'dev' : 'test',
    key,
  });
}

kept.sort((a, b) => a.key - b.key);
writeFileSync(join(ROOT, 'eval/posts.json'), JSON.stringify(kept, null, 1));
// Not part of the evaluation (they contain addresses); used by the explicit-mint demo.
writeFileSync(join(ROOT, 'demos/posts-with-address.json'), JSON.stringify(withAddress, null, 1));
console.log(`Kept ${kept.length} posts (dev ${kept.filter((p) => p.split === 'dev').length}, test ${kept.filter((p) => p.split === 'test').length}).`);
console.log('Skipped:', reasons);
