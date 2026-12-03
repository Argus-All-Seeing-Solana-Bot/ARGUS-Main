# Argus KOL directory

The Worker serves the wallet, display name, X handle, and avatar URL from a D1 roster. Import an export you are authorized to reuse, or a roster from traders who opted in. The source name is stored in D1 with each record.

## Provision and deploy

Run these commands from the repository root. The directory uses the Wrangler version already locked by the launch watcher.

```bash
npm ci --prefix workers/launch-watcher
npm exec --prefix workers/launch-watcher -- wrangler d1 create argus-kol-directory
```

Set `database_id` in `workers/kol-directory/wrangler.jsonc` to the new database ID, then apply the migration and deploy the Worker.

```bash
npm exec --prefix workers/launch-watcher -- wrangler d1 migrations apply argus-kol-directory --remote --config workers/kol-directory/wrangler.jsonc
npm exec --prefix workers/launch-watcher -- wrangler deploy --config workers/kol-directory/wrangler.jsonc
npm exec --prefix workers/launch-watcher -- wrangler secret put ARGUS_KOL_DIRECTORY_TOKEN --config workers/kol-directory/wrangler.jsonc
npm exec --prefix workers/launch-watcher -- wrangler secret put ARGUS_KOL_IMPORT_TOKEN --config workers/kol-directory/wrangler.jsonc
```

Use two distinct random tokens. The API uses the first token to read the directory. Keep the second token for directory imports.

For local development, apply the same migration with `--local`, set the two tokens in `workers/kol-directory/.dev.vars`, and run Wrangler `dev` with the same config path.

## Import a roster

For a local JSON array with matching `image_file` paths, run `node scripts/import-kols.ts kols/kols.json --check` from the repository root to validate it and prepare 48px WebP thumbnails. Drop `--check` to import and verify the saved entries. The script reads the directory origin and read token from `.env` and the import token from the environment or `workers/kol-directory/.dev.vars`.

Supply a JSON object with `source` and `kols`. Each entry has a full Solana `wallet` and a display `name`. The `xHandle` and HTTPS `avatarUrl` fields are optional and can be null. Import only wallet associations and images covered by the source's permission.

To store a thumbnail in D1, include an optional `avatarData` field as a `data:image/webp;base64,` URL. Use a static WebP no larger than 256 × 256 pixels and keep the data URL at or below 8,192 characters. The entire import body can be up to 2 MB. Omitted thumbnail data preserves the existing thumbnail.

```bash
curl --fail-with-body --request PUT "$ARGUS_KOL_DIRECTORY_URL/v1/kols" \
  --header "Authorization: Bearer $ARGUS_KOL_IMPORT_TOKEN" \
  --header 'Content-Type: application/json' \
  --data-binary @authorized-roster.json
```

An import applies as a single transaction keyed by wallet. It keeps entries omitted from the import and preserves existing handles or avatars when the import supplies no value for them. The directory supports up to 2,000 wallets. If an import would exceed that limit, D1 rolls back the import and the Worker returns HTTP 409.

The protected `GET /v1/kols` returns the complete roster. When a wallet has an uploaded thumbnail, its `avatarUrl` points to the authenticated `GET /v1/kols/<wallet>/avatar` route. The version in the URL changes when the uploaded bytes change. The roster response carries just the URL and profile fields, and the separate avatar response carries the WebP bytes. `GET /health` checks Worker liveness.
