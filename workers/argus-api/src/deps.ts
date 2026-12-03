import { LiveHttp } from '../../../server/src/live-http.ts';
import { mobulaRateLimiter } from '../../../server/src/mobula.ts';
import { dexScreenerRateLimiter, solanaRateLimiter } from '../../../server/src/providers.ts';
import { loadRuntimeConfig, type Config } from '../../../server/src/runtime-config.ts';
import { createRuntimeDeps, type ProviderRateLimits } from '../../../server/src/runtime-deps.ts';
import { containerImageProcessor } from './container-image.ts';
import { D1Store, type D1StoreDatabase } from './d1-store.ts';

export interface WorkerDependencyBindings extends Record<string, unknown> {
  DB: D1StoreDatabase;
  IMAGE_CONTAINER: { getByName(name: string): Parameters<typeof containerImageProcessor>[0] };
}

const outbound = new LiveHttp({ allowLoopback: false });
let isolateLimits: { key: string; limits: ProviderRateLimits } | undefined;

function providerLimits({ rpcRps, dexscreenerRpm, mobulaRps }: Config): ProviderRateLimits {
  const key = `${rpcRps}:${dexscreenerRpm}:${mobulaRps}`;
  if (!isolateLimits || isolateLimits.key !== key) {
    isolateLimits = {
      key,
      limits: {
        rpc: solanaRateLimiter(rpcRps),
        dex: dexScreenerRateLimiter(dexscreenerRpm),
        mobula: mobulaRateLimiter(mobulaRps),
      },
    };
  }
  return isolateLimits.limits;
}

export function createWorkerDeps(env: WorkerDependencyBindings) {
  const cfg = loadRuntimeConfig(env, undefined, { httpMode: 'live' });
  const store = new D1Store(env.DB);
  const images = containerImageProcessor(env.IMAGE_CONTAINER.getByName('argus-image'));
  return createRuntimeDeps(cfg, outbound, store, images, providerLimits(cfg));
}
