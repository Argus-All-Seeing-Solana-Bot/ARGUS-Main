// Token bucket per provider, plus a cool-down when a provider answers 429.
export class RateLimiter {
  private tokens: number;
  private last = Date.now();
  private pausedUntil = 0;
  private readonly capacity: number;
  private readonly perSec: number;
  readonly name: string;
  constructor(name: string, perSecond: number, burst = Math.max(1, Math.ceil(perSecond))) {
    this.name = name;
    this.perSec = perSecond;
    this.capacity = burst;
    this.tokens = burst;
  }
  private refill() {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSec);
    this.last = now;
  }
  /** Wait for a token. Rejects instead of waiting longer than maxWaitMs. */
  async acquire(maxWaitMs = 15_000, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      this.refill();
      const now = Date.now();
      if (now >= this.pausedUntil && this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const wait = Math.max(this.pausedUntil - now, ((1 - this.tokens) / this.perSec) * 1000, 5);
      if (now + wait > deadline) throw new RateLimitWait(this.name, wait);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => (signal?.removeEventListener('abort', onAbort), resolve()), wait);
        const onAbort = () => (clearTimeout(t), reject(signal!.reason ?? new Error('aborted')));
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
  /** Called when the provider says slow down. */
  pause(ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.tokens = 0;
  }
}

export class RateLimitWait extends Error {
  constructor(name: string, waitMs: number) {
    super(`${name} rate limit: next slot in ${Math.round(waitMs)} ms`);
  }
}

export function retryAfterMs(header: string | undefined, fallback = 5_000): number {
  if (!header) return fallback;
  const s = Number(header);
  if (Number.isFinite(s)) return Math.min(60_000, s * 1000);
  const t = Date.parse(header);
  return Number.isFinite(t) ? Math.min(60_000, Math.max(0, t - Date.now())) : fallback;
}
