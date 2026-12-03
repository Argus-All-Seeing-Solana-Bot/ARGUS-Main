import { createHash } from 'node:crypto';
import { parseInlinePreview } from '../../shared/inline-preview.ts';
import { parseProfileTokensRequest } from '../../shared/profile-tokens.ts';
import { isSolanaAddressFormat } from '../../shared/solana.ts';
import type { LookupResult } from '../../shared/types.ts';
import { loadHolderProfile } from './holder-profile.ts';
import { loadInlineHistory, loadRecentTokenHistory } from './inline-history.ts';
import { loadInlinePreview } from './inline-preview.ts';
import { loadInlineTokens } from './inline-tokens.ts';
import { loadKolTokenActivity } from './kol-activity.ts';
import { lookup, type Deps } from './lookup.ts';
import { loadProfileTokens } from './profile-tokens.ts';
import { BadRequest, parseInlineHistoryRequest, parseInlineTokenRequest, parseLookupRequest } from './validate.ts';

export const API_WORK_TIMEOUT_MS = 55_000;

type Handler = (readJson: () => Promise<unknown>, url: URL, signal: AbortSignal) => Promise<unknown>;

function requestedMint(url: URL) {
  const mint = url.searchParams.get('mint');
  if (!mint || !isSolanaAddressFormat(mint)) throw new BadRequest('Provide a Solana mint');
  return mint;
}

export function createApiRoutes(
  deps: Deps,
  options: { cacheLookups?: boolean; delayLookup?: (signal: AbortSignal) => Promise<unknown> | undefined } = {},
) {
  const recent = new Map<string, { expiresAt: number; revision: string; result: LookupResult }>();
  const lookupPost: Handler = async (readJson, _url, signal) => {
    const body = parseLookupRequest(await readJson());
    if (!options.cacheLookups) return lookup(body, deps, signal);

    const key = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const revision = await deps.store.indexRevision();
    const prior = recent.get(key);
    const cached = prior && prior.expiresAt > Date.now() && prior.revision === revision ? prior : null;
    if (!cached) recent.delete(key);
    const [result] = await Promise.all([cached?.result ?? lookup(body, deps, signal), options.delayLookup?.(signal)]);
    if (
      !cached &&
      !signal.aborted &&
      result.status === 'complete' &&
      !result.providers.some((p) => p.provider === 'token_metrics' && p.state === 'degraded') &&
      (await deps.store.indexRevision()) === revision
    ) {
      recent.set(key, { expiresAt: Date.now() + (result.candidates.length ? 45_000 : 15_000), revision, result });
      if (recent.size > 64) recent.delete(recent.keys().next().value!);
    }
    return result;
  };

  return new Map<string, Handler>([
    ['POST /v1/lookup', lookupPost],
    ['GET /v1/coverage', async () => deps.store.coverage()],
    ['GET /v1/kols', async (_read, url, signal) => loadKolTokenActivity(requestedMint(url), deps, signal)],
    ['GET /v1/holders', async (_read, url, signal) => loadHolderProfile(requestedMint(url), deps, signal)],
    [
      'POST /v1/inline/tokens',
      async (read, _url, signal) => loadInlineTokens(parseInlineTokenRequest(await read()), deps, signal),
    ],
    [
      'POST /v1/inline/preview',
      async (read, _url, signal) => {
        const request = parseInlinePreview(await read());
        if (!request) throw new BadRequest('Provide bounded token references or cashtags');
        return loadInlinePreview(request, deps, signal);
      },
    ],
    [
      'POST /v1/inline/history',
      async (read, _url, signal) => {
        const { mint, postedAt, includeReceipt } = parseInlineHistoryRequest(await read());
        return loadInlineHistory(mint, postedAt, deps, signal, includeReceipt);
      },
    ],
    [
      'POST /v1/profile/tokens',
      async (read, _url, signal) => {
        const request = parseProfileTokensRequest(await read());
        if (!request) throw new BadRequest('Provide an X handle and bounded token references');
        return loadProfileTokens(request, deps, signal);
      },
    ],
    ['GET /v1/profile/history', async (_read, url, signal) => loadRecentTokenHistory(requestedMint(url), deps, signal)],
  ]);
}
