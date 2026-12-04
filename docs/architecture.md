# Architecture

## Summary

deco Editor is one Cloudflare Worker, `sites`, at `editor.decocms.com`. It has two entry points that share one React UI:

- **Standalone app.** A person signs in with deco Studio and opens `/:org/:site`.
- **MCP server at `/mcp`.** Any MCP client connects: deco Studio, Claude Desktop, Claude Code, Cursor. The tool `open_site_editor` opens the UI `ui://sites/editor`, which the client shows in a sandboxed iframe.

The scope is v8 sites only (`@decocms/blocks` 8). The status is **spike**: identity, access and the preview work. The editor (content, releases, experiments, calendar, blog, assets) comes next.

## Identity

| Entry point | Who acts | How |
|---|---|---|
| Standalone app | The signed-in person | OAuth 2.1 + PKCE against Studio (`/api/auth/mcp/*`). The cookie holds a signed random id. KV `session:<id>` holds the Studio access and refresh tokens. |
| `/mcp`, any client | The person who connected the client | `@cloudflare/workers-oauth-provider` in front of `/mcp` (dynamic client registration, PKCE). `/authorize` signs the person in with Studio and asks for consent. The grant's props hold only `{ email, sid }`; `sid` points to the grant's own copy of the Studio tokens in KV. |
| `/mcp`, inside Studio | The person who is viewing | Studio sends `x-studio-token` (a 5-minute JWT that Studio signs) with every proxied call. When it is present, the Worker sends it to Studio as `Authorization: Bearer`, which Studio already accepts. |

Limits (Gimenes, 2026-11-27: no Studio change):

- With `x-studio-token`, Studio applies the connection's tool scopes, not the person's role. Only org owners and admins pass the CMS checks this way. A plain member uses the standalone app or their own MCP client.
- The Worker does not know the person's role. `canWrite` is the same as `canRead`. Studio refuses a write that the person may not make.

## Organizations and sites

