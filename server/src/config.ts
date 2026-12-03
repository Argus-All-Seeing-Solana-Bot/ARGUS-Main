import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRuntimeConfig, type Config } from './runtime-config.ts';

export { rpcHost, type Config } from './runtime-config.ts';

const ROOT = resolve(import.meta.dirname, '../..');
if (existsSync(resolve(ROOT, '.env')) && !process.env.ARGUS_SKIP_DOTENV) process.loadEnvFile(resolve(ROOT, '.env'));

export function loadConfig(overrides: Partial<Config> = {}): Config {
  return loadRuntimeConfig(process.env, { root: ROOT, resolvePath: (path) => resolve(ROOT, path) }, overrides);
}
