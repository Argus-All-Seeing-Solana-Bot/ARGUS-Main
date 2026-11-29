import { createDeps } from '../server/src/app.ts';
const deps = createDeps({ dbPath: ':memory:', httpMode: 'live' });
const M = '73nhbwfVgeiBwjjBZ7Ej7Txhg1LCsMKGnoh18E8Kpump';
const das = await deps.rpc.getAssets([M]);
console.log('DAS:', JSON.stringify(das.get(M)));
const cls = await deps.rpc.classify([M]);
console.log('classify:', JSON.stringify(cls.get(M)));
const j = das.get(M)?.jsonUri;
if (j) { const r = await fetch(j); console.log('json', r.status, (await r.text()).slice(0, 600)); }
const p = await deps.ds.tokenPairs([M]);
console.log('DS pairs:', p.length, p[0] ? JSON.stringify({ dex: p[0].dexId, name: p[0].baseToken.name, sym: p[0].baseToken.symbol, created: p[0].pairCreatedAt, socials: p[0].info?.socials }) : '');
const tok = (id: string) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
const tw = await (await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=2127174562173636652&token=${tok('2127174562173636652')}`)).json();
console.log('post:', JSON.stringify({ text: tw.text, user: tw.user?.screen_name, created: tw.created_at, media: tw.mediaDetails?.map((m: any) => m.media_url_https) }));