- Organizations: `GET /api/_me/organizations` with the person's token.
- Sites of an organization: Studio's management MCP, `POST /api/:org/mcp/self`, tool `COLLECTION_VIRTUAL_MCP_LIST` (stateless JSON-RPC; the answer is JSON or one SSE event). This is the same tool that the Studio app uses. A project is a v8 site when `metadata.siteSlug` is set and `metadata.blocksV8` is `true`. Studio applies the person's project scope.
- `open_site_editor` without `site` (Studio's project app view calls it with no arguments): the org comes from `x-studio-token` (`metadata.organizationSlug`). The token names the org, user and connection, not the Studio project, so the Worker opens the org's only v8 site, or returns `{ org, site: null, sites }` and the app shows a site picker.

## Site settings and releases

- Settings live in the Studio project's metadata, with the same keys that Studio › Project settings › Site uses: `previewServerUrl` and `fastPreviewInPlace` (written here), `productionUrl` (read only). The Worker writes them with Studio's own tool `COLLECTION_VIRTUAL_MCP_UPDATE` on `/api/:org/mcp/self`; Studio merges the keys and applies its permission checks. The Worker accepts only these two keys (`parseSettingsPatch`). Settings also lists the site tokens (key ids only) and a link to the project settings page in Studio (`SiteAccess.studioSettingsUrl`) for the settings that stay in Studio.
- The preview address is, as in Studio: `previewServerUrl`, else `productionUrl`, else the first non-loopback host of `previewHosts` in the live release. A new preview server shows drafts only after the next publish, because Studio writes the trusted hosts into each release.
- Releases: Studio's existing route `GET /api/cms/:site/releases` (read only; rollback is not in this app yet).
- Writes from the browser (`PATCH /api/:org/:site/settings`) must send the app's own `Origin`.

## Access to a site

`siteAccess` (`src/studio.ts`) asks Studio's existing route `GET /api/cms/:site/drafts` with the person's token. 200 means the person can open the site. 401, 403 and 404 come back as they are. Then it finds the project of the site in the organization's project list: that gives the title and proves that the site is in that organization (else 404). If the list fails (a plain member with `x-studio-token`), the site opens without a title. The answer is cached for 10 seconds per isolate. The CMS routes do not use this cache: they check on every call (see "Editor").

The preview address comes from the live release on the delivery CDN: `https://delivery.decocms.com/sites/<site>/latest.json`, field `previewHosts`. The first host that is not a loopback address is the preview.

## The MCP app

- Studio renders the HTML of `ui://sites/editor` (`dist-mcp/index.html`, one self-contained file) in an iframe without `allow-same-origin`. The default CSP has `connect-src 'none'`, so the app reaches data only through tool calls that Studio proxies.
- The site preview is an iframe inside that iframe. The resource declares `_meta.ui.csp.frameDomains` (`src/mcp.ts`, `FRAME_DOMAINS`), so the nested iframe can load.
- The same page is also served at `GET /app` (`src/app-page.ts`) from this Worker's own origin, and the resource advertises that URL in `_meta["deco/appUrl"]` (the ext-apps spec has no field for it; `_meta.ui.domain` names a host-chosen sandbox origin, not a URL). A host that knows the key may render the iframe with `src` = that URL instead of `srcdoc`; deco Studio does so behind the `editor_v8` flag for allowlisted origins. With a real origin (editor.decocms.com) the nested preview passes the sites' `frame-ancestors`, which already list it. Other hosts keep using `text`.
- `/app` answers with the CSP Studio would inject into a srcdoc app (`connect-src 'none'`), except `frame-src https:` (a site's preview can be on its own domain, for example `paguemenos.vtex.app`, which `FRAME_DOMAINS` cannot list), plus `frame-ancestors` limited to the Studio origins (studio.decocms.com, studio-stg.decocms.com and `STUDIO_ORIGIN`). It sets no cookies. The page writes those origins into `<meta name="deco-studio-origins">`; on a real origin `web/host-transport.ts` connects the App SDK only if the parent is one of them, posts to that exact origin and drops messages from any other origin or window.

## Storage

| Store | Contents |
|---|---|
| KV `OAUTH_KV` | `session:<id>` (Studio tokens of a browser session or an MCP grant), `studio-client:<origin>` (this origin's OAuth client at Studio), and the OAuth provider's clients, grants and tokens. |
| R2 `DELIVERY` (`deco-delivery`) | The hosted CMS's delivery bucket, shared with Studio: the Worker reads `latest.json`, revision indexes, block bodies and `schema.json`, and reads and writes drafts (see "Editor"). It never writes the schema, a revision, a block object or `latest.json`. |

Production and previews use different KV namespaces (`wrangler.jsonc`, `previews`).

## Editor

The editor talks to the hosted CMS through this Worker: `ALL /api/:org/:site/cms/*` (standalone) or the MCP tool `cms_call`, both with Studio's paths (`/api/cms/:site/*`) and answers (`cmsCall` in `src/studio.ts`). Only these routes pass (`cmsRouteAllowed`): drafts, the content JSON-RPC, publish, releases, rollback, and the list of site tokens (key ids, for Settings). Schema pushes and issuing a site token are refused; a token is issued in Studio.

- **Served by the Worker from R2** (`src/cms/direct.ts`): `GET drafts/:name` and `POST drafts/:name/rpc` (`cms.index`, `cms.blocks`, `cms.draft`, `schema.get`, `blocks.apply`, `changes.*`). The Worker binds the delivery bucket (`DELIVERY` → `deco-delivery`, the bucket behind delivery.decocms.com, same Cloudflare account) and runs Studio's own hosted CMS code on it, vendored unchanged except imports (`src/cms/studio/`, from decocms/studio `cdbe096`; Studio's tests for it run in `test/cms/`) with `@decocms/blocks` 8.8.0, the version Studio pins. `src/cms/r2-store.ts` is Studio's `DeliveryStore` over the binding: S3-shaped ETags, `If-Match` / `If-None-Match: *` writes, `ObjectChangedError` on a lost race, Unavailable on any other failure, Studio's `Content-Type` and `Cache-Control`, 15 s limit on a draft write. So Studio, the CLI and this Worker read and write the same objects with the same versions, tokens and pointers.
- **Checks on every request** (Gimenes, 2026-12-04: no cache of permissions), in parallel, as the person: `GET /api/cms/:site/drafts` (CMS read; its rows are also the draft's name → slug), a no-op `POST drafts/:name/rpc` (`cms.draft` with an unknown param: Studio checks CMS write, the plan and a blocked org, then refuses the param before any read; 200 means "may write") and the org's project list (the site is in this org; its preview server gives the draft links). The project list is not a CMS permission and is the slowest of the three (~0.6 s), so it is kept 60 s per person; the read and write checks are never kept. Studio's RPC route needs CMS write for every call, so this one does too. The Worker reads the bucket while the checks run (with the slug it last saw for the name), holds every write until all checks pass and the list gives that same slug, and answers nothing read before. A refusal is Studio's answer as it is. There is no fallback to the Studio proxy: a failure is the answer.
- **Draft files** carry the person's Studio user id (`sub` from `/api/auth/mcp/userinfo`, or from the x-studio-token that Studio verifies in the write check) and `via` as Studio derives it from the sign-in: `cli` for this app's OAuth tokens, `studio-agent` for x-studio-token.
- **Still Studio's routes** (forwarded as the person after an uncached org check): the drafts table in Postgres (`GET drafts`, `POST drafts`, `DELETE drafts/:name`), publish and rollback (they purge latest.json at the CDN with Studio's token and write the deco.cx domains into `previewHosts`), releases and site tokens.
- **Client.** Opening a draft is one batch (`CmsClient.boot`: `schema.get`, `cms.index`, `changes.list`) with `ifNoneMatch` on the schema and index this browser holds; the draft used last is read while the drafts list loads.

- **Drafts.** Drafts are only the hosted CMS's drafts (Studio's `drafts` table, files in R2), never git branches. The editor works on one at a time (`web/editor/store.tsx`): the one last used on the site, else the person's newest (Studio names drafts `<email local part>-<random>`). A person with no draft gets one when they open the Editor or Content. The draft selector lists the person's drafts, then other people's, each with how it was made (Studio, CLI, API) and when; it creates drafts, and each row's ⋮ menu renames or deletes one (the person's last draft stays). A draft's display name and color are stored the way Studio stores them, as the draft's entry in the project's `metadata.releases` (`branch` = the draft's name, which never changes), read and written through Studio's `COLLECTION_VIRTUAL_MCP_*` tools (`/api/:org/:site/draft-labels`, MCP `list_draft_labels` / `update_draft_label`). A new draft is "Draft N", one above the highest shown; a draft with no entry shows "Draft N" by creation order.
- **Editor and Content.** The Editor section is laid out like Studio's page editor: the page's sections and form on the left, the draft preview on the right. The panel lists the page's "Page settings" row (name, path, other fields), its "SEO" row (the `seo` value's own form), then its sections. The editor pane runs the full height, with its own header: one breadcrumb for every level (a back arrow that goes up one level, and the open level's name, with a globe for a global section and the whole path in its tooltip; the form shows no breadcrumb of its own) and the Form | JSON switch. The top bar sits over the preview only: on the left a dock button that hides or shows the pane; in the middle an address bar with the page select, the page path, reload and open; on the right the preview size (full: the panel as it is; desktop: a 14" MacBook Pro, 1512×982; mobile: the newest iPhone, iPhone 18 Pro, 402×874; the devices render at real size, scaled to fit) and the draft pill (the draft's color, from its name with Studio's palette, and its save state; the draft menu with search, Production (the live site, green), your drafts, other people's drafts folded to the latest three; Publish). Content has Studio's three columns, with no preview (`web/editor/content-browser.tsx`): the content types the site has saved blocks of (Studio's `ContentTypesSidebar` and `buildContentTypes`: Pages, Redirects, other collections, then singletons such as Header and Footer, and Changes in draft), the entries of the chosen type with search and draft status, and the entry's editor (the same panel as the Editor's). `cms.index` lists the blocks; pages are the entries whose type is under `manifest.blocks.pages` in the schema (`schema.get`). `cms.blocks` loads bodies. JSON mode puts the open block in a Monaco editor in place of the form (inside a global section, the saved block in its own file, not the page); valid JSON goes into the draft like a form edit, invalid JSON shows the error and is not saved. An edit is saved 300 ms after the last keystroke with `blocks.apply`, guarded by the draft's own version of the block (`ifMatch`); a conflict shows an error. The save is one request: the batch `blocks.apply`, `changes.list`, `cms.draft` (Studio's draft resource with the new preview pointer, read after the save); with a Studio that has no `cms.draft` the editor reads `GET drafts/:name` after the save instead. Calls that miss `siteAccess`'s cache at the same time share one check.
- **Preview channel.** A v8 site's page talks to the editor that frames it through blocks' Studio channel when it trusts our origin (`DEFAULT_STUDIO_ORIGINS` in `@decocms/blocks` 8.x with `https://editor.decocms.com`; older pages ignore us and just load). `DraftPreview` runs Studio's `StudioChannelHost` (vendored): on `deco:ready` it answers `deco:load` with our own copies of Studio's modules, `/studio-modules/v1/wireframe.js` and `html-swap.js` (`?build=<commit>`, CORS `*` from `dist/_headers`). The wireframe gets the page's sections (label, kind, manifest keys) and is active while the editor pane is open: it outlines sections on hover, a click opens that section in the pane, and picking a section in the pane scrolls the page to it. A save that moves the draft pointer goes to the HTML swap (the frame keeps its document); without it, or when the swap fails, the frame loads the new address. While the preview is pending, Studio's pending bar (a 2 px brand-lime ramp with a faint glow, `PreviewProgressBar`, `role="progressbar"`) sits over the top of the preview: from a save's start, a swap until `html-swap:end`, and a frame load (first load, a reload, a new address) until its `load`; a save error hides it, and it never stays past 15 s. One edit is one bar: it stays through the gaps between the save, the wait for the new pointer, the swap and a fallback reload (`stepBar`, 600 ms grace), so its ramp never restarts. The draft pill's "Saving…" and the Publish button follow the same cycle (`previewCycle` in the store, `editCycleRunning`): an edit's cycle keeps Publish disabled until the bar ends; a navigation or manual reload does not.
- **Empty states.** One component, `Empty` (`web/editor/empty.tsx`): a kind (pick, none, results, setup, error, soon) picks the icon, only errors are red; `page` fills the empty area (icon, title, one sentence, actions), `inline` sits in cards, lists and tables (one line, actions as links). The title says the state; the body says why or what to do; an action is the next step when there is one (Start a draft, Retry).
- **Form.** `web/editor/schema-form.tsx` renders a block against `resolveSchema` (copied from Studio, `web/studio`).
- **Preview.** The draft's `previewUrl` (`?__draft=<pointer>`) on the preview server. The pointer changes after each save, so the frame reloads. Click-to-select in the frame is not possible here: the site's preview channel only trusts Studio's origins, and the site must not change.
- **Publish.** The changes list (`changes.list`), discard per change (`changes.discard`), then `POST drafts/:name/publish`. Releases can roll back (`POST releases/:id/rollback`).

