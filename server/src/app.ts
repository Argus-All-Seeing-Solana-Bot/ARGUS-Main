import { loadConfig, type Config } from './config.ts';
import { Store } from './db.ts';
import { makeHttp, type Http } from './http.ts';
import { nodeImageProcessor } from './imaging.ts';
import { createRuntimeDeps } from './runtime-deps.ts';

export function createDeps(overrides: Partial<Config> = {}, http?: Http) {
  const cfg = loadConfig(overrides);
  const outbound = http ?? makeHttp(cfg.httpMode, cfg.fixtureDir);
  const store = new Store(cfg.dbPath);
  return createRuntimeDeps(cfg, outbound, store, nodeImageProcessor);
}
