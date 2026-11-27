# Workflow

## Set up

1. Install Bun 1.4.4. Make sure that `bun --version` shows 1.4.4.
2. Run `bun install --frozen-lockfile`.
3. Copy `.dev.vars.example` to `.dev.vars`. Set `SESSION_SECRET`.

## Develop

| Command | Result |
|---|---|
| `bun run dev` | Builds the UI and starts the Worker at `http://127.0.0.1:8798`. Studio's OAuth accepts `http` only on a loopback IP. |
| `bun run build` | Builds `dist/` (standalone app) and `dist-mcp/index.html` (MCP app). |
| `bun test` | Unit tests (`test/`). |
| `bun run check` | Type check. |

## Test data

Use only the site `demo-storefront` (org `demo-storefront`) for every manual or automatic test. Do not use another site (`AGENTS.md`, rule 1).

- Standalone: `https://<host>/demo-storefront/demo-storefront`.
- MCP: call `open_site_editor` with `{ "org": "demo-storefront", "site": "demo-storefront" }`.

## Deploy

- `main` deploys the Worker `sites` to `sites.decocms.com`.
- Each other branch gets a Worker Preview with its own KV namespace.
- Workers Builds is not connected yet. Until a human connects it, deploy with `bunx wrangler deploy` (set `CLOUDFLARE_ACCOUNT_ID=c95fc4cec7fc52453228d9db170c372c`). A deploy is a Cloudflare change: ask a human first (`AGENTS.md`, "Stop and ask a human").

## Secrets

| Secret | Where |
|---|---|
| `SESSION_SECRET` | `bunx wrangler secret put SESSION_SECRET`, and `bunx wrangler preview base-config secret put SESSION_SECRET` for previews. |

## Release

1. Open a pull request from your branch with the template (`.github/pull_request_template.md`).
2. Post the link in the room.
3. After a human approves it, merge it and watch the deploy of `main`.
4. Post the deploy in the room main thread.
