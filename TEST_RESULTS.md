# Test results

Run on 2026-11-30 13:00 UTC, Node v26.7.0, darwin/arm64. Regenerate with `node scripts/test-report.ts`.

| Suite                                                                         | Command             | Result                                      | Time  |
| ----------------------------------------------------------------------------- | ------------------- | ------------------------------------------- | ----- |
| Typecheck (API + extension)                                                   | `npm run typecheck` | PASS                                        | 2.0s  |
| Unit + integration (no network)                                               | `npm test`          | PASS                                        | 2.3s  |
| Chrome smoke test (built extension in Chrome for Testing, recorded providers) | `npm run smoke`     | PASS                                        | 8.7s  |
| Demos on real X posts (recorded providers)                                    | `npm run demo`      | PASS                                        | 17.6s |
| Held-out evaluation                                                           | `npm run eval`      | see [eval/REPORT.md](eval/REPORT.md) (n=50) |       |

## Unit and integration tests

```
ℹ tests 105
ℹ pass 105
ℹ fail 0
ℹ duration_ms 2265.683166
```

```
✔ web pages cannot call the API; the extension can (25.154458ms)
✔ malformed and oversized requests are rejected (18.656291ms)
✔ cancelling a lookup leaves a simultaneous request for the same post running (13.1895ms)
✔ health and coverage endpoints (2.264667ms)
✔ normal lookup ends in done with the result (18.393375ms)
✔ navigating to another post during lookup aborts and never shows the late result (1.26575ms)
✔ photo-viewer navigation on the same post does not cancel (9.125209ms)
✔ a newer lookup supersedes an older one; the older result is dropped (7.280792ms)
✔ results never cross tabs (1.300667ms)
✔ navigation the browser did not report is caught by the final URL check (1.435334ms)
✔ an answer for a different post is discarded (10.268125ms)
✔ API unreachable is its own error, distinct from no match (7.864958ms)
✔ non-status pages are unsupported and nothing is extracted (0.173583ms)
✔ closing the tab aborts its lookup (3.819541ms)
✔ timeline lookup by post ID survives opening that post, but not leaving the timeline elsewhere (6.739542ms)
✔ extracts the focal post only: not replies, avatars or the sidebar (75.848541ms)
✔ keeps quoted-post evidence separate from the post (17.909083ms)
✔ when the focal post is itself a reply, the parent above it is ignored (15.166958ms)
✔ a reply page extracts the reply, not the post it replies to (10.750625ms)
✔ photo viewer URL still resolves the same post (14.096458ms)
✔ non-status pages and missing posts are reported, not guessed (12.857875ms)
✔ link cards and video thumbnails are collected; card images are not (5.062292ms)
✔ timeline: any post can be extracted by ID (in-page button / right-click) (5.610542ms)
✔ right-clicked image maps to its post (4.702667ms)
✔ allowlisted host and same-host redirects work (53.19025ms)
✔ hosts outside the allowlist are refused, including via redirect (2.660542ms)
✔ downloads are size-bounded whether or not the size is declared (37.566041ms)
✔ requests time out (201.801667ms)
✔ wildcard host rules match subdomains only (0.118083ms)
✔ RPC credentials are redacted (0.123708ms)
✔ rate limiter spaces requests and refuses waits beyond the budget (203.795208ms)
✔ only attached X media is fetched, at a bounded size (0.285416ms)
✔ IPFS URLs get gateway alternatives (0.631125ms)
✔ identical pixels give the same exact hash, even re-encoded losslessly (104.001792ms)
✔ resized and recompressed copies are similar, not exact (88.447209ms)
✔ a centre-cropped square icon matches the wide original it was cut from (28.748542ms)
✔ a square token icon can match the edge of a wider post image (36.531167ms)
✔ different artwork does not match (64.190334ms)
✔ near-uniform images are flagged low detail and never "similar" (13.519208ms)
✔ decoding is bounded: pixel limit, non-images and SVG are rejected (13.076584ms)
✔ animated GIFs hash their first frame only (16.182167ms)
✔ Metaplex address derivation matches the existing on-chain account (9.272791ms)
✔ indexer: mints are indexed with artwork; pools and junk are rejected; failures are recorded (32.811708ms)
✔ a replacement object drains launches captured before a crash, after the bucket closes (2.337666ms)
✔ a crash before local durability cannot send an unconfirmed launch to D1 (1.201708ms)
✔ a definite D1 failure keeps the batch available for another object (0.577125ms)
✔ an ambiguous D1 reply keeps pending data and replays without changing the first recorded time (0.6295ms)
✔ a post-ack local delete failure keeps the batch and safely repeats the D1 write (0.395083ms)
✔ an uncertain local flush after the acknowledged delete does not recreate the batch (0.337291ms)
✔ a stale drain after ownership loss cannot acknowledge a replacement’s newer retry state (0.581875ms)
✔ metadata retries are durable and stop after three attempts (0.347792ms)
✔ a replay can fill a missing post link while preserving the first known claim (0.252625ms)
✔ explicit mint in the post: verified, labelled, strong (49.649542ms)
✔ wallets, missing accounts, invalid and EVM addresses are not tokens (2.513875ms)
✔ pool address in text resolves to its mint and is labelled as a pool (3.166583ms)
✔ pair links resolve to the mint, including DEX Screener lowercase URLs (3.981083ms)
✔ a token link to a wallet is reported, not matched (0.471125ms)
✔ a shortened link with generic display text resolves to a verified mint and transient errors are retried (1.232166ms)
✔ quoted-post evidence is kept separate and does not override the post (0.945458ms)
✔ duplicate tickers are weak leads only: no reliable match (17.521792ms)
✔ an image shared by several mints returns all of them as ambiguous (123.418916ms)
✔ a pixel-identical image is "same artwork" (29.350542ms)
✔ conflict: the post names one mint while its image matches others (45.626208ms)
✔ an unknown meme: completed search, no reliable match (44.294333ms)
✔ provider outage is reported as incomplete, never as an empty result (400.834375ms)
✔ RPC outage falls back to mints the index verified earlier (816.381625ms)
✔ image download failure marks images, keeps address evidence (1.002ms)
✔ copy findings text includes full mints and the evidence kind (1.128666ms)
✔ lookup uses mint-level Mobula metrics, preserves zero values, and caches by mint (9.539125ms)
✔ wrong mint or failed metrics keep the match and return only correctly scoped fallbacks (1.541ms)
✔ market cap, holders and token age stay unknown when providers only have invalid values or pair dates (3.546583ms)
✔ a pair quoting the candidate mint cannot donate the other token’s metrics (3.422167ms)
✔ token creation time takes precedence when a watcher event has a later launch timestamp (1.62225ms)
✔ tokens whose own metadata links the post are found from the index (40.709167ms)
✔ a named mint stays the match; other tokens claiming the post are flagged (16.906083ms)
✔ enrichment: Helius image becomes a thumbnail; description, links and authorities are filled (9.721459ms)
✔ an RPC without DAS only loses details: the search still completes (0.981292ms)
✔ DAS enrichment follows the asset ID when the provider returns a batch out of order (1.145458ms)
✔ live discovery finds a token outside the index by its image and its link, and remembers it (42.139208ms)
✔ live search reports a DEX Screener outage when searching only by a phrase (403.505708ms)
✔ discovery queries: quoted words, then tickers, a short first line, then distinctive words (1.785166ms)
✔ live search can promote a ticker lead when its token profile links the exact post (1.693583ms)
✔ a token already found by address keeps corroborating links from its trading profile (0.779834ms)
✔ focal evidence and independent signals outrank quoted addresses and high liquidity (26.600833ms)
✔ live discovery can match a DEX Screener icon when the RPC has no DAS (19.076834ms)
✔ Mobula can find a Solana launch missing from DEX Screener with a verified X post link (2.696167ms)
✔ post time comes from the X snowflake ID (0.035584ms)
✔ links are categorised for display (0.052542ms)
✔ base58 decodes known addresses to 32 bytes (0.459875ms)
✔ invalid addresses are flagged with a reason (0.35575ms)
✔ ordinary words, hashtags and URLs are not addresses (0.303916ms)
✔ supported token and pair links (0.556834ms)
✔ status URLs (0.15175ms)
✔ metadata can cite the quotes view of an exact post (0.059541ms)
✔ cashtags ignore dollar amounts (0.144125ms)
✔ watcher: parses Mobula new-token events and ignores everything else (0.844875ms)
✔ watcher catches launches present in the initial or refreshed view after reconnecting (0.232625ms)
✔ watcher: reads the post link from pump.fun-style metadata (0.216417ms)
✔ watcher: ipfs.io metadata is fetched from working gateways first (0.220209ms)
✔ watcher metadata refuses arbitrary hosts and does not follow gateway redirects (10.972375ms)
✔ watcher metadata stops streaming at the byte limit and still tries the next gateway (4.930625ms)
✔ lookup: tokens the launch watcher recorded for a post show as "links this post" (5.634792ms)
✔ a quoted watcher error preserves the verified focal link and ignores mismatched rows (1.398583ms)
✔ a failed post-link insert rolls back the local watcher import and can be retried (0.718459ms)
✔ older cached post links are rechecked and a valid link can replace an invalid one (0.482625ms)
```

