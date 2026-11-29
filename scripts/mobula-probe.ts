// Probe Mobula's Pulse V2 stream for new Solana launches: prints message types,
// how many new tokens arrive, and whether they carry a twitter/post link.
//   node scripts/mobula-probe.ts [seconds=45]
import { existsSync } from 'node:fs';

if (existsSync(new URL('../.env', import.meta.url))) process.loadEnvFile(new URL('../.env', import.meta.url).pathname);
const KEY = process.env.MOBULA_API_KEY;
if (!KEY) throw new Error('MOBULA_API_KEY missing from .env');
const seconds = Number(process.argv[2] ?? 45);

const ws = new WebSocket('wss://api.mobula.io');
const types: Record<string, number> = {};
const tokens = new Map<string, { name?: string; symbol?: string; twitter?: string | null; source?: string; createdAt?: string }>();
let sample: unknown = null;
let firstError: unknown = null;

ws.addEventListener('open', () => {
  ws.send(JSON.stringify({
    type: 'pulse-v2',
    authorization: KEY,
    payload: { assetMode: true, views: [{ name: 'argus-new', chainId: ['solana:solana'], sortBy: 'created_at', sortOrder: 'desc', limit: Number(process.env.PROBE_LIMIT ?? 100), ...(process.env.PROBE_MAXUPM ? { maxUpdatesPerMinute: Number(process.env.PROBE_MAXUPM) } : {}) }] },
  }));
  console.log('connected, subscribed');
});
ws.addEventListener('message', (ev) => {
  let m: any;
  try {
    m = JSON.parse(String(ev.data));
  } catch {
    types['non-json'] = (types['non-json'] ?? 0) + 1;
    return;
  }
  const t = m.type ?? m.event ?? 'unknown';
  types[t] = (types[t] ?? 0) + 1;
  if (t === 'error' || m.error) firstError ??= m;
  const list: any[] = t === 'new-token' ? [m.payload?.token] : t === 'init' || t === 'sync' ? (m.payload?.data ?? m.payload?.tokens ?? Object.values(m.payload?.views ?? {}).flatMap((v: any) => v?.data ?? [])) : [];
  for (const d of list) {
    if (!d) continue;
    const tk = d.token ?? d;
    if (!tk?.address) continue;
    if (t === 'new-token' && !sample) sample = d;
    tokens.set(tk.address, { name: tk.name, symbol: tk.symbol, twitter: d.socials?.twitter ?? null, source: tk.source, createdAt: tk.createdAt ?? d.created_at });
  }
});
ws.addEventListener('close', (e) => console.log('closed', e.code, e.reason));
ws.addEventListener('error', (e) => console.log('ws error', (e as ErrorEvent).message ?? e));

setTimeout(() => {
  const all = [...tokens.values()];
  const withTw = all.filter((x) => x.twitter);
  const withPost = withTw.filter((x) => /\/status\/\d+/.test(x.twitter!));
  console.log('message types:', types);
  if (firstError) console.log('error message:', JSON.stringify(firstError).slice(0, 400));
  console.log(`tokens seen: ${all.length}, with twitter: ${withTw.length}, twitter is a post link: ${withPost.length}`);
  console.log('sources:', Object.entries(all.reduce<Record<string, number>>((o, x) => ((o[x.source ?? '?'] = (o[x.source ?? '?'] ?? 0) + 1), o), {})));
  console.log('examples:', JSON.stringify(withPost.slice(0, 3)));
  if (sample) console.log('sample new-token keys:', Object.keys(sample as object).join(','), '| socials:', JSON.stringify((sample as any).socials));
  ws.close();
  setTimeout(() => process.exit(0), 300);
}, seconds * 1000);
