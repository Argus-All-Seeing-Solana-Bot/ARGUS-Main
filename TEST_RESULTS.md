# Test results

Run on 2026-11-29 23:51 UTC, Node v26.7.0, darwin/arm64. Regenerate with `node scripts/test-report.ts`.

| Suite | Command | Result | Time |
|---|---|---|---|
| Typecheck (API + extension) | `npm run typecheck` | PASS | 1.2s |
| Unit + integration (no network) | `npm test` | PASS | 2.3s |
| Chrome smoke test (built extension in Chrome for Testing, recorded providers) | `npm run smoke` | PASS | 7.2s |
| Demos on real X posts (recorded providers) | `npm run demo` | PASS | 20.5s |
| Held-out evaluation | `npm run eval` | see [eval/REPORT.md](eval/REPORT.md) (n=50) | |

## Unit and integration tests

```
ℹ tests 73
ℹ pass 73
ℹ fail 0
ℹ duration_ms 2251.489167
```

```
✔ web pages cannot call the API; the extension can (51.061834ms)
✔ malformed and oversized requests are rejected (21.590541ms)
✔ health and coverage endpoints (7.687625ms)
✔ normal lookup ends in done with the result (2.395041ms)
✔ navigating to another post during lookup aborts and never shows the late result (0.399917ms)
✔ photo-viewer navigation on the same post does not cancel (5.8955ms)
✔ a newer lookup supersedes an older one; the older result is dropped (3.979834ms)
✔ results never cross tabs (5.976ms)
✔ navigation the browser did not report is caught by the final URL check (5.459541ms)
✔ an answer for a different post is discarded (2.702791ms)
✔ API unreachable is its own error, distinct from no match (1.916125ms)
✔ non-status pages are unsupported and nothing is extracted (0.275792ms)
✔ closing the tab aborts its lookup (1.803834ms)
✔ timeline lookup by post ID survives opening that post, but not leaving the timeline elsewhere (7.612625ms)
✔ extracts the focal post only: not replies, avatars or the sidebar (44.459042ms)
✔ keeps quoted-post evidence separate from the post (7.561583ms)
✔ when the focal post is itself a reply, the parent above it is ignored (4.818167ms)
✔ a reply page extracts the reply, not the post it replies to (4.346375ms)
✔ photo viewer URL still resolves the same post (5.956959ms)
✔ non-status pages and missing posts are reported, not guessed (9.318417ms)
✔ link cards and video thumbnails are collected; card images are not (3.780209ms)
✔ timeline: any post can be extracted by ID (in-page button / right-click) (4.162625ms)
✔ right-clicked image maps to its post (3.658709ms)
✔ allowlisted host and same-host redirects work (75.688417ms)
✔ hosts outside the allowlist are refused, including via redirect (2.468375ms)
✔ downloads are size-bounded whether or not the size is declared (28.173291ms)
✔ requests time out (202.077834ms)
✔ wildcard host rules match subdomains only (0.146541ms)
✔ RPC credentials are redacted (0.215833ms)
✔ rate limiter spaces requests and refuses waits beyond the budget (201.985542ms)
✔ only attached X media is fetched, at a bounded size (0.356708ms)
✔ IPFS URLs get gateway alternatives (0.813708ms)
✔ identical pixels give the same exact hash, even re-encoded losslessly (48.302041ms)
✔ resized and recompressed copies are similar, not exact (94.366833ms)
✔ a centre-cropped square icon matches the wide original it was cut from (24.825ms)
✔ different artwork does not match (59.14275ms)
✔ near-uniform images are flagged low detail and never "similar" (11.473292ms)
✔ decoding is bounded: pixel limit, non-images and SVG are rejected (11.638417ms)
✔ animated GIFs hash their first frame only (15.40225ms)
✔ indexer: mints are indexed with artwork; pools and junk are rejected; failures are recorded (46.044542ms)
✔ explicit mint in the post: verified, labelled, strong (7.500958ms)
✔ wallets, missing accounts, invalid and EVM addresses are not tokens (2.056459ms)
✔ pool address in text resolves to its mint and is labelled as a pool (3.27425ms)
✔ pair links resolve to the mint, including DEX Screener lowercase URLs (4.8295ms)
✔ a token link to a wallet is reported, not matched (0.569625ms)
✔ quoted-post evidence is kept separate and does not override the post (2.8195ms)
✔ duplicate tickers are weak leads only: no reliable match (17.701292ms)
✔ an image shared by several mints returns all of them as ambiguous (68.45275ms)
✔ a pixel-identical image is "same artwork" (19.6205ms)
✔ conflict: the post names one mint while its image matches others (39.081917ms)
✔ an unknown meme: completed search, no reliable match (34.879209ms)
✔ provider outage is reported as incomplete, never as an empty result (404.4005ms)
✔ RPC outage falls back to mints the index verified earlier (824.635ms)
✔ image download failure marks images, keeps address evidence (2.992958ms)
✔ copy findings text includes full mints and the evidence kind (2.265375ms)
✔ tokens whose own metadata links the post are found from the index (54.545125ms)
✔ a named mint stays the match; other tokens claiming the post are flagged (17.4575ms)
✔ enrichment: Helius image becomes a thumbnail; description, links and authorities are filled (9.193458ms)
✔ an RPC without DAS only loses details: the search still completes (1.87975ms)
✔ live discovery finds a token outside the index by its image and its link, and remembers it (37.569375ms)
✔ discovery queries: quoted words, then tickers, a short first line, then distinctive words (2.499584ms)
✔ post time comes from the X snowflake ID (0.248ms)
✔ links are categorised for display (0.213ms)
✔ base58 decodes known addresses to 32 bytes (0.504209ms)
✔ invalid addresses are flagged with a reason (0.353333ms)
✔ ordinary words, hashtags and URLs are not addresses (0.371042ms)
✔ supported token and pair links (0.586292ms)
✔ status URLs (0.147667ms)
✔ cashtags ignore dollar amounts (0.509583ms)
✔ watcher: parses Mobula new-token events and ignores everything else (8.081875ms)
✔ watcher: reads the post link from pump.fun-style metadata (1.499125ms)
✔ watcher: ipfs.io metadata is fetched from working gateways first (1.085ms)
✔ lookup: tokens the launch watcher recorded for a post show as "links this post" (10.410208ms)
```

