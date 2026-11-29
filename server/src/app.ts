import { loadConfig, type Config } from './config.ts';
import { Store } from './db.ts';
import { makeHttp, type Http } from './http.ts';
import { DexScreener, SolanaRpc } from './providers.ts';
import type { Deps } from './lookup.ts';

export function createDeps(overrides: Partial<Config> = {}, http?: Http): Deps {
  const cfg = loadConfig(overrides);
  const store = new Store(cfg.dbPath);
  const h = http ?? makeHttp(cfg.httpMode, cfg.fixtureDir);
  return {
    cfg,
    store,
    http: h,
    rpc: new SolanaRpc(h, cfg.rpcUrl, cfg.rpcRps, store),
    ds: new DexScreener(h, cfg.dexscreenerBase, cfg.dexscreenerRpm, store),
  };
}
