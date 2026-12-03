const X_HOSTS = new Set(['x.com', 'twitter.com', 'mobile.x.com', 'mobile.twitter.com']);
const NON_PROFILES = new Set([
  'compose',
  'explore',
  'home',
  'i',
  'intent',
  'messages',
  'notifications',
  'search',
  'settings',
  'tos',
  'privacy',
  'login',
  'signup',
]);
const PROFILE_TABS = 'with_replies|media|followers|verified_followers|followers_you_follow|highlights|likes|articles';
const PROFILE_PATH = new RegExp(`^/([A-Za-z0-9_]{1,15})(?:/(?:${PROFILE_TABS}))?/?$`);
const BARE_PROFILE_PATH = /^\/([A-Za-z0-9_]{1,15})\/?$/;
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

export function isXProfileHandle(value: unknown): value is string {
  return typeof value === 'string' && HANDLE.test(value) && !NON_PROFILES.has(value.toLowerCase());
}

export function parseXUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    return X_HOSTS.has(url.hostname.replace(/^www\./, '')) ? url : null;
  } catch {
    return null;
  }
}

export function linkedXProfileHandle(value: string): string | null {
  const handle = parseXUrl(value)?.pathname.match(BARE_PROFILE_PATH)?.[1];
  return isXProfileHandle(handle) ? handle.toLowerCase() : null;
}

export function profileHandleFromUrl(value: string): string | null {
  const url = parseXUrl(value);
  if (url?.protocol !== 'https:') return null;
  const handle = url.pathname.match(PROFILE_PATH)?.[1];
  return isXProfileHandle(handle) ? handle : null;
}
