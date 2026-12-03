import { isSolanaAddressFormat, statusIdFromUrl } from '../../shared/solana.ts';
import { isXPostTime } from '../../shared/x-post.ts';
import { inlinePostUrl } from './inline-evidence.ts';

const PREFIX = 'argus-saved-call:v1:';

export interface SavedCallInput {
  mint: string;
  name: string | null;
  symbol: string | null;
  postUrl: string;
  postedAt: number;
}

export interface SavedCall extends SavedCallInput {
  postId: string;
  savedAt: number;
}

interface Storage {
  get(key: string | null): Promise<Record<string, unknown>>;
  set(values: Record<string, SavedCall>): Promise<void>;
  remove(key: string): Promise<void>;
}

type CallKey = Pick<SavedCall, 'postId' | 'mint'>;

export function savedCallKey({ postId, mint }: CallKey): string {
  return `${PREFIX}${postId}:${mint}`;
}

export const isSavedCallKey = (key: string) => key.startsWith(PREFIX);

function storedCall(input: unknown, savedAt: unknown): SavedCall | null {
  if (!input || typeof input !== 'object' || !isXPostTime(savedAt)) return null;
  const { mint, name, symbol, postUrl, postedAt } = input as Partial<SavedCallInput>;
  if (typeof mint !== 'string' || !isSolanaAddressFormat(mint) || typeof postUrl !== 'string' || !isXPostTime(postedAt))
    return null;
  const postId = statusIdFromUrl(postUrl);
  const canonicalUrl = postId && inlinePostUrl(postUrl, 'https://x.com', postId);
  if (!postId || !canonicalUrl) return null;
  return {
    mint,
    name: typeof name === 'string' ? name.trim().slice(0, 120) || null : null,
    symbol: typeof symbol === 'string' ? symbol.trim().slice(0, 30) || null : null,
    postUrl: canonicalUrl,
    postId,
    postedAt,
    savedAt,
  };
}

export function readSavedCall(key: string, value: unknown): SavedCall | null {
  if (!value || typeof value !== 'object' || !('savedAt' in value)) return null;
  const call = storedCall(value, value.savedAt);
  return call && savedCallKey(call) === key ? call : null;
}

export async function saveCall(input: SavedCallInput, storage: Storage = chrome.storage.local): Promise<SavedCall> {
  const call = storedCall(input, Date.now());
  if (!call) throw new Error('Invalid call');
  const key = savedCallKey(call);
  const existing = readSavedCall(key, (await storage.get(key))[key]);
  if (existing) return existing;
  await storage.set({ [key]: call });
  return call;
}

export async function listSavedCalls(storage: Storage = chrome.storage.local): Promise<SavedCall[]> {
  const entries = await storage.get(null);
  return Object.entries(entries)
    .map(([key, value]) => (isSavedCallKey(key) ? readSavedCall(key, value) : null))
    .filter((call) => call !== null)
    .sort((a, b) => b.savedAt - a.savedAt || b.postedAt - a.postedAt || a.mint.localeCompare(b.mint));
}

export async function removeSavedCall(call: CallKey, storage: Storage = chrome.storage.local): Promise<void> {
  await storage.remove(savedCallKey(call));
}
