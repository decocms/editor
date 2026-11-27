# Technology stack

## Runtime

| Item | Use |
|---|---|
| Cloudflare Workers | All server code. Configuration in `wrangler.jsonc`. Account "decocms - production" (the same account as `chat.decocms.com` and `delivery.decocms.com`). |
| Workers Static Assets | The standalone app (`dist/`), with the single-page-application fallback. |
| KV | Sessions, OAuth grants and tokens (`OAUTH_KV`). |
| R2, Durable Objects | Planned for drafts and publish (next phase). |

## Server

| Package | Use |
|---|---|
| `hono` | HTTP routes (`src/index.ts`, `src/auth.ts`, `src/api.ts`, `src/connect.ts`). |
| `@cloudflare/workers-oauth-provider` | OAuth 2.1 in front of `/mcp`. |
| `zod` (`zod/mini`) | Parse what Studio answers. |

The MCP server is plain JSON-RPC over POST (`src/mcp.ts`), the same shape as the admin MCP of deco chat. It does not use an MCP SDK.

## Browser

| Package | Use |
|---|---|
| `react`, `react-dom` | The UI (`web/`). |
| `@modelcontextprotocol/ext-apps` | The MCP app side: `App`, `callServerTool`, host theme. |

Styles are one plain CSS file (`web/styles.css`) with tokens on `:root` and a dark theme. When the Studio UI kit is needed, copy it in (see `AGENTS.md`, rule 9).

## Tools

| Tool | Use |
|---|---|
| Bun 1.4.4 | Install, run, test (`bun test`) and bundle (`Bun.build` in `scripts/build.ts`). |
| TypeScript 6 | `bun run check` (`tsc --noEmit`). |
| Wrangler 4 | Local dev and deploy. |

## Add a dependency

1. Make sure that no existing dependency can do the task.
2. Pin the version in `package.json`.
3. Record the decision in `docs/agents_deliberate_decisions.md`, unless a human asked for the dependency.
