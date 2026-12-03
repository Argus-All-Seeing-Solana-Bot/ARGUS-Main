import { decodeAvatar } from '../../../shared/kol-avatar.ts';
import { MAX_KOL_DIRECTORY_ENTRIES, parseKolIdentity } from '../../../shared/kol-identity.ts';
import type { KolIdentity } from '../../../shared/types.ts';
import { readBoundedJson, ResponseTooLarge } from '../../launch-watcher/src/json-response.ts';

type Value = string | number | null;
interface Statement {
  bind(...values: Value[]): Statement;
  all<T>(): Promise<{ success: boolean; results: T[] }>;
}

export interface DirectoryDb {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<{ success: boolean }[]>;
}

const MAX_IMPORT_BYTES = 2_000_000;
const ROWS_PER_STATEMENT = 12;
const UPSERT_FIELDS = '(wallet, name, x_handle, avatar_url, source, updated_at, avatar_data, avatar_version)';
const CHECK_CAPACITY = `INSERT INTO kol_roster_capacity(id, wallet_count)
  VALUES (1, (SELECT COUNT(*) FROM kols))
  ON CONFLICT(id) DO UPDATE SET wallet_count = excluded.wallet_count`;

export class InputError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function importRows(raw: unknown) {
  if (!raw || typeof raw !== 'object') throw new InputError('Provide a source and a KOL roster');
  const { source, kols } = raw as Record<string, unknown>;
  if (typeof source !== 'string' || !source.trim() || source.length > 200 || /[\x00-\x1f\x7f]/.test(source)) {
    throw new InputError('Provide an authorized roster source');
  }
  if (!Array.isArray(kols) || !kols.length || kols.length > MAX_KOL_DIRECTORY_ENTRIES) {
    throw new InputError(`Provide between 1 and ${MAX_KOL_DIRECTORY_ENTRIES} KOLs`);
  }
  const wallets = new Set<string>();
  const identities = kols.map((raw, index) => {
    const identity = parseKolIdentity(raw);
    if (!identity) throw new InputError(`Invalid KOL at position ${index + 1}`);
    const avatarData: unknown = (raw as Record<string, unknown>).avatarData ?? null;
    if (avatarData !== null && (typeof avatarData !== 'string' || !decodeAvatar(avatarData))) {
      throw new InputError(`Invalid avatar at position ${index + 1}`);
    }
    if (wallets.has(identity.wallet)) throw new InputError(`Duplicate wallet at position ${index + 1}`);
    wallets.add(identity.wallet);
    return { ...identity, avatarData };
  });
  return { source: source.trim(), identities };
}

export async function readRosterImport(request: Request) {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new InputError('Send the roster as application/json', 415);
  }
  if (!request.body) throw new InputError('Provide a source and a KOL roster');
  let raw: unknown;
  try {
    raw = await readBoundedJson(new Response(request.body, { headers: request.headers }), MAX_IMPORT_BYTES);
  } catch (error) {
    if (error instanceof ResponseTooLarge) throw new InputError('Roster import is too large', 413);
    throw new InputError('Roster import must contain valid JSON');
  }
  return importRows(raw);
}

export async function importRoster(db: DirectoryDb, { source, identities }: ReturnType<typeof importRows>) {
  const updatedAt = new Date().toISOString();
  const avatarVersion = crypto.randomUUID();
  const statements: Statement[] = [];
  for (let offset = 0; offset < identities.length; offset += ROWS_PER_STATEMENT) {
    const rows = identities.slice(offset, offset + ROWS_PER_STATEMENT);
    const placeholders = rows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const values = rows.flatMap(({ wallet, name, xHandle, avatarUrl, avatarData }) => [
      wallet,
      name,
      xHandle,
      avatarUrl,
      source,
      updatedAt,
      avatarData,
      avatarData === null ? null : avatarVersion,
    ]);
    statements.push(
      db
        .prepare(
          `INSERT INTO kols ${UPSERT_FIELDS} VALUES ${placeholders}
        ON CONFLICT(wallet) DO UPDATE SET name = excluded.name,
          x_handle = COALESCE(excluded.x_handle, kols.x_handle),
          avatar_url = COALESCE(excluded.avatar_url, kols.avatar_url),
          avatar_data = COALESCE(excluded.avatar_data, kols.avatar_data),
          avatar_version = CASE
            WHEN excluded.avatar_data IS NOT NULL AND excluded.avatar_data IS NOT kols.avatar_data
            THEN excluded.avatar_version ELSE kols.avatar_version END,
          source = excluded.source, updated_at = excluded.updated_at`,
        )
        .bind(...values),
    );
  }
  statements.push(db.prepare(CHECK_CAPACITY));
  const replies = await db.batch(statements);
  if (replies.length !== statements.length || replies.some(({ success }) => !success)) {
    throw new Error('D1 did not confirm the whole KOL import');
  }
  return identities.length;
}

export async function readDirectory(db: DirectoryDb, origin: string) {
  const { results, success } = await db
    .prepare(
      `SELECT wallet, name, x_handle AS xHandle, avatar_url AS avatarUrl, avatar_version AS avatarVersion
    FROM kols ORDER BY wallet LIMIT ?`,
    )
    .bind(MAX_KOL_DIRECTORY_ENTRIES + 1)
    .all<KolIdentity & { avatarVersion: string | null }>();
  if (!success || results.length > MAX_KOL_DIRECTORY_ENTRIES) throw new Error('KOL directory is incomplete');
  return results.map(({ avatarVersion, ...identity }) => {
    if (avatarVersion)
      identity.avatarUrl = `${origin}/v1/kols/${identity.wallet}/avatar?v=${encodeURIComponent(avatarVersion)}`;
    return identity;
  });
}

export async function readAvatar(db: DirectoryDb, wallet: string) {
  const { results, success } = await db
    .prepare('SELECT avatar_data FROM kols WHERE wallet = ? LIMIT 1')
    .bind(wallet)
    .all<{ avatar_data: string | null }>();
  if (!success) throw new Error('KOL avatar unavailable');
  return decodeAvatar(results[0]?.avatar_data);
}
