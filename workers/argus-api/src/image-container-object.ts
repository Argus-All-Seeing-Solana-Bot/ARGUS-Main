import { DurableObject } from 'cloudflare:workers';
import { imageContainerProxy } from './image-container-proxy.ts';

export class ArgusImageContainer extends DurableObject {
  private readonly proxy = this.ctx.container ? imageContainerProxy(this.ctx.container) : undefined;

  fetch(request: Request): Promise<Response> | Response {
    return this.proxy?.fetch(request) ?? new Response(null, { status: 503 });
  }
}
