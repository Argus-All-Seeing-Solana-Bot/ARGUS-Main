export type BuyTiming = 'before' | 'around' | 'after';

export function buyTiming(firstBuyAt: number | null | undefined, postedAt: number | null): BuyTiming | null {
  if (
    typeof firstBuyAt !== 'number' ||
    postedAt == null ||
    !Number.isSafeInteger(firstBuyAt) ||
    !Number.isSafeInteger(postedAt) ||
    firstBuyAt <= 0 ||
    postedAt <= 0 ||
    firstBuyAt > Date.now() ||
    postedAt > Date.now()
  ) {
    return null;
  }
  const delta = firstBuyAt - postedAt;
  if (Math.abs(delta) < 1_000) return 'around';
  return delta < 0 ? 'before' : 'after';
}
