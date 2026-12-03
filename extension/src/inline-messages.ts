import { parseInlinePreview } from '../../shared/inline-preview.ts';
import { parseProfileTokensRequest, profileHandleFromUrl } from '../../shared/profile-tokens.ts';
import { isSolanaAddressFormat } from '../../shared/solana.ts';
import { lookupAccessGranted } from './lookup-access.ts';
import { INLINE_PREVIEWS_KEY, X_ORIGINS } from './xorigins.ts';

const profileActivity = new Map([
  ['argus-profile-history', '/v1/profile/history'],
  ['argus-profile-holders', '/v1/holders'],
  ['argus-profile-kols', '/v1/kols'],
]);

function xOrigin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const origin = `${new URL(url).origin}/*`;
    return X_ORIGINS.includes(origin) ? origin : null;
  } catch {
    return null;
  }
}

export function inpageOrigin(sender: chrome.runtime.MessageSender): string | null {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id == null) return null;
  const origin = xOrigin(sender.url);
  return origin && xOrigin(sender.tab.url) === origin ? origin : null;
}

export function registerInlineMessages(api: string) {
  const pending = new Map<string, Promise<unknown>>();

  function request(path: string, payload?: unknown, timeoutMs = 12_000) {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const key = `${path}\n${body ?? ''}`;
    const existing = pending.get(key);
    if (existing) return existing;
    const task = fetch(`${api}${path}`, {
      ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((response) => (response.ok ? response.json() : null))
      .finally(() => {
        if (pending.get(key) === task) pending.delete(key);
      });
    if (pending.size < 96) pending.set(key, task);
    return task;
  }

  async function dispatch(msg: Record<string, unknown>, sender: chrome.runtime.MessageSender) {
    const origin = inpageOrigin(sender);
    if (!origin || !(await chrome.permissions.contains({ origins: [origin] })) || !(await lookupAccessGranted()))
      return null;

    const profilePath = typeof msg.type === 'string' ? profileActivity.get(msg.type) : undefined;
    if (msg.type === 'argus-profile-tokens' || profilePath) {
      // sender.url keeps the original document URL during X's same-tab navigation.
      const handle = profileHandleFromUrl(sender.tab?.url ?? '')?.toLowerCase();
      if (!handle) return null;
      if (msg.type === 'argus-profile-tokens') {
        const profile = parseProfileTokensRequest(msg.request);
        return profile?.handle === handle ? request('/v1/profile/tokens', profile, 15_000) : null;
      }
      if (
        typeof msg.handle !== 'string' ||
        msg.handle.toLowerCase() !== handle ||
        typeof msg.mint !== 'string' ||
        !isSolanaAddressFormat(msg.mint)
      ) {
        return null;
      }
      return request(`${profilePath}?mint=${encodeURIComponent(msg.mint)}`, undefined, 14_000);
    }

    const settings = await chrome.storage.local.get(INLINE_PREVIEWS_KEY);
    if (settings[INLINE_PREVIEWS_KEY] !== true) return null;

    if (msg.type === 'argus-inline-preview') {
      const preview = parseInlinePreview(msg.request);
      return preview ? request('/v1/inline/preview', preview) : null;
    }
    const mint = msg.mint;
    if (typeof mint !== 'string' || !isSolanaAddressFormat(mint)) return null;
    if (msg.type === 'argus-token-holders') return request(`/v1/holders?mint=${encodeURIComponent(mint)}`);
    if (msg.type === 'argus-token-kols') return request(`/v1/kols?mint=${encodeURIComponent(mint)}`, undefined, 14_000);
    if (typeof msg.postedAt === 'number' && Number.isSafeInteger(msg.postedAt))
      return request('/v1/inline/history', {
        mint,
        postedAt: msg.postedAt,
        ...(msg.includeReceipt === true ? { includeReceipt: true } : {}),
      });
    return null;
  }

  chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
    if (!message || typeof message !== 'object') return;
    const msg = message as Record<string, unknown>;
    if (
      msg.type !== 'argus-inline-preview' &&
      msg.type !== 'argus-inline-history' &&
      msg.type !== 'argus-token-holders' &&
      msg.type !== 'argus-token-kols' &&
      msg.type !== 'argus-profile-tokens' &&
      (typeof msg.type !== 'string' || !profileActivity.has(msg.type))
    )
      return;
    void dispatch(msg, sender).then(reply, () => reply(null));
    return true;
  });
}
