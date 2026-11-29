// Fetch a public X post through the embed endpoint and run the full lookup on it.
//   node scripts/try-post.ts <postId> [<postId> ...]
// Uses a working copy of the evaluation index and records responses under eval/fixtures/http.
import { CachingHttp } from '../server/src/http.ts';
import { evalDeps } from '../eval/common.ts';
import { lookup } from '../server/src/lookup.ts';

const deps = evalDeps('try-post');
const http = deps.http as CachingHttp;
const tok = (id: string) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
for (const id of process.argv.slice(2)) {
  const res = await http.request({ url: `https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${tok(id)}&lang=en`, provider: 'x_syndication', maxBytes: 2_000_000, timeoutMs: 10_000, allowHosts: ['cdn.syndication.twimg.com'] });
  const tw = JSON.parse(res.body.toString('utf8')) as { text?: string; user?: { screen_name: string }; mediaDetails?: { media_url_https: string }[] };
  if (!tw.text) {
    console.log(id, 'unavailable');
    continue;
  }
  const images = (tw.mediaDetails ?? []).map((m) => m.media_url_https);
  const r = await lookup({ post: { postId: id, url: `https://x.com/${tw.user!.screen_name}/status/${id}`, author: tw.user!.screen_name, text: tw.text, links: [], cashtags: [], quoted: null, images: images.map((src) => ({ src, alt: null, kind: 'photo' as const })) } }, deps);
  console.log(JSON.stringify({ id, author: tw.user!.screen_name, text: tw.text.slice(0, 80), images, verdict: r.verdict, candidates: r.candidates.map((c) => `${c.symbol}:${c.evidence.map((e) => e.kind).join('+')}`), discovery: r.discovery }));
}
deps.store.close();