## Chrome smoke test

```
Built test extension -> /private/tmp/argus-verify.Me6gVU/revised/dist/extension-test (API http://127.0.0.1:8788)
PASS  extension service worker loaded  (mjohnmpielclcnhjocglcbnfcgcgkmoc)
PASS  manifest has no content scripts
PASS  permissions limited  (["activeTab","scripting","sidePanel","contextMenus","storage"])
PASS  x.com tab found  (tab 988438802)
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
PASS  side panel shows market cap, holders, 24h volume and token age  (Market cap, Holders, Pair vol. (24h), Token age)
PASS  offline results label pair volume and leave unknown token age blank  (Market cap$133.86M, Holders—, Pair vol. (24h)$309.6K, Token age—)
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
PASS  ambiguous: 12 tokens are tied to this post (8 link to it in their metadata, 10 use its image). Argus cannot tell which one, if any, the post means.
  $ELON 3Jz8oPA5LisdW7g6qMFeSq95fhiCJBXJDYgwgKYYpump  linked_post, similar_artwork
  $Elon 6Np5keLDjq7avmiXwMN2LF44JYsQNiM6PE1iTtympump  linked_post, similar_artwork
  $ELON CF26MPfoJKZ5QtiywrQmgSSLwAjZXg8fm29Eux8g2r2A  linked_post, similar_artwork
  $Elon D74TbHnjWXuwurfQsyDHLthsGyz3dVp9ib9TsmwJpump  linked_post, similar_artwork
  $ELON DQ8Z935FHWP8xUVaKGxoyticy3rjkhcgEnDtFkHrpump  linked_post, similar_artwork
  $ELON J4JVemnetT8GuYyxbq3rFx6VBAcEkJTDZ6wxHPUMpump  linked_post, similar_artwork
  Copy findings:
    Argus findings (ambiguous, check each):
    $ELON 3Jz8oPA5LisdW7g6qMFeSq95fhiCJBXJDYgwgKYYpump (links this post)
    $Elon 6Np5keLDjq7avmiXwMN2LF44JYsQNiM6PE1iTtympump (links this post)
    $ELON CF26MPfoJKZ5QtiywrQmgSSLwAjZXg8fm29Eux8g2r2A (links this post)
    $Elon D74TbHnjWXuwurfQsyDHLthsGyz3dVp9ib9TsmwJpump (links this post)
    +8 more
    Shared artwork or a token linking the post is not proof of endorsement.
=== Demo 3: an unknown meme (no token uses the image or links the post) ===
https://x.com/elonmusk/status/1585341984679469056
PASS  no_reliable_match: No reliable match in the current index.
  Copy findings:
    Argus: no reliable match in the current index (2,096 tokens searched).
=== Demo 4: a token outside the index, found by live search ===
https://x.com/BrianRoemmele/status/2126974640903840144
PASS  match: $GROK links to this post in its own metadata and uses its image. That ties the token to the post; it is not proof the post endorses it.
  $GROK CauJ2eXLtLJm5bkZDh2ofswz3zGeBBbwwjmC2ADgBAGS  linked_post, similar_artwork
  Copy findings:
    Argus findings:
    $GROK CauJ2eXLtLJm5bkZDh2ofswz3zGeBBbwwjmC2ADgBAGS (links this post)
    Shared artwork or a token linking the post is not proof of endorsement.
All demos behaved as expected. Screenshots and JSON in demos/output/.
```

