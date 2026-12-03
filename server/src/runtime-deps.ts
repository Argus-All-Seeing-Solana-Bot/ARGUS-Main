import type { ImageProcessor } from './image-processing.ts';
import type { Http } from './live-http.ts';
import type { Deps } from './lookup.ts';
import { Mobula } from './mobula.ts';
import { DexScreener, SolanaRpc } from './providers.ts';
import type { RateLimiter } from './ratelimit.ts';
import type { Config } from './runtime-config.ts';
import type { StoreBackend } from './store-types.ts';

export interface ProviderRateLimits {
  rpc: RateLimiter;
  dex: RateLimiter;
  mobula: RateLimiter;
}

export function createRuntimeDeps<S extends StoreBackend>(
  cfg: Config,
  http: Http,
  store: S,
  images: ImageProcessor,
  limits?: ProviderRateLimits,
): Deps<S> {
  return {
    cfg,
    store,
    http,
    images,
    rpc: new SolanaRpc(http, cfg.rpcUrl, limits?.rpc ?? cfg.rpcRps, store),
    ds: new DexScreener(http, cfg.dexscreenerBase, limits?.dex ?? cfg.dexscreenerRpm, store),
    mobula: cfg.mobulaApiKey ? new Mobula(http, store, cfg.mobulaApiKey, limits?.mobula ?? cfg.mobulaRps) : undefined,
  };
}
