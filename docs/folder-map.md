# Folder map

If you add, move or delete a top-level folder, update this file in the same commit.

| Folder or file | Contents |
|---|---|
| `src/index.ts` | The Worker entry: https redirect, the OAuth provider, and the Hono app. |
| `src/auth.ts` | Sign-in with deco Studio (OAuth + PKCE) and token refresh (`freshSession`). |
| `src/session.ts` | The session cookie and the KV records of sessions. |
| `src/connect.ts` | The OAuth provider in front of `/mcp`, and the consent page (`/authorize`). |
| `src/app-page.ts` | `GET /app`: the MCP app page on this origin, with its CSP and `frame-ancestors`. |
| `src/mcp.ts` | The MCP server: tools, the `ui://sites/editor` resource, and the identity rule. |
| `src/studio.ts` | Every call to deco Studio and to the delivery CDN: OAuth client, tokens, orgs, site access, preview address. |
| `src/api.ts` | The JSON API of the standalone app (`/api/*`). |
| `src/local.ts` | The local backend (`bun run local`): a Bun server for one checkout of a legacy site. Not part of the Worker. |
| `src/local-cli.ts` | The command of the local backend's executable: arguments, checks of the site folder, a free port, the browser. |
| `src/local-cms.ts` | The content store of the local backend: blocks as files in `.deco/blocks`, versions and changes from git. |
| `web/editor.tsx` | The editor UI, shared by both entry points, and the `Host` interface. |
| `web/standalone.tsx` | The standalone app (sign-in, orgs, `/:org/:site`). |
| `web/mcp-app.tsx` | The MCP app (tool result, `callServerTool`). |
| `web/host-transport.ts` | The App SDK transport pinned to the Studio origin when the app runs at `/app`. |
| `web/editor/` | The editor: CMS client (`cms.ts`), state and autosave (`store.tsx`), form (`schema-form.tsx`), Content view, draft bar, Releases timeline (`releases.tsx`). |
| `web/editor/ui/` | The frame of every section: `SectionHeader` and `SectionBody` (`section.tsx`), `List`, `Row` and `ListSkeleton` (`list.tsx`). |
| `web/studio/` | Studio's schema logic, copied unchanged (see its README); imported as `@/...` and `@decocms/shared/...`. |
| `web/ui/` | deco Studio's UI kit, vendored (components, tokens, fonts). Do not edit; copy again from Studio to update. |
| `web/app.css` | The Tailwind entry: imports `web/ui/styles/global.css`. |
| `web/theme.ts` | Follows the system dark mode. |
| `scripts/build.ts` | Builds `dist/` and `dist-mcp/index.html`. |
| `scripts/build-local.ts` | Builds the executables of the local backend into `out/local/` (`bun run build:local`). |
| `test/` | Unit tests. |
| `docs/` | The documents that `AGENTS.md` lists. |
