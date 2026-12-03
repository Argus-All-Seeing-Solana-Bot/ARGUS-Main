import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isSavedCallKey,
  listSavedCalls,
  removeSavedCall,
  saveCall,
  savedCallKey,
  type SavedCall,
} from '../extension/src/saved-calls.ts';
import { xPostTime } from '../shared/x-post.ts';

const mint = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const secondMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const postedAt = Date.UTC(2025, 0, 1, 13);
const postId = ((BigInt(postedAt) - 1288834974657n) << 22n).toString();
const input = { mint, name: 'Dogwifhat', symbol: 'WIF', postUrl: `https://x.com/demo/status/${postId}`, postedAt };

function memoryStorage() {
  const values: Record<string, unknown> = { 'argus-inline-previews': true };
  return {
    values,
    async get(key: string | null) {
      return key ? { [key]: values[key] } : { ...values };
    },
    async set(entries: Record<string, SavedCall>) {
      Object.assign(values, entries);
    },
    async remove(key: string) {
      delete values[key];
    },
  };
}

test('saved calls recover the original post time from its X snowflake', () => {
  assert.equal(xPostTime(postId), postedAt);
  assert.equal(xPostTime('42'), null);
  assert.equal(xPostTime('99999123456789123456'), null);
});

test('saving the same post and mint dedupes aliases and leaves other calls intact', async () => {
  const storage = memoryStorage();
  const [first, second] = await Promise.all([
    saveCall(input, storage),
    saveCall({ ...input, mint: secondMint, symbol: 'JUP' }, storage),
  ]);
  assert.notEqual(savedCallKey(first), savedCallKey(second));
  const repeated = await saveCall(
    { ...input, postUrl: `https://twitter.com/demo/status/${postId}/photo/1?ref=x` },
    storage,
  );
  assert.deepEqual(repeated, first);
  assert.equal((await listSavedCalls(storage)).length, 2);
  assert.equal(first.postUrl, input.postUrl);
  assert.equal(first.postedAt, postedAt);
  await removeSavedCall(first, storage);
  assert.deepEqual(await listSavedCalls(storage), [second]);
  assert.equal(storage.values['argus-inline-previews'], true);
});

test('untrusted URLs, invalid timestamps, and mismatched storage keys are ignored', async () => {
  const storage = memoryStorage();
  await assert.rejects(
    saveCall({ ...input, postUrl: `https://example.com/demo/status/${postId}` }, storage),
    /Invalid call/,
  );
  await assert.rejects(saveCall({ ...input, postedAt: Number.POSITIVE_INFINITY }, storage), /Invalid call/);
  const saved = await saveCall({ ...input, postUrl: `https://twitter.com/demo/status/${postId}?ref=x` }, storage);
  assert.equal(saved.postUrl, input.postUrl);
  const key = savedCallKey(saved);
  assert.equal(isSavedCallKey(key), true);
  storage.values[key] = { ...saved, mint: secondMint };
  assert.deepEqual(await listSavedCalls(storage), []);
});
