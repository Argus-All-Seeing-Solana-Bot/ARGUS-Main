import { exactPostLinks, exactProfileHandles, INDEXED_SOURCES } from '../../../server/src/store-links.ts';
import type { LinkSnapshots } from '../../../server/src/store-types.ts';

export type SqlValue = string | number | null;
export type SqlOperation = [sql: string, ...values: SqlValue[]];

const SOURCE_ORDER =
  "CASE source WHEN 'metadata' THEN 0 WHEN 'dexscreener' THEN 1 WHEN 'launch-watcher' THEN 3 ELSE 2 END";

export function encodedLinks(links: readonly string[]) {
  const unique = [...new Set(links)];
  return [
    JSON.stringify(unique),
    JSON.stringify([...exactPostLinks(unique)]),
    JSON.stringify(exactProfileHandles(unique)),
  ] as const;
}

const SOURCE_ARRAYS = ['links', 'post_links', 'profile_handles'] as const;

// The launch-watcher only adds links. Existing values win within the same source.
function mergeWatcherArray(column: string) {
  const scalar = column !== 'post_links';
  const value = scalar ? 'value' : 'json(value)';
  const identity = scalar ? 'value' : "json_extract(value, '$[0]')";
  return `(
    WITH entries AS (
      SELECT ${value} AS item, ${identity} AS identity, 0 AS priority, key FROM json_each(token_social_sources.${column})
      UNION ALL SELECT ${value}, ${identity}, 1, key FROM json_each(excluded.${column})
    ), first_items AS (
      SELECT item, priority, key, ROW_NUMBER() OVER (PARTITION BY identity ORDER BY priority, key) AS pick
      FROM entries
    )
    SELECT json_group_array(${scalar ? 'item' : 'json(item)'})
    FROM (SELECT item FROM first_items WHERE pick = 1 ORDER BY priority, key)
  )`;
}

function writeSource(
  mint: string,
  source: string,
  links: readonly string[],
  observedAt: number,
  accumulate: boolean,
): SqlOperation {
  const authority = INDEXED_SOURCES[source as keyof typeof INDEXED_SOURCES];
  const authoritative =
    authority && !accumulate ? 'AND NOT EXISTS (SELECT 1 FROM token_social_sources WHERE mint = ? AND source = ?)' : '';
  const updateArrays = SOURCE_ARRAYS.map(
    (column) => `${column} = ${accumulate ? mergeWatcherArray(column) : `excluded.${column}`}`,
  ).join(', ');
  return [
    `INSERT INTO token_social_sources(mint, source, links, post_links, profile_handles, observed_at)
     SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tokens WHERE mint = ?) ${authoritative}
     ON CONFLICT(mint,source) DO UPDATE SET ${updateArrays},
       observed_at = MAX(token_social_sources.observed_at, excluded.observed_at)
     ${accumulate ? '' : 'WHERE excluded.observed_at >= token_social_sources.observed_at AND (excluded.observed_at <> token_social_sources.observed_at OR excluded.links <> token_social_sources.links)'}`,
    mint,
    source,
    ...encodedLinks(links),
    observedAt,
    mint,
    ...(authority && !accumulate ? [mint, authority] : []),
  ];
}

function reverseLinks(mint: string): SqlOperation[] {
  return [
    [
      `WITH ordered AS (
         SELECT value AS link, ROW_NUMBER() OVER (ORDER BY ${SOURCE_ORDER}, source, key) AS rank
         FROM token_social_sources AS s, json_each(s.links) WHERE s.mint = ?
       ), limited AS (SELECT link, MIN(rank) AS rank FROM ordered GROUP BY link ORDER BY rank LIMIT 20),
       display AS (SELECT json_group_array(link) AS value FROM limited)
       UPDATE tokens SET social_links = (SELECT value FROM display)
       WHERE mint = ? AND social_links IS NOT (SELECT value FROM display)`,
      mint,
      mint,
    ],
    [
      `DELETE FROM token_post_links
       WHERE mint = ? AND post_id NOT IN (
         SELECT json_extract(entry.value, '$[0]') FROM token_social_sources AS s, json_each(s.post_links) AS entry
         WHERE s.mint = ?
       )`,
      mint,
      mint,
    ],
    [
      `WITH posts AS (
         SELECT json_extract(entry.value, '$[0]') AS post_id, json_extract(entry.value, '$[1]') AS url,
           ROW_NUMBER() OVER (PARTITION BY json_extract(entry.value, '$[0]') ORDER BY ${SOURCE_ORDER}, source, entry.key) AS pick
         FROM token_social_sources AS s, json_each(s.post_links) AS entry WHERE s.mint = ?
       )
       INSERT INTO token_post_links(mint,post_id,url) SELECT ?,post_id,url FROM posts WHERE pick = 1
       ON CONFLICT(mint,post_id) DO UPDATE SET url = excluded.url WHERE token_post_links.url <> excluded.url`,
      mint,
      mint,
    ],
    [
      `DELETE FROM token_profile_links
       WHERE mint = ? AND handle NOT IN (
         SELECT entry.value FROM token_social_sources AS s, json_each(s.profile_handles) AS entry WHERE s.mint = ?
       )`,
      mint,
      mint,
    ],
    [
      `INSERT OR IGNORE INTO token_profile_links(mint,handle)
       SELECT ?, entry.value FROM token_social_sources AS s, json_each(s.profile_handles) AS entry WHERE s.mint = ?`,
      mint,
      mint,
    ],
  ];
}

function pruneSources(mint: string, keepIndexed: boolean): SqlOperation[] {
  const operations: SqlOperation[] = [];
  for (const [fallback, authority] of Object.entries(INDEXED_SOURCES)) {
    operations.push([
      `DELETE FROM token_social_sources WHERE mint = ? AND source = ?
       AND EXISTS (SELECT 1 FROM token_social_sources WHERE mint = ? AND source = ?)`,
      mint,
      fallback,
      mint,
      authority,
    ]);
  }
  if (!keepIndexed) {
    operations.push([
      `DELETE FROM token_social_sources WHERE mint = ? AND source = 'indexed'
       AND (SELECT COUNT(*) FROM token_social_sources WHERE mint = ? AND source IN ('dexscreener', 'metadata')) = 2`,
      mint,
      mint,
    ]);
  }
  return operations;
}

export function snapshotOperations(mint: string, snapshots: LinkSnapshots, observedAt: number): SqlOperation[] {
  const operations: SqlOperation[] = [];
  for (const [source, links] of Object.entries(snapshots)) {
    const authority = INDEXED_SOURCES[source as keyof typeof INDEXED_SOURCES];
    if (!authority || snapshots[authority] === undefined) {
      operations.push(writeSource(mint, source, links, observedAt, false));
    }
  }
  if (!operations.length) return operations;
  return [...operations, ...pruneSources(mint, snapshots.indexed !== undefined), ...reverseLinks(mint)];
}

export function watcherLinkOperations(mint: string, links: readonly string[], observedAt: number): SqlOperation[] {
  return [
    writeSource(mint, 'launch-watcher', links, observedAt, true),
    ...pruneSources(mint, false),
    ...reverseLinks(mint),
  ];
}
