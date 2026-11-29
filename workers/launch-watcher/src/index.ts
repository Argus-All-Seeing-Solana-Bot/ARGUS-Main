// Argus launch watcher (Cloudflare Worker + Durable Object).
//
// One Durable Object keeps a WebSocket open to Mobula's Pulse V2 stream of new
// Solana tokens. Each new launch is queued; an alarm every few seconds fetches
// the token's metadata JSON (where pump.fun-style tokens keep their X link) and
// writes the launch to D1. The local Argus API asks GET /v1/post/:id for every
// token whose metadata links that post.
import { DurableObject } from 'cloudflare:workers';
import { gatewayAlternatives, launchFromMobula, linksFromMetadata, postIdOfLink, type Launch } from './parse.ts';

export interface Env {
  WATCHER: DurableObjectNamespace<LaunchWatcher>;
  DB: D1Database;
  MOBULA_API_KEY: string;
  ARGUS_WATCHER_TOKEN: string;
}

const MOBULA_WS = 'https://api.mobula.io'; // wss:// via fetch Upgrade
const ALARM_MS = 8_000;
const PING_MS = 30_000;
const BATCH = 30;
const MAX_QUEUE = 3_000;

interface Queued extends Launch {
  attempts: number;
}

export class LaunchWatcher extends DurableObject<Env> {
  private ws: WebSocket | null = null;
  private connecting = false;
  private queue: Queued[] = [];
  private seen = new Set<string>();
  private stats = { since: Date.now(), connects: 0, received: 0, recorded: 0, withPostLink: 0, metadataFailed: 0, dropped: 0, lastMessageAt: 0, lastError: '' };
  private lastPing = 0;

  private async openStream() {
    if (this.connecting || (this.ws && this.ws.readyState === WebSocket.OPEN)) return;
    this.connecting = true;
    try {
      const res = await fetch(MOBULA_WS, { headers: { Upgrade: 'websocket' } });
      const ws = res.webSocket;
      if (!ws) throw new Error(`Mobula did not upgrade the connection (HTTP ${res.status})`);
      ws.accept();
      ws.send(
        JSON.stringify({
          type: 'pulse-v2',
          authorization: this.env.MOBULA_API_KEY,
          // Newest Solana tokens; a small, throttled view still emits every new-token event.
          payload: { assetMode: true, views: [{ name: 'argus-launches', chainId: ['solana:solana'], sortBy: 'created_at', sortOrder: 'desc', limit: 5, maxUpdatesPerMinute: 1 }] },
        }),
      );
      ws.addEventListener('message', (ev) => this.onMessage(ev.data));
      ws.addEventListener('close', () => (this.ws = null));
      ws.addEventListener('error', () => (this.ws = null));
      this.ws = ws;
      this.stats.connects++;
      this.lastPing = Date.now();
    } catch (e) {
      this.stats.lastError = (e as Error).message;
      this.ws = null;
    } finally {
      this.connecting = false;
    }
  }

