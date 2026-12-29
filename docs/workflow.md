# Workflow

## Set up

1. Install Bun 1.4.4. Make sure that `bun --version` shows 1.4.4.
2. Run `bun install --frozen-lockfile`.
3. Copy `.dev.vars.example` to `.dev.vars`. Set `SESSION_SECRET`.

## Develop

| Command | Result |
|---|---|
| `bun run dev` | Builds the UI and starts the Worker at `http://127.0.0.1:8798`. Studio's OAuth accepts `http` only on a loopback IP. |
| `bun run build` | Builds `dist/` (standalone app, plus `dist/app-assets/`: the MCP app's code and CSS for `/app`), `dist-mcp/index.html` (MCP app, self-contained) and `dist-mcp/app.html` (the `/app` shell). |
| `bun test` | Unit tests (`test/`). |
| `bun run check` | Type check. |

## Test data

Use only the site `demo-storefront` (org `demo-storefront`) for every manual or automatic test. Do not use another site (`AGENTS.md`, rule 1).

- Standalone: `https://<host>/demo-storefront/demo-storefront`.
- MCP: call `open_site_editor` with `{ "org": "demo-storefront", "site": "demo-storefront" }`.

## Deploy

- `main` deploys the Worker `editor` to `editor.decocms.com`.
- Each other branch gets a Worker Preview with its own KV namespace.
- Workers Builds is not connected yet. Until a human connects it, deploy with `bunx wrangler deploy` (set `CLOUDFLARE_ACCOUNT_ID=c95fc4cec7fc52453228d9db170c372c`). A deploy is a Cloudflare change: ask a human first (`AGENTS.md`, "Stop and ask a human").

## Secrets

| Secret | Where |
|---|---|
| `SESSION_SECRET` | `bunx wrangler secret put SESSION_SECRET`, and `bunx wrangler preview base-config secret put SESSION_SECRET` for previews. |
| Studio: no secret | Studio signs app tokens with Better Auth's `jwt` plugin key pair (Ed25519, its `jwks` table), published at `/api/auth/jwks`. Rotation is Better Auth's (a new `jwks` row); this Worker keeps keys 10 minutes and refetches on an unknown `kid` (at most once per 30 s). Deploy Studio before this Worker. |
| `CF_PURGE_API_TOKEN` | A Cloudflare API token with only **Zone › Cache Purge › Purge** on the zone **decocms.com** (`CF_DELIVERY_ZONE_ID` in `wrangler.jsonc`). A human makes it in the Cloudflare dashboard (My Profile › API Tokens › Create Token › Custom token), then runs `bunx wrangler secret put CF_PURGE_API_TOKEN`. Not in previews: previews have no delivery bucket and must not purge production (delete it there with `bunx wrangler preview base-config secret delete CF_PURGE_API_TOKEN`). Without it, publish and rollback of the owned sites answer 503 `hosted_delivery_unconfigured` before they write. |
| `SITE_ANALYTICS_DB_ADDRESS`, `SITE_ANALYTICS_DB_PASSWORD` | The HTTPS address of Deco Analytics' ClickHouse, with its port, and the password of its user `editor_reader`. A human sets both with `bunx wrangler secret put`. The user must have the role `tenant_scoped`. The user must not have `readonly = 1`, or it must have permission to change `max_execution_time`: each query sends this setting, and if ClickHouse refuses it (code 164), visitor data is not available. Do not use the credentials of `CLICKHOUSE_ANALYTICS_*`: that is the telemetry warehouse. Without these two, visitor data is not available. |

## The CMS hold

The editor owns the drafts, publish, rollback and releases only of the sites in `CMS_EDITOR_SITES` (`wrangler.jsonc`, in `vars` and in `previews.vars`). To give it every site:

1. Set `CF_PURGE_API_TOKEN` (see "Secrets").
2. On `demo-storefront`: publish, check that `curl -sI https://delivery.decocms.com/sites/demo-storefront/latest.json` shows the new revision at once, roll back, publish again.
3. Tell the teams: drafts that are not published stay in Studio's Postgres and leave the editor (their files stay in R2). They publish or discard them first.
4. Set `CMS_EDITOR_SITES` to `*` in both blocks, deploy, then delete `src/cms/legacy.ts` and its branches in a later change.

## Previews have no CMS

The `previews` block of `wrangler.jsonc` binds no `DELIVERY` bucket, no `CF_DELIVERY_ZONE_ID` and no `CMS_SITE` namespace (a preview is a version of the production Worker, so a `CMS_SITE` binding there would reach the production site objects), so a branch cannot write production drafts or releases or purge the CDN: the CMS routes answer 503 there. Test CMS changes with `bun test` (and `wrangler dev` on `demo-storefront`), not on a preview.

## RUM

The editor times its flows (`web/editor/perf.ts`) and sends them to `POST /rum`, which writes them to the D1 database `editor-rum` (binding `RUM`, `src/rum.ts`). Each row stores the org and site slugs of the open site, a random page session id, the editor build, the flow, its outcome, duration and props. It stores no email and no user id.

| Command | Result |
|---|---|
| `bunx wrangler d1 migrations apply editor-rum --local` | Makes the table in the local D1 of `bun run dev`. |
| `bun scripts/rum-report.ts --days 7` | p50 / p95 of each flow by editor build, from the local D1. Add `--remote` for production (read only). |
| `bun scripts/rum-loop.ts` | One round's read for the performance loop: 1 h, 24 h and 7 d per flow, the builds, and the verdict of the newest build ([perf-loop.md](perf-loop.md)). Add `--remote` for production (read only). |

The database `editor-rum` exists in production, with its id in `wrangler.jsonc`. A new migration is a Cloudflare change: a human runs `bunx wrangler d1 migrations apply editor-rum --remote` before the deploy that needs it (`AGENTS.md`, "Stop and ask a human").

- Old rows: a daily Cron Trigger (`wrangler.jsonc` `triggers`, the Worker's `scheduled`) deletes rows older than 30 days, 5 000 rows per query and at most 40 queries per run. A failed query fails the run (see the Worker's Cron Events). Previews have no `RUM` binding: the cron does nothing there.
- Rate: the Rate Limiting binding `RUM_LIMIT` (namespace `8301`, 10 reports per minute per client address). Without it (local, Previews) the limit is kept in each isolate's memory.

## Runbook: the CMS cutover

- The default is to fix forward.
- Emergency only: `bunx wrangler rollback` goes back to the Worker version before the cutover (Studio's proxy). The drafts made in the Durable Objects leave the UI (they stay in the objects and in R2), and the old editor makes new drafts in Postgres for people who "have none". The next deploy of `main` undoes the rollback.
- A publish that answers `purge.ok: false`: the release is live; the CDN may show the old latest.json for up to 1 hour. Publish again (an `up-to-date` publish purges too).
- A publish that answers 502 `publish_unknown`: the object broke during the call, or the bucket failed at the write of latest.json. Releases shows what is live.

## Check before release

Do these checks before you merge a change that a person can see. Put the result in the pull request.

1. **Loading states.** If the change moves, adds or removes a part of a page, change the loading skeletons of that page in the same pull request. If it changes the app frame (rail, sidebar, main panel), also change the static frame in `web/index.html`, which shows while `app.js` loads. That frame has a phone layout for each section, and `web/mcp.html` has one for phones: change them too. Look at every loading state at 390 px and at 1440 px. The skeleton must have the same layout as the loaded page: the same columns, widths and bars (Gimenes, 2026-11-27).
2. **Empty and error states.** Make sure that the page shows a clear message when it has no data and when a request fails.
3. **Both entry points.** `web/editor.tsx` is shared. Look at the change in the standalone app and in the MCP app.
4. **Light and dark.** Look at the change in the two themes.
5. **demo-storefront only.** Test only on `demo-storefront`. Discard each test edit in your draft. Publish and rollback are allowed on `demo-storefront` only, to test them; put its content back as it was and publish again after the test (`AGENTS.md`, rule 1).

## Release

1. Do the checks in "Check before release".
2. Open a pull request from your branch with the template (`.github/pull_request_template.md`).
3. Post the link in the room.
4. After a human approves it, merge it and watch the deploy of `main`.
5. Post the deploy in the room main thread.
