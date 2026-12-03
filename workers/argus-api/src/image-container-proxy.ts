import { waitForTask } from '../../../server/src/request-task.ts';
import type { ContainerImageTransport } from './container-image.ts';
import { IMAGE_CONTAINER_ORIGIN, IMAGE_CONTAINER_PORT, imageOperation } from './image-protocol.ts';

export interface ImageContainerRuntime {
  readonly running: boolean;
  readonly images: Record<string, string>;
  start(options: { image: string; instance: 'basic'; enableInternet: false }): void;
  setInactivityTimeout(durationMs: number): Promise<void>;
  getTcpPort(port: number): ContainerImageTransport;
}

const INACTIVITY_MS = 60_000;
const STARTUP_TIMEOUT_MS = 8_000;

export function imageContainerProxy(container: ImageContainerRuntime): ContainerImageTransport {
  let starting: Promise<ContainerImageTransport> | undefined;

  async function ready(): Promise<ContainerImageTransport> {
    if (!container.running) {
      const image = container.images.base;
      if (!image) throw new Error('Argus image container is not configured');
      container.start({ image, instance: 'basic', enableInternet: false });
    }
    const startup = AbortSignal.timeout(STARTUP_TIMEOUT_MS);
    await waitForTask(container.setInactivityTimeout(INACTIVITY_MS), startup);
    const port = container.getTcpPort(IMAGE_CONTAINER_PORT);
    for (;;) {
      startup.throwIfAborted();
      if (!container.running) throw new Error('Argus image container stopped during startup');
      const signal = AbortSignal.any([startup, AbortSignal.timeout(700)]);
      try {
        const request = new Request(`${IMAGE_CONTAINER_ORIGIN}/health`, { signal });
        const probe = await waitForTask(port.fetch(request), signal);
        await probe.body?.cancel();
        if (probe.ok) return port;
      } catch {
        startup.throwIfAborted();
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
    }
  }

  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== 'POST' || url.search || !imageOperation(url.pathname)) {
        return new Response(null, { status: 404 });
      }
      try {
        request.signal.throwIfAborted();
        starting ??= ready().finally(() => {
          starting = undefined;
        });
        const port = await waitForTask(starting, request.signal);
        request.signal.throwIfAborted();
        const outbound = new Request(`${IMAGE_CONTAINER_ORIGIN}${url.pathname}`, request);
        outbound.headers.delete('host');
        return await waitForTask(port.fetch(outbound), request.signal);
      } catch {
        return new Response(null, { status: request.signal.aborted ? 504 : 503 });
      }
    },
  };
}