- **Experiments and Calendar.** The two well-known blocks `experiments` (type `split-traffic`: test name → share of visitors 0–100) and `campaigns` (type `calendar`: campaign name → `{start, end}`), read and written with Studio's copied `named-rules.ts`. They are edited in the draft like any block and go live with Publish. Variants that use them are `multivariate` sections, edited in Content. Results of tests are not shown: Studio has no results for v8 tests.
- **Blog.** For sites whose schema has the deco blog app: posts, authors and categories are saved blocks `collections/blog/<kind>/<id>` of type `blog/loaders/Blogpost.ts` (Author, Category), payload under `post`, `author` or `category`. Edited in the draft with the loader's schema form. Studio's planning states and AI helpers are not ported.
- **Assets.** The site's storage in Studio (the project's `assetStorageConfigId`, else the managed config matched by site slug), through Studio's tools `FILE_CONFIG_LIST`, `FILE_OBJECTS_LIST`, `FILE_OBJECT_DELETE` and its REST upload route (`POST /api/:org/file-configs/:id/upload`, raw body, 100 MB). Routes: `GET/POST/DELETE /api/:org/:site/assets`; MCP tools `list_assets`, `upload_asset` (base64, 4 MB), `delete_asset`. Image fields store the file's public URL (`https://assets.decocms.com/<site>/…`). Uploads and deletes act on storage right away, not in the draft.

