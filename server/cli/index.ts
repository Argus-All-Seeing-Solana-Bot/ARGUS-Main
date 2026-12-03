// Index a list of mints and their artwork.
//
//   npm run index -- --file mints.txt              one mint per line, "#" comments allowed
//   npm run index -- --mint <MINT> [--mint <MINT>]
//   npm run index -- --discover "pepe,cat" --limit 200     candidates from DEX Screener search
//   npm run index -- --discover-latest                     newest DEX Screener token profiles
//   npm run index -- --retry-failed                       re-fetch tokens whose artwork failed
//   options: --max-age 24h (skip mints refreshed more recently; default 24h), --force, --concurrency 3
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createDeps } from '../src/app.ts';
import { discoverMints, indexMints } from '../src/indexer.ts';

const { values } = parseArgs({
  options: {
    file: { type: 'string', multiple: true },
    mint: { type: 'string', multiple: true },
    discover: { type: 'string' },
    'discover-latest': { type: 'boolean' },
    limit: { type: 'string', default: '200' },
    'max-age': { type: 'string', default: '24h' },
    force: { type: 'boolean' },
    concurrency: { type: 'string', default: '3' },
    quiet: { type: 'boolean' },
    'retry-failed': { type: 'boolean' },
  },
});

function parseAge(s: string): number {
  const m = s.match(/^(\d+)(s|m|h|d)$/);
  if (!m) throw new Error(`--max-age must look like 30m, 24h or 7d (got ${s})`);
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2] as 's' | 'm' | 'h' | 'd'];
}

const deps = createDeps();
const mints: string[] = [...(values.mint ?? [])];
for (const f of values.file ?? [])
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const t = line.replace(/#.*/, '').trim();
    if (t) mints.push(t.split(/[\s,]+/)[0]!);
  }
if (values['retry-failed']) {
  const rows = deps.store.db
    .prepare(
      "SELECT t.mint FROM tokens t WHERE t.index_status='ok' AND (EXISTS (SELECT 1 FROM artworks a WHERE a.mint=t.mint AND (a.status='failed' OR a.error IS NOT NULL)) OR NOT EXISTS (SELECT 1 FROM artworks a WHERE a.mint=t.mint))",
    )
    .all() as { mint: string }[];
  console.log(`Retrying ${rows.length} tokens with failed or missing artwork.`);
  mints.push(...rows.map((r) => r.mint));
  values.force = true;
}
const via: string[] = [];
if (values.file?.length) via.push(`file:${values.file.join(',')}`);
if (values.mint?.length) via.push('cli');
if (values.discover || values['discover-latest']) {
  const found = await discoverMints(deps, {
    searches: (values.discover ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    latest: !!values['discover-latest'],
    limit: Number(values.limit),
  });
  console.log(`Discovered ${found.length} candidate mints via DEX Screener.`);
  mints.push(...found);
  via.push('dexscreener-discovery');
}
if (!mints.length) {
  console.error('Nothing to index. Pass --file, --mint, --discover or --discover-latest.');
  process.exit(2);
}

const t0 = Date.now();
const sum = await indexMints(mints, deps, {
  maxAgeMs: values.force ? 0 : parseAge(values['max-age']!),
  discoveredVia: via.join('+') || 'cli',
  concurrency: Number(values.concurrency),
  log: values.quiet ? undefined : (l) => console.log(l),
});
const cov = deps.store.coverage();
console.log(
  `\nRequested ${sum.requested}: indexed ${sum.indexed}, skipped (fresh) ${sum.skipped}, not a mint ${sum.notMint}, failed ${sum.failed}. ` +
    `Artwork hashed ${sum.artworksHashed}, failed ${sum.artworksFailed}. ${((Date.now() - t0) / 1000).toFixed(1)} s`,
);
console.log(
  `Index now: ${cov.tokens} tokens, ${cov.tokensWithArtwork} with artwork, ${cov.artworks} artworks ${JSON.stringify(cov.artworkSources)}`,
);
deps.store.close();
