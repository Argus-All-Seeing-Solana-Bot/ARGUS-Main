const X_EPOCH = 1288834974657;
const MAX_CLOCK_SKEW = 60_000;

export function isXPostTime(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= X_EPOCH && value <= Date.now() + MAX_CLOCK_SKEW
  );
}

export function xPostTime(postId: string): number | null {
  if (!/^\d{15,25}$/.test(postId)) return null;
  const timestamp = Number(BigInt(postId) >> 22n) + X_EPOCH;
  return isXPostTime(timestamp) ? timestamp : null;
}
