import { DurableObject } from 'cloudflare:workers';
import { launchesFromMobula, LAUNCH_VIEW, LAUNCH_VIEW_LIMIT, type Launch } from './parse.ts';
import { fetchLaunchMetadata } from './metadata.ts';
import { launchValues, UPSERT_LAUNCH } from './launch-store.ts';
import { LaunchOutbox } from './outbox.ts';
import { fetchBackfill, LaunchCoverage } from './backfill.ts';

export interface Env {
  WATCHER: DurableObjectNamespace<LaunchWatcher>;
  DB: D1Database;
  MOBULA_API_KEY: string;
  ARGUS_WATCHER_TOKEN: string;
  ARGUS_EXTRA_METADATA_HOSTS?: string;
}

const MOBULA_WS = 'https://api.mobula.io';
const ALARM_MS = 8_000;
const PING_MS = 30_000;
const INACTIVE_MS = 120_000;

export class LaunchWatcher extends DurableObject<Env> {
  private ws: WebSocket | null = null;
  private connecting = false;
  private seen = new Set<string>();
  private stats = {
    since: Date.now(),
    connects: 0,
    received: 0,
    recorded: 0,
    withPostLink: 0,
    metadataFailed: 0,
    dropped: 0,
    lastMessageAt: 0,
    lastLaunchAt: 0,
    lastError: '',
  };
  private lastPing = 0;
  private openedAt = 0;
  private lastFeedAt = 0;
  private readonly outbox: LaunchOutbox;
  private readonly coverage: LaunchCoverage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const extraHosts = (env.ARGUS_EXTRA_METADATA_HOSTS ?? '')
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
    this.outbox = new LaunchOutbox(ctx.storage.kv, {
      flush: () => ctx.storage.sync(),
      loadMetadata: (uri, attempt) => fetchLaunchMetadata(uri, attempt, extraHosts),
      async writeLaunches(launches, recordedAt) {
        const stmt = env.DB.prepare(UPSERT_LAUNCH);
        const replies = await env.DB.batch(launches.map((launch) => stmt.bind(...launchValues(launch, recordedAt))));
        if (replies.length !== launches.length || replies.some((result) => !result.success))
          throw new Error('D1 did not confirm the whole launch batch');
      },
    });
    this.coverage = new LaunchCoverage(ctx.storage.kv, {
      load: (range) => fetchBackfill(range, env.MOBULA_API_KEY),
      enqueue: (launch, now) => this.outbox.enqueue(launch, now),
      transaction: (run) => ctx.storage.transactionSync(run),
    });
  }

  private async openStream() {
    if (!this.env.MOBULA_API_KEY || this.connecting || (this.ws && this.ws.readyState === WebSocket.OPEN)) return;
    this.connecting = true;
    const handshake = new AbortController();
    const timer = setTimeout(() => handshake.abort(), 8_000);
    try {
      const res = await fetch(MOBULA_WS, { headers: { Upgrade: 'websocket' }, signal: handshake.signal });
      clearTimeout(timer);
      const ws = res.webSocket;
      if (!ws) throw new Error(`Mobula did not upgrade the connection (HTTP ${res.status})`);
      ws.accept();
      const session = crypto.randomUUID();
      const clear = () => {
        if (this.ws === ws) this.ws = null;
      };
      ws.addEventListener('close', clear);
      ws.addEventListener('error', clear);
      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws) return;
        try {
          this.onMessage(ev.data, session);
        } catch (error) {
          this.stats.lastError = error instanceof Error ? error.message : 'Launch intake failed';
          this.closeStream('intake failure');
        }
      });
      this.ws = ws;
      this.lastFeedAt = 0;
      ws.send(
        JSON.stringify({
          type: 'pulse-v2',
          authorization: this.env.MOBULA_API_KEY,
          payload: {
            assetMode: true,
            views: [
              {
                name: LAUNCH_VIEW,
                model: 'new',
                chainId: ['solana:solana'],
                sortBy: 'created_at',
                sortOrder: 'desc',
                limit: LAUNCH_VIEW_LIMIT,
                maxUpdatesPerMinute: 1,
              },
            ],
          },
        }),
      );
      this.stats.connects++;
      this.openedAt = this.lastPing = Date.now();
    } catch (error) {
      this.stats.lastError = error instanceof Error ? error.message : 'Mobula connection failed';
      this.closeStream('connect failure');
    } finally {
      clearTimeout(timer);
      this.connecting = false;
    }
  }

  private closeStream(reason: string) {
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close(1000, reason);
    } catch {
      return;
    }
  }

  private onMessage(data: unknown, session: string) {
    const now = Date.now();
    this.stats.lastMessageAt = now;
    let msg: unknown;
    try {
      const raw =
        typeof data === 'string'
          ? data
          : data instanceof ArrayBuffer && data.byteLength <= 1_000_000
            ? new TextDecoder().decode(data)
            : null;
      if (!raw || raw.length > 1_000_000) return;
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const m = msg as { type?: string; event?: string; error?: unknown };
    if (m.type === 'error' || m.error) {
      this.stats.lastError = 'Mobula stream reported an error';
      this.closeStream('stream error');
      return;
    }
    const launches = launchesFromMobula(msg);
    const heartbeat = this.lastFeedAt && (m.type === 'pong' || m.event === 'pong');
    if (!launches && !heartbeat) return;
    for (const launch of launches ?? []) this.enqueue(launch, now);
    this.coverage.observe(session, now);
    this.lastFeedAt = now;
  }

  private enqueue(launch: Launch, now: number) {
    if (this.seen.has(launch.mint)) return;
    try {
      this.outbox.enqueue(launch, now);
    } catch (error) {
      this.stats.dropped++;
      this.stats.lastError =
        error instanceof Error ? error.message : 'Launch could not be queued in Durable Object storage';
      this.coverage.reportDropped(launch.createdAt ?? now, now);
      return;
    }
    this.seen.add(launch.mint);
    if (this.seen.size > 20_000) this.seen = new Set([...this.seen].slice(-10_000));
    this.stats.received++;
    this.stats.lastLaunchAt = now;
  }

  async ensure() {
    await this.openStream();
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  async alarm() {
    try {
      const now = Date.now();
      if (this.ws && now - Math.max(this.openedAt, this.lastFeedAt) > INACTIVE_MS) this.closeStream('stale');
      await this.openStream();
      if (this.ws && now - this.lastPing > PING_MS) {
        try {
          this.ws.send(JSON.stringify({ event: 'ping' }));
          this.lastPing = now;
        } catch {
          this.closeStream('ping failed');
        }
      }
      const receipt = await this.outbox.drain(Date.now());
      this.stats.recorded += receipt.recorded;
      this.stats.withPostLink += receipt.withPostLink;
      this.stats.metadataFailed += receipt.metadataFailed;
      await this.coverage.recover(Date.now()).catch((error: unknown) => {
        this.stats.lastError = error instanceof Error ? error.message : 'Launch backfill could not be queued';
        console.error('Launch backfill failed', this.stats.lastError);
      });
    } catch (error) {
      this.stats.lastError = error instanceof Error ? error.message : 'Launch drain failed';
      console.error('Launch drain failed', this.stats.lastError);
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    }
  }

  async status() {
    await this.ensure();
    const now = Date.now();
    return {
      ...this.health(now),
      ...this.stats,
      lastLaunchAgoMs: this.stats.lastLaunchAt ? now - this.stats.lastLaunchAt : null,
      ...this.outbox.pending(now),
      coverage: this.coverage.status(),
    };
  }

  health(now = Date.now()) {
    return {
      connected: Boolean(this.lastFeedAt && this.ws?.readyState === WebSocket.OPEN),
      lastMessageAgoMs: this.stats.lastMessageAt ? now - this.stats.lastMessageAt : null,
    };
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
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
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    if (url.pathname === '/health') {
      return json({ ok: true, ...(await stub(env).health()) });
    }
    if (!authorized(req, env)) return json({ error: 'unauthorized' }, 401);
    if (url.pathname === '/v1/status') {
      const [s, total] = await Promise.all([
        stub(env).status(),
        env.DB.prepare(
          'SELECT COUNT(*) n, SUM(post_id IS NOT NULL) linked, MIN(recorded_at) first FROM launches',
        ).first<{ n: number; linked: number; first: number }>(),
      ]);
      return json({
        ...s,
        stored: total?.n ?? 0,
        storedWithPostLink: total?.linked ?? 0,
        firstRecordedAt: total?.first ?? null,
      });
    }
    const m = url.pathname.match(/^\/v1\/post\/(\d{5,25})$/);
    if (m) {
      const rows = await env.DB.prepare(
        'SELECT mint, name, symbol, logo, description, source, created_at, twitter, website, telegram, recorded_at FROM launches WHERE post_id = ?1 ORDER BY created_at IS NULL, created_at, mint LIMIT 50',
      )
        .bind(m[1])
        .all();
      return json({ postId: m[1], tokens: rows.results });
    }
    if (url.pathname === '/v1/launches') {
      const rawLimit = url.searchParams.get('limit');
      if (rawLimit !== null && !/^\d{1,4}$/.test(rawLimit))
        return json({ error: 'limit must be a positive integer' }, 400);
      const limit = Math.min(200, Math.max(1, Number(rawLimit ?? 50)));
      const rows = await env.DB.prepare(
        'SELECT mint, name, symbol, source, created_at, twitter, post_id, recorded_at FROM launches ORDER BY rowid DESC LIMIT ?1',
      )
        .bind(limit)
        .all();
      return json({ launches: rows.results });
    }
    return json({ error: 'not found' }, 404);
  },

  // Every minute: make sure the stream is up even if Cloudflare restarted the object.
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(stub(env).ensure());
  },
} satisfies ExportedHandler<Env>;
