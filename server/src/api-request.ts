import type { IncomingMessage, ServerResponse } from 'node:http';
import { API_MAX_BODY_BYTES, CHROME_EXTENSION_ORIGIN } from './api-policy.ts';

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

export class RequestError extends Error {
  readonly status: number;
  readonly closeConnection: boolean;

  constructor(status: number, message: string, closeConnection = false) {
    super(message);
    this.status = status;
    this.closeConnection = closeConnection;
  }
}

export function checkLocalRequest(req: IncomingMessage) {
  const peer = req.socket.remoteAddress;
  if (
    !peer ||
    !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) ||
    !LOOPBACK_HOST.test(req.headers.host ?? '')
  ) {
    throw new RequestError(403, 'Use the local Argus API address', true);
  }
}

export function allowedOrigin(origin: string, configured: readonly string[]) {
  return configured.length ? configured.includes(origin) : CHROME_EXTENSION_ORIGIN.test(origin);
}

export function requestUrl(target: string | undefined) {
  if (!target?.startsWith('/') || target.startsWith('//') || target.includes('\\')) {
    throw new RequestError(400, 'Invalid request target', true);
  }
  return new URL(target, 'http://localhost');
}

export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Content-Type must be application/json', true);
  }
  if (Number(req.headers['content-length']) > API_MAX_BODY_BYTES) {
    throw new RequestError(413, 'Request body too large', true);
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > API_MAX_BODY_BYTES) throw new RequestError(413, 'Request body too large', true);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'Body must be JSON');
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown, origin?: string) {
  if (res.destroyed || res.writableEnded) return;
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    vary: 'Origin',
  };
  if (origin) headers['access-control-allow-origin'] = origin;
  res.writeHead(status, headers).end(JSON.stringify(body));
}

export function sendPreflight(res: ServerResponse, origin?: string) {
  if (!origin) {
    res.writeHead(204, { vary: 'Origin' }).end();
    return;
  }
  res
    .writeHead(204, {
      vary: 'Origin',
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600',
    })
    .end();
}

export function clientSignal(res: ServerResponse) {
  const client = new AbortController();
  res.once('close', () => {
    if (!res.writableEnded) client.abort();
  });
  return client.signal;
}