## Monitoring

Read only, from Studio's monitoring REST routes as the person (no MCP tool wraps them): `GET /api/:org/:site/monitor/<path>` (standalone) or the MCP tool `monitor_call`, allowlisted in `monitorCall` (`src/studio.ts`):

- `site/data` (`view` summary, timeline, routes, errors, upstreams, releases; `range` 1h, 24h, 7d): the site's own OpenTelemetry (requests, status codes, p50/p95, cache hit rate, deploy markers). Health tab.
- `site/events` (logs and spans, levels, search, cursor). Logs tab.
- `audience` (visitors, pages, sources) and `analytics/status` / `analytics/data` (Core Web Vitals) when the site has Deco Analytics. Traffic & vitals tab.

Studio checks that the org owns the site and that monitoring is in the plan (403 `feature_not_in_plan`); `available:false` and `reason` (`no_telemetry`, `server_metric_missing`) are empty states. Alerts, experiment results and v7 CDN data are not here.

## Hosting

The site's domains, deployments, deploy history, build logs, environment variables and secret names, from the same Studio routes as Studio's Hosting tab (`/api/:org/hosting/:site/*`, a BFF over the deco control-plane), as the person: `/api/:org/:site/hosting/<path>` (standalone) or the MCP tool `hosting_call`, allowlisted with checked bodies in `hostingCall` (`src/studio.ts`). Reads: `access`, `deployments`, `deployments/history`, `deployments/logs`, `domains`, `env`, `secrets`. Writes: `PUT domains` / `DELETE domains/<host>`, `PUT env` (replaces the whole list), `POST deploy` (redeploy the current commit). Studio checks that the org owns the site, lets every member read and only org owners and admins write; the section shows write actions only when `access.canWrite`. Not ported: secret writes, redirects, E2E and analytics setup.

## Next phase (planned, not built)

- Port the v8 editor from Studio behind the `Host` interface.
- Publish and rollback in the Worker: they need the CDN purge (a Cloudflare token for the decocms.com zone) and the site's deco.cx domains for `previewHosts`, which only Studio has today; then one Durable Object per site to serialize them.