## Chrome smoke test

```
Built test extension -> /Users/balsamickovic/Desktop/PFLAUNCHES/ARGUS-Main/dist/extension-test (API http://127.0.0.1:8788)
PASS  extension service worker loaded  (opaeddjcaemgilgjhbbefkdnnglppnde)
PASS  manifest has no content scripts
PASS  permissions limited  (["activeTab","scripting","sidePanel","contextMenus","storage"])
PASS  x.com tab found  (tab 16801384)
PASS  lookup finished  (phase=done )
PASS  extracted the focal post text
PASS  quote kept separate
PASS  WIF is the top candidate  (EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm)
PASS  evidence label is "Address appears in this post."
PASS  reply mint not reported
PASS  quoted mint labelled as quoted
PASS  side panel shows the evidence label
PASS  side panel shows the mint
PASS  side panel has Copy findings
PASS  navigation during lookup discards the late result  (phase=stale)
PASS  controller did not report done  (phase=searching)
PASS  side panel shows the discarded notice
PASS  API outage shown as unreachable  (error/api_unreachable)
PASS  timeline without a chosen post shows the guide
PASS  guide offers the in-page button switch
PASS  Argus button injected into each timeline post
PASS  in-page button lookup finished for that post  (phase=done post=1990000000000000012 )
PASS  it checked the clicked post, not its neighbours
PASS  page did not navigate away on click
All smoke checks passed
```

Screenshots: `test-results/smoke/`.

## Demos

```
=== Demo 1: a post with an explicit mint (and another token claiming the post) ===
https://x.com/LittleBrownBoy_/status/2123409883467014330
PASS  match: $wifhat: Address appears in this post.
  $wifhat CUqsXGf5oqHxaPMdeRrPR2DsCaXA6bLDJ7fZqtpJpump  explicit_address
  $WIF DD9YaiEC1cyrztQ5aGSbwZZkRGxRm7Mh3Y7b2kfFpump  linked_post
  Copy findings:
    Argus findings:
    $wifhat CUqsXGf5oqHxaPMdeRrPR2DsCaXA6bLDJ7fZqtpJpump (address in post)
    $WIF DD9YaiEC1cyrztQ5aGSbwZZkRGxRm7Mh3Y7b2kfFpump (links this post)
    Conflict: Also tied to this post: another token links to it in their own metadata ($WIF). Check the token the post names.
    Shared artwork or a token linking the post is not proof of endorsement.
=== Demo 2: an image shared by multiple mints ===
https://x.com/cb_doge/status/2127139705653518434
PASS  ambiguous: 12 tokens are tied to this post (9 link to it in their metadata, 8 use its image). Argus cannot tell which one, if any, the post means.
  $ELON DQ8Z935FHWP8xUVaKGxoyticy3rjkhcgEnDtFkHrpump  linked_post, similar_artwork
  $Elon D74TbHnjWXuwurfQsyDHLthsGyz3dVp9ib9TsmwJpump  linked_post, similar_artwork
  $ELON 3Jz8oPA5LisdW7g6qMFeSq95fhiCJBXJDYgwgKYYpump  linked_post, similar_artwork
  $ELON CF26MPfoJKZ5QtiywrQmgSSLwAjZXg8fm29Eux8g2r2A  linked_post, similar_artwork
  $WATTSLORD CyhGHhZ321ncs5oq4SwtiCpyRfxDB8aMA7ZHNMB459bH  linked_post, similar_artwork
  $ELON J4JVemnetT8GuYyxbq3rFx6VBAcEkJTDZ6wxHPUMpump  linked_post
  Copy findings:
    Argus findings (ambiguous, check each):
    $ELON DQ8Z935FHWP8xUVaKGxoyticy3rjkhcgEnDtFkHrpump (links this post)
    $Elon D74TbHnjWXuwurfQsyDHLthsGyz3dVp9ib9TsmwJpump (links this post)
    $ELON 3Jz8oPA5LisdW7g6qMFeSq95fhiCJBXJDYgwgKYYpump (links this post)
    $ELON CF26MPfoJKZ5QtiywrQmgSSLwAjZXg8fm29Eux8g2r2A (links this post)
    +8 more
    Shared artwork or a token linking the post is not proof of endorsement.
=== Demo 3: an unknown meme (no token uses the image or links the post) ===
https://x.com/elonmusk/status/1585341984679469056
PASS  no_reliable_match: No reliable match in the current index.
  Copy findings:
    Argus: no reliable match in the current index (2,101 tokens searched).
=== Demo 4: a token outside the index, found by live search ===
https://x.com/BrianRoemmele/status/2126974640903840144
PASS  match: $GROK uses artwork resembling this image. That ties the token to the post; it is not proof the post endorses it.
  $GROK CauJ2eXLtLJm5bkZDh2ofswz3zGeBBbwwjmC2ADgBAGS  similar_artwork
  Copy findings:
    Argus findings:
    $GROK CauJ2eXLtLJm5bkZDh2ofswz3zGeBBbwwjmC2ADgBAGS (similar artwork)
    Shared artwork or a token linking the post is not proof of endorsement.
All demos behaved as expected. Screenshots and JSON in demos/output/.
```

