import { parseInlineReferences } from './inline-preview.ts';
import type { InlinePreviewRequest, InlineToken } from './types.ts';
import { isXProfileHandle } from './x-profile.ts';

export { profileHandleFromUrl } from './x-profile.ts';

export interface ProfileTokensRequest {
  handle: string;
  references: InlinePreviewRequest['references'];
}

export interface ProfileToken extends InlineToken {
  source: 'bio' | 'linked';
}

export interface ProfileTokensResult {
  status: 'matched' | 'no_match' | 'unverified' | 'filtered';
  tokens: ProfileToken[];
}

export function parseProfileTokensRequest(value: unknown): ProfileTokensRequest | null {
  if (!value || typeof value !== 'object') return null;
  const { handle, references } = value as Record<string, unknown>;
  if (!isXProfileHandle(handle)) return null;
  const clean = parseInlineReferences(references);
  return clean ? { handle: handle.toLowerCase(), references: clean } : null;
}
