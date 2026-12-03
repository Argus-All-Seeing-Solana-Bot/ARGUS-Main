import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseEnv } from 'node:util';
import sharp from 'sharp';
import { MAX_KOL_DIRECTORY_ENTRIES, parseKolIdentity } from '../shared/kol-identity.ts';
import { pool } from '../shared/pool.ts';
import type { KolIdentity } from '../shared/types.ts';

const MAX_FILE_BYTES = 2_000_000;
const MAX_THUMBNAIL_BYTES = 8_192;
const THUMBNAIL_FORMATS = new Set(['png', 'jpeg', 'webp', 'gif', 'avif', 'heif']);
type ImportRow = KolIdentity & { avatarData?: string };

function fileInside(folder: string, value: string) {
  const file = realpathSync(resolve(folder, value));
  const path = relative(folder, file);
  if (!path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error('Avatar paths must stay inside the roster folder');
  }
  const info = statSync(file);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Avatar file is invalid or too large');
  return file;
}

async function avatarData(path: string) {
  const image = sharp(path, { limitInputPixels: 6_000_000, pages: 1 });
  if (!THUMBNAIL_FORMATS.has((await image.metadata()).format ?? '')) throw new Error('Unsupported avatar format');
  const thumb = await image.rotate().resize(48, 48, { fit: 'cover' }).webp({ quality: 72 }).toBuffer();
  const data = `data:image/webp;base64,${thumb.toString('base64')}`;
  if (data.length > MAX_THUMBNAIL_BYTES) throw new Error('Resized avatar exceeds the directory limit');
  return data;
}

async function prepare(file: string) {
  const input = realpathSync(file);
  const folder = dirname(input);
  if (statSync(input).size > MAX_FILE_BYTES) throw new Error('Roster file is too large');
  const source: unknown = JSON.parse(readFileSync(input, 'utf8'));
  if (!Array.isArray(source) || source.length === 0 || source.length > MAX_KOL_DIRECTORY_ENTRIES) {
    throw new Error(`Provide a JSON array with 1 to ${MAX_KOL_DIRECTORY_ENTRIES} wallets`);
  }
  const wallets = new Set<string>();
  const entries = source.map((value, i) => {
    const row = value as Record<string, unknown> | null;
    const identity = parseKolIdentity({
      wallet: row?.wallet,
      name: row?.name,
      xHandle: row?.xHandle ?? row?.x_handle,
      avatarUrl: row?.avatarUrl ?? row?.image_url,
    });
    if (!identity || wallets.has(identity.wallet)) throw new Error(`Invalid or duplicate wallet at row ${i + 1}`);
    wallets.add(identity.wallet);
    return { identity, file: row?.image_file, index: i };
  });
  const kols: ImportRow[] = [];
  await pool(entries, 4, async ({ identity, file, index }) => {
    if (file != null && typeof file !== 'string') throw new Error(`Invalid avatar path at row ${index + 1}`);
    try {
      kols[index] = file ? { ...identity, avatarData: await avatarData(fileInside(folder, file)) } : identity;
    } catch (error) {
      throw new Error(`Could not prepare avatar at row ${index + 1}`, { cause: error });
    }
  });
  const payload = JSON.stringify({ source: 'User-provided KOL roster', kols });
  if (Buffer.byteLength(payload) > MAX_FILE_BYTES) throw new Error('Prepared roster exceeds the Worker import limit');
  return { kols, payload };
}

function directoryConfig() {
  const configFile = new URL('../.env', import.meta.url);
  const secretFile = new URL('../workers/kol-directory/.dev.vars', import.meta.url);
  if (existsSync(configFile)) process.loadEnvFile(configFile);
  const secrets = existsSync(secretFile) ? parseEnv(readFileSync(secretFile, 'utf8')) : {};
  const importToken = process.env.ARGUS_KOL_IMPORT_TOKEN ?? secrets.ARGUS_KOL_IMPORT_TOKEN;
  const readToken = process.env.ARGUS_KOL_DIRECTORY_TOKEN ?? secrets.ARGUS_KOL_DIRECTORY_TOKEN;
  const origin = process.env.ARGUS_KOL_DIRECTORY_URL;
  if (!origin) throw new Error('Configure ARGUS_KOL_DIRECTORY_URL');
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('ARGUS_KOL_DIRECTORY_URL must be an HTTPS origin');
  }
  if (!importToken || !readToken || importToken === readToken)
    throw new Error('Configure distinct KOL read and import credentials');
  return { url: new URL('/v1/kols', url), importToken, readToken };
}

async function upload(kols: ImportRow[], payload: string) {
  const { url, importToken, readToken } = directoryConfig();
  const imported = await fetch(url, {
    method: 'PUT',
    headers: { authorization: `Bearer ${importToken}`, 'content-type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    body: payload,
  });
  if (!imported.ok || (await imported.json()).imported !== kols.length) {
    throw new Error(`The directory did not confirm the entire import (HTTP ${imported.status})`);
  }
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${readToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Could not verify the imported directory (HTTP ${response.status})`);
  const { kols: rows } = (await response.json()) as { kols: KolIdentity[] };
  const remote = new Map(rows.map((row) => [row.wallet, row]));
  for (const local of kols) {
    const saved = remote.get(local.wallet);
    if (!saved || saved.name !== local.name || (local.xHandle && saved.xHandle !== local.xHandle)) {
      throw new Error('The saved directory does not match the provided wallet identities');
    }
    if (local.avatarData) {
      const image = saved.avatarUrl ? new URL(saved.avatarUrl) : null;
      if (image?.origin !== url.origin || image.pathname !== `/v1/kols/${local.wallet}/avatar`) {
        throw new Error('The directory did not confirm an uploaded avatar');
      }
    }
  }
  return remote.size;
}

if (import.meta.main) {
  const checkOnly = process.argv.includes('--check');
  const path = process.argv.slice(2).find((arg) => arg !== '--check') ?? 'kols/kols.json';
  const { kols, payload } = await prepare(path);
  const summary = {
    wallets: kols.length,
    handles: new Set(kols.flatMap(({ xHandle }) => (xHandle ? [xHandle.toLowerCase()] : []))).size,
    thumbnails: kols.filter(({ avatarData }) => avatarData).length,
    bytes: Buffer.byteLength(payload),
  };
  if (checkOnly) console.log({ ...summary, checkedOnly: true });
  else console.log({ ...summary, walletsInDirectory: await upload(kols, payload) });
}
