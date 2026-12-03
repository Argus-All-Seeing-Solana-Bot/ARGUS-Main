# Argus

Argus is a Chrome extension that tells you which Solana token an X post is about, and shows the evidence for each answer. It works without a wallet and never asks for one. (The planned $ARGUS token, token issuance and trading are outside this release.)

There are four ways to check a post. Each opens the Argus side panel:

* **The Argus button on posts** (recommended) appears when you turn on **Argus buttons on X** in the panel. Chrome asks once for X access. Then you can click the eye in a post’s action row to check it. Turn off the same switch to remove access.
* **Toolbar icon:** open a post (`x.com/<user>/status/<id>`) and click the Argus icon.
* **Keyboard:** on an open post, press **⌥⇧A** (Alt+Shift+A); change it at `chrome://extensions/shortcuts`.
* **Right-click** a post's image or timestamp, anywhere on x.com, and choose **Check this post with Argus**.

Argus then:

1. reads only the post whose ID is in the URL (replies, the thread above, avatars and other posts are ignored). A quoted post is read separately and labelled as such;
2. finds Solana addresses and token/pair links (DEX Screener, pump.fun, Birdeye, Solscan, Jupiter, GMGN, GeckoTerminal, DEXTools, Photon, Axiom and others) and verifies each address on chain over Solana RPC. Mints (SPL Token and Token-2022) are kept apart from wallets, pools, token accounts, programs and addresses with no account;
3. finds tokens whose **own metadata or DEX Screener profile links this exact post** (creators often point their token at the post it is based on), including brand-new launches recorded by the always-on **launch watcher** (below);
4. hashes the post's images and compares them with indexed artwork. The matcher also checks edge crops on wide or tall images with stricter similarity thresholds;
5. **searches beyond the index live** using DEX Screener and, when configured, Mobula. It checks the tokens it finds for corroborating links and artwork and indexes verified mints for later lookups;
6. shows market cap, holder count, 24-hour volume and token age. Helius and the mint account supply artwork, descriptions, links and mint and freeze authority details;
7. treats `$TICKER` text as a weak lead only;
8. labels every candidate by its actual evidence (**explicit address**, **token link**, **links this post**, **same artwork**, **similar artwork**, **ticker text**), shows conflicts, and says **"No reliable match in the current index."** when the evidence is weak.

```
 x.com tab ──(activeTab, after a click)──► service worker ──POST /v1/lookup──► Argus API (Node, loopback)
     ▲                                          │                                   │
  extract.ts                               side panel UI                 SQLite index · Solana RPC
  (injected once per click)                (per-tab state)               DEX Screener · X media (pbs.twimg.com)
```

## Install and run locally (macOS, Linux)

Requirements: Node.js 22.22.2 or newer in the 22.x series, 24.15.0 or newer in the 24.x series, or 26 or newer. You also need npm and Google Chrome 116 or newer.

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

Set `MOBULA_API_KEY` in the API's `.env` for token-wide metrics and live Mobula search. `MOBULA_RPS` limits the combined REST request rate. The extension uses the local API for these requests.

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

Build the extension against the local API:

```bash
ARGUS_API_ORIGIN=http://127.0.0.1:8787 npm run build
```

Run `npm run build` without an API override to use the hosted service. After reloading Argus in Chrome, open its panel and select **Enable lookups**.

Load it in Chrome:

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `dist/extension` folder in this repository.
4. Pin Argus from the puzzle-piece menu so the icon is visible.
5. Click the Argus icon once, then turn on **Argus buttons on X** in the panel (Chrome asks for X access). Use the eye to check a post or look for tokens on a profile.

The header pill in the panel shows whether the API is reachable. To lock the API to your installed extension, copy its ID from `chrome://extensions` into `ARGUS_ALLOWED_ORIGINS=chrome-extension://<id>` in `.env` and restart the API.

## Chrome Web Store release

