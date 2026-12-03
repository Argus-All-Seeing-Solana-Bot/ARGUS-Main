export type HashWords = readonly [number, number];

export function hashWords(value: string): HashWords | null {
  if (!/^[\da-f]{16}$/i.test(value)) return null;
  return [parseInt(value.slice(0, 8), 16), parseInt(value.slice(8), 16)];
}

function popcount32(n: number): number {
  n = n - ((n >>> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hammingWords(a: HashWords, b: HashWords): number {
  return popcount32(a[0] ^ b[0]) + popcount32(a[1] ^ b[1]);
}

export function hamming(a: string, b: string): number {
  const left = hashWords(a);
  const right = hashWords(b);
  return left && right ? hammingWords(left, right) : 64;
}