  private onMessage(data: unknown) {
    this.stats.lastMessageAt = Date.now();
    let msg: unknown;
    try {
      msg = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer));
    } catch {
      return;
    }
    const m = msg as { type?: string; error?: unknown; message?: string };
    if (m.type === 'error' || m.error) this.stats.lastError = JSON.stringify(m).slice(0, 300);
    const l = launchFromMobula(msg);
    if (!l || this.seen.has(l.mint)) return;
    this.seen.add(l.mint);
    if (this.seen.size > 20_000) this.seen = new Set([...this.seen].slice(-10_000));
    this.stats.received++;
    if (this.queue.length >= MAX_QUEUE) {
      this.queue.shift();
      this.stats.dropped++;
    }
    this.queue.push({ ...l, attempts: 0 });
  }

  /** Start (or keep) the stream and the alarm loop. Called by the cron trigger and every request. */
  async ensure() {
    await this.openStream();
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    return this.status();
  }

  async alarm() {
    try {
      await this.openStream();
      if (this.ws && Date.now() - this.lastPing > PING_MS) {
        this.ws.send(JSON.stringify({ event: 'ping' }));
        this.lastPing = Date.now();
      }
      // A silent stream for 2 minutes means a dead connection: drop it so the next connect() reopens it.
      if (this.ws && this.stats.lastMessageAt && Date.now() - this.stats.lastMessageAt > 120_000) {
        try {
          this.ws.close(1000, 'stale');
        } catch {}
        this.ws = null;
      }
      await this.drain();
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    }
  }

  private async drain() {
    const batch = this.queue.splice(0, BATCH);
    if (!batch.length) return;
    const ready: Queued[] = [];
    await Promise.all(
      batch.map(async (q) => {
        if (q.metadataUri && !q.twitter) {
          const md = await fetchMetadata(q.metadataUri);
          if (md) {
            q.twitter ??= md.twitter;
            q.website ??= md.website;
            q.telegram ??= md.telegram;
            q.description ??= md.description;
            q.logo ??= md.image;
          } else if (++q.attempts < 3) {
            this.queue.push(q); // retry on a later alarm
            return;
          } else this.stats.metadataFailed++;
        }
        ready.push(q);
      }),
    );
    if (!ready.length) return;
    const now = Date.now();
    const stmt = this.env.DB.prepare(
      `INSERT OR REPLACE INTO launches (mint, name, symbol, logo, description, source, deployer, created_at, metadata_uri, twitter, website, telegram, post_id, recorded_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    );
    await this.env.DB.batch(
      ready.map((q) => {
        const post = postIdOfLink(q.twitter) ?? postIdOfLink(q.website);
        if (post) this.stats.withPostLink++;
        return stmt.bind(q.mint, q.name, q.symbol, q.logo, q.description, q.source, q.deployer, q.createdAt, q.metadataUri, q.twitter, q.website, q.telegram, post, now);
      }),
    );
    this.stats.recorded += ready.length;
  }

  status() {
    return {
      connected: !!this.ws && this.ws.readyState === WebSocket.OPEN,
      ...this.stats,
      lastMessageAgoMs: this.stats.lastMessageAt ? Date.now() - this.stats.lastMessageAt : null,
      queued: this.queue.length,
    };
  }
}

/** Metadata JSON with a timeout, a size cap and IPFS gateway fallback. */
async function fetchMetadata(uri: string): Promise<ReturnType<typeof linksFromMetadata> | null> {
  if (!/^https:\/\//i.test(uri)) return null;
  for (const url of gatewayAlternatives(uri).slice(0, 3)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4_000), headers: { accept: 'application/json' } });
      if (!res.ok) continue;
      const text = await res.text();
      if (text.length > 200_000) return null;
      return linksFromMetadata(JSON.parse(text));
    } catch {
      /* next gateway */
    }
  }
  return null;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

function authorized(req: Request, env: Env): boolean {
  const got = req.headers.get('authorization') ?? '';
  const want = `Bearer ${env.ARGUS_WATCHER_TOKEN}`;
  if (!env.ARGUS_WATCHER_TOKEN || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

const stub = (env: Env) => env.WATCHER.get(env.WATCHER.idFromName('solana-launches'));

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    ctx.waitUntil(stub(env).ensure().catch(() => {}));
    if (url.pathname === '/health') {
      const s = await stub(env).ensure();
      return json({ ok: true, connected: s.connected, lastMessageAgoMs: s.lastMessageAgoMs });
    }
    if (!authorized(req, env)) return json({ error: 'unauthorized' }, 401);
    if (url.pathname === '/v1/status') {
      const s = await stub(env).ensure();
      const total = await env.DB.prepare('SELECT COUNT(*) n, SUM(post_id IS NOT NULL) linked, MIN(recorded_at) first FROM launches').first<{ n: number; linked: number; first: number }>();
      return json({ ...s, stored: total?.n ?? 0, storedWithPostLink: total?.linked ?? 0, firstRecordedAt: total?.first ?? null });
    }
    const m = url.pathname.match(/^\/v1\/post\/(\d{5,25})$/);
    if (m) {
      const rows = await env.DB.prepare(
        'SELECT mint, name, symbol, logo, description, source, created_at, twitter, website, telegram, recorded_at FROM launches WHERE post_id = ?1 ORDER BY created_at LIMIT 50',
      )
        .bind(m[1])
        .all();
      return json({ postId: m[1], tokens: rows.results });
    }
    if (url.pathname === '/v1/launches') {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50)));
      const rows = await env.DB.prepare('SELECT mint, name, symbol, source, created_at, twitter, post_id, recorded_at FROM launches ORDER BY rowid DESC LIMIT ?1').bind(limit).all();
      return json({ launches: rows.results });
    }
    return json({ error: 'not found' }, 404);
  },

  // Every minute: make sure the stream is up even if Cloudflare restarted the object.
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(stub(env).ensure().then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