1. **Host the lookup API.** Use the [Cloudflare deployment](#cloudflare-api) with D1 and a private image Container. The hosted Worker rate-limits API calls and keeps provider keys in Worker secrets. Set provider spend limits and monitor usage before an unlisted test. `ARGUS_ALLOWED_ORIGINS` restricts browser origins.
2. **Build against the actual API origin.** Set `ARGUS_API_ORIGIN` to the deployed HTTPS origin and run `npm run build:store`. This writes `dist/argus-<version>-web-store.zip`. Use `npm run smoke:store` for the isolated Chrome setup test, then test the final package with the deployed service. A fresh install should complete a post lookup, a profile lookup and an inline chart. Check the listing ID and restrict browser origins once it is assigned. [Preparing the ZIP](https://developer.chrome.com/docs/webstore/prepare)
3. **Publish the privacy and support pages.** The policy needs to describe the actual operator, recipients, retention, support contact and Limited Use disclosure. Argus sends selected X post content or profile references after consent. Optional previews send recognized references from visible posts, including posts visible while signed in. Saved calls and wallet tracking preferences are stored in Chrome. Check the policy against the deployed logging, storage and data providers, then enter its public URL in the dashboard. [User data policy](https://developer.chrome.com/docs/webstore/program-policies/policies#protecting-user-privacy) · [Privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
4. **Confirm content rights.** Review public redistribution of the imported KOL roster and avatar images, as well as the bundled third-party platform marks. Asset sources are listed in `extension/static/brands/SOURCES.md`. Use your own licensed imagery where permissions are unclear. [Chrome Web Store program policies](https://developer.chrome.com/docs/webstore/program-policies/policies)
5. **Prepare the listing and start with an unlisted test.** Use a registered Web Store developer account, one screenshot and the small promotional tile, the permission explanations below, and a working support link. Submit for review with manual publishing and verify the installed version with testers before making it public. Connect the homepage’s Chrome link when the listing URL exists. [Register](https://developer.chrome.com/docs/webstore/register) · [Listing images](https://developer.chrome.com/docs/webstore/images) · [Publish](https://developer.chrome.com/docs/webstore/publish)

**Single purpose** — Identify Solana tokens referenced on X and show the evidence, price history and wallet activity for each match.

| Permission | Reason |
|---|---|
| `activeTab`, `scripting` | Read the post a user asks Argus to check. Register the X controls after an optional host grant. |
| `sidePanel` | Show token matches, their evidence and saved calls. |
| `contextMenus` | Start a lookup from the selected post link or image on X. |
| `storage` | Persist browser-local settings, saved calls and tracked wallets, and keep lookup state per tab during the browser session. |
| Optional X and Twitter host access | Add the post and profile buttons. Automatic inline previews have their own opt-in. |
| Argus API origin | Send token lookup and chart requests to the configured HTTPS service. |

## Cloudflare API

The Worker serves the same `/v1` routes as the local API. The token index, artwork hashes, profile links and expiring cache live in `argus-api-index` on D1. For a lookup that needs image processing, the Worker sends bounded image bytes to a private Container running the same `sharp` pipeline as the local API. The launch watcher and KOL directory retain their own databases. [D1](https://developers.cloudflare.com/d1/) · [Cloudflare Containers](https://developers.cloudflare.com/containers/)

Use the existing Wrangler installation in `workers/launch-watcher`. `npm run cloudflare:check` applies the schema to disposable local D1 and tests the Worker routes. The standard test suite checks the image protocol against a local Node process using `sharp`.

Deployment uses Workers Paid and the private image pinned by digest in `workers/argus-api/wrangler.jsonc`. When the image server or its dependencies change, build the Linux amd64 image from `workers/argus-api/image-container/Dockerfile`, push it to the account registry, and update the digest. Worker-only deploys reuse the pinned image.

Set the Worker secrets `SOLANA_RPC_URL`, `MOBULA_API_KEY`, `ARGUS_WATCHER_URL`, `ARGUS_WATCHER_TOKEN`, `ARGUS_KOL_DIRECTORY_URL`, and `ARGUS_KOL_DIRECTORY_TOKEN`. Use the values already configured for the local service. Optionally set `ARGUS_ALLOWED_ORIGINS` to the allowed Chrome extension origins once their IDs are assigned. [Container image management](https://developers.cloudflare.com/containers/guides/image-management/) · [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

```bash
npm run cloudflare:migrate -- --remote
npm run cloudflare:deploy
```

To bootstrap an empty D1 index from an existing Argus SQLite database, export it into a private temporary directory and import it after the migration. The exporter excludes request caches and provider secrets. The seed contains public token and artwork records and is intended for a fresh database. Use the export only when the target has no indexed tokens.

```bash
node scripts/export-d1-index.ts data/argus.sqlite /path/to/private/seed.sql
node workers/launch-watcher/node_modules/wrangler/bin/wrangler.js d1 execute argus-api-index --remote --config workers/argus-api/wrangler.jsonc --file /path/to/private/seed.sql
```

After the deploy, check `/v1/health`, `/v1/coverage` and a lookup with artwork on the assigned HTTPS hostname. Then build and test the Store ZIP against that origin.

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
| `npm run build` | Build the unpacked extension into `dist/extension` with the hosted API as the default |
| `npm run build:store` | Build a Chrome Web Store ZIP using an explicit HTTPS `ARGUS_API_ORIGIN` |
| `npm test` | Unit and integration tests (no network) |
| `npm run smoke` | Load the built extension in Chrome for Testing and run a lookup end to end (offline, recorded providers) |
| `npm run smoke:store` | Check the Store build’s fresh-install permissions and consent in a disposable Chrome profile |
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

`workers/launch-watcher` records Solana launches received from Mobula so Argus can find tokens that link an X post even when their names have nothing in common with the post.

* A Durable Object keeps a WebSocket open to **Mobula's Pulse V2 stream** (newest Solana tokens: pump.fun, Meteora DBC and others). Mobula sends each token without socials at launch, so the watcher reads each token's metadata JSON itself (from IPFS gateways that accept server requests) to get its X, website and Telegram links.
* The Durable Object stores pending launches locally and clears them after **D1** (`argus-launches`) acknowledges the write. Replays preserve the original record and can fill missing data. The watcher reads the latest five launches in its subscribed view when it connects.
* After a reconnect or a failed live intake, the watcher uses Mobula's [Pulse REST endpoint](https://docs.mobula.io/rest-api-reference/endpoint/pulse-post) to fill the gap from the last saved stream checkpoint. It checks up to ten minutes and 100 reported launches per gap, with up to three attempts for a failed request. The watcher reports windows that exceed those limits and uses the next successful subscription to detect time away from the stream. Coverage starts with the first observed subscription.
* An alarm checks the queue about every eight seconds and pings Mobula every 30 seconds. A one-minute cron restarts the stream following eviction.
* Endpoints (all but `/health` need `Authorization: Bearer $ARGUS_WATCHER_TOKEN`): `GET /health`, `GET /v1/status`, `GET /v1/post/:postId` (tokens linking that post), `GET /v1/launches?limit=50`.
* The local API checks `/v1/post/:id` when `ARGUS_WATCHER_URL` and `ARGUS_WATCHER_TOKEN` are set. It imports valid exact-post links and launch timestamps into the local index and reuses the answer for 30 seconds. Results from other sources remain available during a watcher outage.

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

Track the Durable Object and D1 write budgets separately. Queue writes and alarms count toward Durable Objects usage. D1 also counts index writes for launches that link to a post. The protected status endpoint reports the oldest queued batch age, the saved stream checkpoint, and pending or recent backfill results. Its `coverage.limitedGaps` count includes both partial and failed recoveries. A successful backfill means the rows Mobula returned were queued for D1.

## How results are labelled

| Evidence | Meaning | Strength |
|---|---|---|
| Explicit address | A verified mint (or a pool address that resolves to one) is written in the post. "Address appears in this post." | strong |
| Token link | A link in the post points at the token or at one of its trading pairs | strong |
| Links this post | The token's own metadata or DEX Screener profile links this post. That is the token's claim, not the post author's endorsement; several tokens often claim the same viral post | moderate |
| Account and ticker match | The post uses the token's exact cashtag, and the token's published links identify the exact X profile that wrote it | moderate |
| Same artwork | A post image is pixel-identical to a token's indexed artwork after normalisation | moderate |
| Similar artwork | A post image is a resized, recompressed or cropped version of a token's artwork | moderate |
| Ticker text | A `$TICKER` in the post equals the token's ticker | weak (lead only) |

Evidence from a quoted post is shown separately and ranked lower. A verified contract named in the focal post takes priority. Artwork and other candidates remain available under Related evidence.

## Token checks on X profiles

With **Argus buttons on X** enabled, open an X profile and select **Check profile tokens**. Argus checks the bio and profile website field for Solana contract addresses and supported trade links. It also checks for published token listings that link to the exact X handle. Bio matches appear first, with each token’s source labeled. Choose a token to see its recent USD price, market metrics, holders, KOLs, and trading links. The chart uses closed candles from the last hour when Mobula history is available.

## Inline charts, Call Receipts, and holder profiles

Enable **Inline token previews** in Settings to see price charts on visible X posts. Contract addresses and trading links take priority. When a cashtag has several plausible matches, choose a contract before opening its chart. Use the ARGUS eye for the full evidence from the post, including artwork.

**Call Receipts** appear below the chart for posts with a verified contract. They show the price move before and after the post, using up to one hour on either side. When trading history starts less than an hour before the post, Argus labels the shorter comparison. For recent posts, the after figure updates while the preview is visible and shows when the latest price was recorded. The chart marks when the post went live. Receipts require Mobula price history and use closed USD candles. Choose **Signal** for a violet radar card or **Sticker** for a peach card with Argus-eye artwork. **Copy receipt** puts the 1200×675 PNG and the source text on the clipboard. **Download PNG** saves the image.

Select **Save call** in an expanded, verified token card to keep the original post and contract in **Saved** in the side panel. Use **Check price move** to look up the token’s price change from the post to the last available close. Saved calls stay in this browser profile.

Open **Holder profile** on an expanded token to see concentration and leading positions reported by Mobula. The disclosure loads when opened and keeps missing readings visible as unavailable.

Open **KOLs** on an expanded token in the side panel or inline preview to check the wallet directory for that mint. Argus shows a positive balance as **Holding** and a zero balance with a recorded sale as **Exited**. It shows realized and unrealized USD PnL separately when Mobula reports them. On verified contract matches, the first available buy time is compared with the original post. The section shows the number of directory wallets checked and flags missing timing. Choose **Track** next to a wallet and use **Tracked** to show just those wallets on future scans. Tracked wallets stay in this browser profile. The identities, X handles, and avatars come from an [authorized roster in Cloudflare D1](workers/kol-directory/README.md).

## Token screening

Results require an on-chain pump.fun bonding curve and at least $1,000 in verified liquidity. Active SOL and USDC curves use their real quote reserves. Migrated tokens use their official PumpSwap pool. Other quote assets and older migrations without a verified PumpSwap pool are excluded.

ARGUS screens active mint and freeze authorities, restrictive Token-2022 extensions, and explicit Mobula risk flags. Future holder sell-offs remain possible. The Evidence tab shows how many tokens the checks excluded.

## Where the token metrics come from

| Metric | Source |
|---|---|
| Market cap | USD price × circulating supply when Mobula provides both. Falls back to a positive reported market cap when it can be distinguished from FDV. |
| Holders | Mobula's holder count for the Solana mint |
| Volume (24h) | Mobula's token-wide USD volume. DEX Screener's fallback is labeled **Pair vol. (24h)** |
| Token age | Mobula's token creation time. The watcher's timestamp appears as **Launch age** when creation time is unavailable |

Hover a metric to see its source. Missing values appear as `—`.

Verdicts: **match**, **conflict**, **ambiguous** (an image shared by several tokens), **no reliable match** (the search finished and found nothing credible), **search incomplete** (a provider failed; Argus does not present this as an empty result).

**Copy findings** puts a short plain-text summary on the clipboard for an X reply, with full mint addresses and the evidence kind for each.

## Security and privacy

* **Permissions:** `activeTab`, `scripting`, `sidePanel`, `contextMenus`, `storage`, and one host permission for the API origin. X access is optional and requested when you enable the in-page buttons. **Inline token previews** needs a separate opt-in. Automatic previews send recognized token references or cashtags with the public post permalink to the local API. A profile check sends the public handle and any recognized bio or website token references after a click. Clicking the ARGUS eye on a post extracts that post for the full evidence check.
* **Credentials** live in the API's `.env`. The extension contains no keys. RPC URLs are redacted from logs and recorded fixtures.
* **KOL data** from the directory and wallet-filtered Mobula requests stays out of recorded HTTP fixtures. The offline fixture replay uses synthetic KOL data in the browser smoke test.
* **API:** accepts loopback connections and requires a loopback Host header. Browser calls require a valid Chrome extension origin by default. Local command-line tools can omit the Origin header. POST routes require JSON, cap the body at 256 KB, and validate their inputs. `ARGUS_MAX_ACTIVE_REQUESTS` limits concurrent lookups, previews, charts, and holder requests. For an authenticated proxy on the same host, keep Argus on loopback, have the proxy use the local Host header, and enforce HTTPS, authentication, and per-client request limits at the proxy.
* **Remote fetches** use an HTTPS host allowlist. The API follows `t.co` short links by reading their redirect destination without requesting it. The launch watcher only fetches metadata from known gateways and launchpad hosts. Extend its list with `ARGUS_EXTRA_METADATA_HOSTS`, or the API's list with `ARGUS_EXTRA_ARTWORK_HOSTS`.
* **Bounds:** downloads are capped (8 MB by default, checked against both the declared and the streamed size), time out after 12 s, and must be images (SVG is refused). Decoding is limited by pixel count (`ARGUS_MAX_IMAGE_PIXELS`), uses the first frame of animations, and runs at most 3 at a time.
* **Rate limits:** a token bucket per provider (Solana RPC, DEX Screener at 240/min against its 300/min limit, 1 req/s per IPFS gateway), backoff on HTTP 429 with `Retry-After`, and fallback across IPFS gateways.
* **Caching:** RPC classifications, DEX Screener responses, short links, post-image hashes, and Mobula metrics are cached in SQLite. The API also briefly caches completed lookups in memory. Cancelling one tab's request leaves other tabs' requests running.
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

|  |  |
|---|---|
| Expected mint in top 3 (all 50 / the 38 whose token has indexed artwork) | 24% (12/50) / 32% (12/38) |
| Strong but incorrect single match | 0% (0/50) |
| When Argus answered, an expected mint was among its candidates | 100% (12/12) |
| Abstained (all / where the answer was not findable) | 76% (38/50) / 100% (12/12) |

With live search beyond the index (image evidence only, `node eval/run.ts --discovery`): 26% (13/50) in the top 3, still 0 strong-but-incorrect matches. Live search rediscovered one held-out token by its image.

Argus is precise and conservative on images: it misses most answerable posts because token logos are usually crops, cut-outs or entirely different pictures from the posts they link. The new **links this post** evidence finds most of those tokens in practice, but it cannot be scored here, because this evaluation's ground truth is that same link; both evaluation modes switch it off. Details, per-post rows and the live/recorded split: [eval/REPORT.md](eval/REPORT.md). `eval/collect.ts` rebuilds the dataset; `eval/index-snapshot.sqlite` is the frozen index; `eval/fixtures/` holds the recorded post JSON and provider responses; images are downloaded and cached locally on the first run (not committed), after which reruns are offline.

## Test results

See [TEST_RESULTS.md](TEST_RESULTS.md) for the latest typecheck, unit tests, Chrome smoke test, and demos.

## Design

The panel's palette comes from the Argus logo: obsidian surfaces (the disc), ivory type and lines (the triangle and eye), and the violet iris as the single accent for actions and highlights. Green, amber and rose are reserved for evidence strength and provider status. To use the original logo file instead of the SVG redraw, save it as `extension/static/logo.png` and rebuild; the toolbar icons and panel header are generated from it.

## Known limitations

* X changes its markup. The extractor relies on `data-testid` attributes (`tweetText`, `tweetPhoto`, `User-Name`) and the timestamp permalink; if those change it reports "post not visible" instead of guessing.
* Image matching only finds tokens that are in the index and whose artwork could be fetched. The coverage line says how big that index is.
* Perceptual hashes catch resizes, recompression and some crops. Heavy edits and artwork embedded in a larger scene can still be missed.
* The smoke test starts lookups through a test-only hook because automation cannot click Chrome's toolbar. The shipped build has no such hook and no x.com host permission.
