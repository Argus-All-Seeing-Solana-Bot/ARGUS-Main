export const LOOKUP_ACCESS_KEY = 'argus-hosted-lookup-consent:v1';

export async function lookupAccessGranted(): Promise<boolean> {
  if (!__ARGUS_HOSTED__) return true;
  const saved = await chrome.storage.local.get(LOOKUP_ACCESS_KEY).catch(() => undefined);
  return saved?.[LOOKUP_ACCESS_KEY] === __ARGUS_API__;
}

export function grantLookupAccess(): Promise<void> {
  return chrome.storage.local.set({ [LOOKUP_ACCESS_KEY]: __ARGUS_API__ });
}

export function revokeLookupAccess(): Promise<void> {
  return chrome.storage.local.remove(LOOKUP_ACCESS_KEY);
}
