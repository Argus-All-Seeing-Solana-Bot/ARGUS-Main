import { closeSync, openSync, rmSync, writeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tokenSocialLinks } from '../server/src/store-types.ts';
import { encodedLinks } from '../workers/argus-api/src/d1-store-links.ts';

const MAX_SQL_BYTES = 100_000;

const TABLES = {
  tokens: [
    'mint',
    'program',
    'name',
    'symbol',
    'decimals',
    'metadata_uri',
    'metadata_source',
    'index_status',
    'index_error',
    'discovered_via',
    'first_indexed_at',
    'refreshed_at',
    'social_links',
    'description',
    'launch_created_at',
    'launch_logo',
  ],
  artworks: [
    'id',
    'mint',
    'source',
    'url',
    'status',
    'error',
    'width',
    'height',
    'exact_sha',
    'phash_full',
    'dhash_full',
    'phash_center',
    'dhash_center',
    'low_detail',
    'thumb',
    'fetched_at',
  ],
  pairs: [
    'pair_address',
    'mint',
    'quote_mint',
    'quote_symbol',
    'dex_id',
    'url',
    'price_usd',
    'liquidity_usd',
    'fdv',
    'pair_created_at',
    'refreshed_at',
  ],
  token_social_sources: ['mint', 'source', 'links', 'observed_at'],
  token_post_links: ['mint', 'post_id', 'url'],
  token_profile_links: ['mint', 'handle'],
  index_runs: ['id', 'started_at', 'finished_at', 'source', 'requested', 'indexed', 'skipped', 'failed'],
} as const;

type IndexTable = keyof typeof TABLES;

function formatSql(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') {
    if (value.includes('\0')) return `CAST(X'${Buffer.from(value, 'utf8').toString('hex')}' AS TEXT)`;
    return `'${value.replaceAll("'", "''")}'`;
  }
  throw new Error('Unsupported value in the Argus index');
}

function rowInsert(table: IndexTable, row: Record<string, unknown>, columns: readonly string[]) {
  if (table === 'tokens' && typeof row.discovered_via === 'string' && row.discovered_via.startsWith('file:')) {
    row.discovered_via = 'file';
  }
  if (table === 'index_runs' && typeof row.source === 'string' && row.source.startsWith('file:')) {
    row.source = 'file';
  }
  const values = columns.map((column) => row[column]);
  if (table === 'token_social_sources') {
    const [links, posts, profiles] = encodedLinks(tokenSocialLinks({ social_links: row.links as string }));
    return `INSERT INTO ${table} (${[...columns, 'post_links', 'profile_handles'].join(',')}) VALUES (${[
      ...values.slice(0, 2),
      links,
      values[3],
      posts,
      profiles,
    ]
      .map(formatSql)
      .join(',')});\n`;
  }
  return `INSERT INTO ${table} (${columns.join(',')}) VALUES (${values.map(formatSql).join(',')});\n`;
}

export function exportD1Index(input: string, output: string) {
  const database = new DatabaseSync(input, { readOnly: true });
  let file: number | undefined;
  let complete = false;
  try {
    file = openSync(output, 'wx', 0o600);
    database.exec('PRAGMA busy_timeout = 5000; BEGIN');
    writeSync(file, '-- Argus index snapshot for an empty, migrated D1 database.\n');
    const counts = {} as Record<IndexTable, number>;
    for (const table of Object.keys(TABLES) as IndexTable[]) {
      const columns = TABLES[table];
      counts[table] = 0;
      for (const row of database.prepare(`SELECT ${columns.join(',')} FROM ${table}`).iterate()) {
        const statement = rowInsert(table, row, columns);
        if (Buffer.byteLength(statement) > MAX_SQL_BYTES) {
          throw new Error(`An exported row in ${table} exceeds the 100 KB D1 statement limit`);
        }
        writeSync(file, statement);
        counts[table]++;
      }
    }
    database.exec('COMMIT');
    complete = true;
    return counts;
  } finally {
    database.close();
    if (file !== undefined) {
      closeSync(file);
      if (!complete) rmSync(output);
    }
  }
}

if (import.meta.main) {
  const [, , input, output, ...extras] = process.argv;
  if (!input || !output || extras.length) {
    console.error('Usage: node scripts/export-d1-index.ts SOURCE_SQLITE OUTPUT_SQL');
    process.exitCode = 1;
  } else {
    try {
      console.log(JSON.stringify(exportD1Index(input, output)));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Index export failed');
      process.exitCode = 1;
    }
  }
}
