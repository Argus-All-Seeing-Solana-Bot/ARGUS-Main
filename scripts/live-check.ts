// Live check of the full lookup pipeline (linked posts, live discovery, Helius
// enrichment) on the demo posts, against a scratch copy of the evaluation index.
//   node scripts/live-check.ts
import { readFileSync, copyFileSync } from 'node:fs';
import { createDeps } from '../server/src/app.ts';
import { lookup } from '../server/src/lookup.ts';

const scratch = new URL(`../data/live-check-${Date.now()}.sqlite`, import.meta.url).pathname;
copyFileSync(new URL('../eval/index-snapshot.sqlite', import.meta.url).pathname, scratch);
const deps = createDeps({ dbPath: scratch, httpMode: 'live' });
const demos = JSON.parse(readFileSync(new URL('../demos/demos.json', import.meta.url), 'utf8')) as { name: string; post: { postId: string; url: string; author: string; text: string; images: string[] } }[];
for (const d of demos) {
  const p = d.post;
  const t0 = Date.now();
  const r = await lookup({ post: { postId: p.postId, url: p.url, author: p.author, text: p.text, links: [], cashtags: [], quoted: null, images: p.images.map((src) => ({ src, alt: null, kind: 'photo' as const })) } }, deps);
  console.log(`\n== ${d.name} (${Date.now() - t0} ms) ${r.verdict}: ${r.headline}`);
  console.log('   discovery:', JSON.stringify(r.discovery), '| providers:', r.providers.filter((x) => x.state !== 'not_needed').map((x) => `${x.provider}:${x.state}`).join(' '));
  for (const c of r.candidates.slice(0, 6))
    console.log(`   $${c.symbol} ${c.mint.slice(0, 8)} thumb=${c.artworkThumb ? 'yes' : 'NO'} mint=${c.mintAuthority} freeze=${c.freezeAuthority} links=${c.links.map((l) => l.label).join('|')} desc=${JSON.stringify((c.description ?? '').slice(0, 40))} ev=${c.evidence.map((e) => e.kind).join(',')}`);
  for (const c of r.conflicts) console.log('   conflict:', c);
}
console.log(`\nScratch index: ${scratch}`);
deps.store.close();
