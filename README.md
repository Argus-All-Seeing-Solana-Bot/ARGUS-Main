# Argus

Argus is a Chrome extension that tells you which Solana token an X post is about, and shows the evidence for each answer. It works without a wallet and never asks for one. (The planned $ARGUS token, token issuance and trading are outside this release.)

There are four ways to check a post. Each opens the Argus side panel:

* **The Argus button on posts** (recommended): turn on *Argus button on posts* in the panel. Chrome asks once for x.com access; Argus then adds its eye to every post's action row, so you can check any post right from the timeline. The button script reads nothing on its own; a post is read only when you click its button. Turn it off from the same switch to remove the access again.
* **Toolbar icon:** open a post (`x.com/<user>/status/<id>`) and click the Argus icon.
* **Keyboard:** on an open post, press **⌥⇧A** (Alt+Shift+A); change it at `chrome://extensions/shortcuts`.
* **Right-click** a post's image or timestamp, anywhere on x.com, and choose **Check this post with Argus**.

Argus then:

1. reads only the post whose ID is in the URL (replies, the thread above, avatars and other posts are ignored). A quoted post is read separately and labelled as such;
2. finds Solana addresses and token/pair links (DEX Screener, pump.fun, Birdeye, Solscan, Jupiter, GMGN, GeckoTerminal, DEXTools, Photon, Axiom and others) and verifies each address on chain over Solana RPC. Mints (SPL Token and Token-2022) are kept apart from wallets, pools, token accounts, programs and addresses with no account;
3. finds tokens whose **own metadata or DEX Screener profile links this exact post** (creators often point their token at the post it is based on), including brand-new launches recorded by the always-on **launch watcher** (below);
4. hashes the post's images and compares them with the artwork of every indexed token (exact pixel hash plus perceptual hashes);
5. **searches beyond the index live**: it queries DEX Screener with the post's tickers and short phrases, pulls each new candidate's image and links through Helius, and checks them the same way. Every token it checks is added to the index, so Argus gets better with use;
6. **enriches every token it shows** through Helius DAS and the mint account: image, description, X / website / Telegram links, supply, and whether the mint and freeze authorities are renounced;
7. treats `$TICKER` text as a weak lead only;
8. labels every candidate by its actual evidence (**explicit address**, **token link**, **links this post**, **same artwork**, **similar artwork**, **ticker text**), shows conflicts, and says **"No reliable match in the current index."** when the evidence is weak.

```
 x.com tab ──(activeTab, after a click)──► service worker ──POST /v1/lookup──► Argus API (Node, loopback)
     ▲                                          │                                   │
  extract.ts                               side panel UI                 SQLite index · Solana RPC
  (injected once per click)                (per-tab state)               DEX Screener · X media (pbs.twimg.com)
```

## Install and run locally (macOS, Linux)

Requirements: Node.js 22.13 or newer (developed on Node 26.7), npm, and Google Chrome 116 or newer.

```bash
git clone <this repo> argus && cd argus
```

```bash
npm install
```

```bash
cp .env.example .env
```

Edit `.env` and set `SOLANA_RPC_URL`. Use a Helius URL (or another RPC with the DAS API): token images, descriptions and live search use `getAssetBatch`, and Helius's image CDN avoids most IPFS gateway rate limits. The public endpoint still verifies addresses, but found tokens then show without images or details. The key stays in `.env` on your machine and is never sent to the extension or written to recorded fixtures. Raise `SOLANA_RPC_RPS` to match your plan.

