import { isSolanaAddressFormat } from '../../../shared/solana.ts';
import {
  importRoster,
  InputError,
  readAvatar,
  readDirectory,
  readRosterImport,
  type DirectoryDb,
} from './directory.ts';

export interface Env {
  DB: DirectoryDb;
  ARGUS_KOL_DIRECTORY_TOKEN?: string;
  ARGUS_KOL_IMPORT_TOKEN?: string;
}

function authorized(request: Request, token: string | undefined) {
  if (!token) return false;
  const received = request.headers.get('authorization') ?? '';
  const expected = `Bearer ${token}`;
  if (received.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= received.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname: path, origin } = new URL(request.url);
    if (path === '/health' && request.method === 'GET') return json({ ok: true });
    const avatarWallet = path.match(/^\/v1\/kols\/([^/]+)\/avatar$/)?.[1];
    if (path !== '/v1/kols' && !avatarWallet) return json({ error: 'Not found' }, 404);
    try {
      if (request.method === 'GET') {
        if (!authorized(request, env.ARGUS_KOL_DIRECTORY_TOKEN)) return json({ error: 'Unauthorized' }, 401);
        if (!avatarWallet) return json({ kols: await readDirectory(env.DB, origin) });
        if (!isSolanaAddressFormat(avatarWallet)) return json({ error: 'Not found' }, 404);
        const avatar = await readAvatar(env.DB, avatarWallet);
        if (!avatar) return json({ error: 'Not found' }, 404);
        return new Response(avatar, {
          headers: {
            'content-type': 'image/webp',
            'cache-control': 'private, no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      }
      if (request.method === 'PUT' && !avatarWallet) {
        const token = env.ARGUS_KOL_IMPORT_TOKEN;
        if (token === env.ARGUS_KOL_DIRECTORY_TOKEN || !authorized(request, token)) {
          return json({ error: 'Unauthorized' }, 401);
        }
        return json({ imported: await importRoster(env.DB, await readRosterImport(request)) });
      }
      return json({ error: 'Method not allowed' }, 405);
    } catch (error) {
      if (error instanceof InputError) return json({ error: error.message }, error.status);
      if (error instanceof Error && error.message.includes('kol_wallet_count_limit')) {
        return json({ error: 'Roster exceeds the directory capacity' }, 409);
      }
      return json({ error: 'KOL directory unavailable' }, 503);
    }
  },
};
