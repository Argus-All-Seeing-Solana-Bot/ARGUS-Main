const SOLANA_GENESIS_MS = Date.UTC(2020, 2, 16);

export function launchMillis(value: unknown): number | null {
  let ms: number;
  if (typeof value === 'number' && Number.isSafeInteger(value)) ms = value < 10_000_000_000 ? value * 1000 : value;
  else if (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  )
    ms = Date.parse(value);
  else return null;
  return Number.isFinite(ms) && ms >= SOLANA_GENESIS_MS && ms <= Date.now() ? ms : null;
}

export function launchDate(value: unknown): string | null {
  const ms = launchMillis(value);
  return ms === null ? null : new Date(ms).toISOString();
}
