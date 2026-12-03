import { createWorkerApi, type ApiBindings } from './api.ts';
import { D1Store } from './d1-store.ts';
import { createWorkerDeps, type WorkerDependencyBindings } from './deps.ts';

export { ArgusImageContainer } from './image-container-object.ts';

interface Env extends ApiBindings, WorkerDependencyBindings {}

export default {
  fetch: createWorkerApi<Env>(createWorkerDeps),
  async scheduled(_event: unknown, env: Env) {
    await new D1Store(env.DB).purgeExpiredCache();
  },
};
