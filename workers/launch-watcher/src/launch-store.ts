import { claimedStatusId } from '../../../shared/solana.ts';
import type { Launch } from './parse.ts';

const COLUMNS = [
  'mint',
  'name',
  'symbol',
  'logo',
  'description',
  'source',
  'deployer',
  'created_at',
  'metadata_uri',
  'twitter',
  'website',
  'telegram',
  'post_id',
  'recorded_at',
];
const FILLABLE = COLUMNS.slice(1, -1);

function fillValue(column: string): string {
  const original = `COALESCE(launches.${column}, excluded.${column})`;
  if (column !== 'twitter' && column !== 'website') return original;
  return `CASE WHEN launches.post_id IS NULL AND excluded.post_id IS NOT NULL THEN COALESCE(excluded.${column}, launches.${column}) ELSE ${original} END`;
}

export const UPSERT_LAUNCH = `INSERT INTO launches (${COLUMNS.join(', ')})
  VALUES (${COLUMNS.map(() => '?').join(', ')})
  ON CONFLICT(mint) DO UPDATE SET ${FILLABLE.map((c) => `${c}=${fillValue(c)}`).join(', ')}
  WHERE ${FILLABLE.map((c) => `(launches.${c} IS NULL AND excluded.${c} IS NOT NULL)`).join(' OR ')}`;

export function launchPostId(launch: Launch): string | null {
  return claimedStatusId(launch.twitter) ?? claimedStatusId(launch.website);
}

export function launchValues(launch: Launch, recordedAt: number): (string | number | null)[] {
  return [
    launch.mint,
    launch.name,
    launch.symbol,
    launch.logo,
    launch.description,
    launch.source,
    launch.deployer,
    launch.createdAt,
    launch.metadataUri,
    launch.twitter,
    launch.website,
    launch.telegram,
    launchPostId(launch),
    recordedAt,
  ];
}
