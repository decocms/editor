# deco Editor

[![deco.chat: sala do projeto](https://chat.decocms.com/badge.svg)](https://chat.decocms.com/b/c520c345ecef)

The console for **v8 sites** of deco CMS (`@decocms/blocks` 8): edit content, preview, drafts and publish.
It runs as one Cloudflare Worker (`sites`, at `editor.decocms.com`) with two entry points that share one React UI:

- **Standalone:** `editor.decocms.com/:org/:site`, after signing in with deco Studio (OAuth 2.1 + PKCE).
- **MCP app inside deco Studio:** the `/mcp` server exposes `open_site_editor`, whose UI (`ui://sites/editor`) Studio renders in a sandboxed iframe. Studio proxies every tool call, so nobody has to migrate.

Status: **spike** (see the epic in the vibebook room). It validates OAuth with Studio, org/site access from Studio, and the v8 preview nested inside the MCP app. The editor itself (content, releases, experiments, calendar, blog, assets) comes next.

## How it fits together

| Concern | Where |
|---|---|
| Identity | deco Studio OAuth (`/api/auth/mcp/*`); public client registered per origin (prod, previews, local) |
| Orgs, members, projects, permissions | **Studio only, no Studio change.** Site access = Studio's existing `GET /api/cms/:site/drafts` with the person's token (cached ~10 s per isolate); preview host from the release's `previewHosts` on delivery.decocms.com |
| Session | signed cookie with a random id; Studio access/refresh tokens in KV (`OAUTH_KV`), never in the browser |
| MCP identity | OAuth on `/mcp` for every client (acts as who connected). Inside Studio, the `x-studio-token` on each call wins: sent to Studio as Bearer, it acts as who is viewing (for now only org owners/admins pass the CMS checks this way) |
| v8 content (next phase) | R2 bindings to the delivery bucket, one Durable Object per site for drafts and publish |

## Develop

```sh
bun install
cp .dev.vars.example .dev.vars   # SESSION_SECRET
bun run dev                      # http://127.0.0.1:8798
bun test && bun run check
```

## Deploy

`main` deploys `sites` (Workers Builds); each branch gets a Worker Preview with its own KV. Secrets:
`wrangler secret put SESSION_SECRET` (and `wrangler preview base-config secret put SESSION_SECRET` for previews).

## Register in deco Studio

Add an MCP connection to `https://editor.decocms.com/mcp` (OAuth: sign in and allow), then pin the `open_site_editor` view on a v8 project.

## Use from Claude Desktop, Claude Code, Cursor

Add `https://editor.decocms.com/mcp` as a remote MCP server. The client signs you in with deco Studio; the tools act as you.

## License

[MIT](LICENSE)
