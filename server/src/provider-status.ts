import type { ProviderName, ProviderStatus } from '../../shared/types.ts';

export class ProviderHealth {
  private readonly s = new Map<ProviderName, ProviderStatus>();
  ok(p: ProviderName, message = 'Responded') {
    if (!this.s.has(p)) this.s.set(p, { provider: p, state: 'ok', message });
  }
  fail(p: ProviderName, e: unknown, partial = false) {
    const msg = e instanceof Error ? e.message : 'Provider request failed';
    const prev = this.s.get(p);
    if (prev?.state === 'unavailable') return;
    this.s.set(p, { provider: p, state: partial ? 'degraded' : 'unavailable', message: msg });
  }
  list(): ProviderStatus[] {
    const all: ProviderName[] = [
      'solana_rpc',
      'dexscreener',
      'post_images',
      'link_resolver',
      'token_metadata',
      'launch_watcher',
      'mobula_search',
      'token_metrics',
      'token_screening',
      'live_discovery',
    ];
    return all.map((p) => this.s.get(p) ?? { provider: p, state: 'not_needed', message: 'Not needed for this post' });
  }
  /** Did a provider that can produce evidence fail? (Enrichment failures only lose details.) */
  anyDown(): boolean {
    return [...this.s.values()].some(
      (x) => !['token_metadata', 'token_metrics'].includes(x.provider) && x.state !== 'ok' && x.state !== 'not_needed',
    );
  }
}
