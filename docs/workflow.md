# Workflow

## Set up

1. Install Bun 1.4.4. Make sure that `bun --version` shows 1.4.4.
2. Run `bun install --frozen-lockfile`.
3. Copy `.dev.vars.example` to `.dev.vars`. Set `SESSION_SECRET`.

## Develop

| Command | Result |
|---|---|
| `bun run dev` | Builds the UI and starts the Worker at `http://127.0.0.1:8798`. Studio's OAuth accepts `http` only on a loopback IP. |
| `EDITOR_SITE_DIR=<checkout> bun run local` | Builds the UI and starts the local backend at `http://localhost:8799` for a legacy site's checkout (see `README.md`). |
| `bun run build:local` | Builds the UI and one executable of the local backend for each target, in `out/local/` (not in git). The guide for the person who runs one is `docs/local-testing.md`. |
| `bun run build` | Builds `dist/` (standalone app) and `dist-mcp/index.html` (MCP app). |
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

## Check before release

Do these checks before you merge a change that a person can see. Put the result in the pull request.

1. **Loading states.** If the change moves, adds or removes a part of a page, change the loading skeletons of that page in the same pull request. If it changes the app frame (rail, sidebar, main panel), also change the static frame in `web/index.html`, which shows while `app.js` loads. The skeleton must have the same layout as the loaded page: the same columns, widths and bars (Gimenes, 2026-11-27).
2. **Empty and error states.** Make sure that the page shows a clear message when it has no data and when a request fails.
3. **Both entry points.** `web/editor.tsx` is shared. Look at the change in the standalone app and in the MCP app.
4. **Light and dark.** Look at the change in the two themes.
5. **demo-storefront only.** Test only on `demo-storefront`. Discard each test edit in your draft. Do not publish (`AGENTS.md`, rule 1).

## Release

1. Do the checks in "Check before release".
2. Open a pull request from your branch with the template (`.github/pull_request_template.md`).
3. Post the link in the room.
4. After a human approves it, merge it and watch the deploy of `main`.
5. Post the deploy in the room main thread.
