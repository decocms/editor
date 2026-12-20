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
| `mediabunny` | Re-encodes an uploaded video to an H.264 MP4 in the browser (WebCodecs). Not in the app bundle: built to `/studio-modules/v1/media-encoder.js` and loaded on the first video (`web/editor/optimized-assets.ts`). |

The UI uses deco Studio's design system, vendored in `web/ui` (Studio `packages/ui/src`, see `web/ui/README.md` for the commit) and imported as `@decocms/ui/...`, the same path as in Studio. That brings Studio's tokens (`web/ui/styles/global.css`), fonts, Tailwind 4 theme and shadcn/Radix components. Use these components and tokens; do not add custom CSS colors. Dark mode is the `dark` class on `<html>` (`web/theme.ts`).

| Package | Use |
|---|---|
| `tailwindcss` 4, `@tailwindcss/cli` | Builds `dist/app.css` from `web/app.css`. |
| `@radix-ui/*`, `class-variance-authority`, `tailwind-merge`, `clsx`, `cmdk`, `vaul`, `sonner`, `next-themes`, `react-day-picker`, `react-hook-form` | Dependencies of the vendored kit. |
| `@untitledui/icons` | Icons, as in Studio. |
| `@monaco-editor/react` 4.7, `monaco-editor` 0.52 | The JSON panel, as Studio's "View JSON". `scripts/build.ts` copies `monaco-editor/min/vs` to `dist/monaco/vs` (self-hosted, no CDN). |

## Tools

| Tool | Use |
|---|---|
| Bun 1.4.4 | Install, run, test (`bun test`) and bundle (`Bun.build` in `scripts/build.ts`, which also runs the Tailwind CLI). |
| TypeScript 6 | `bun run check` (`tsc --noEmit`). |
| Wrangler 4 | Local dev and deploy. |

## Add a dependency

1. Make sure that no existing dependency can do the task.
2. Pin the version in `package.json`.
3. Record the decision in `docs/agents_deliberate_decisions.md`, unless a human asked for the dependency.
