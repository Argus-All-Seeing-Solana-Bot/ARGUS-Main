// Print what the index covers: npm run coverage [-- --json]
import { createDeps } from '../src/app.ts';

const deps = createDeps();
const c = deps.store.coverage();
if (process.argv.includes('--json')) console.log(JSON.stringify(c, null, 2));
else {
  const failed = deps.store.db
    .prepare("SELECT source, COUNT(*) n, MIN(error) example FROM artworks WHERE status='failed' GROUP BY source")
    .all() as { source: string; n: number; example: string }[];
  const notMint = (deps.store.db.prepare("SELECT COUNT(*) n FROM tokens WHERE index_status='not_mint'").get() as { n: number }).n;
  const runs = deps.store.db.prepare('SELECT * FROM index_runs ORDER BY id DESC LIMIT 5').all() as Record<string, unknown>[];
  console.log(`Tokens indexed:        ${c.tokens}`);
  console.log(`  with artwork:        ${c.tokensWithArtwork}`);
  console.log(`Artworks hashed:       ${c.artworks}  ${JSON.stringify(c.artworkSources)}`);
  for (const f of failed) console.log(`Artworks failed:       ${f.n} (${f.source}), e.g. "${f.example}"`);
  console.log(`Addresses rejected:    ${notMint} (not mints)`);
  console.log(`Refreshed:             ${c.oldestRefresh ?? '-'} .. ${c.newestRefresh ?? '-'}`);
  console.log('Recent runs:');
  for (const r of runs) console.log(`  #${r.id} ${r.started_at} ${r.source}: requested ${r.requested}, indexed ${r.indexed}, skipped ${r.skipped}, failed ${r.failed}`);
}
deps.store.close();
