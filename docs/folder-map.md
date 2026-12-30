# Folder map

If you add, move or delete a top-level folder, update this file in the same commit.

| Folder or file | Contents |
|---|---|
| `src/index.ts` | The Worker entry: https redirect, the OAuth provider, and the Hono app. |
| `src/auth.ts` | Sign-in with deco Studio (OAuth + PKCE) and token refresh (`freshSession`). |
| `src/session.ts` | The session cookie and the KV records of sessions. |
| `src/connect.ts` | The OAuth provider in front of `/mcp`, and the consent page (`/authorize`). |
| `src/renew.ts`, `src/signed-out.ts` | The page where a person signs in again for an MCP grant, and the `signed_out` answer that leads to it. |
| `src/page.ts` | The look of the Worker's own pages (consent, sign-in for a grant). |
| `src/app-page.ts` | `GET /app`: the MCP app page on this origin (a shell over `/app-assets/`, with an ETag), with its CSP and `frame-ancestors`. |
| `src/app-assets.ts` | The `/app-assets/` paths and the template fill that makes both MCP app pages (the self-contained resource and the `/app` shell), for `scripts/build.ts` and `src/app-page.ts`. |
| `src/mcp.ts` | The MCP server: tools, the `ui://sites/editor` resource, and the identity rule. |
| `src/app-token.ts` | Studio's app token: local verification (Studio's key set, claims, org, site, permission per route) and the exchange of a Studio OAuth token for one (cached per token, org and site). |
| `src/site-data.ts`, `src/site-analytics.ts` | The one read layer of a site's data (`readSiteData`: access, limits, cache, sources), and the visitor data in Deco Analytics' ClickHouse. The server telemetry is in `src/monitor-*.ts`. |
| `src/env.ts` | The Worker's bindings and `studioOrigin`. |
| `src/studio.ts` | Every call to deco Studio and to the delivery CDN: OAuth client, tokens, orgs, site access (from the app token and the site's settings), preview address, the CMS gate (`cmsCall`, called only by `src/cms/tools.ts` and `siteAccess`). |
| `src/cms/` | The hosted CMS of the owned sites: the typed CMS tools that the UI, agents and the CLI call (`tools.ts`), the permission per route and the call to the site's object (`direct.ts`), the site's settings (`settings.ts`), the per-site Durable Object that runs the routes (`site-object.ts`), its drafts index in SQLite (`drafts-table.ts`), the R2 store (`r2-store.ts`), the path of the sites on hold (`legacy.ts`), and Studio's hosted CMS code and routes, vendored (`studio/`, see its README). |
| `src/site-keys-hosts.ts`, `src/data-hosts.ts` | Settings › Site data: the site's two keys and the hosts that may send its browser data (Studio's permission, Deco Analytics' admin API), and the rule of a host name. |
| `src/editor-analytics.ts`, `web/analytics.ts` | The editor's own Deco Analytics (heatmap and errors): the key in the page, the collector's URLs for the `/app` CSP, and the loader (off without `EDITOR_ANALYTICS_SITE` at build). |
| `src/rum.ts`, `src/rum-schema.ts` | The editor's RUM: `POST /rum` (checks, bounds, D1 write), the loop's p50 / p95 query, and the wire format that the page shares. |
| `migrations/` | The D1 migrations of the `RUM` database (`wrangler d1 migrations apply editor-rum`). |
| `src/api.ts` | The JSON API of the standalone app (`/api/*`). |
| `web/editor.tsx` | The editor UI, shared by both entry points, and the `Host` interface. |
| `web/standalone.tsx` | The standalone app (sign-in, orgs, `/:org/:site`). |
| `web/route.ts` | The parts of an address, decoded without throwing. |
| `web/mcp-app.tsx` | The MCP app (tool result, `callServerTool`). |
| `web/sign-in.tsx` | The sign-in of the MCP app: refused tool calls wait for it and then run again. |
| `web/selector.tsx` | The org / site selector that both apps share: the bar, its switcher, the home and org page cards. |
| `web/model-context.ts` | What the MCP app tells the host's model (the open draft and block). |
| `web/handoff.ts`, `web/handoff-ui.tsx` | A chat's change handed to the open editor (`edit_open_draft`): the protocol, the (empty) card and the receiver. |
| `web/host-transport.ts` | The App SDK transport pinned to the Studio origin when the app runs at `/app`. |
| `web/host-draft.ts` | The draft that the MCP host names in its context (`project.draft`), for the store to open. |
| `web/editor/` | The editor: CMS client (`cms.ts`), state and autosave (`store.tsx`), flow timings (`perf.ts`) and their RUM batcher (`rum.ts`), watch channel (`watch.ts`), stale notice (`stale.ts`, `stale-notice.tsx`), who is here (`presence.ts`, `presence-ui.tsx`), form (`schema-form.tsx`), a place as the query of an address (`place.ts`), the page's address and Back (`address.ts`), copied links (`content-link.tsx`), another person's draft from a link (`linked-draft.tsx`), Content view, draft bar, Releases timeline (`releases.tsx`). |
| `web/i18n/` | The interface's language (`locale-store.ts`) and the editor's texts in English (`en.ts`) and Brazilian Portuguese (`pt-br.ts`). |
| `web/editor/ui/` | The frame of every section: `SectionHeader` and `SectionBody` (`section.tsx`), `List`, `Row` and `ListSkeleton` (`list.tsx`). |
| `web/studio/` | Studio's schema logic, copied unchanged (see its README); imported as `@/...` and `@decocms/shared/...`. |
| `web/ui/` | deco Studio's UI kit, vendored (components, tokens, fonts). Do not edit; copy again from Studio to update. |
| `web/app.css` | The Tailwind entry: imports `web/ui/styles/global.css`. |
| `web/theme.ts` | Follows the system dark mode. |
| `scripts/build.ts` | Builds `dist/` (with `dist/app-assets/`), `dist-mcp/index.html` and `dist-mcp/app.html`. |
| `scripts/rum-report.ts` | The loop's read of the RUM: p50 / p95 per flow and editor build over a window. |
| `scripts/rum-loop.ts` | One round's read for the performance loop (`docs/perf-loop.md`): windows, builds and the verdict of the newest build. |
| `test/` | Unit tests. `test/cms/` has Studio's tests of the vendored code and the editor's own CMS tests. |
| `docs/` | The documents that `AGENTS.md` lists. |