Build an index of tokens and their artwork (see [Indexing](#indexing)). For example:

```bash
npm run index -- --discover "pepe,cat,dog,wif,bonk" --limit 300
```

Or start from the 2,029-token index built for the evaluation (artwork fetched 2026-11-29) and refresh it later:

```bash
mkdir -p data && cp eval/index-snapshot.sqlite data/argus.sqlite
```

Start the API (keep this terminal open):

```bash
npm run api
```

Build the extension:

```bash
npm run build
```

Load it in Chrome:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `dist/extension` folder in this repository.
4. Pin Argus from the puzzle-piece menu so the icon is visible.
5. Click the Argus icon once, then turn on **Argus button on posts** in the panel (Chrome asks for x.com access). Every post on your timeline now has an Argus eye; click it to check that post.

The header pill in the panel shows whether the API is reachable. To lock the API to your installed extension, copy its ID from `chrome://extensions` into `ARGUS_ALLOWED_ORIGINS=chrome-extension://<id>` in `.env` and restart the API.

## Commands

| Command | What it does |
|---|---|
| `npm run api` | Start the API on `http://127.0.0.1:8787` |
| `npm run index -- --file mints.txt` | Index the mints listed in a file (one per line, `#` comments allowed) |
| `npm run index -- --mint <MINT> --mint <MINT>` | Index specific mints |
| `npm run index -- --discover "pepe,cat" --limit 200` | Discover Solana mints through DEX Screener search, then index them |
| `npm run index -- --discover-latest` | Index the newest DEX Screener token profiles |
| `npm run index -- --retry-failed` | Re-fetch artwork for tokens whose artwork failed |
| `npm run coverage` | Show what the index covers: tokens, artworks by source, failures, refresh times, recent runs |
| `npm run build` | Build the unpacked extension into `dist/extension` |
| `npm test` | Unit and integration tests (no network) |
| `npm run smoke` | Load the built extension in Chrome for Testing and run a lookup end to end (offline, recorded providers) |
| `npm run demo` | The three demos on real X posts, with side-panel screenshots in `demos/output/` |
| `npm run eval` | Held-out image-matching evaluation, writes `eval/REPORT.md` |
| `npm run typecheck` | TypeScript checks for the API and the extension |

### Indexing

Records are keyed by mint address. For each mint the indexer:

* confirms over RPC that the address is a mint (SPL Token or Token-2022). Pools, wallets and other accounts are recorded as rejected;
* reads name, symbol and metadata URI from the Token-2022 metadata extension or the Metaplex metadata account (batched, 100 per RPC call);
* fetches DEX Screener pairs (for pair-link resolution and market context) and the token's DEX Screener icon;
* fetches artwork from two sources, the on-chain metadata image and the DEX Screener icon, and stores each one's source URL, hashes, a thumbnail and its fetch time. Failures are stored with the reason (host not allowlisted, gateway rate limit, not an image);
* skips mints refreshed within `--max-age` (default 24h) unless `--force` is given.

The panel footer and `npm run coverage` report how many tokens and images were searched and when they were refreshed, so a "no match" answer is read against what Argus actually checked.

## Launch watcher (always on, Cloudflare)

`workers/launch-watcher` is a Cloudflare Worker that records every new Solana token as it launches, so Argus can answer "which tokens link this post?" even for coins named nothing like the post.

* A Durable Object keeps a WebSocket open to **Mobula's Pulse V2 stream** (newest Solana tokens: pump.fun, Meteora DBC and others). Mobula sends each token without socials at launch, so the watcher reads each token's metadata JSON itself (from IPFS gateways that accept server requests) to get its X, website and Telegram links.
* Launches are written to **D1** (`argus-launches`), with the X post ID each one links. In testing, roughly a third to a half of new launches link an X post.
* An alarm drains the queue every 8 seconds and pings Mobula every 30 seconds; a one-minute cron restarts the stream if Cloudflare ever evicts the object.
* Endpoints (all but `/health` need `Authorization: Bearer $ARGUS_WATCHER_TOKEN`): `GET /health`, `GET /v1/status`, `GET /v1/post/:postId` (tokens linking that post), `GET /v1/launches?limit=50`.
* The local API asks `/v1/post/:id` on every lookup when `ARGUS_WATCHER_URL` and `ARGUS_WATCHER_TOKEN` are set, and copies the answer into the local index. If the watcher is down, lookups still complete and say so.

Deploy (needs a Mobula plan with WebSocket feeds, i.e. Growth or Enterprise):

```bash
cd workers/launch-watcher && npm install
```

```bash
npx wrangler d1 create argus-launches
```

Put the printed `database_id` in `wrangler.jsonc`, then:

```bash
npx wrangler d1 execute argus-launches --remote --file=schema.sql
```

```bash
npx wrangler deploy
```

```bash
npx wrangler secret put MOBULA_API_KEY
```

```bash
npx wrangler secret put ARGUS_WATCHER_TOKEN
```

Use a long random value for `ARGUS_WATCHER_TOKEN` and put the same value plus the worker URL (`ARGUS_WATCHER_URL=https://argus-launch-watcher.<your-subdomain>.workers.dev`) in the API's `.env`. To run it locally instead, copy the two secrets into `workers/launch-watcher/.dev.vars` (gitignored) and run `npx wrangler dev`.

Free-plan budget: one always-on Durable Object (about 11,000 GB-seconds a day at 128 MB) and one D1 row per launch (about 40,000 a day) both fit the Workers Free allowances at current launch rates, with little headroom. If launch volume grows, the Workers Paid plan removes the limits. Mobula bills WebSockets at 1 credit per minute open plus usage.

## How results are labelled

| Evidence | Meaning | Strength |
|---|---|---|
| Explicit address | A verified mint (or a pool address that resolves to one) is written in the post. "Address appears in this post." | strong |
| Token link | A link in the post points at the token or at one of its trading pairs | strong |
| Links this post | The token's own metadata or DEX Screener profile links this post. That is the token's claim, not the post author's endorsement; several tokens often claim the same viral post | moderate |
| Same artwork | A post image is pixel-identical to a token's indexed artwork after normalisation | moderate |
| Similar artwork | A post image is a resized, recompressed or cropped version of a token's artwork | moderate |
| Ticker text | A `$TICKER` in the post equals the token's ticker | weak (lead only) |

Evidence from a quoted post is shown separately and ranked lower. Matching artwork shows that a token uses an image. It does not show which token the artist endorsed, and an earlier trading pair does not either; the panel says so. When the post names one mint and its image matches others, Argus shows a conflict and lists every candidate.

Verdicts: **match**, **conflict**, **ambiguous** (an image shared by several tokens), **no reliable match** (the search finished and found nothing credible), **search incomplete** (a provider failed; Argus does not present this as an empty result).

**Copy findings** puts a short plain-text summary on the clipboard for an X reply, with full mint addresses and the evidence kind for each.

## Security and privacy

* **Permissions:** `activeTab`, `scripting`, `sidePanel`, `contextMenus`, `storage`, and one host permission for the API origin. x.com access is an *optional* permission, requested only when you turn on the in-page button, and its content script is registered only while that access is granted. Without it there is no content script at all: the page is read only after you click the icon, the shortcut or the menu item, and only on that tab. With it, the button script only draws buttons; a post is extracted only when you click its button.
* **Credentials** live in the API's `.env`. The extension contains no keys. RPC URLs are redacted from logs and recorded fixtures.
* **API:** listens on loopback, rejects browser origins other than `chrome-extension://` (or your configured extension ID), caps request bodies at 256 KB and validates every field.
* **Remote fetches** are restricted to allowlisted hosts on every redirect hop, over https only: `pbs.twimg.com` for post media, `t.co` (no redirects followed) for short links, DEX Screener, the RPC host, and a list of IPFS/Arweave gateways and launchpad metadata hosts for artwork. Extend it with `ARGUS_EXTRA_ARTWORK_HOSTS`.
* **Bounds:** downloads are capped (8 MB by default, checked against both the declared and the streamed size), time out after 12 s, and must be images (SVG is refused). Decoding is limited by pixel count (`ARGUS_MAX_IMAGE_PIXELS`), uses the first frame of animations, and runs at most 3 at a time.
* **Rate limits:** a token bucket per provider (Solana RPC, DEX Screener at 240/min against its 300/min limit, 1 req/s per IPFS gateway), backoff on HTTP 429 with `Retry-After`, and fallback across IPFS gateways.
* **Caching:** RPC classifications (mints for a day), DEX Screener responses (2 to 10 minutes), t.co resolutions (a week), post-image hashes (a day) and identical lookups (60 s) are cached in SQLite.
* **Stale results:** each lookup has an ID per tab. A newer lookup, a navigation to another post, closing the tab, or an answer for a different post ID cancels or discards the old one. Before results are shown, the tab's current URL is checked again. The panel only renders the state of the tab it is showing.
* All API data is rendered with `textContent`. The extension page CSP allows scripts from the extension only, connections to the API only, and images from the extension or `data:` URLs.

## Repository layout

```
extension/   MV3 extension: background.ts (toolbar, context menu, lookup lifecycle), controller.ts (per-tab state
             machine), extract.ts (injected post extractor), sidepanel.ts/.html/.css, build.mjs
server/      API (server.ts), lookup pipeline (lookup.ts), providers (Solana RPC, DEX Screener), imaging + matcher,
             bounded HTTP with record/replay, SQLite store, indexer; cli/ for index and coverage commands
shared/      Types and address/link parsing used by both sides
test/        Unit and integration tests; fixtures/xpage.ts builds X-like status pages
scripts/     Chrome smoke test
demos/       Three demos on real posts (demos.json) and their output
eval/        Dataset collection, threshold study (dev split), held-out evaluation, REPORT.md
fixtures/    Recorded provider responses for the offline smoke test
workers/     launch-watcher: Cloudflare Worker + Durable Object streaming new Solana launches into D1
```

## Demos

`npm run demo` runs four real public X posts through the HTTP API against the frozen evaluation index, checks the outcome, and renders each result in the real side panel (`demos/output/*.png`). It replays recorded provider responses. Images (token artwork and X post media) are not committed to the repository, so a fresh clone downloads them once on the first run and caches them under `eval/fixtures/http/`.

| Demo | Post | Result |
|---|---|---|
| Explicit mint | [@LittleBrownBoy_ 2123409883467014330](https://x.com/LittleBrownBoy_/status/2123409883467014330) | match: `CUqsXGf5…pump`, "Address appears in this post.", verified as a Token-2022 mint. Also flags a second token ($WIF, `DD9Y…pump`) that links the post in its own metadata |
| Image shared by many mints | [@cb_doge 2127139705653518434](https://x.com/cb_doge/status/2127139705653518434) | ambiguous: 12 tokens are tied to the post (about 10 link it in their metadata, 8 use its image), several found by live search. All are listed, none is picked |
| Unknown meme | [@elonmusk 1585341984679469056](https://x.com/elonmusk/status/1585341984679469056) | "No reliable match in the current index." Live search checked 15 more tokens; none uses the image or links the post |
| Found by live search | [@BrianRoemmele 2126974640903840144](https://x.com/BrianRoemmele/status/2126974640903840144) | Its token is removed from the demo index; live search finds $GROK anyway, by its link to the post and its matching image |

## Evaluation

`npm run eval` runs a held-out evaluation on **50 real public X posts** that carry no mint or token link in their text. Ground truth is independent of the matcher: the expected token is the one whose own metadata or DEX Screener profile links the post. 10 of the 50 have their tokens removed from the index (unknown memes). Thresholds were set on a separate 16-post dev split. The latest numbers:

| | |
|---|---|
| Expected mint in top 3 (all 50 / the 38 whose token has indexed artwork) | 24% (12/50) / 32% (12/38) |
| Strong but incorrect single match | 0% (0/50) |
| When Argus answered, an expected mint was among its candidates | 100% (12/12) |
| Abstained (all / where the answer was not findable) | 76% (38/50) / 100% (12/12) |

With live search beyond the index (image evidence only, `node eval/run.ts --discovery`): 26% (13/50) in the top 3, still 0 strong-but-incorrect matches. Live search rediscovered one held-out token by its image.

Argus is precise and conservative on images: it misses most answerable posts because token logos are usually crops, cut-outs or entirely different pictures from the posts they link. The new **links this post** evidence finds most of those tokens in practice, but it cannot be scored here, because this evaluation's ground truth is that same link; both evaluation modes switch it off. Details, per-post rows and the live/recorded split: [eval/REPORT.md](eval/REPORT.md). `eval/collect.ts` rebuilds the dataset; `eval/index-snapshot.sqlite` is the frozen index; `eval/fixtures/` holds the recorded post JSON and provider responses; images are downloaded and cached locally on the first run (not committed), after which reruns are offline.

## Test results

See [TEST_RESULTS.md](TEST_RESULTS.md) for the latest run of every suite (typecheck, 73 unit and integration tests, the Chrome smoke test, the demos).

## Design

The panel's palette comes from the Argus logo: obsidian surfaces (the disc), ivory type and lines (the triangle and eye), and the violet iris as the single accent for actions and highlights. Green, amber and rose are reserved for evidence strength and provider status. To use the original logo file instead of the SVG redraw, save it as `extension/static/logo.png` and rebuild; the toolbar icons and panel header are generated from it.

## Known limitations

* X changes its markup. The extractor relies on `data-testid` attributes (`tweetText`, `tweetPhoto`, `User-Name`) and the timestamp permalink; if those change it reports "post not visible" instead of guessing.
* Image matching only finds tokens that are in the index and whose artwork could be fetched. The coverage line says how big that index is.
* Perceptual hashes catch resizes, recompression and centre crops. They do not catch heavy edits, overlays or memes that place the logo inside a larger scene.
* The smoke test starts lookups through a test-only hook because automation cannot click Chrome's toolbar. The shipped build has no such hook and no x.com host permission.
