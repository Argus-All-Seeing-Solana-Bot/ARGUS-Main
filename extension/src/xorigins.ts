/** x.com origins: optional permission for the in-page Argus button. */
export const X_ORIGINS = ['https://x.com/*', 'https://twitter.com/*'];
export const INPAGE_SCRIPT_ID = 'argus-inpage';
export const INPAGE_ORIGINS_KEY = 'argus-inpage-origins';
export const INLINE_PREVIEWS_KEY = 'argus-inline-previews';

export async function grantedXOrigins(contains: (request: { origins: string[] }) => Promise<boolean>) {
  const permissions = await Promise.all(X_ORIGINS.map((origin) => contains({ origins: [origin] })));
  return X_ORIGINS.filter((_, index) => permissions[index]);
}
