# Agent deliberate decisions

This file is a log of the decisions that agents made without a human instruction. A human reviewer reads it later and approves or rejects each entry.

## What to record

Record a decision when all of these conditions are true:

- You selected one option from two or more options.
- No human told you which option to select.
- A reviewer can possibly want a different result.

Examples:

- You added, removed or changed a dependency.
- You deleted code, files or data.
- You selected one design from two or more designs.
- You interpreted a request that has two or more meanings.
- You did not do a check or a step of a procedure.

Do not record these items:

- Formatting, and changes that a tool makes automatically.
- A fix that a failed check tells you to make.
- A decision that a human gave you in an instruction.

## Procedure

1. Make the decision.
2. Add one entry at the end of this file. Do not change the other entries.
3. Use the template below.
4. Put the entry in the same commit as the change.
5. If you cannot undo the decision, stop and ask a human first.

Only a human changes the `Status` line.

## Template

```markdown
### <YYYY-MM-DD> · <branch> · <title, 8 words or less>

- Agent: <model>
- Context: <the problem, 1 or 2 sentences>
- Decision: <what you selected>
- Other options: <what you did not select, and why>
- Risk: low | medium | high
- Undo: <how to undo it>
- Status: open
```

The ID is the date and the branch, not a number. Thus, two agents on different branches do not make the same ID.

## Entries

### 2026-11-27 · main · The repository is private

- Agent: claude-opus-5-5
- Context: Gimenes approved "create the repo decocms/sites" but did not say public or private.
- Decision: `gh repo create decocms/sites --private`.
- Other options: public, like some deco repos. Private is the safe default for a spike that names internal hosts.
- Risk: low
- Undo: change the visibility in the GitHub settings.
- Status: open

### 2026-11-27 · main · Plain CSS, not Tailwind or the Studio kit

- Agent: claude-opus-5-5
- Context: The spike needed a small UI. Gimenes decided to copy the Studio UI kit, but no part of the kit was needed yet.
- Decision: One plain CSS file (`web/styles.css`) with tokens on `:root` and a dark theme.
- Other options: copy the Studio kit now (large for an empty shell); Tailwind (a new tool before the kit is chosen).
- Risk: low
- Undo: replace `web/styles.css` when the kit is copied in.
- Status: open

### 2026-11-27 · main · Preview frame domains are wildcards

- Agent: claude-opus-5-5
- Context: The preview iframe is nested in the MCP app iframe, so its host must be in `_meta.ui.csp.frameDomains`. The resource is the same for every site, so it cannot name one site's host.
- Decision: `https://*.decocms.com`, `https://*.deco-cx.workers.dev`, `https://*.workers.dev`, `https://*.deco.site`, `https://*.deco.page`.
- Other options: one resource per site (Studio reads the resource once per connection); no nested preview (the main goal of the spike). A custom domain that is not on this list does not load.
- Risk: medium
- Undo: change `FRAME_DOMAINS` in `src/mcp.ts`.
- Status: open

### 2026-11-27 · main · An MCP grant copies the session tokens

- Agent: claude-opus-5-5
- Context: When a person allows an MCP client, the grant needs Studio tokens. The browser session already has them.
- Decision: The grant gets its own copy in KV (`session:<sid>`), so a sign-out in the browser does not stop the agent.
- Other options: point the grant to the browser session (sign-out stops the agent); a new Studio sign-in for each grant (one more consent screen). If Studio rotates refresh tokens, the two copies can stop each other's refresh.
- Risk: medium
- Undo: in `src/connect.ts`, put the browser session id in the grant props instead of a copy.
- Status: open

### 2026-11-27 · main · Access comes from the drafts route

- Agent: claude-opus-5-5
- Context: Gimenes decided not to change Studio. The Worker needs an existing route that tells if a person may open a v8 site.
- Decision: `GET /api/cms/:site/drafts` with the person's token. 200 is access; `canWrite` is the same as `canRead`.
- Other options: `GET /api/cms/:site/releases` (the same gate, a larger answer); try a write to learn `canWrite` (it changes data).
- Risk: medium
- Undo: change `siteAccess` in `src/studio.ts`.
- Status: open

### 2026-11-27 · main · Preview address from previewHosts

- Agent: claude-opus-5-5
- Context: Without a Studio change, the Worker cannot read the project's preview URL.
- Decision: Read `previewHosts` from the public `latest.json` of the site on the delivery CDN, and use the first host that is not a loopback address.
- Other options: ask the person for the URL; leave the preview empty. A site that never published has no `latest.json`, so it shows no preview.
- Risk: low
- Undo: change `previewUrl` in `src/studio.ts`.
- Status: open

### 2026-11-27 · feat/site-list · Sites come from Studio's management MCP

- Agent: claude-opus-5-5
- Context: Gimenes wants sites.decocms.com (now blocks.decocms.com) to list the orgs and sites, without a Studio change. Studio has no REST route that lists projects with their metadata.
- Decision: Call `COLLECTION_VIRTUAL_MCP_LIST` on `POST /api/:org/mcp/self` with the person's token, and keep the projects with `metadata.siteSlug` and `metadata.blocksV8 === true`.
- Other options: `GET /api/_me/projects/search` (needs a search term, and has no metadata); ask for the site slug by hand (the old picker).
- Risk: low
- Undo: change `projects` in `src/studio.ts`.
- Status: open

### 2026-11-27 · feat/site-list · Settings scope: preview server and instant preview

- Agent: claude-opus-5-5
- Context: Gimenes asked to change "previewUrl and other settings of the site". Studio's v8 site settings also have the mobile app (Eitri) object, the Blocks v8 switch, asset storage and site tokens.
- Decision: Write only `previewServerUrl` and `fastPreviewInPlace`; show `productionUrl`, the site slug and the project id read only.
- Other options: all settings now (the Blocks v8 switch and site tokens are admin actions with a bigger risk on Black Friday; the mobile app is a nested object).
- Risk: low
- Undo: add keys to `parseSettingsPatch` and the Settings page.
- Status: open

### 2026-11-27 · feat/studio-ui · Tailwind CLI inside Bun.build, not Vite

- Agent: claude-opus-5-5
- Context: Gimenes asked for Studio's tokens and design. Studio builds with Vite and `@tailwindcss/vite`.
- Decision: Keep `Bun.build` for the JavaScript and run `@tailwindcss/cli` for the CSS in `scripts/build.ts`. The MCP app stays one file and drops the `@font-face` rules (system font in the sandboxed iframe).
- Other options: move to Vite like Studio (a second bundler config and a single-file plugin for the MCP app, for the same output).
- Risk: low
- Undo: replace `scripts/build.ts` with a Vite config.
- Status: open

### 2026-11-27 · feat/editor · Own form renderer, Studio's schema logic

- Agent: claude-opus-5-5
- Context: Studio's form (`schema-form.tsx` and `fields/`) pulls about 400 files through Studio's app context; Gimenes asked to bring the editor over without changing Studio.
- Decision: Copy Studio's schema logic unchanged (12 files, no outside imports) and write a compact form on the vendored UI kit with the same field kinds. Rich text, image upload, variants and dynamic options are plain inputs or JSON for now.
- Other options: copy the whole Studio editor tree with shims (large, couples this repo to Studio's app internals).
- Risk: medium
- Undo: replace `web/editor/schema-form.tsx`.
- Status: open

### 2026-11-27 · feat/editor · Draft choice and names

- Agent: claude-opus-5-5
- Context: Studio ties a draft to a chat thread. This app has no threads.
- Decision: Use the draft last used on the site (browser storage), else the person's newest draft (Studio names drafts `<email local part>-<random>`); never someone else's by default. Create `<prefix>-<random>` only when Content opens and the person has no draft.
- Other options: one draft per person (needs the person's id in the name); always ask.
- Risk: low
- Undo: change the first effect in `web/editor/store.tsx`.
- Status: open

## The app is served at blocks.decocms.com
- Context: Guilherme prefers blocks.decocms.com for the app. Nobody used sites.decocms.com yet (2026-11-27).
- Decision: the Worker's only custom domain is blocks.decocms.com; sites.decocms.com is removed, with no redirect. OAuth clients are registered per origin, so sign-in needs no Studio change. MCP connections made to sites.decocms.com/mcp must be added again.

## The app is deco Editor, at editor.decocms.com
- Context: the CEO asked to rename the app and its domain (2026-11-27). Nobody depended on blocks.decocms.com yet.
- Decision: the product is "deco Editor", the repository is decocms/editor, the Worker is `editor` with the only custom domain editor.decocms.com. The Worker `sites` (blocks.decocms.com, sites.deco-cx.workers.dev) is deleted, with no redirect. The new Worker has its own SESSION_SECRET, so people sign in again. MCP connections must point to https://editor.decocms.com/mcp.

### 2026-12-01 · feat/uniform-section-ui · Rules without a draft show the empty state

- Agent: claude-opus-5-5
- Context: Experiments and Calendar read their block from a draft. With no draft ("none"), the values are not known. The approved proposal asks for one empty state with "New test" / "New campaign" that creates the draft first.
- Decision: When the person has no draft, show the one empty state with the "New …" action. The action opens the name dialog, creates the draft, waits for the block (skeleton), then adds the entry. While a draft is loading or being created, show a skeleton, never an empty state.
- Other options: create a draft automatically when the section opens (like Content); keep a separate "No draft yet" state.
- Risk: low. A site with published tests and no draft of this person shows "No tests yet" until a draft opens.
- Undo: in `web/editor/rules.tsx`, call `ed.ensureDraft()` on mount when `draftStatus` is "none".
- Status: open

### 2026-12-01 · feat/uniform-section-ui · Delete in a row menu, dates in a popover

- Agent: claude-opus-5-5
- Context: The proposal puts the destructive action in a "⋯" menu and the campaign dates in a popover, so every row has the same height.
- Decision: Experiments and Calendar rows have a "⋯" menu with Delete. Campaign dates are edited in an "Edit dates" popover; the row meta shows start → end. The share slider stays in the row.
- Other options: keep the trash button and the inline date inputs.
- Risk: low
- Undo: change `ExperimentRow` and `CampaignRow` in `web/editor/rules.tsx`.
- Status: open

### 2026-12-02 · feat/settings-site-tokens · Settings: list site tokens, other project settings stay in Studio

- Agent: claude-opus-5-5
- Context: With `editor_v8`, Studio's sidebar row "Settings" opens this app's Settings. Studio's project settings also have General, Views, Repository, the Blocks v8 switch, content editing and site tokens.
- Decision: List the site tokens (key ids only, `GET site-tokens`). Do not issue tokens here (Gimenes, 2026-12-02): a token has no expiry and no revoke. Add a card that opens Studio's project settings page in a new tab for the rest, issuing a token included.
- Other options: issue tokens here too (refused by Gimenes); copy every project setting.
- Risk: low
- Undo: remove the `site-tokens` line from `CMS_ROUTES` and `SiteTokens` from Settings.
- Status: closed (human decision)

### 2026-12-04 · main · The /app page frames any https preview

- Agent: claude-opus-5-5
- Context: Inside Studio the editor runs from `/app`. Its `frame-src` was `FRAME_DOMAINS`, so a site whose preview is on its own domain (for example `acme.vtex.app`) showed a blocked frame. The page is the same for every site and a CSP cannot be widened after load.
- Decision: `frame-src https:` on `/app` (`APP_FRAME_SRC` in `src/app-page.ts`). The srcdoc resource keeps `FRAME_DOMAINS`.
- Other options: add each store's domain to the list (breaks on every new custom domain); a per-site `/app?site=` with that site's origin (Studio loads one fixed URL).
- Risk: low. The page has `connect-src 'none'` and frames only the draft's `previewUrl` from Studio; the site's own `frame-ancestors` still decide.
- Undo: set `APP_FRAME_SRC` back to `FRAME_DOMAINS.join(" ")`.
- Status: open

### 2026-12-04 · main · Hosted CMS reads and saves go to R2 directly

- Agent: claude-opus-5-5
- Context: Gimenes asked for the editor's CMS reads and writes to go to the delivery bucket from the Worker, with no Studio change, no Postgres write, no fallback to the Studio proxy and no cache of permissions (2026-12-04).
- Decision: The Worker serves `GET drafts/:name` and `POST drafts/:name/rpc` (`src/cms/direct.ts`) with Studio's own hosted CMS code, vendored from decocms/studio `cdbe096` (`src/cms/studio/`, `@decocms/blocks` 8.8.0 as Studio pins it), over an R2 binding to `deco-delivery`. On every request it asks Studio: `GET drafts` (CMS read, and the name → slug of the draft), a no-op RPC (`cms.draft` with an unknown param: CMS write, plan and blocked org) and the org's project list (the site is in this org, and the preview origin). Writes wait for all three; nothing read is answered before them. Publish, rollback, releases, site tokens and the drafts table (list, create, discard) stay Studio's routes.
- Other options: publish in the Worker too (needs the CDN purge token and the deco.cx domains of `previewHosts`, which only Studio has, and a new secret); port the code by hand (more drift from Studio than a copy that runs Studio's own tests); Workers placement near the bucket for the whole Worker (would slow every read and every Studio call from Brazil). A Durable Object per site (`CmsSite`, hint `enam`) runs only the saves, after the checks: saves went from ~1.8 s to ~1.0 s. It does not serialize anything; every draft write is a conditional PUT, as in Studio. Immutable reads go through the delivery CDN first.
- Risk: medium. Each RPC costs three Studio calls in parallel (the checks), so the floor stays Studio's latency; a check that fails is the answer (no fallback). Draft files written here carry `via` `cli` (OAuth) or `studio-agent` (x-studio-token), the values Studio gave the same callers through the proxy.
- Undo: in `cmsCall` (`src/studio.ts`), drop the `isDirectRoute` branch; remove the `DELIVERY` binding.
- Also: the org check (the site's project in the URL's org, and its preview server) is kept 60 s per person (`projectCache`): it is not a CMS permission and it was the slowest call (~0.6 s against ~0.25 s for each permission check). Set `PROJECT_TTL_MS` to 0 to check it on every request too.
- Status: open

### 2026-12-04 · main · The client opens a draft in one request

- Agent: claude-opus-5-5
- Context: Opening a draft made three RPC requests (schema, index, changes), each paying Studio's checks; the schema and index were downloaded again on every visit (0.5 MB each on large sites).
- Decision: One batch (`CmsClient.boot`: `schema.get`, `cms.index`, `changes.list`), with `ifNoneMatch` on the schema version and the index revision this browser holds (memory, and localStorage under 2 MB per item). The draft used last is read while the drafts list loads.
- Other options: IndexedDB for the copies (more code; localStorage throws in the sandboxed MCP app and the client then keeps memory only).
- Risk: low
- Undo: in `web/editor/store.tsx`, read with `client.schema`, `client.index` and `client.changes` again.
- Status: open

### 2026-12-04 · main · The editor owns drafts, publish, rollback, releases

- Agent: claude-opus-5-5
- Context: Gimenes approved the plan "o deco Editor é dono de drafts, labels, publish, rollback e releases" (decisions D1–D16) as it is, with its proposals for the open questions: the CLI refuses API keys for now; a rollback goes on with the live hosts when the domains fail; the owner is the org's id when the project list gives it; the drafts index relies on the Durable Object's 30-day point-in-time recovery. This entry records the choices the plan left to the agent.
- Decision:
  - The owner of a site's drafts is the org's id (`organization_id`, which `COLLECTION_VIRTUAL_MCP_LIST` returns). So every write route reads the project (not only the routes that build links), and only writes are checked against the owner. Reads (`GET drafts`, `GET releases`) are not, as the plan says.
  - Without the purge configuration, only publish and rollback answer 503 `hosted_delivery_unconfigured` (before they write); drafts, saves and labels still work. The plan's text could be read as "every route".
  - A content RPC joins its draft's lock only when it writes (`blocks.apply`, `changes.discard`): the boot batch and reads never wait behind a publish.
  - `CmsSite` builds the vendored Hono app for each request (it needs the request's purge state and context).
  - The vendored `cms-lifecycle.test.ts` waits 2 ms between its two publishes: revision ids sort by millisecond, and the test was flaky (Studio's too).
  - `siteAccess` refuses when the project list fails (before: the site opened without a title). It uses the same checks as the CMS routes, as the plan says.
  - The CLI's Bearer path reaches only owned sites; a site on hold answers 409 `site_not_on_editor`.
  - The latency gate failed (boot p50 1721 ms against 866 ms), so the boot batch's read-ahead came back as the plan says (p50 1482 ms after it). The rest of the gap is the per-request checks (the project list alone is about 620 ms); the plan keeps them uncached, so it stays. See "The boot is one round, with no cache" for what came after.
- Other options: the org slug as the owner (no project read on deletes and renames, but it breaks when an org is renamed); 503 on every route without the purge (nothing testable until the token exists); every RPC in the lock (a save would wait behind a long publish for reads too).
- Risk: medium
- Undo: `src/cms/direct.ts` (`ROUTES`, the owner), `src/cms/site-object.ts` (`buckets`, `lockName`).
- Status: open

### 2026-12-04 · main · The cutover is held to demo-storefront

- Agent: claude-opus-5-5
- Context: The Cloudflare token for the purge (Zone › Cache Purge on decocms.com) could not be made with the credentials the agent has (wrangler's OAuth token has no API-token permission), and the plan says to tell the teams before their Postgres drafts leave the editor. Gimenes said: do not deploy the switch-over in a state that breaks publishing for real sites; keep publish and rollback on Studio's routes until the secret is set.
- Decision: The var `CMS_EDITOR_SITES` lists the sites the editor owns (today `demo-storefront`; `*` is all). Every other site keeps the path of 4e2a761 (`src/cms/legacy.ts`): Studio's drafts table, publish, rollback and releases, labels in `metadata.releases`. The server gives the UI the same answers on both paths (labels in the drafts rows, `PATCH drafts/:name`, releases through `cms/`), so the UI has one path. A draft cannot move between the two paths, so the whole drafts ownership is held, not only publish.
- Other options: lift the hold automatically when the secret exists (no time to tell the teams, and publish with a real purge would be untested); keep publish on Studio's route while drafts live in the editor (Studio's publish looks the draft up in Postgres and would not find it).
- Risk: low
- Undo: set `CMS_EDITOR_SITES` to `*` in `wrangler.jsonc` (both blocks) and deploy; then delete `src/cms/legacy.ts` and its branches.
- Status: open

### 2026-12-04 · main · The boot is one round, with no cache

- Agent: claude-opus-5-5
- Context: Gimenes asked why the demo-storefront boot went from 866 ms (60 s project cache, 10 s access cache) to 1482 ms, and to make it faster without a cache of permissions or of the preview metadata. Measured per check (Server-Timing, 12 runs, p50): read 235 ms, write 227 ms, org 220 ms, user 0 ms (identity cache), project list (`meta`) 610 to 650 ms, the object 140 to 260 ms. The boot was `access` (read, org and meta: 776 ms), then the boot batch (write, org, meta, then the object: 650 ms), and the draft (meta, then the object: 936 ms). The project list is slow in Studio itself: `COLLECTION_VIRTUAL_MCP_LIST` takes about 600 ms when it returns this site's project (46 KB of metadata, mostly `sandboxMap` and `releases`), with or without a `where` filter on `siteSlug` (tested), and about 250 ms for a small project.
- Decision:
  - A content RPC of pure reads does not ask for the project list: it builds no link and writes nothing, and the owner is checked only on writes. Its permission checks (write, org, user) stay.
  - Every pure read (`GET drafts`, `GET drafts/:name`, `GET releases`, the boot batch) starts in the object while Studio checks (read-ahead), and its answer is dropped unless every check passed. The Worker builds a draft's `previewUrl` from the project after the checks (`draftPreviewUrl`, the same as Studio's `draftResource`, with a test against it).
  - `siteAccess` reads the live release beside its checks, not after them.
  - The standalone page starts the draft used last and its boot batch with its script (`cmsClient`, one client per site), so the editor does not wait for `access`: the boot is one round of parallel requests.
  - Result (12 runs, p50, from Brazil): the old shape (access and drafts, then the boot batch) 1545 ms → 1036 ms; the four boot requests in parallel (the new client) 990 ms → 802 ms; a real page load, from navigation start until the last boot answer (it includes about 220 ms of HTML and script before the first request), 1086 ms. Per request: access 694 ms, draft 693 ms, boot batch 391 ms, drafts list 289 ms.
- Other options: the preview origin from `previewHosts` of latest.json instead of the project (Gimenes' idea; it cannot tell the preview server from the production domains when a site has several, so the link could change); a `where` filter on the project list (no gain, measured); the read check in place of the write check for the boot batch (no gain: they run in parallel, and Studio's own rpc route asks CMS write).
- Risk: low. Nothing is cached. A refused request can still cost one read in the object, whose answer nobody sees.
- What remains: `access` and the draft each wait for the project list (about 0.6 s); the boot floor is that one Studio call. Only a faster Studio tool (or a cache, which is not approved) removes it.
- Undo: `readAheadOf` in `src/cms/site-object.ts` back to the RPC only; `needs` in `directCmsCall`; the `pageDraft` block in `web/standalone.tsx`.
- Status: open

### 2026-12-04 · feat/app-token · Studio issues the editor's app token

- Agent: claude-opus-5-5
- Context: Gimenes approved the plan: Studio is the identity provider, permissions come from an app-registered catalog (first-party, static), tokens live at most 5 minutes, publish and rollback trust the token alone (2026-12-05), and the site's settings move into the site's Durable Object. The choices below were the agent's.
- Decision:
  - Studio signs with Better Auth's `jwt` plugin key (no separate secret; `kid` = the `jwks` row id, served at `/api/auth/jwks`). A session JWT (`set-auth-jwt`) uses the same key but has no `typ` and Studio's URL as `aud`, so requiring `typ` at+jwt and `aud` deco:editor keeps it out. Only OKP Ed25519 keys of the set are imported.
  - Inside Studio the proxy sends both `x-deco-app-token` and the generic `x-studio-token` (the plan said "instead of"): hosting, assets, monitoring and the site pickers still call Studio's routes and need a Studio credential. The CMS never takes the generic token.
  - An API key needs `editor:*` in its allowlist besides `CMS_*`. Agents with on-behalf-of keys, Studio-signed JWT callers and impersonated sessions get no app token (refused at Studio).
  - The settings permission is `editor:settings.write`; RPC needs `editor:draft.write`, as Studio's rpc route needs CMS write.
  - `productionUrl` is imported once from Studio with the other settings and is editable in the editor.
  - Read-ahead was removed: nothing reaches the object before the token is verified, and with no Studio call per request there is nothing to overlap.
  - The object checks the owner (the org's Studio id) on reads too; an owner recorded as a slug is upgraded when the slug matches.
  - `previewHosts` at publish: loopback, the preview server, the production address and the live hosts. The deco.cx domains (a Studio call) are no longer read.
  - Previews bind no delivery bucket and no purge zone (the CMS answers 503 there).
  - A token names at most 100 sites; the proxy truncates, the exchange endpoint answers 422 `too_many_sites` (the editor always asks for one site).
- Other options: Better Auth's JWKS with a custom claim (one key for two audiences); only the app token in Studio's proxy (hosting, assets and monitoring would break inside Studio); a shared HMAC secret (rule 4 forbids it); keep read-ahead (it starts DO work for unverified callers).
- Risk: medium. Revocation (role change, removed member, deleted API key) takes up to 5 minutes, for publish and rollback too. Studio's Settings › Site still edits its metadata, which no longer changes what the editor uses. Studio's proxy mints a token on every editor tool call (a few DB queries).
- Undo: revert `feat/app-token` here and `feat/editor-app-token` in Studio.
- Status: open

### 2026-12-05 · feat/app-token · Security review fixes on the app-token path

- Agent: claude-opus-5-5
- Context: three security reviews of `feat/app-token` (relayed by the coordinator) asked for E1 to E7; the shape of each fix was the agent's.
- Decision:
  - The object records its site (`meta.site`) on any first request, not only on a write, so a read cannot be pointed at another site's name either.
  - Owners are typed (`id:` / `slug:`). An old slug owner matches case-insensitively; a write upgrades it only with a project id, and only when the project recorded with the owner (if any) is the token's. Old objects recorded no project, so for them a slug match plus Studio granting the site to that org is the check.
  - Retired settings hosts are tracked in `meta.retired_hosts` (hosts of a replaced preview server or production address) and dropped from the next release; other live hosts are treated as Studio's and kept.
  - JWKS: single flight is a shared promise of plain data with a 6 s cap for waiters (Workers may cancel the request that started the fetch); the background refresh is fire-and-forget (no `waitUntil` at that depth).
  - Hosting writes (deploy, domains, env) and asset uploads and deletes need `editor:draft.write`.
  - Previews also lose the `CMS_SITE` binding (E7): a preview is a version of the same Worker.
- Other options: refuse every slug owner (breaks existing objects on deploy); a per-request allowlist of preview hosts in the token (Studio change).
- Risk: low
- Undo: `src/cms/site-object.ts`, `src/cms/drafts-table.ts`, `src/app-token.ts` (keyFor), `wrangler.jsonc` previews.
- Status: open

### 2026-12-05 · feat/typed-cms-tools · Typed CMS tools replace cms_call

- Agent: claude-opus-5-5
- Context: Gimenes decided on one door: the UI, AI agents and the CLI use the same typed MCP tools, the app token decides, and the generic `cms_call` (a raw path, the source of the traversal fixed in 0bc6aa0) goes. The shape of the tools and of the adapters was the agent's.
- Decision:
  - Twelve tools (`src/cms/tools.ts`): `list_drafts`, `get_draft`, `create_draft`, `update_draft`, `delete_draft`, `content_rpc`, `publish`, `list_releases`, `rollback`, `get_site_settings`, `update_site_settings`, `list_site_tokens`. The content RPC is named `content_rpc`, not `save` (Gimenes' example): the same call carries the reads of the boot batch, and a tool named `save` that reads would mislead an agent. It keeps `editor:draft.write` for every call, as the permission table says, so a read-only token cannot read draft content through it.
  - Every draft tool takes `draft` (the draft's name; `create_draft` too, not `name`), and `content_rpc` takes `{ method, params }` calls and answers `{ results: [{ result } | { error }] }` in order (no JSON-RPC ids for agents). Its methods are an enum of the protocol's and Studio's methods; a new protocol method needs a line here.
  - A draft name is stricter than Studio's rule: no empty, `.` or `..` segment. Studio's own names (`<prefix>-<random>`) pass.
  - A refusal is a tool result with `isError` and `structuredContent` `{ status, code, error }`, not a JSON-RPC error, so an agent can correct its call; wrong arguments are 400 `invalid_arguments` before the token is read.
  - The standalone app calls the tools through `POST /api/:org/:site/tools/:name` (cookie and `Origin`, no Bearer), which answers the MCP result. `PATCH /api/:org/:site/settings` is removed (the tool replaces it).
  - `/api/:org/:site/cms/*` stays for the `deco` CLI (decocms/blocks#880 calls these paths, not `cms_call`): each path is parsed into a tool and runs as that tool, with Studio's answers. An invalid draft or revision in a path is 404, as Studio answers.
  - `hosting_call` and `monitor_call` keep their allowlisted paths (out of this change).
- Other options: keep the standalone app on `/cms/*` paths (the client would need a second, inverse mapping of tools to paths); let the CLI call the tools route with a Bearer (it widens the rule 4 exception: a human decision); one tool per content method (ten more tools, and the boot batch would be three requests).
- Risk: medium. A CLI that sends a content method outside the enum, an unknown body key, or a message over 10,000 characters now gets 400 where Studio's route accepted it. Inside Studio, a refused CMS call is now an `isError` result: if Studio's proxy drops `structuredContent` on errors, the UI shows the text with status 502.
- Undo: revert the branch `feat/typed-cms-tools`.
- Status: open

### 2026-12-05 · feat/typed-cms-tools · The CLI's Bearer on the tools route

- Agent: claude-opus-5-5
- Context: Gimenes decided that the CLI calls `POST /api/:org/:site/tools/:name` with its Bearer (the cookie never used, no Origin). Some details were the agent's.
- Decision:
  - A Bearer call carries no Studio credential, as on `/cms/*` before: it cannot reach the sites on hold (their drafts are Studio's) or `list_site_tokens` (401 `studio_sign_in_required`).
  - The client's draft-name rule is the server's (`src/cms/names.ts`, shared by `web/editor/cms.ts` and `src/cms/tools.ts`).
  - The vendored `cmsError` (routes-cms.ts) answers an unknown error with `code: "internal"` and no message; the README lists the change.
- Other options: pass the Studio token of a Bearer call on (the CLI could then list site tokens, but its drafts on a site on hold would go to Studio's Postgres).
- Risk: low
- Undo: `cmsCredentials` in `src/api.ts`.
- Status: open

### 2026-12-07 · feat/open-sites-without-blocks-v8-switch · The editor never reads the Blocks v8 switch

- Agent: claude-opus-5-5
- Context: Gimenes: Studio's "Blocks v8 site" switch (`metadata.blocksV8`) is Studio's only; the editor must open any site. This branch first only removed the list filter and added a "switch off" note in Settings and in "No schema yet". Gimenes then asked for a simpler change: remove every read of the switch, and keep the rest (the site list still comes from Studio's projects).
- Decision: Remove `blocksV8` from `Project` and `SiteAccess`, the filters of `/api/:org/sites`, `list_sites` and `open_site_editor`, and Studio's unused `isBlocksV8Project` copy. Do not keep the Settings line or the `NoSchema` note of the first commit (they read the switch). The pickers say "sites", not "v8 sites".
- Other options: keep the Settings line as information only (it still reads the switch).
- Risk: low. A project with a site slug that has no v8 release shows in the picker and opens to "No schema yet".
- Undo: filter `p.site && p.blocksV8` again in `src/api.ts` and `src/mcp.ts`.
- Status: open

### 2026-12-07 · feat/cli-apis · The CLI's API on the editor, schema push included

- Agent: claude-opus-5-5
- Context: Gimenes: the `deco` CLI (decocms/blocks) must not call Studio; the editor is authoritative for its APIs, and `deco schema push` must not need Studio's "Blocks v8 site" switch. Some details were the agent's.
- Decision:
  - A new tool `push_schema` (not a route that takes a path, rule 4): it writes `sites/<site>/schema.json` in the delivery bucket from the Worker, the key `schema.get` reads, for any site the app token grants (owned or on hold). Its permission is `editor:draft.write` (Studio's route needs `CMS_WRITE`). Limit 16 MiB, as Studio's. It is also listed to MCP clients.
  - The CLI's API is versioned under `/api/cli/v1/`: the same tools, Bearer only, no Origin; and `GET /api/cli/v1/sites/:site` finds the site's org from the caller's Studio organizations and projects (the editor's own Studio client), so the CLI does not call Studio for it.
  - The stored schema is the JSON of the parsed object, not the bytes the CLI sent (the tool takes an object).
- Other options: `editor:site.publish` for the schema (a deploy step, but the CLI's CI keys may not have it); a raw `PUT /api/cli/v1/:org/:site/schema` (a CMS call that is not a tool).
- Risk: medium. Anyone with `editor:draft.write` on a site can replace its schema; on Studio the same `CMS_WRITE` could, behind the switch.
- Undo: remove `push_schema` from `src/cms/tools.ts`, `pushSchema` from `src/cms/direct.ts` and the `/cli/v1` routes in `src/api.ts`.
- Status: open

### 2026-12-08 · fix/preview-desktop-default · The preview has no "Full width" size

- Agent: claude-opus-5-5
- Context: Tavano: the preview did not keep the desktop proportion. It opened in "Full width", so a panel narrower than 1280px showed the site's tablet or mobile layout. Studio's preview has no such size: desktop is fluid on a wide panel and scaled down from 1280px on a narrow one. Removing the size was the agent's choice.
- Decision: Remove the "Full width" size. Desktop is the default. On a panel at least 1280px wide, desktop already fills the panel as "Full width" did.
- Other options: keep "Full width" and only make desktop the default (two sizes that look the same on a wide panel, and one that shows the wrong layout on a narrow one).
- Risk: low. A person who wants to see the site's tablet layout in the panel cannot.
- Undo: put `full` back in `VIEWPORTS` (`web/editor/content.tsx`).
- Status: open

### 2026-12-08 · feat/monitor-content-infra · Monitor keeps Logs, drops upstreams

- **Decision:** The Monitoring tabs are Overview, Pages, Errors, Traffic & vitals (the approved mock), plus the existing Logs tab kept last. The Upstream calls card and the visitors sparkline are dropped (not in the mock). Release meta is matched by id or SHA prefix; vitals deltas show only when analytics/data returns a `previous`.
- **Why:** The mock lists only six blocks; removing Logs would lose a working feature.
- **Status:** pending

### 2026-12-08 · feat/variant-selector · Variant control details in the Editor panel

- Agent: claude-opus-5-5
- Context: Gimenes approved one variant selector in the panel header (page variants at the root, the open section's inside it). These details were the agent's.
- Decision:
  - The "N variants" mark in the section list is part of the row's label (`Shelf · 3 variants`), not a separate badge, because the vendored `section-list.tsx` must stay unchanged (web/studio/README.md).
  - The pill is a new component (`web/editor/variant-pill.tsx`), not Studio's `VariantSelect`, which has no rule summary, live dot, count or "+ variant". The manage screen is Studio's `MultivariateFieldWrapper` (list, rename, duplicate, delete, reorder, rule editor).
  - The preview forces (`__variant`) the page variant, the open section's variant and every section variant picked in the panel; a section variant that was never picked is not forced.
  - "Remove all" keeps the default (always) variant, as Studio does, and shows a toast with Undo instead of a confirm dialog.
  - "+ variant" on a section copies the variant on screen.
- Other options: edit the vendored section list for a badge; a confirm dialog for "Remove all"; force every section's first variant.
- Risk: low.
- Undo: revert the commit of this branch.
- Status: open

### 2026-12-08 · feat/monitor-v2-hero · Monitor v2 "hero numbers" details

- Agent: claude-opus-5-5
- Context: Gimenes approved direction A of the Monitor v2 mock, in the editor's design system. These details were the agent's.
- Decision:
  - Charts are plain SVG and CSS in `web/editor/monitor-viz.tsx`, not recharts (in `package.json`, but heavier and harder to animate). Every animation is off with `prefers-reduced-motion`.
  - The Overview shows all blocks of the mock (KPIs, timeline, vitals, errors, routes, top pages and sources). The other tabs stay.
  - 5xx is a bar strip below the requests area with its own scale, not on the requests axis (one axis per chart).
  - A release flag shows the release message and the author's initial. It never shows the commit hash; a release without meta is "Release · <time>". The release drawer (click) is replaced by a hover or focus card.
  - The "Open in editor" buttons and the page-link plumbing (`PageLinkProvider`, `peekPageFocus`) are removed: the routes they opened do not exist.
- Other options: recharts; 5xx on a second y-axis as in the mock.
- Risk: low.
- Undo: revert the commit of this branch.
- Status: open

### 2026-12-09 · feat/create-org-site · Create org and site; automatic site slugs

- Agent: claude-opus-5-5
- Context: The request was "create org" and "create site" in the editor. Then (Gimenes): the site slug must be seamless, with no "Link site" button and no list of projects without a site. A project with no slug gets one from its name; then (Gimenes) listing must not write: the slug is saved in Studio only when the project is opened in the editor; a slug that is taken gets `-` and 6 random a-z0-9. This needs a Studio change (decocms/studio, branch feat/editor-site-slug). These details were the agent's.
- Decision:
  - Slugs: NFKD, a-z0-9 and single dashes, at most 50 (org) or 60 (site). Taken: the base cut to fit, `-` and 6 random characters; 3 suffixed tries, then Studio's refusal is the answer. A name with no a-z or 0-9 gets `org-xxxxxx` or `site-xxxxxx`. No slug is accepted from the caller (`slug` was dropped from the routes and tools).
  - Free: the org's own site slugs, then Studio's `SITE_SLUG_CHECK`. Studio's UPDATE also refuses a slug that is taken (since the check); that is a retry. An older Studio without the check: the derived slug is used.
  - Listing (`GET /api/:org/sites`, `list_sites`, `open_site_editor` with no site) writes nothing and returns every project; one with no slug has `site: null` and is known by its project id (no made-up slug, so no URL can name a slug that is not saved). It shows as a normal site.
  - Opening one gives it its slug (`POST /api/:org/projects/:id/site`, or `open_site_editor` with `project`; `siteForProject`): the check, then `COLLECTION_VIRTUAL_MCP_UPDATE`; then the editor opens at `/:org/:slug/...`. Idempotent: a project with a slug is never written. When Studio refuses (for example a member who may not update projects), the standalone UI and the MCP app's picker show a toast with Studio's message and open nothing; the project stays listed.
  - Org creation goes through the person's first org (or the org-less `/mcp/self`): Studio's `ORGANIZATION_CREATE` no longer needs a role there.
  - The MCP app has "New site" only: it has no org picker, and Studio chooses its org.
  - The "No organizations" and "No sites" empty states keep their old form (no "Copy prompt"): they are not product areas to set up.
- Other options: assign slugs on listing, a few per request (the first version: listing wrote to Studio and hid the projects that failed); route by project id (`/:org/<id>/...`, then replace the URL: every route and cache would need both keys).
- Risk: low-medium. Every Studio project (agents too) is listed as a site; opening one claims its slug globally. A member without update permission sees projects they can't open until someone else opens them.
- Undo: revert the commits of this branch.
- Status: open

### 2026-12-09 · feat/monitor-runtime-health · Runtime health card

- Agent: claude-opus-5-5
- Context: The request was a "Runtime health" card in the Monitor's Overview for Node.js sites (event loop and heap), read from ClickHouse like `site/paths`. The blocks side is decocms/blocks branch `feat/node-runtime-health`. These details were the agent's.
- Decision:
  - One new read, `site/runtime`, with two queries on `default.otel_metrics_gauge` (the standard ClickHouse exporter table for gauges). Buckets: 60 s (1h), 15 min (24h), 2 h (7d); LIMIT 500.
  - Loop delay per bucket is the worst process (max of p99, max of max). Utilization is the mean. Heap is summed over V8 heap spaces per process and minute, divided by that process's `v8js.memory.heap.limit`; the worst process-minute wins.
  - The heap gauge shows the peak of the period (the OOM risk), not the latest value. Bands: good to 70%, warning above 85%.
  - The card is not in the pre-availability Overview skeleton: most sites (Workers) never show it.
- Other options: read the latest heap value; average p99 over processes; a sparkline for heap.
- Risk: low. If the warehouse has no `otel_metrics_gauge` table yet, the read fails (a toast) and the card hides.
- Undo: revert the commit of this branch.
- Status: open

### 2026-12-10 · fix/monitor-audience-without-telemetry · Keep Traffic when server metrics are missing

- Agent: gpt-6.2-sol
- Context: The server metrics and audience sources are independent. The Monitor hid every tab when the server metric probe returned `no_telemetry` or `server_metric_missing`.
- Decision: Probe audience after a successful but empty server metric response. If the audience source is available, open Traffic and show a telemetry setup prompt in the tab frame. Keep the full setup page if both sources are absent, and keep access or plan refusals.
- Other options: Remove the gate entirely (this would also change the empty and refusal behavior for sites with no data) or change the telemetry site slug to the analytics slug (these identify different data sources).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-14 · fix/code-diff-collapse-unchanged · Code tab collapses unchanged lines

- Agent: claude-opus-5-5
- Context: The publish Code tab showed the full JSON of a block. A block can have thousands of lines, so a person scrolled to find a one-field edit. Above 2,000 × 2,000 lines, `lineDiff` showed the full block as removed and then added.
- Decision: Match the common head and tail before the LCS. Keep 3 unchanged lines next to each change, as GitHub does, and show each longer unchanged run as an "N unchanged lines" button that opens it.
- Other options: Use the Monaco diff editor with `hideUnchangedRegions`, as Studio does (more code to load into the publish dialog); add a minimap (the person still scrolls).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-14 · feat/selector-v2 · One org / site selector for standalone and the MCP app

- Agent: claude-opus-5-5
- Context: Gimenes approved the "v2" brainstorm (an org / site breadcrumb bar with a popover, a home with org and recent site cards, an org page where projects with no site slug go behind "Ver mais"). The labels, the layout details and the MCP app's behavior were the agent's.
- Decision:
  - One file, `web/selector.tsx`, with the bar, the popover, the cards and the two pages. Data and navigation come from a `SelectorApi` (fetch and the router in standalone, MCP calls in the app).
  - The labels are in English ("Show more (N)", "Recent sites"), like the rest of the UI.
  - The standalone rail shows only when a site is open. The switcher moved from the rail to the bar. ⌘K opens the bar's switcher on every page; the home's search over every org stays as a button.
  - The MCP app shows the bar in every state, also inside Studio. "New organization" in the app shows a toast (create orgs in Studio).
  - Recent sites stay in this browser's `localStorage` (`editor.recent`), also in the MCP app.
- Other options: Portuguese labels as in the brainstorm; hide the bar inside Studio; keep the two-column switcher.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-14 · fix/selector-in-sidebar · The standalone switcher goes back to the rail

- Agent: claude-opus-5-5
- Context: Gimenes asked to put the org / site selector back in the sidebar, with the new popover, and to remove the breadcrumb bar from the main panel (no double top bar). The details below were the agent's.
- Decision:
  - The rail shows on every org and site page again, as before #163, with the site's (or org's) avatar on top. It opens `SwitcherPopover` from `web/selector.tsx` to the right. ⌘K toggles it on every page except `/`.
  - The home at `/` keeps the bar from #163. The home has no rail, and before #163 it had its own top bar, so it still has one bar.
  - The narrow-screen header with the menu button comes back from before #163.
  - The popover's group headings get `shrink-0`. Before, a long list in the scroll container shrank them to zero height.
- Other options: Remove the bar from the home too and move its account menu; keep the rail hidden with no site open.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-15 · feat/focus-tabbar · Focus mode with a tab bar in the narrow MCP app

- Agent: claude-opus-5-5
- Context: Gimenes approved the iOS tab bar mockup (deco.chat room c2af50376859, message 725) and asked for a rocket "review & publish" item (message 727). The details below were the agent's.
- Decision:
  - Focus mode applies only in the MCP app, when its width is 640px or less, also inside Studio. The standalone app does not change.
  - The labels are in English ("Draft", "Page", "Mobile", "Edit", "Publish"), like the rest of the UI. The mockup was in Portuguese.
  - The fourth item is the section's own action, registered with `useFocusAction`: Edit (Preview), New (Content), Upload (Assets), New test / Campaign, New post, Save (Settings). Releases, Monitoring and Hosting have none, so it is dimmed.
  - Publish is dimmed when the draft has nothing to publish (as the wide "Review" button). Page and device apply only in Preview.
  - The drafts sheet selects a draft and makes a new one. Rename and delete stay in the wide draft menu.
  - The device starts as Mobile in focus mode. The org / site bar stays at the top.
- Other options: Portuguese labels; focus mode in the standalone app too; a full drafts menu with rename and delete in the sheet.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-15 · feat/draft-schema-preview · A draft's own schema and preview address

- Agent: claude-opus-5-5
- Context: Gimenes asked for a per-draft schema (`deco schema push --draft`) and a per-draft preview address, with no extra fetch and no second schema load in the editor (deco.chat room c520c345ecef, message 3239). The details below were the agent's.
- Decision:
  - The flag `own_schema` and `preview_url` are columns of the drafts index. The routes already read the row, so the schema read picks one key and `previewUrl` comes resolved.
  - The draft's schema is at `sites/<site>/draft-schemas/<slug>.json`, outside the draft's folder, so it can never meet a block file.
  - The draft resource has `previewServerUrl` only when the draft has its own address, so Studio's shape does not change otherwise.
  - A site on hold refuses a draft preview address (409): it has no drafts index here.
  - The schema of a deleted draft stays in the bucket. Nothing reads it.
- Other options: read the draft's key, then the site's on a miss (two reads); keep the address in the draft's index.json in R2.
- Risk: medium
- Undo: Revert this change. The two columns stay and are not read.
- Status: open

### 2026-12-15 · feat/preview-link-opens-page · A link in the preview opens its page

- Agent: claude-opus-5-5
- Context: Tavano asked that a click on a link in the preview navigates, finds the page of that path and opens it in the CMS (deco.chat room c99655054626, message 7586). The details below were the agent's.
- Decision:
  - The first click on a link in a section selects the section. A click on a link in the open section follows it. Banners and product cards are links as a whole, so a click that always navigates would leave no way to select them in the preview.
  - A link outside every editable section, or with the pane closed, is followed on the first click.
  - The page is found with `matchRoute` of `@decocms/blocks`, the function that the site uses, so a template page (`/:slug/p`) opens with the real address in the preview. It adds approximately 50 KB to the app (not compressed).
  - Links to the production address are links to the site. A link to another site does not move the preview: a toast offers "Open". A link to an address with no page in the CMS is followed, and the panel offers "Create page" with that path (changed on 2026-12-15 after Tavano tried `/protex-baby`; before, a toast).
- Other options: every click on a link navigates; only Cmd or Ctrl with a click; an Edit / Browse switch.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-15 · feat/route-params-preview · Fill the params of a template page in the preview bar

- Agent: claude-opus-5-5
- Context: Gimenes asked to bring back the v7 way to fill `:slug` and `*` of a page path in the preview (deco.chat room c520c345ecef, message 3324). Rules: no cache on top of the block store, and no extra fetch for data already resolved. The details below were the agent's.
- Decision:
  - The preview bar shows the address of a template page; each param is an inline segment of it (option A, picked by Gimenes in message 3351, after four options in a room app). The segment opens a field: type any value, or pick a value of an address of this page already opened in the preview (links followed). No fetch.
  - The preview shows the home page until every param has a value, as before. The picker shows the template with the values filled so far.
  - The values stay in memory per page for the session.
- Other options: product and category suggestions from the site's loaders (Studio's picker, one fetch to the site per search); suggestions from the Monitor's top paths.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-15 · fix/unloaded-block-warning · The sections list loads shared blocks, with a limit

- Agent: claude-fable-5-2
- Context: The sections list showed "Missing a required field" on a shared block that was not loaded. Sacci asked for the right warning without opening the section. A teammate raised the risk of a large download, so the request also has a size limit. The details below were the agent's.
- Decision:
  - The list loads the blocks that its warnings need in the background: 10 in a request, one request at a time. It stops when the bodies that it loaded reach 512 KB of JSON (`LIST_BYTES`). A measurement of real content (93 pages) gave a median of 18 KB for each page and a maximum of 302 KB, so 512 KB holds all of these pages.
  - The rows that are left after the limit have no warning until their section opens. The index has no sizes, so the limit works only between requests. The maximum cost is 512 KB plus one request, and one very large block costs its whole size.
  - The list does not load a block that cannot cause a warning: a block behind variants, or a type with no required field.
  - A block is asked for once for each version. A load that fails shows no message, and the list does not try it again until the page opens again.
  - The list has its own decofile with stubs (`decofileWithStubs`). The other decofile has no marker, because detach, make reusable and the variant rules copy values from it into a save.
  - The warning follows a saved block that points to another one, and the v8 `lazy` block. The values on a reference replace the saved values, as in the runtime (`{ ...saved, ...arguments }`).
- Other options: a size for each block in the index (Studio, the CLI and the published indexes must change); a size limit in `cms.blocks` on the server (a change to Studio's vendored code); all blocks in one request (no limit on the size).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-16 · feat/paste-url-matches-page · A pasted link opens the page whose path matches it

- Agent: claude-opus-5-5
- Context: Gimenes asked that a production link pasted in the page picker lists the pages whose route template matches it, `/:slug/p` before `/*`, and opens the page at that path; and that a paste in a `:slug` segment does the same match, with text that is not a URL made into a path first (deco.chat room c520c345ecef, messages 3404 and 3407). The details below were the agent's.
- Decision:
  - The picker search reads as an address when it has a scheme, `www.`, a `/` or a `?`. Then it shows only the matching pages, not the name search.
  - Text with no scheme gets `https://` when it starts with a host (`site.com.br/…`), else a leading `/`. Text with a space is not an address.
  - The order is by specificity: each literal character counts, a `:param` costs a little, and a `*` costs the most. A `*` that matches nothing (`/` against `/*`) does not count.
  - A link of any host is taken (only its path and query), because production and preview hosts differ by site.
  - In a segment, the matches come first when the text reads as an address; else "Use …" comes first.
- Other options: use `matchRoute` of `@decocms/blocks` (it returns only the best page, not the list).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-16 · feat/address-opens-select · No editing of one param: a click on the address opens the page picker

- Agent: claude-opus-5-5
- Context: Gimenes asked to remove the editing of only the `:slug` part: one click opens the whole picker, where the person pastes a new link (deco.chat room c520c345ecef, message 3431). The details below were the agent's.
- Decision:
  - The bar shows the page and its address as one button again: the template (`/:slug/p`) until a link is opened, then the link's path and query.
  - A template page with no link previews the home page, as before option A.
  - The suggestions of addresses already opened in the preview are gone with the segments.
- Other options: keep the segments only to show the address.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-16 · feat/campaigns-view-toggle · Calendar | List toggle on Campaigns; section views in one place in the header

- Agent: claude-opus-5-5
- Context: Gimenes chose option A of the brainstorm app (a Calendar | List toggle next to "New campaign", list with search, grouped by what is live first) and asked to unify it with Monitoring: the tabs in the same place, with the same component (deco.chat room c520c345ecef, message 3475). The details below were the agent's.
- Decision:
  - `SectionHeader` has a `views` slot: a section's views go first on the right of the header, before the actions. Monitoring's tabs (Overview, Logs, Tráfego) moved from the row under the header into it. Both pages use `Segmented` (`web/editor/ui/segmented.tsx`).
  - The view is kept in `localStorage` (`deco-editor:campaigns-view`), through `safeStorage`, which ignores storage that is off. List is the default. `V` switches the view outside a field.
  - The groups are Live now (running, or no start and no end), Scheduled, and Ended (also an end before its start). Ended starts closed. A search opens every group with a match. The status comes from the current draft's values, as the rows did before; the list makes no request for the published values, so there is no separate "draft only" group.
  - The calendar view shows only the month; the list view shows only the list (before, the month was over the list).
- Other options: tabs in a row under the header on both pages (option A put the toggle in the header); a "draft only" group (needs the published block, one more request).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-15 · feat/media-field-hover-actions · Image and file fields: no URL in the form

- Agent: claude-opus-5-5
- Context: Gimenes approved a prototype: no URL in the form, the actions over the thumbnail on hover, and the URL or upload in the dialog, for the image field and the file/video field (deco.chat room c99655054626, message 7738). The details below were the agent's.
- Decision:
  - The dialog opens with the current URL. An image field refuses only the URLs that its input refused before; a file field takes any text, as before.
  - The dialog of an image field lists and uploads only images. The dialog of a file or video field lists all files, as before.
  - The actions show on hover and on keyboard focus, and always on a screen without hover. Focus from a mouse click does not keep them open.
  - An upload that ends after the dialog closed stays in the storage, but does not change the field.
  - There is no automatic test of the dialog, because the repository has no DOM for unit tests. It was tested in a browser with a fake storage.
- Other options: a button row below the thumbnail (Gimenes did not want it); add a DOM library for tests (a new dependency).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-16 · fix/section-names-without-path · A block's key is not its name

- Agent: claude-opus-5-5
- Context: The v8 schema generator writes a block's key as its title when the block has no `@title`. Thus, the editor showed `site/sections/HeroSlideshow.tsx`. Gimenes asked for the short name (deco.chat room c520c345ecef, message 3543). The details below were the agent's.
- Decision:
  - A title equal to the block's own key counts as no title (`authoredBlockTitle`). The editor then shows the file name in words (`HeroSlideshow` is "Hero Slideshow"; Gimenes asked for this in message 3570). The same rule applies to sections, apps, matchers and the options of a block field.
  - In the add-section picker, two section files with the same name show their path on the card's second line, if they have no description. The section tree does not show the path.
  - Acronyms stay whole ("SEO Card", "FAQs"), and a digit stays with the word before it ("Banner2").
  - "Make reusable" suggests the block's label as the name, as before. Thus, the suggestion for a new global section is now "Hero Slideshow". Saved names do not change.
- Other options: change the generator in `decocms/blocks` (sites that already published a schema keep the long names until they generate it again); a tooltip in the section tree (a new element).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-16 · fix/drop-opens-media-dialog · Dropped files upload in the picker dialog

- Agent: claude-opus-5-5
- Context: Before, a file dropped on an image or file field wrote the form as it was at the drop, and edits made during the upload were lost. Gimenes decided the behaviour: a drop always opens the picker dialog and uploads there; one file is applied and the dialog closes; of several files the person selects one; closing during an upload asks to cancel it or to wait; "Try again" sends only the failed files. The details below were the agent's.
- Decision:
  - While files upload, the URL, the search and the files of the dialog are disabled.
  - A retry of one file of a group of several does not apply it: the person still selects.
  - After several files, the list shows "New" and a border on the files of the last upload, and the dialog asks to select one. The list is newest first, so they are at the top.
  - "Cancel upload" aborts the request. A file that the storage already received completely can stay there.
  - The field has the upload's state (`useAssetUpload`), so the drop starts the upload. The dialog applies the URL in an effect, not in `onSuccess`: an upload that ends after the form is gone does not change the form.
  - New dev dependency `@happy-dom/global-registrator`: a DOM for the tests of the dialog. Only a test file that imports `test/dom.ts` has it.
- Other options: start the upload in an effect of the dialog (it can run two times); test only in Playwright (it does not run on pull requests, and the form needs a session).
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-16 · fix/form-keep-place · Keep the form's place on a re-read

- Agent: claude-opus-5-5
- Context: Gimenes approved the port of decocms/studio#8719 (deco.chat room c520c345ecef, message 3567). Studio does it in `sections-editor.tsx`, which this repository does not have. The details below were the agent's.
- Decision:
  - The store still drops a block that someone else changed, and reads it again. The panel keeps the last body on screen (`useHeldBlock`) and takes no edits until the new body is there. It is not a cache: nothing else reads it, and it goes away with the panel.
  - The form is made again with the new body, because the rich text and map fields keep a value of their own. The scroll area, the open groups and the trail stay around it (`web/editor/form-panel.tsx`). The focus and the open rows inside a list are lost, as before.
  - If the read fails, the panel shows its loading state.
  - The tests of the panel are in `test/isolated`, and `test/isolated.test.ts` runs each file in a process of its own. In the same process, they made tests of `test/media-drop.test.tsx` fail: React and Radix keep state for the DOM they first load with. Bun has `--isolate`, but not as a setting in `bunfig.toml`, and the CI workflow runs `bun test`.
- Other options: change the body in the store only when the new one is there (then a field with its own value saves the old text over the new one); Playwright.
- Risk: medium
- Undo: Revert this change.
- Status: open

### 2026-12-16 · perf/form-typing · Draw only the field that changes

- Agent: claude-opus-5-5
- Context: Gimenes approved the port of decocms/studio#8882, with no new cache over the store (deco.chat room c520c345ecef, message 3567). Studio uses React Compiler, and this repository does not. The details below were the agent's.
- Decision:
  - Each field of an object is a memoized component (`SchemaFormField`). Its handlers keep their identity and call the form's latest ones, so a field that was not drawn again never writes an old value.
  - `useDecofile` gives the form the same object of blocks until another block changes. The entry of the block being edited is a getter of its current body. It holds references to what the store has, not copies.
  - The page picker draws 100 rows, and 100 more when the person scrolls to the end. If the open page is past the first 100, it goes first in its group while there is no search.
  - The template field of "Create new page" does the same. Its search now finds each typed word anywhere in the name or path. Before, it also accepted letters with others between them.
- Other options: React Compiler in the build; a virtual list (a new dependency, and cmdk moves the highlight through the rows in the DOM).
- Risk: medium
- Undo: Revert this change.
- Status: open

### 2026-12-16 · fix/preview-hosts-at-once · A draft's address is trusted without a publish

- Agent: claude-opus-5-5
- Context: Gimenes asked that a draft's preview address works at once, and that no publish of the editor removes it (deco.chat room c520c345ecef, message 3581). The details below were the agent's.
- Decision:
  - The change writes `latest.json` again with the same revision, the new `previewHosts` and `sequence` one higher. The SDK ignores a list that comes with an equal `sequence`. `latest.json` can then have a higher `sequence` than its `revisions/<id>/index.json`.
  - There is no new entry in Releases.
  - A site with no `previewHosts` list keeps none: a first list would refuse all other hosts.
  - The object remembers the hosts that drafts added (`meta.draft_hosts`), and removes only those.
  - If the write or the purge fails, the address is saved and the answer says `previewHosts.ok: false`.
  - A publish that cannot read the hosts fails. Before, it wrote a list without them.
  - A preview address (draft or site) with a wildcard is refused.
- Other options: a full new release for each address (it fills Releases); a new file for the hosts (needs a new SDK in every site); a wildcard per site (needs a change in each site's code).
- Risk: medium. It writes `latest.json` of a live site outside a publish, with the same `If-Match` as a publish.
- Undo: Revert this change. The `sequence` values stay valid.
- Status: open

### 2026-12-16 · feat/upload-20mb-in-studio · The MCP upload stays one base64 message

- Agent: claude-opus-5-5
- Context: Gimenes asked for files up to 20 MB inside deco Studio. The old limit (4 MB) protected the Worker: its decoder used about 600 MB of memory for a 20 MB file, and a Worker has 128 MB.
- Decision: Keep the `upload_asset` call and decode the base64 over the request body (`src/upload-body.ts`, about 73 MB for 20 MB). Refuse a larger body before it is read.
- Other options: a direct upload from the app page to this Worker (the page has `connect-src 'none'` and no credential, by design); an upload in parts (new storage for the parts). Studio gives each call one minute, so 20 MB needs a connection of about 4 Mbit/s or more; parts would remove that limit.
- Risk: medium. Two uploads of 20 MB at the same time in one isolate can pass 128 MB.
- Undo: lower `MCP_ASSET_MAX_BYTES` in `src/asset-limits.ts`.
- Status: open

### 2026-12-16 · feat/remove-page · The only page at `/` can't be deleted

- Agent: claude-opus-5-5
- Context: Gimenes asked for a way to remove pages. The v7 editor in deco Studio offers Delete on every page, also on the home page.
- Decision: Delete is disabled on a page when it is the only page at `/`. With a second page at `/`, each of them can be deleted. This is a rule of the interface: the CMS tools still accept the delete.
- Other options: as v7, allow it with the same confirmation; refuse it in the server too (an agent that replaces the home page in two steps would fail).
- Risk: low
- Undo: remove `isLastHome` from `PageMenu` in `web/editor/delete-page.tsx`.
- Status: open

### 2026-12-16 · feat/pt-br · The interface in Brazilian Portuguese, and what stays in English

- Agent: claude-opus-5-5
- Context: Gimenes asked for pt-br in the editor (deco.chat room c520c345ecef, message 3579). The details below were the agent's.
- Decision:
  - The texts use the i18n of the Studio code that was already here (keys and `{value}`), with the words of Studio's Portuguese. No library was added.
  - In deco Studio the editor follows Studio's language. The standalone app has a language choice in the account menu; the first time, it uses the browser's language. Thus, a person with a browser in Portuguese sees the standalone app in Portuguese after this change, without a choice.
  - "Teste A/B" in Studio's Portuguese reads "experimento" here, because this editor's screens say "Experiments".
  - Three labels of Monitoring were in Portuguese in the English interface ("Tráfego", "Requests & erros", "Erros agrupados"). They are now in English there.
  - The navigation rail of the standalone app is 84 px wide in Portuguese (72 px in English), or "Configurações" and "Monitoramento" would be cut.
  - These stay in English: prompts for coding agents, the messages that the server writes, the default draft name "Draft N" (it is saved data, and Studio does the same), and the map field's note for developers, and the screen reader's text for drag and drop, which comes from the library.
- Other options: translate the server's messages by their code (the server would keep a code for every message; a separate change).
- Risk: low
### 2026-12-16 · fix/save-conflicts · No timed read; conditional saves and a conflict dialog

- Agent: claude-opus-5-5
- Context: Gimenes asked to remove the 30 s read of the draft, to save with a condition on the loaded version, and to show a conflict screen like Studio's (deco.chat room c520c345ecef, message 3660). The details below were the agent's.
- Decision:
  - The store does not read the draft on a timer. Other people's changes show on a save, the preview's reload button, the publish dialog, or a page load.
  - Each block keeps the body it was read or saved at, and the draft's version of that body. Only a save of the tab or a choice of the person moves it. A read of the index does not.
  - When the server refuses a save, the store reads their version. Changes to different values are merged and saved, with a note that names the other person. The page is one block, so lists are compared by item, not by position. When an item can't surely be matched, it is a question.
  - Changes to the same value open the dialog (one step per value, both versions side by side). Autosave of that block waits for the answer. When both added items at the same place, a third card keeps both.
  - Unsaved edits are kept in `localStorage` until they are saved, and come back after a reload. They are saved with their old guard, so a change made since is found. The browser asks before it closes a tab with unsaved edits. Publish and a draft switch stop until the edits are saved.
  - "Discard" sends the versions the person saw.
- Other options: a shorter timer; a check of the version without a merge (more questions); Studio's merge by position (it can put an edit on another section after a move).
- Risk: medium. Not checked: a publish from another draft that changed the live version of a block this draft does not hold yet.
- Undo: Revert this change.
- Status: open

### 2026-12-16 · feat/page-settings-menu-seo-inherit · Page settings in the "⋯" menu, and inherited SEO values

- Agent: claude-opus-5-5
- Context: Gimenes asked to move "Page settings" to the page's "⋯" menu, keep SEO outside it, and remove the "Sections" label as Studio does (deco.chat room c520c345ecef, messages 3780 and 3782). He also agreed that an empty SEO field shows what it inherits. The details below were the agent's.
- Decision:
  - The global SEO block is `globalSEO`; when the draft has none, `Site SEO`. This is the order of a FastStore site's `resolveSourceSeo` (`globalSeo: 'globalSEO'`, then `Site SEO`). A page SEO with `withoutGlobalSeo: true` inherits nothing. A draft with neither block shows no hint. Studio's guess (the first SEO block that it finds) is not used.
  - Title and description go through the block's templates (`%s`), as the site renders them. The share image is the block's OpenGraph image, else its image. Canonical and "noindex" are inherited only when the block has them.
  - A text field shows the value as its placeholder, with "Inherited from global SEO" under it. An image field shows a thumbnail with the same note. An unset switch shows the inherited state, with the state in the note. Nothing is written to the page until the person edits the field.
  - The hint is a React context read by Studio's vendored string and boolean fields and by the form's field wrapper. No other form gives the context, so other forms do not change.
  - The SEO button in the panel header (beside "+ variant", as Studio's "Edit SEO") opens the form; its tooltip shows the page's own title, else the inherited one. There is no SEO row above the sections (Gimenes, message 4006). "+ variant" has the same outline border, not dashed.
  - "Page settings" is the first item of the page's "⋯" menu. A person who can't write sees the menu with only that item. A block that is not a page keeps its "Settings" row and the "Sections" label.
- Other options: Studio's "Use default" switch on each field (it writes the global value into the page when it is turned off); a hint only in the SEO row.
- Risk: low. The names `globalSEO` and `Site SEO` come from the v7 convention; a site that names its global SEO block differently shows no hint.
- Undo: Revert this change.

### 2026-12-16 · fix/publish-guard · A publish does not overwrite a block that another draft published

- Agent: claude-opus-5-5
- Context: Gimenes asked for the follow-ups of fix/save-conflicts (deco.chat room c520c345ecef, thread fd4160c2, message 3796): two drafts that change the same block overwrite each other at publish, and a save does not see a publish of another draft. The details below were the agent's.
- Decision:
  - Each draft file (`set` or `delete`) records `base`: the live version that the draft's copy started from (null: not live). A save sets it from its `ifLive`; else a block that the draft holds keeps its `base`, and a block new to the draft takes the live version at the save. This adds one conditional read of `latest.json` to such a save.
  - Publish compares each `base` with the live version in the same `latest.json` read that its `If-Match` write uses, so the check and the publish are one atomic step. A lost race reads again and checks again. A different version is a 409 `publish_conflict` with the start, live and draft bodies (for the first 20 blocks). Nothing is published. When live already equals the draft's copy, there is no conflict. Draft files without `base` (written before this change, or by Studio) are not checked.
  - `blocks.apply` takes `ifLive` (the editor's addition, removed before the protocol handler): the live version of each body. When live has moved, the save is a conflict with `data.live`, and the store merges it as it merges a save of another person.
  - In the UI, a refused publish merges and saves the blocks whose changes are on different values, and publishes again (3 times at most). The other blocks open the conflict dialog with "Live site" as the other side, plus "Keep all mine" and "Take all from live". Taking live discards the draft's copy. Keeping or merging saves it again with `ifLive` set to the live version. Then the person publishes again.
- Other options: lock a block for one draft at a time; compare the whole release instead of each block (more refusals); store the base in the draft index instead of the files.
- Risk: medium. Studio's own publish does not check `base`, and Studio's parser does not know the field (it ignores unknown keys).
- Undo: Revert this change. Draft files with `base` stay readable.
- Status: open

### 2026-12-16 · feat/array-row-dynamic-option-preview · List rows show their picker option

- Agent: claude-opus-5-5
- Context: Tavano asked that a list of `@options` picker values (product IDs) shows each product's name and photo in its row, in Studio and in this editor, as the old admin did. Studio has the same change in decocms/studio#9010. The details below were the agent's.
- Decision:
  - A list item is a picker value when the item is a `dynamic-options` field with `options`, or when its `titleBy` field (or, with no `titleBy` that is a plain key, its only field) is one.
  - The row reads the loader's options with no search term. It uses the same query key as the closed picker, so the list and the pickers make one request together. A value that the loader does not return keeps the old label.
  - The row image from the item's own data (`image`, `@image`) wins over the option image.
  - The change is a copy of the Studio change: the files of `web/studio/components/sections-editor` stay equal to Studio's.
- Other options: show the picker itself in each row, as the old admin did; ask the loader for each value with the value as the term (one request for each row).
- Risk: low. A loader that ignores the empty term and returns a very long list is read once for the list.
- Undo: Revert this change.
- Status: open

### 2026-12-16 · fix/publish-block-conflict · The same block is a conflict, never a merge

- Agent: claude-opus-5-5
- Context: Gimenes decided that a change of the same block (the same JSON file) by someone else is a conflict, on publish (deco.chat room c520c345ecef, thread fd4160c2, message 3987) and on save (message 3989): a merge of lists is not trivial. This replaces the merges of fix/save-conflicts and fix/publish-guard. The details below were the agent's.
- Decision:
  - Save and publish never merge. The conflict dialog asks about the whole block: keep mine, or keep theirs (on publish: take the live version). Where the two differ is shown as information (up to 4 values on each card, at most 20 compared).
  - A refused save whose other version is the body this tab started from (only the guard moved, for example a lost answer of this tab's own save) is saved again without a question: nobody else changed the block.
  - An edit made while the question is open is the version that "keep mine" saves. Autosave of that block waits for the answer.
  - Different blocks still publish with no question. Draft files without `base` are not checked, as before.
- Other options: merge different fields and ask only about the same field (the previous behavior); a per-value dialog without a merge.
- Risk: low. More questions than before when two people edit different sections of one page.
- Undo: Revert this change.
- Status: open

### 2026-12-17 · feat/conflict-per-block · Conflicts block by block, one at a time

- Agent: claude-opus-5-5
- Context: Gimenes decided that the detection stays (a conditional R2 write on save and on publish), that "mine" is always mine, and that the person resolves a conflict block by block, where a block is each JSON object with `__resolveType` (deco.chat room c520c345ecef, thread b581b0f8, messages 4173, 4184: screen "C", one block at a time). The details below were the agent's.
- Decision:
  - A block's own content is its fields without the blocks inside it (a block field, or a list of blocks, also inside plain objects). Blocks in a list of plain values (for example a loader inside a carousel image) are content of the block above them. Fields outside any block belong to the block above them; the file is the root block.
  - Items of a list of blocks are matched with the start by `matchItems`. A weak match counts as a conflict (the whole item is asked) only when both sides changed the item's own content and the item is not the only candidate between two strong matches. Without this exception, every edit of a section with one or two fields is a weak match.
  - For matching, an item is its own content with each block inside it replaced by that block's type. So a wrapper (`Lazy` around a shelf) is the same item when only the block inside it changed.
  - The order of a list is a separate choice only when both sides moved items. An item that one side kept goes after the item before it on that side.
  - When the start is unknown (a draft file without `base`, or no held body), every difference is asked.
  - The dialog always opens, also when no block needs a choice: it shows the review (each changed block, who changed it, the version that stays) before the save. Nothing is saved without the person.
  - A refused publish reads the live release's `meta.json` once to name who published it and from which draft (instead of "another draft").
- Other options: list or side-by-side screens (A, B in the mockup); ask about one-sided changes too; save one-sided changes without the review.
- Risk: medium. The composed body is new code; a wrong match in a list can put a section in the wrong place. The review shows every changed block before the save.
- Undo: Revert this change.
- Status: open

### 2026-12-17 · feat/site-widgets · Site widgets: the editor side

- Agent: claude-opus-5-5
- Context: Gimenes approved site widgets (an iframe on the site's origin, `@widget <name>`, the route `/deco/widgets/:name`). The shared spec gives the protocol, the trust rules and the fallback. Tavano decided on 2026-12-17 that the widget always replaces the field's default form; the form shows only when the widget fails (feat/widget-replaces-form). The details below were the agent's.
- Decision:
  - The field is ours (`web/editor/site-widget-field.tsx`). The vendored `renderField` calls it after the block-ref, multivariate and loader cases, before `inline-union` and the format checks. A value with `__resolveType` gets no widget. A `@widget` on a section's own props (the root of the form) is not shown.
  - View-only mode comes from `FormHost.readOnly` (`!canWrite`), because the iframe is not a form control that the disabled `fieldset` turns off.
  - The 8 s wait for `ready` starts at the iframe's `load` event, not when the field is drawn. The iframe is `loading="lazy"`: below the fold it loads only when it is seen.
  - The check of a `change` is a small structural check of the form's dialect (`web/editor/schema-value.ts`), not JSON Schema. It checks JSON only, `type`, `enum`, required keys, known properties, array items and inline unions. `null` passes at any place, because the dialect drops `| null`. A key that the schema does not list is refused (when the schema lists properties), and so is any object with `__resolveType`, unless the field's current value already has that key at that place or that same block: a widget writes data, never blocks (fix after a security review, 2026-12-17). Otherwise a block-ref or `anyOf` takes any JSON value. The iframe has no `allow-popups`. A value over 1 MiB as JSON is dropped.
  - A dropped `change` gets no `init` back. A widget that answers each `init` with the same bad value would loop.
  - `init` sends the resolved form schema (`SchemaProperty` without `widget`), not the raw JSON Schema of the site.
  - A `ready` with another widget name is dropped. A second `ready` (the frame loaded again) gets `init` again. An `error` after `ready` also hides the iframe.
  - The field's `@widget` wins over its type's. A type's `@widget` is read through a `$ref` and through the one branch of `T | null`.
  - While the widget loads, the iframe loads under a loading state of its start height (transparent, not hidden): a lazy iframe that is not drawn would not load.
- Other options: count the 8 s from the first draw; validate with zod or a JSON Schema library against the raw schema; send `init` again after a dropped change; show the widget for the root props above the whole form.
- Risk: medium. Only fields with a valid `widget` change. A widget that does not edit a part of the value leaves that part with no editor; the JSON mode, agents and the CLI still edit it.
- Undo: Revert this change.

### 2026-12-17 · feat/stale-notice · A watch channel tells tabs what changed

- Agent: claude-opus-5-5
- Context: Thais approved a mock with a notice for a page that changed after the person opened it. Gimenes removed the read every 30 seconds, so a timer is not possible. This change adds a WebSocket for each open tab. It is a new piece with a possible cost, so Gimenes must approve it before the merge. The details below were the agent's.
- Decision:
  - The site's existing Durable Object holds the sockets with the hibernation API. There is no new class, binding or migration.
  - The credential of a socket is a one-use ticket from a tool (`watch_site`), not the session cookie. The same path then works for the standalone app and for the app inside Studio. The cookie opens nothing.
  - A socket gets no message after its app token ends. The next message closes it, and the tab asks for a new ticket. So a person who lost access gets no more news after at most 5 minutes, as on the CMS routes.
  - A message has names, versions, the user id and the time, and no content.
  - The notice is only information. Autosave does not stop on a stale page: the save is refused as before, and the conflict dialog opens.
  - "Compare versions" for a draft with its own copy asks the question that a publish would ask. When this tab does not know the start of that copy, the dialog asks about every difference.
  - `/app` can now open a WebSocket to its own Worker (`connect-src`). It still cannot fetch.
  - `monitor_call` answers `people` (the organization's members), as the standalone route does, so the app inside Studio can show names. It sends an email only when there is no name.
- Other options: a read on a timer (removed before); server-sent events (they keep the object awake); the session cookie on the upgrade (it does not work inside Studio); a check only when the tab gets the focus (the person learns too late).
- Risk: medium. A deploy closes all the sockets, and the visible tabs connect again within seconds. If the channel fails, the editor works as before.
- Undo: Revert this change. No stored data depends on it.
- Status: open

### 2026-12-17 · feat/draft-presence · People in a draft are shown, never locked

- Agent: claude-opus-5-5
- Context: Thais approved a mock that shows who else is in a draft, as information only. It uses the watch channel of feat/stale-notice, so it needs the same approval from Gimenes. The details below were the agent's.
- Decision:
  - The place of a person is kept only with the open socket. There is no table, no history and no log of who was where.
  - Every person who may read the site sees the others in it, also the people who may only read.
  - The limit for an idle person is 5 minutes. The page measures it.
  - The list does not show the person to themselves (the mock had a "Você" row).
  - The stale notice hides the note "also on this page": one notice at a time.
  - The section is not outlined in the preview. The outline belongs to Studio's wireframe module, and it would need a new message there.
  - The names of the members are read once for each page load and kept for 5 minutes, because more parts of the page show them now.
  - On a phone the stale notice shows over the preview while the panel is closed. A person who only looks at the preview there counts as in the draft, not as on the page.
- Other options: a lock on a section (Thais does not want it); storage of the last place of each person; an outline in the preview.
- Risk: low. Without the channel nothing shows.
- Undo: Revert this change. No stored data depends on it.
- Status: open

### 2026-12-17 · feat/stale-global-sections · The page notice covers its saved blocks

- Agent: claude-opus-5-5
- Context: A test on demo-storefront found a gap. The home page was open in one tab, another tab changed a global section of it, and the home page showed no notice. Thais asked for one notice, with the name of the section.
- Decision:
  - "Uses" means each saved block that the page names, at any depth: sections, variants, and also matchers and loaders. The page changes when one of them changes.
  - A block that is not loaded has no version of its own in the tab. The version in the tab's index is used, so no body is read for this.
  - "See what changed" gives only the name of the saved block, not the fields that changed in it.
  - When a block needs a choice (an edit that is not saved, or a copy in the draft), the button of the notice is "Compare versions" first. "Update page" comes back after the choice if more blocks are old.
  - To open a global section reads its version of now. Then the notice goes away and the preview gets the draft's new pointer.
  - The global SEO block that a page inherits without a reference to it gives no notice.
- Other options: a notice for each block (too much on screen); a read of all the bodies to list the fields (more requests for each change).
- Risk: low. One more conditional index read when a tab connects with no block loaded.
- Undo: Revert this change. No stored data depends on it.
- Status: open

### 2026-12-17 · feat/widget-replaces-form · A site widget asks for an asset

- Agent: claude-opus-5-5
- Context: Tavano decided that a widget can ask the editor's asset picker for a URL (Addendum 1 B of the shared spec, `pick-asset` and `asset`). The coordinator clarified that each valid request gets exactly one answer. The details below were the agent's.
- Decision:
  - The picker is `AssetPicker` (`web/editor/assets.tsx`), the dialog of the image and file fields, with upload. It got a `video` kind (lists and uploads only videos), used only by widgets. The video field keeps its picker for any file.
  - The lock "one picker open" is for widgets only, in the module (one tab). A field's own picker is modal, so a click in a widget cannot happen while it is open.
  - A request before `ready` gets `null`. A second request with the id of the open request is dropped (logged), so that id gets one answer.
  - An open picker closes with `null` when the editor turns view only, the widget sends `ready` again (the frame loaded again), the widget fails, or the field goes away.
  - The editor sends `capabilities: ["pick-asset"]` in each `init`, also without asset storage: the picker then has the URL form only.
  - The URL is not checked against the field's schema when it is sent; the `change` that follows is checked as before.
- Other options: the video field's picker for any file for a `video` request; a lock shared with the fields' pickers; the capability only with asset storage.
- Risk: low. A widget gets only a URL that the person picked, with a user gesture where the browser can tell.
- Undo: Revert this change.
- Status: open

### 2026-12-18 · feat/edit-in-preview · Edit in the preview: editor choices

- Agent: claude-opus-5-5
- Context: Tavano decided the edit inside the preview (Addendum 2 of the shared spec: `deco:edit:*`, `data-deco-section-index`). The spec does not say the details below.
- Decision:
  - The wireframe tags sections only while it is active. It tags again on the next frame after a DOM change (a lazy section renders late). It keeps the tags during an HTML swap and sets them again at its end, so a router refresh does not remove the tag of the section in edit.
  - The page gets `start` only while the pane shows the section's form: not in JSON mode, not with the pane hidden. A hidden section and a section with no schema get no `start`.
  - A `website/sections/Rendering/Lazy.tsx` wrapper gives the page the section inside it; the pane's form shows the wrapper, as before. A saved (global) section writes the saved block, as its form does; the editor loads the block first.
  - The panel's section form now writes through `sectionFormOf` and `withSectionAt` (`web/editor/section-form.ts`), the same code as the edit in the preview. The behavior of the form does not change.
  - While the page or the saved block is read again (someone else changed it), the page keeps its edit and its changes are dropped (logged).
  - Both preview frames (on screen, and loading behind it) are trusted, each at the origin of its own address. Each document that said `ready` gets `start`, `update` and `stop`.
  - Another section of the same page: `start` only (it replaces the edit). Another page or draft: `stop`, then `start`. A change of view-only mode or locale: a new `start`.
  - The page flushes its debounced change on `stop` or a new `start`, after the editor ended that edit. A change for the ended section, 400 ms or less after, is saved to it once (checked as any change). After a change of draft or page it is dropped, and a write never goes to a draft other than the one of its edit.
  - `error` from the page is logged only; the editor does not send `stop`.
  - `ready` with more than 1000 keys, or a key longer than 512 characters, is a wrong shape.
  - The asset picker lock is shared with site widgets: one picker in the tab.
  - While the page edits the open section, a click on a link in it is not followed (the person edits the link's text).
- Other options: tags always on; a restart (`stop` + `start`) on every change of target; trust only the newest frame (edits typed during a reload were lost); the pane's form for the Lazy wrapper's own props; a `stop` on `error`.
- Risk: low. The edit runs only for sections that the site marks with `Edit`, and every change goes through the schema check and the normal save.
- Undo: Revert this change.
- Status: open

### 2026-12-19 · feat/edit-change-ack · Edit in the preview: change acknowledgement

- Agent: claude-opus-5-5
- Context: Tavano decided that the editor answers each `change` with a `changeId` (Addendum 3 of the shared spec: `change-ack`, `saved`, `rejected`, `manifestKey`). The spec does not say the details below.
- Decision:
  - `props` of `rejected` are the props that the editor has for the section that the change names (index, and `manifestKey` when it has one): the section in edit, else the edit that ended. If the editor does not know that section, they are the props of the page's edit now, else `{}`. The page must apply them only while the rejected change's section is still its edit.
  - A change with the same props as the section has gets `saved` (nothing to write).
  - The section's write (`EditTarget.apply`) now returns why it did not write (the draft changed, the section cannot be written back). That change gets `rejected`, and the section keeps its props.
  - A `manifestKey` that differs from the section in edit drops the change also when it has no `changeId` (no answer). Older pages send neither field, so they see no difference.
  - A `changeId` or `manifestKey` with a wrong type or length makes the whole message a wrong shape. A wrong-shape `change` with a valid `changeId`, and a `change` before `ready`, still get `rejected`, so the page does not wait.
  - The editor does not remember `changeId`s: the same id sent twice gets two answers.
- Other options: `props` of the section in edit always (wrong for a flush of the ended section); `{}` when the section is unknown; `saved` only after the draft's save (the spec says at the hand-off); the `manifestKey` check only for changes with a `changeId`.
- Risk: low. Only pages that get `change-ack` send `changeId`; the checks of a change do not change.
- Undo: Revert this change.
- Status: open

### 2026-12-20 · feat/assets-vtex-media · Assets of a VTEX project

- Agent: claude-opus-5-5
- Context: Yuri asked that uploads from the Assets section of a VTEX project go to the store's VTEX File Manager, and that the section lists the files of the store's Multimedia gallery. Studio does both: its upload route takes `project` (it decides from the project's VTEX media setting), and its tool `FILE_VTEX_MEDIA_LIST` lists the gallery. The details below were the agent's.
- Decision:
  - The editor reads the project's setting (`metadata.vtexMediaUpload`). Only with it on does a new upload send the project id and does the list call the gallery. With it off, nothing changes and no gallery call is made. A replace never sends the project id: Studio replaces in its storage only.
  - Each page of the list holds the next 100 files of the storage and the next 100 of the gallery, merged newest first. The cursor of the next page keeps the place of each list (`m.` and base64 JSON `{ b, v }`), so both page to the end. A cursor without the prefix is a storage cursor alone. A file that is in both lists shows once, as the storage's file.
  - A gallery file has `source: "vtex"`. It has no replace and no delete here, and its details say to change it in the VTEX admin.
  - When the gallery call fails (Studio without the tool, a project without VTEX, a store that refuses), the list has the storage's files only. It never fails because of the gallery.
- Other options: a separate VTEX tab; only the gallery's newest 100 on the first page; always send the project and let Studio decide (one Studio call per list for every project).
- Risk: low. A project without VTEX media uploads gets the same uploads and lists as before.
- Undo: Revert this change.
- Status: open

### 2026-12-20 · feat/assets-optimize-uploads · Optimize uploads in the browser

- Agent: claude-opus-5-5
- Context: Yuri asked to port deco Studio's upload optimization (`apps/web/src/components/file-picker/optimize-media.ts`) to the editor, with no new server cost. Studio shrinks photos and re-encodes videos in the browser before an upload; the editor sent every file as picked. The details below were the agent's.
- Decision:
  - The file is copied from Studio (commit `d7bdaa4`) as `web/editor/optimize-media.ts`, with its tests. Only the encoder load and `sleep` changed.
  - One wrapper (`withOptimizedUploads`) goes around the Host's `AssetsApi` in `web/editor.tsx`, so the standalone app and the MCP app both optimize, before their size checks. A replace is not optimized.
  - The browser does not know if a file goes to the VTEX store or to a bucket, so it always uses Studio's VTEX rules: JPEG or PNG, never WebP, and every video (WebM and MOV too) becomes an H.264 MP4. These outputs are correct for a bucket too. (Changed on 2026-12-23: see fix/upload-keep-webp.)
  - `mediabunny` (about 125 KB gzipped) is not in the app bundle. The build writes it as `/studio-modules/v1/media-encoder.js` (the existing CORS headers), and the app imports it on the first video. Inside Studio the app's CSP lists the editor origin (`resourceDomains`) for this import. The work runs in the person's browser: no Worker CPU, no new resource.
- Other options: bundle `mediabunny` in the app (about 15% more for every load); images only; send the destination from the Worker.
- Risk: low. Any failure, a timeout, or a browser without an H.264 encoder sends the original file, as before.
- Undo: Revert this change.
- Status: open

### 2026-12-22 · feat/draft-owner · Draft owner as a name, not an avatar

- Agent: claude-opus-5-5
- Context: Gimenes asked that the drafts list shows who made each draft. Each draft row already records its creator (`createdBy`, a Studio user id), and the focus-mode drafts sheet already showed the name. The desktop drafts menu did not. The details below were the agent's.
- Decision:
  - The desktop menu shows the creator's name first in each row's muted line ("Ana Souza · Editor · today"), the same line as the focus-mode sheet (one helper, `draftLine`).
  - The name comes from the org's members (`monitor/people`, read only while the menu is open, shared and kept for 5 minutes). An id that is not a member, or a draft without a creator, shows no name, never the raw id.
  - No avatar: the right of each row already has the avatars of the people who are in the draft now (presence), and a second avatar would look like presence.
- Other options: an avatar in front of the name; "You" for the person's own drafts.
- Risk: low. Only text changes.
- Undo: Revert this change.
- Status: open

### 2026-12-22 · feat/perf-editor-flow · Editor flow timings in its own D1

- Agent: claude-opus-5-5
- Context: Thais asked to time the editor's six flows as deco Studio times its own site editor (event `perf_editor_flow`). Gimenes then asked that the editor keep its own RUM, as deco.chat does (a D1 database, no Studio relay, no PostHog), and Thais approved it with the D1 binding, then the cron and the rate limit after Gimenes's review. The details below were the agent's.
- Decision:
  - One row per flow (`rum_editor_flow`), not deco.chat's hourly histograms: the flows are few, and the loop wants their quantiles by editor build. A row stores the org and site slugs of the open site, a random page session id (as asked; deco.chat keeps none), the build, flow, outcome, duration and props JSON. No email or user id.
  - The props are Studio's, as enums where their values are known (`backend`, `surface`, `source`, `kind`, `mode`, `viewport`) and short identifiers or numbers otherwise. An unknown or malformed prop is dropped, not the event; an event with an unknown flow or outcome, or a duration outside 0..1 h, is dropped, not the report.
  - `POST /rum` takes only this Worker's own origin, at most 16 KB (bytes, read with a cap) and 20 events, and 10 reports per minute per client address: the Rate Limiting binding `RUM_LIMIT` (namespace `8301`, not used by another decocms Worker that the org's code shows), else the isolate's memory. The `/app` CSP adds `connect-src https://<this Worker>/rum` only.
  - The page sends a report at 10 events, 60 s after the oldest waiting event, when it is hidden or goes away, and before the open site changes, with `sendBeacon` (text/plain, as deco.chat) and a `fetch` with `keepalive` when the beacon is refused. An event may wait up to 24 h (`ago_ms`, a tab asleep). The standalone app sends too. A srcdoc page (opaque origin) is refused by the origin check.
  - `preview_load` is `ok` only when the page also says `deco:ready` on the Studio channel within 3 s of its load: the frame's HTTP status cannot be read from another origin. A load without it is `error` (`no_channel`), so a v8 page that does not trust this editor also counts as an error. No load in 30 s is a `timeout`.
  - `preview_load` also carries `request_ms` (the frame asked for) and `ready_ms` (the page's `deco:ready`), both from the preview's mount: the frame's `load` waits for every image and third-party tag of the page, and these two marks split that wait into the editor's share, the page's HTML and the rest (perf loop, 23/12/2026).
  - `preview_load` also carries `final_ms`: when the preview shows the page asked for. A page with a page-level variant first loads without it (the variant is known only once the page's block arrives), then reloads or swaps it in, ~0.7–0.9 s later on demo-storefront; the duration ends at that first load, so it under-counts these opens. The duration and outcome stay as they were (the loop compares builds on them); an `ok` flow waits up to 15 s for `final_ms`, else sends it null (perf loop, 23/12/2026).
  - `preview_load` also carries `final_step` (`first_load`, `reload`, `swap`; null with `final_ms` null): how the page asked for came on screen. `final_ms - ready_ms` is not the second step: on a first load `final_ms` is the load itself, and the frame waits for images and tags after `deco:ready`, so 89% of a day's loads looked like a second step of ~0.6 s. Read the second step as the share of `reload` + `swap` and their `final_ms - duration_ms` (perf loop H-PV1, 28/12/2026).
  - `preview_load` also carries `visible` (document.visibilityState at the mount) and `remount` (an earlier preview of the same tab came before it), with `reason` (`draft`, `page`, `same`, compared with the last preview of the tab) and `away_ms`. One row is one mount of the preview: a second row of a page session is the preview mounted again, never a frame reload. On 30/12/2026 the second rows of a session on a test site took 4.8 s on average against 1.3 s for the first: some came 3 ms after an `abandoned` `preview_render` (a draft switch empties the index, so the whole editor shows its skeleton and the preview mounts again; those load in ~0.9 s), and the slow ones had no other row to tell why. These props tell the two apart (perf loop, 30/12/2026).
  - Before a page's body arrives, the preview forces its page variant when this browser read that very version with one, or else when the last body of that page (by block name) read here had one: a save, a publish or another person's change gives the page a version never read here, and those openings loaded the page twice (25% of `ok` loads on 28/12, median +1.9 s). A wrong guess (the page lost its page variants) costs one more load of the body's address, as with no guess; the variant address of a page without one renders it as saved (`forceVariants` ignores it). A body read without page variants drops the name (perf loop H-PV1, 28/12/2026).
  - `content_change` ends when the preview stays idle for 300 ms; its end time is the moment it went idle (the save's answer and the HTML swap it starts are a few renders apart).
  - A daily cron at 04:17 UTC prunes rows older than 30 days, 5 000 per query and 40 queries per run.
- Other options: deco.chat's hourly rollup; no session id; `preview_load` `ok` on any load (documented as "the iframe loaded"); a larger `ago_ms` instead of the timed send.
- Risk: low. The sink and the write never throw; without the database (Previews) `POST /rum` answers 204 and writes nothing, and the cron does nothing.
- Undo: Revert this change.
- Status: open

### 2026-12-22 · fix/required-in-empty-optional-object · What counts as a value in an optional group

- Agent: claude-opus-5-6
- Context: Gimenes approved that the "Missing a required field" marker does not ask for the fields of an optional object that is absent or fully empty. The details below were the agent's.
- Decision:
  - Blank means no value at any depth: `null`, an empty or whitespace text, an empty list, an empty object, or an object of only such values. `0`, `false`, a list with items and a block (`__resolveType`) are values.
  - A schema default that is written in the content is a value too. An optional object that has only `true` from a `@default` still asks for its required fields, because `deco check` fails on it.
  - An item of a list always asks for its required fields, because a person added the item.
- Other options: ignore the values that are equal to the schema default. Then the form shows no marker on content that `deco check` refuses.
- Risk: low. Only markers go away. An optional object with an empty text, but without the key of its required field, shows no marker, and `deco check` still refuses it.
- Undo: Revert this change.
- Status: open

### 2026-12-23 · fix/upload-keep-webp · Optimized uploads follow the real destination

- Agent: claude-opus-5-5
- Context: Igor approved it. The optimizer always used the VTEX rules, so a WebP or AVIF photo became a JPEG also in a project without VTEX media uploads, where the file goes to the bucket and decoims serves WebP well.
- Decision:
  - The assets list (`GET /api/:org/:site/assets` and the MCP tool `list_assets`) returns `vtexMediaUpload`, from the same project read that already decides the upload's destination. No new endpoint and no new Studio call.
  - `withOptimizedUploads` keeps the value of the last listed page. `false` uses the bucket rules (WebP, a WebM stays WebM); `true` or unknown keeps the VTEX rules, which suit both.
  - (Changed on 2026-12-23: see fix/upload-flag-before-first.) An image or video upload before any list (a file dropped on a field) first lists one page, once. Concurrent uploads wait for the same list. A failed list uses the VTEX rules, and the next upload lists again.
- Other options: put the flag in `SiteAccess`. That adds a Studio project read to every site open, which `siteAccess` avoids now.
- Risk: low. VTEX projects are unchanged, and so is the 2560 px cap. An extra list is sent only for the first upload of a session when the gallery has not listed a page.
- Undo: Revert this change.
- Status: open

### 2026-12-22 · feat/perf-loop · The performance loop's manual and its read

- Agent: claude-opus-5-5
- Context: Thais and Gimenes asked for an hourly loop that reads the editor's RUM, judges the last deploy and opens a draft pull request with evidence, as deco.chat's operational loop does. That loop runs from a deco.chat room reminder that mentions an agent; its rules live in the thread doc and a handover file. The details below were the agent's.
- Decision:
  - The rules are in `docs/perf-loop.md` (the repo), and the state (backlog, last judged build, open loop pull request) is in the doc of thread `799f1ebe` (the room), because the repo keeps no reports or plans.
  - `scripts/rum-loop.ts` gives one round's numbers: 1 h, 24 h and 7 d per flow over all builds, the builds by first row, and a verdict of the newest build against the one before it.
  - Verdict rules: 30 `ok` rows on each side for a p50, 100 for a p95, 10% for a change, 5 points for a rise of not-`ok` rows. Under the minimum the verdict is `not_enough_data`.
  - Unlike deco.chat's loop, this loop does not merge or deploy, and it keeps at most one draft pull request open.
- Other options: a skill folder (`.agents/skills/`), which `docs/writing.md` does not list; a read route on the Worker with its own secret; fixed time windows before and after a deploy instead of builds.
- Risk: low. The script runs `SELECT` only. The rules change no runtime code.
### 2026-12-23 · fix/saved-block-field-and-section-items · JSON panel: text area when Monaco fails

- Agent: claude-opus-5-5
- Context: Inside Studio, the JSON panel showed "Loading..." and never opened. Studio opens the editor at `/app`, whose CSP has no `'self'` in `script-src`, so the browser refuses `/monaco/vs/loader.js`. Thales asked to fix the editor problems found in a QA of a v8 blog; the choice below was the agent's.
- Decision: When Monaco does not load, the panel shows the text area that the sandboxed MCP frame already uses. The CSP of `/app` does not change.
- Other options: add `'self'` to `script-src` of `/app`, so that Monaco loads there too.
- Risk: low. People in Studio get a text area instead of Monaco: no highlight and no folding.
- Undo: Revert this change.
- Status: open

### 2026-12-24 · perf-loop/live-draft-schema · Live news of a draft's schema and address

- Agent: claude-opus-5-5
- Context: The open draft must show its new schema and preview address without a reload. The request named the result, not each design choice.
- Decision: Two new watch messages, `schema` and `preview`, with the draft's name only. The tab reads `schema.get` and `get_draft` again; it does not build a URL or use a schema from the message. A `PATCH` with `previewServerUrl` is news also when the address did not change. The live schema read does not write the browser's schema cache.
- Other options: put the schema in the message (large, and the channel never sends content); compare the old and new address in the object (more code, a repeated message costs one small read); broadcast the site's schema push from the Worker (the Worker has no socket; out of scope).
- Risk: low
- Undo: revert the commit. Old tabs ignore an unknown message type.

### 2026-12-24 · fix/compare-block-on-its-page · Compare a block on a page that uses it

- Agent: claude-opus-5-5
- Context: The publish review compared a changed block (a loader, a global section) on `/`. On a site whose root redirects, the redirect drops `__draft`, so Before and After showed the same page. Thales asked to fix it; the choices below were the agent's.
- Decision: The path comes from the draft's index (`meta.refs`, also through other blocks): the home page first, then static pages by path, then dynamic ones (their pattern, to fill in). A page that the draft adds is used only when no other page uses the block. With no page, the path stays `/`. Not checked with `wrangler dev` on `demo-storefront`: the unit test covers the choice, and the review's layout does not change.
- Other options: always `/` and a better hint; the page open in the preview; a check that the site root does not redirect.
- Risk: low. Only the first path of a block's review changes; the person can type another one.
- Undo: Revert this change.
- Status: open

### 2026-12-26 · perf-loop/section-open-final · section_open stays ok while it waits for blocks

- Agent: claude-opus-5-5
- Context: Since #236, a section form whose field points at a saved block not loaded yet paints a spinner and loads the block. `section_open` ended at that first paint, so the wait for the block was not measured. The performance loop asked for it; the choices below were the agent's.
- Decision: One row per open, sent when the wait ends (at most 15 s). `outcome` and `duration_ms` stay the first paint's, so the rows stay comparable with the builds before. New props: `waited_blocks`, `blocks_failed`, `blocks_outcome` (`ok`, `error`, `timeout`, `abandoned`) and `final_ms` (click until the blocks are loaded and drawn; the duration when nothing was loaded; null when they were not). The loads of a form count for the latest open that is not sent yet; a new open ends the wait of the one before as `abandoned`.
- Other options: an outcome `timeout` or `error` for the whole row (the loop's "not ok" share would rise for a change that is only telemetry); a second flow for the wait (a new flow name in the schema and the loop).
- Risk: low. Telemetry only: no network call and no UI change. A row comes up to 15 s later than before.
- Undo: Revert this change.
- Status: open

### 2026-12-27 · feat/mcp-app-model-context · The open draft goes to the host's model

- Agent: claude-opus-5-5
- Context: In deco Studio, the chat next to the editor did not know which draft was open, so it changed `.deco/blocks` in the repository. Thais asked for the chat's content edits to go to the open draft. The choices below were the agent's.
- Decision: The MCP app sends `ui/update-model-context` with the org, the site, the draft's name, its label (one line, at most 60 characters, quoted as JSON), the preview address and the open block (its body up to 12,000 characters, else an outline of its sections; JSON with no backtick, marked as people's content). It tells the model to hand content changes to the open editor with `edit_open_draft` (next entry), not to write the draft another way, and not to publish or roll back without the person's explicit request. A person who may only read gets no change instruction. The app sends only when the text changes (600 ms after the last change) and clears it when the editor closes. The standalone app sends nothing.
- Other options: `ui/message` (it starts a turn of the chat on each draft switch); only `structuredContent` (Studio reads only text blocks); a new tool that answers the open draft (the server does not know which tab is open); no block body (the chat run cannot read the draft: it has no app token).
- Risk: low. A hint to the model only; access stays the app token's. The open block's content goes into the chat's system prompt on each turn (at most about 12,000 characters).
- Undo: Revert this change.
- Status: open

### 2026-12-28 · feat/mcp-app-model-context · The chat hands changes to the open editor

- Agent: claude-opus-5-5
- Context: Studio gives its hosted chat runs no editor app token (2026-12-05, accepted), so the chat knew the open draft but the CMS refused its writes. Thais asked for a way with no new token: the chat hands the change to the editor open on the person's screen, which applies it with its own session.
- Decision: A tool `edit_open_draft` that writes nothing and declares the editor's UI. Studio already shows a tool's UI as the call's card in the chat, with the tool result. The card is this app; it hands the change to the open editor over a `BroadcastChannel` (same origin: both are `/app`), and the open editor saves it through its store, as a form edit, with the person's app token. Changes are JSON Pointer sets in a block's body. A change is applied once (id in localStorage), by one editor (a visible one first), and only on the draft the chat named; an old card (15 minutes) does not apply. The person's unsaved edits of a block win (refused). No Studio change.
- Other options: a Studio change that routes a tool result to the open app view (rule 2 of AGENTS.md: no Studio change); app-provided tools (Studio's host does not offer an app's tools to its chat's model); a server mailbox in the site's object that the open editor reads (a write path for callers with no app token); the card writes the draft itself through its own tool calls (works, but the open editor would not show the change in its form until it reads again, and two writers would race on the same block); whole block bodies only (large pages; the model cannot read them).
- Risk: medium. It needs Studio to load both frames by URL (the `editor_v8` project switch and the origin allowlist); a srcdoc card says that no editor is reachable. The model chooses the paths; a wrong path is refused whole, and a right path with a wrong value is a draft edit that the person can see and undo before a publish.
- Undo: Revert this change.
- Status: open

### 2026-12-28 · feat/mcp-app-model-context · No visible card for a chat's change

- Agent: claude-opus-5-5
- Context: Thais asked for no notes ("recadinhos") in the chat: the chat model tells the person what changed or why not. The choices below were the agent's.
- Decision: The card of `edit_open_draft` stays as the relay but renders nothing in every outcome (also before its result and when the call fails); the App SDK then reports a height of 0. The card sends the outcome to the model with `ui/update-model-context` (only for a change it handed now, not for a chat read again or an old card), and the open editor keeps its own line. The line says what happened, why and what the person can do, and asks the model to tell the person. The model context and the tool's answer say that no card shows the result. The card's texts left the i18n files.
- Other options: `ui/message` (a visible message in the chat, and a new turn); a tool that waits for the outcome (the card gets the change only from the tool's answer, so the tool cannot wait for it without a server mailbox); a one-line status in the card (it is a note).
- Risk: medium. Studio keeps a frame of at least 150 px with a border for each app card, so an empty box shows until Studio lets a card be 0 px high (a Studio change). The model hears the outcome only on the next message: in the same turn it says what it handed, not that it was saved.
- Undo: Revert this change.
- Status: open

### 2026-12-28 · fix/preview-no-response · The preview says when the site is silent

- Agent: claude-opus-5-6
- Context: When a site never answered the preview's request, the preview stayed white, with no message and no action. A person could not tell whether the editor or the site failed.
- Decision: After 15 s without a load and without `deco:ready`, a message covers the blank frame, with "Try again". The wait is `PREVIEW_BUSY_TIMEOUT_MS`, so the message comes when the progress bar gives up. The frame continues to load below the message, and a late page removes it. "Try again" removes the blank frame, then loads a new one: Chrome holds a second request for the same address until the first one answers, so a frame behind the blank one waits too. The RUM flows do not change: `preview_load` still runs from the first ask to the first load, retries included.
- Other options: A shorter wait (a slow page that is on its way would show the message, and the bar would still say "loading"); an automatic retry (it adds load to a site that already does not respond); a new RUM prop for the retry (it needs a change to the schema, which another open pull request also changes).
- Risk: low. A page that takes more than 15 s to send its HTML shows the message until it arrives.
- Undo: Revert this change.
- Status: open

### 2026-12-28 · fix/session-sign-in · Logins share renewals through KV, no lock

- Agent: claude-opus-5-6
- Context: `/authorize` copied the browser session into each MCP grant, with the same refresh token. The first record to renew used the token. The other one sent it again later, and Studio then ended every login of the person in the editor. Parallel requests and old KV reads did the same.
- Decision: The records that come from one sign-in share a `chain`, with their newest tokens in KV. The request that renews also writes the new tokens under the hash of the token it used. A request with an old session finds them there. All tries stay inside Studio's 30 seconds.
- Other options: A Durable Object per login (strict, but a new binding in `wrangler.jsonc`); a lock in `CmsSite` (that object belongs to one site); a separate Studio sign-in for each grant (a second trip through Studio at each connection, and parallel requests can still end it).
- Risk: medium. KV gives no guarantee. If Studio renews and three answers in a row are lost, the login ends and the person must sign in. Records made before this change have no `chain`: an old pair can end one last time.
- Undo: Revert this change.
- Status: open

### 2026-12-28 · fix/session-sign-in · A refused tool call carries the sign-in link

- Agent: claude-opus-5-6
- Context: Gimenes asked that the app itself asks for the login, and never tells a person to reconnect the server.
- Decision: The `signed_out` answer has the link, for the app and in the text for agents. The app waits up to 10 minutes and asks every 4 seconds with `list_organizations`. For 90 seconds after a sign-in, a refused call is tried again with no question, because KV can still give the old login.
- Other options: A new tool that makes the link (hosts that keep an old list of tools could refuse it); a link only for the app (an agent with no UI would still have to reconnect).
- Risk: low. The model of the host can see the link. It is useless without a Studio login of the same person.

### 2026-12-28 · fix/handoff-own-change-no-reload · Own saves elsewhere update the tab

- Agent: claude-opus-5-5
- Context: A chat's change (`edit_open_draft`) gave the stale notice "You changed it in another tab or with an agent" in the editor the person looked at, and they pressed F5 to see it. In one Studio page every editor frame (the earlier editor cards in the chat and the editor beside it) answers the card as visible, and the card took the first answer, so another frame could apply the change. Thais asked for the change to appear without a reload prompt; the choices below were the agent's.
- Decision: (1) An editor answers also whether its frame is drawn on screen (IntersectionObserver) and when the person last used it. The card waits `TIE_MS` (120 ms) after the first visible answer and picks: visible tab, then on screen, then used last. (2) A stale block whose newer version is a save of the same person in this draft (not a publish, not a delete, not live under a copy), with no edit of this tab (waiting, in flight, a conflict, or a field of its form with the focus while the page has it: a rich text's link or color box keeps its value until the focus leaves), is read again by itself, as "Update page" does, with no notice. Every other case keeps the notice.
- Other options: Apply the change in every editor on the draft (two writers race on one block); only the pick (a second editor frame or tab of the same person would still show the notice); also update a publish or a delete by the same person by itself (a page that disappears with no word is a surprise).
- Risk: low. Each handoff takes up to 120 ms more. A block the person did not touch here follows their own save elsewhere, the same as a press on "Update page"; a block with an edit here keeps the guard and the question.
- Undo: Revert this change.
- Status: open

### 2026-12-29 · feat/mobile-topbar · Phone top bar: one switcher, device, draft

- Agent: claude-opus-5-6
- Context: Gimenes asked for three changes on phones: the org select and the project switcher become one control that opens a drawer from the bottom with a search; the preview moves to the top bar; the draft selector moves to the top right. The details below were the agent's.
- Decision:
  - "The preview" is the Device item of the tab bar (mobile or desktop). It is now an icon in the top bar, only in Preview. The tab bar keeps three items: Page, the section's action, Publish.
  - The switcher button shows the site over its org. The section's name leaves the top bar of the standalone app: the menu shows it, and most sections have their own title.
  - The drawer has a fixed height. On a touch screen its search does not take the focus, so the keyboard does not cover the list.
  - The MCP app outside Studio keeps two rows on a phone: the switcher, then the section's title with the device and the draft. The title is now at the left.
  - The drafts sheet opens from the top in both entry points, because its button is there.
  - On a phone, the people in the draft show as one face and a count, and not at all below 375px. The drafts sheet shows them there.
- Other options: One row in the MCP app (the section's title has no room at 320px); the site's name on one line without the org; open the keyboard at once.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-29 · feat/mobile-skeletons · Phone layout for every loading state

- Agent: claude-opus-5-6
- Context: Gimenes asked that the loading skeletons follow the viewport, because they had only the desktop layout. The details below were the agent's.
- Decision:
  - On a phone, the page while `/api/me` loads is the app frame with the section's skeleton. It was blank. On wider screens it stays blank.
  - `web/index.html` picks its phone frame from the route, with a small inline script. `web/mcp.html` now has a phone frame. On wider screens both are the same as before.
  - The skeletons have more parts on a phone only (searches, group titles, wrapped totals). Desktop skeletons do not change.
  - On a phone, the page of an org always shows its site search. It showed only with more than 6 sites, and pushed the page down when the sites arrived.
  - While the orgs load, the phone switcher shows bars, not the slugs of the URL.
  - In the phone drawer, the sites load in their own place, above the organizations.
  - Content on a phone keeps two columns while it loads, because the loaded page has two columns there.
- Other options: Make the frames at build time from the React skeletons (exact, but it adds every section in each language to the HTML); the same changes on desktop (Gimenes asked for the phone).
- Risk: low. The static frames are written by hand, so they can become different from the app.
- Undo: Revert this change.
- Status: open

### 2026-12-29 · feat/mobile-one-topbar · Phone: one top bar, device in the bottom bar

- Agent: claude-opus-5-6
- Context: Gimenes asked to put the section selector and the draft in the top bar, beside the org and site switcher, and to move the device (mobile or desktop) to the bottom bar. This changes parts of "2026-12-29 · feat/mobile-topbar". The details below were the agent's.
- Decision:
  - The section is a button in the top bar of both entry points. The menu of the standalone app keeps its list of sections too.
  - The switcher is the first to lose room. Its names are cut, and it never goes below 87px.
  - Below 375px the draft button shows only its color and an arrow. The full name is in its label for screen readers and in the sheet. In deco Studio, which has no switcher there, the name stays.
  - Below 390px the people in the draft do not show in the bar. The drafts sheet shows them.
  - The bottom bar has four items: Page, the device, the section's action, Publish. The device is dimmed outside Preview.
- Other options: Hide the org's name at 390px; show the section as an icon.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-29 · feat/mobile-device-last · Phone: the device is the last item of the bottom bar

- Agent: claude-opus-5-6
- Context: Gimenes asked for the viewport switcher to be the rightmost button of the bottom bar. This changes the order in "2026-12-29 · feat/mobile-one-topbar".
- Decision: The bottom bar has Page, the section's action, Publish, the device.
- Other options: None; it was asked for.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-29 · feat/site-data-api · One read layer for a site's data

- Agent: claude-opus-5-6
- Context: Gimenes approved one API for the data of a site, from the telemetry warehouse and from Deco Analytics. The brief fixed the user, the secret, `SQL_tenant` and "not available" when the secret or the user is missing. The details below were the agent's.
- Decision:
  - The new path `visitors` has no second source. The Traffic tab (`audience`, `analytics/status`, vitals) changes to Deco Analytics only when it is ready for the site. Before that, the tab keeps the source that it has today, so no site loses numbers.
  - When Deco Analytics is ready and a read fails, the tab shows an error. It does not read the old source.
  - The proof of the analytics id is Studio's signature. The Worker does not use the project's `decoAnalytics.id` or the control plane's id for this, although `src/monitor-audience.ts` does.
  - The cache is in the isolate's memory for 55 seconds. The tabs refresh each 60 seconds, so each refresh is new. The answers of Studio are not in the cache, because Studio decides for each person.
  - `visitors` does not check the `monitoring` plan, as the other direct reads.
  - The MCP tool `monitor_call` got the new path. There is no new tool.
- Other options: The Cache API or KV (shared by isolates, more code); no change to the Traffic tab; "not available" in the Traffic tab until the user exists.
- Risk: medium. The numbers of a site's Traffic tab can change a little when its source changes.
- Undo: Revert this change, or delete the secret `SITE_ANALYTICS_DB_PASSWORD`.
- Status: open

### 2026-12-29 · feat/cli-site-data · The CLI reads a site's data

- Agent: claude-opus-5-6
- Context: Gimenes approved `deco telemetry`, which reads the same API as the screens and the MCP tool. The details below were the agent's.
- Decision:
  - The route is `GET /api/cli/v1/:org/:site/data/<path>`. It is not a CMS tool, because it reads no CMS content. AGENTS.md rule 4 already permits a Bearer on `/api/cli/v1/*`, so the rule does not change.
  - It accepts each path of `readSiteData`, with the same answers. It has no list of its own.
  - The member list (`people`) is not in the route.
- Other options: a CMS tool `read_site_data`; only the paths that `deco telemetry` uses.
- Risk: low. The route only reads, as the person who has the token.
- Undo: Remove the route from `src/api.ts`.
- Status: open

### 2026-12-29 · fix/site-data-review · Corrections to the read layer after review

- Agent: claude-opus-5-6
- Context: The reviews of the pull requests 277 and 280 found these problems. The coordinator asked for the corrections. The numbers and names below were the agent's.
- Decision:
  - The readiness check waits 3 seconds, not 15. A failed check stays for 55 seconds, and a good one for 6 hours.
  - `fresh=1` does not replace an answer that is less than 10 seconds old. The button sends it with each read that starts in the 5 seconds after the click.
  - The codes of `detail` are `unproven`, `no_permission`, `app_token` and `unknown_app`. They are the editor's names, not Studio's, so a change in Studio does not change them.
  - When Studio limits the token requests, `visitors` answers 429 with `Retry-After`. The Traffic tab uses the source that it has.
  - Parallel token exchanges do not share one request. The pull request 61 did this, and it caused 502 errors, because a Worker request cannot wait for the I/O of another request. The pull request 62 removed it.
  - Each query to Deco Analytics sends `max_execution_time`. A database user with `readonly = 1` refuses this setting, and the queries then fail.
- Other options: Studio's codes in `detail`; a limit of reads per person; keep the good check in KV for all isolates.
- Risk: low
- Undo: Revert this change.
- Status: open

### 2026-12-29 · perf-loop/h-pr12-swap-breakdown · Parts of a preview_render swap

- Agent: claude-opus-5-5
- Context: H-PR12 of the performance loop asked for the parts of each `preview_render` swap: start, server, body, CSS, apply. The details below were the agent's.
- Decision:
  - A new prop `swap_mode` (`html` or `router`) tells the module's own document swap from the page's router refresh. In `router` mode, only `apply_ms` is sent, because the router does the fetch itself.
  - `css_ms` is from the body read until all stylesheet links of the new HTML are fetched. It includes the parse of the new head. `css_n` counts all those links, not only the new ones, as the module fetches all of them.
  - `html_kb` is the decoded body (the module reads it as bytes, then decodes it as UTF-8, as `res.text()` does).
  - `site_server_ms` reads only the `total` entry of `Server-Timing`.
  - The host drops a part from the page that is not a finite number from 0 to 1 hour, before the RUM schema checks it again.
- Other options: `css_ms` only for links that are not in the page yet; no `swap_mode` (a row without `ttfb_ms` would then be ambiguous).
- Risk: low. Telemetry only. The swap does the same steps.
- Undo: Revert this change.
- Status: open

### 2026-12-29 · perf/app-cached-assets · Fixed asset names and open CORS for /app

- Agent: claude-opus-5-5
- Context: The pull request 284 moves the code and CSS of the `/app` page to files under `/app-assets/`, so the browser and V8 cache them. The review asked to record these choices. The names and headers below were the agent's.
- Decision:
  - The files have fixed names (`/app-assets/mcp-app.js` and `.css`) with the default caching of the assets (`max-age=0, must-revalidate`, ETag), so each open revalidates them and gets a 304 when they did not change. They do not have content hashes with `immutable`. A hashed name that is missing from a deploy gets the SPA fallback (`index.html`) instead of a 404, and during a rollout a shell of one version can ask for the files of the other version. With fixed names, the shell always gets working code. Hashed names with `immutable` need `run_worker_first` for `/app-assets/*` in `wrangler.jsonc`, so that a missing name is a 404. That change was not done, because a change to `wrangler.jsonc` needs a human.
  - `/app-assets/*` sends `Access-Control-Allow-Origin: *`, like `/studio-modules/*`. A host's iframe without `allow-same-origin` has an opaque origin, and a module script from another origin needs CORS. The files are the public code of the app, with no data and no credentials.
  - The page imports `dist-mcp/app.html` on the first request, not at the start of the module. If the import fails, the page is the self-contained `dist-mcp/index.html` (wrangler does not fail a deploy when the file is missing; the deploy runs the build first, which writes it). This keeps the CI workflow unchanged: the tests mock the file before the import, so CI does not need a stub of it.
- Other options: hashed names with `immutable` and `run_worker_first`; CORS only for the Studio origins; a CI stub for `dist-mcp/app.html`.
- Risk: low. Each open sends one revalidation for each file. The files are public.
- Undo: Revert this change.
- Status: open

### 2026-12-29 · feat/site-data-screen · Site data: keys and allowed hosts

- Agent: claude-opus-5-6
- Context: Gimenes approved a "Site data" screen in the editor: create the two keys, show the code, edit the allowed hosts. The details below were the agent's.
- Decision:
  - The screen is a second view of Settings (General | Site data), not a new section. `?view=site-data` opens it (`#site-data` too). The sign-in keeps the query, not the `#`.
  - The MCP app does not create keys. An MCP host sees each tool answer, so the button opens the standalone editor.
  - The Worker calls Deco Analytics, not the browser, so the 5-minute permission never leaves the Worker. It is not cached: each action asks for a new one.
  - Two MCP tools for the hosts (`get_data_hosts`, `set_data_hosts`), because the MCP app has no other way to the Worker. Agents can call them too; Studio decides who may write.
  - When nobody chose what to do with other hosts, the first save asks. It has no default, because each choice changes what one type of key does today.
  - A save is refused when a colleague saved after the person read the list. The API alone keeps the last save.
  - The Worker refuses a new host that many sites share (`com.br`, `workers.dev`), for the screen and for agents. A host that is in the list already can stay. The list of such domains is short, not complete.
  - The code uses the secret name `DECO_PRIVATE_KEY`.
  - The default of `ANALYTICS_ADMIN_ORIGIN` is in the code, so `wrangler.jsonc` does not change.
- Other options: A new top section (one more item for a page that people open once); calls from the browser (the admin API has open CORS, but the page would hold the permission); a tool that creates keys (the host and its model could read the private key).
- Risk: medium. Refusing other hosts loses their data; the screen says so before it is on.
- Undo: Revert this change. Keys that exist keep working, and the saved lists stay in Deco Analytics.
- Status: open

### 2026-12-29 · feat/desktop-viewport-default · The preview opens in desktop on phones too

- Agent: claude-opus-5-6
- Context: Gimenes asked that the default viewport is always desktop, never mobile, on every screen and in every place where the editor opens. Only the phone layout (640px or less) opened in mobile. This replaces "The device starts as Mobile in focus mode" in "2026-12-15 · feat/focus-tabbar · Focus mode with a tab bar in the narrow MCP app". The details below were the agent's.
- Decision:
  - Outside Preview, the dimmed device item of the bottom bar says Desktop. It said Mobile.
  - The choice of a person stays while the site is open, as before. It is not saved, so a reload opens in desktop.
  - On a phone, the desktop preview is the same as on a narrow panel: the page is 1280px wide, scaled to the width of the panel.
- Other options: Save the choice in the browser (a person who picks mobile once does not get the desktop default again).
- Risk: low. On a phone the text of the page is small: at 390px the scale is about 29%.
- Undo: Set the first value of `viewport` in `FocusProvider` (`web/editor/focus.tsx`) to `mobile`, and restore the skeletons.
- Status: open

### 2026-12-29 · feat/analytics-slug-resolve · The analytics id of a site named by its slug

- Agent: claude-opus-5-6
- Context: Gimenes decided that the identity of a site is its slug. Studio will sign the slug, and only Deco Analytics knows the older id of a slug. The coordinator gave the contract of `GET /resolve/<slug>` and the rule: on any answer but a 200, make no query. The details below were the agent's.
- Decision:
  - If the signed value is different from the slug, it is the id, and the Worker does not ask Deco Analytics. Deco Analytics has the same rule. Thus older tokens work before the route exists.
  - The slug in the editor's own token is not sufficient. The route accepts only a token of the `analytics` app, so a call from inside Studio has no visitor data (`app_token`), as before.
  - The request to `/resolve` stops after 3 seconds. Only a good answer is kept, so each read asks again after a failure.
  - `slug_map_not_loaded` and `key_pairs_disabled` answer `not_configured`, and `slug_in_doubt` answers `not_connected`. The published CLI (8.39.0) has the correct text for these reasons. The new `detail` values are `not_enabled` and `in_doubt`.
  - The older source changes its name in `source`, from `deco-analytics` to `customer-lake`. The new source keeps `deco-analytics`, because the published CLI shows that value in `--json`, and the CLI never reads the older source.
  - The Site data screen shows its text "Not enabled yet" for `slug_map_not_loaded`, and "Ownership of this site is not proven" (ask deco support) for `slug_in_doubt`. There are no new texts.
- Other options: ask `/resolve` for older tokens too (they would stop until the route exists); a new name for the new source; a service binding to Deco Analytics (needs a change in `wrangler.jsonc`).
- Risk: low. A correction in the map takes up to 5 minutes to show.
- Undo: Revert this change before Studio signs slugs. After that, a revert makes the Worker query with the slug.
- Status: open

### 2026-12-29 · thalesvf/wireframe-outline-html · A zoom probe for the wireframe outline

- Agent: claude-opus-5-5
- Context: The hover outline moved from `<body>` to `<html>`, so a body's CSS `zoom` does not scale it twice. A review asked for a placement that does not depend on the engine: measure the outline and correct it by the ratio of the section's rect to the outline's rect.
- Decision: A hidden probe, once per activation, tells if `getBoundingClientRect()` includes zoom. Without standard zoom, the section's rect is multiplied by the zoom of the section and its ancestors. Then the measured correction compares both rects in viewport pixels, once per place.
- Other options: The measured ratio alone. With the older WebKit zoom each rect is in its element's own unzoomed units, so the two rects agree while the outline is 1/zoom too small. Keep the outline in `<body>` on engines without standard zoom (two code paths).
- Risk: low. A transform with scale on an ancestor of the section is not in the probe; the measured correction covers it only for the outline's own ancestors.
- Undo: Revert the commit.

### 2026-12-29 · thalesvf/host-context-draft · The editor opens the host's draft

- Agent: claude-opus-5-5
- Context: The coordinator gave the contract: Studio sends `project.draft` in the host context, after it made the draft and set its `previewServerUrl` to the coding session's sandbox. The editor must open that draft and follow a change. The team decided: the host's draft is not the draft used last; the boot's own pick skips drafts with their own preview address when the person has another; the draft applies only to the site the host names; a stopped switch runs again; the newest request wins; when the field goes away, the draft before it opens again. The details below were the agent's.
- Decision:
  - The host's draft wins over the draft used last, also at boot. It is not written to `sites:draft:<org>/<site>`. A pick in the selector writes it, also when it is already open.
  - The boot's own pick (`usualDraft`, `newestDraft`) is the newest draft without a `previewServerUrl`, else the newest. This also applies to a person who may only read (the newest draft of anyone). A deleted open draft still opens the person's newest draft, with no such preference.
  - A `project.draft` without `project.org` and `project.site` is ignored, with a `console.warn`, as an invalid name is. The open draft then stays.
  - If `list_drafts` does not have it, the editor reads it with `get_draft`, else calls `create_draft` (it returns a draft that exists). It does not retry on a timer, and it does not try again after a read or a create fails. It gives no label to a draft that it creates this way: Studio names the draft. A person who may only read cannot create it, so the editor opens its usual pick.
  - A switch that the waiting edits stop (`settle`: a conflict, a failed save) shows the save error, as `selectDraft` does. It runs again when the edits or the conflicts change, never on a timer.
  - A pick of the person (the selector, a new draft, a delete of the open draft) after a host change takes that host value: a switch that waits does not run over the pick later.
  - When the field goes away, the editor opens the draft that was open before the host's first draft, if it still exists, else `usualDraft` without the host's draft. If there is no other draft, the host's draft stays. If the person moved to another draft since, that draft stays.
  - A boot again on the same site (a new client, a change of `canWrite`) keeps the open draft, and opens the host's draft only if its value changed.
- Other options: Retry `list_drafts` for some seconds before `create_draft` (slower, and `create_draft` is idempotent). Apply the preference only to the person's own drafts, not to a reader's pick. Close the draft (no draft open) when the field goes away and no other draft exists.
- Risk: low. A person whose newest draft is a deploy preview now opens an older draft at boot, until they pick that draft once.
- Undo: Revert the commits. Without `project.draft` from the host, only the boot's preference for drafts on the site's address changes.
- Status: open

### 2026-12-29 · thalesvf/update-draft-trust-host · A draft's host can stay out of latest.json

- Agent: claude-opus-5-5
- Context: latest.json is public, and a coding session's dev server (its own preview address) shows the site's source. The coordinator gave the contract: `update_draft { draft, previewServerUrl, trustHost? }`, default true, `false` keeps the host out of `previewHosts` and removes it if it is there for this draft, stored per draft row. The details below were the agent's.
- Decision:
  - The same address sent again without `trustHost` keeps the flag; only a different address (or null) goes back to true. A caller that repeats the address (an agent, the CLI) must not list an untrusted host by accident (review, 2026-12-29).
  - `trustHost` alone (without `previewServerUrl`) is accepted. On a draft with an address it changes the flag and syncs the list; on a draft without one it changes nothing (an address of null always means true).
  - `trustHost` needs `editor:settings.write`, as `previewServerUrl` does: both decide what latest.json trusts.
  - A host that this draft no longer adds is removed only when nothing else keeps it: another trusted draft on the same host, or the site's settings. The existing rule of `withDraftHosts` does this.
  - The list rows (`list_drafts`, `GET drafts`) show `trustHost`. `get_draft` and the draft selector do not change.
  - A call with `trustHost: false` and nothing to remove still runs the sync: the answer says `unchanged`, and latest.json is purged as on any address change.
- Other options: Refuse `trustHost` without `previewServerUrl`. Refuse `trustHost: false` with `previewServerUrl: null`. Keep `trustHost` out of the rows.
- Risk: low. Without `trustHost` every call behaves as before.
- Undo: Revert the commit. The `trust_host` column stays (default 1), and nothing reads it then.
- Status: open

### 2026-12-29 · phone-pill · Phone: one pill replaces the bars and the sheets

- Agent: claude-opus-5-6
- Context: Gimenes approved a mock where one pill at the foot of the screen replaces the top bar, the tab bar and the sheets of a phone. Two rules are theirs: the middle of the pill has one target (the pages), and the person taps "Edit" first, then a section, so links work while they only look. The details below were the agent's.
- Decision:
  - The pill applies at 640 px or less in both entry points and in every host. From 641 px nothing changes. The home and the pages of an organization keep the top bar. A site that does not open also shows it, because it is the way out.
  - The panels are not dialogs of a library. The pill is one element that changes its size, so the panels share its focus, Escape and back rules. The dialogs of the editor that ask a question (delete a page, a conflict) stay dialogs, over the pill.
  - A section has buttons (Up, Down, Hide, Duplicate, Remove) and no drag, because a drag and a scroll are the same movement in a low panel.
  - After a move, a hide or a remove, the pill offers "Undo" for 6 seconds. It restores the page as it was before that change. The offer goes away when the page changes again, so it cannot remove another edit. Wide screens do not have it.
  - While a publish runs, the pill shows it and has no buttons. The result shows the error message of the product. It adds that the changes are still in the draft, except when it is not known if the publish is live (`publish_unknown`).
  - A turned phone or a wider host panel (across 640 px) keeps the work: the page's frame stays in its place and the form is one lasting element that moves (`web/editor/pane-home.tsx`). The state of a publish is above both layouts (`FocusProvider`): there is one publish at a time, the wide screen shows its dialog while a publish of the pill runs, and a toast says how it ended when the screen that started it is gone.
  - "Done", back and Escape leave the field first. When the field then asks or complains (the path of a page), the panel stays open.
  - A frame cannot always see the keyboard. When a field takes the focus on a touch screen and the visual viewport does not change in 400 ms, the field goes to the top of its panel.
  - A panel is opaque and the bar is a little transparent: the text of a panel over a page was hard to read where the browser does not blur.
  - Messages show at the top on a phone, because the pill and the keyboard are at the foot. A failed save now shows on the page's screen too. It did not on a phone.
  - In the MCP app, a site on a phone fills the panel that the host gives. The page keeps a height of 520 px in the document, for hosts that ask for the height of the content.
  - The review shows one side of a change at a time (before, after, code).
  - "New" of Content is in its header on a phone, because the list's own button is outside the screen and the tab bar that had it is gone.
- Other options: Keep a drawer for each panel (each one has its own focus and drag, and the page is hidden). Draw the outlines in the editor, over the frame (they do not follow the scroll of a page of another origin).
- Risk: medium. The whole phone layout changes at once. The keyboard of a real iPhone inside the frame of a chat was not tested.
- Undo: Revert the pull request.
- Status: open

### 2026-12-29 · phone-pill-fixes · A publish with no answer from the server is "may be published"

- Agent: claude-opus-5-6
- Context: A review of the phone's pill found that a publish whose answer is lost (the network, a host's time limit, a proxy's error page) showed as a failure. The publish could be live.
- Decision:
  - The CMS client gives `publish_unknown` to a publish or a rollback that has no answer from the server. An answer is the server's when it has a status in `structuredContent`, or when the tools route refused the call (`{ error, status }`, or a 4xx).
  - Our MCP server now gives a status with its access refusals, so that they stay a clear "no".
  - A host's own error text counts as no answer, also when the host stopped the call before it reached us. "Check Releases" is then one tap too many, but it is never false.
- Other options: Read Releases after a lost answer and compare (the release can still be on its way).
- Risk: low.
- Undo: Revert the pull request.
- Status: open

### 2026-12-29 · phone-content · Content is one column on a phone, and a change that was not saved shows in the pill

- Agent: claude-opus-5-6
- Context: On a phone, Content showed its three columns, two of them outside the screen. The "Not saved" toast covered the header of a tall panel and the "New" button.
- Decision:
  - Content opens at the types. A type opens its entries, and an entry opens its form. Back goes one step up. The one entry of a type goes back to the types.
  - The three columns stay drawn, so that a list keeps its place, and a turn of the phone keeps the form.
  - "Not saved" is a strip over the bar, or under the header of the open panel, until the change is saved. It is no longer a toast on a phone. Wider, the toast stays.
  - The conflict dialog is a sheet at the foot on a phone.
  - "Copy link to this field" is not there on a touch screen. It shows only on hover, so a finger hit a button that nobody could see. The link of the entry or section stays in the header.
  - In pt-BR, a server error shows the text of its code, or one general line. In English, the server's own words stay. A refusal that names a wrong value also keeps its words.
  - A storage failure at the last write of a publish or a rollback answers `publish_unknown`, not "try again": the write may have landed. The CDN is purged first.
- Other options: Open Content at the pages (the types would be hard to find); a toast at another place (it always covers something).
- Risk: low. The relay from Studio's drafts still answers "try again"; that path is leaving.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-page-search · The search of the pages ignores accents, and the phone's list starts at the open page

- Agent: claude-opus-5-6
- Context: Gimenes asked for a way to search the pages on a phone when the list is long. A search was there with more than 8 pages, but "promocao" did not find "Promoção", and the open page could be anywhere in the list.
- Decision:
  - One search for the desktop picker and the phone. Each word must be in the name or the path. Accents and capital letters do not count. On desktop only the results change, not the look.
  - On a phone, a list of more than 8 pages has a search field that stays at the top, and three groups: the open page, the pages changed in the draft, the others. The limit of 8 is the one that was there.
  - On a phone, what the search found is marked, and a pasted link shows its page first and opens it at that address, as on desktop.
  - The panel of a long list has one height, so that the field does not move while the results get fewer.
- Other options: Show the search always (it takes the room of a row in a short list); a fuzzy search (it finds pages that nobody asked for).
- Risk: low.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-drawer-height · The sections and the forms of a phone have a second, taller height

- Agent: claude-opus-5-6
- Context: Gimenes asked for a drawer that goes up, to see more of the sections. They tried a mock and approved it.
- Decision:
  - The panel of the sections and their forms has two heights: the usual one (about half the page) and one that leaves 56 px of the page. A third height is not necessary: the usual one is the half.
  - Only the header moves the panel, up and down. The list and the form keep every other swipe. A tap on the handle does the same as a pull, also for a keyboard and a screen reader.
  - Down from the tall height goes to the usual one. A long pull, or one from the usual height, closes the panel, as before.
  - The page keeps its place behind the panel and gets darker. A tap on the part that shows gives the usual height back.
  - While someone types, the panel is tall only when the browser does not tell of the keyboard (a frame of another site): the keyboard covers the panel's foot, and the field needs the room. When the browser tells of it, the panel keeps its size over the keyboard, and the page shows what the person types.
  - A panel over the sections ("Add section") has the same two heights. A tap on the page makes it lower first, and then closes it.
  - A page too low for two heights (a phone on its side) keeps one.
- Other options: Move the panel also from its list when the list is at its start (it fights with the scroll, and with a drag of a section); open always tall (the page is what the person edits).
- Risk: medium. In a frame of another site, the page is almost covered while someone types. A real iPhone was not tested.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-hosting · Hosting on a phone: one drawer, and a question before the live site changes

- Agent: claude-opus-5-6
- Context: Hosting has no mock. The rows had a "⋯" menu of 28 px, and the forms were dialogs of the desktop.
- Decision:
  - A row opens the drawer, with the actions of its old menu. A secret does not open: nothing more is known about it.
  - "Redeploy" asks first, and only the production deployment has it. A deploy publishes the newest production code, which is not always the code that is live: the question names that code, says when its build failed or still runs, and says what is live. The desktop asks the same.
  - After "Add domain" the drawer shows the DNS records of the new domain. A tap copies a name or a value.
  - Studio saves the variables as one list. The list is read again just before it is saved, on the desktop too: a page that was open for hours would delete what a colleague added. If that read fails, or answers something that is not a list of variables, nothing is saved. When a colleague changed or deleted the same variable, the person says whose value stays.
  - `toEnv` refuses an answer that it does not understand, on the desktop too. Before, it was an empty list, and the next save would delete all the variables.
  - A form with a text asks before it closes.
- Other options: Keep the menus and make them larger (two ways to open a row in the same app).
- Risk: medium. The actions change domains and variables of a live site. Each one that deletes names what it deletes.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-grip-sort · A grip puts the rows of a phone in another order

- Agent: claude-opus-5-6
- Context: Gimenes tried a mock where a long touch on a row lifts it. They asked for a grip icon to drag instead. In the lists of a form, a swipe on a row moved the row, and the form did not scroll.
- Decision:
  - The sections, the items of a list and the variants of a section have a grip on a phone. A finger on it lifts the row at once. The rest of the row opens it with a tap and scrolls with a swipe. There is no hint text.
  - The options of a section open with a "⋯" button, not with the word "Options". Each menu has "Up" and "Down", so no person must drag. On the grip, the arrow keys move the row.
  - Near the foot, the panel grows first, and then the list scrolls. A panel that grew stays tall.
  - When a change by someone else to the same block arrives during a drag, the drag ends and nothing moves. The editor draws the list again for each such change, and the places that the drag knows can be wrong.
  - The move is saved when the finger goes up, and then the row comes down. A tap or a second drag in that time does not lose it.
  - The phone has its own small code for this (`web/studio/lib/grip-sort.tsx`). dnd-kit measures the rows at the start and corrects only for a scroll, and here the panel grows under the finger. Desktop keeps dnd-kit, with no change.
- Other options: A long touch on the row (hidden, and it needs a hint); dnd-kit on the phone too (the row leaves the finger when the panel grows).
- Risk: medium. A move of a list item has no "Undo" notice, as on desktop. A real iPhone was not tested.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · rollback-asks-first · A rollback asks before it changes the live site

- Agent: claude-opus-5-6
- Context: In Releases, one tap on "Roll back" changed the live site for every visitor. On a phone the button is small and near the finger that scrolls. In dark, the "Live" and "Running" badges had a contrast of about 2.5:1. Gimenes approved a mock of both changes.
- Decision:
  - "Roll back" opens a question that names the release and says that the live site changes at once. On desktop it is a dialog. On a phone it is the drawer of the bar.
  - The release that is live stays in the list, and the question says so. Thus the button is not red: a person can undo a rollback with another one.
  - The status colours have a second value for text on their own tint (`--success-text`, `--warning-text`, `--destructive-text`). In dark it is lighter. In light it is the same colour as before.
- Other options: Roll back at once and show "Undo" (the live site has already changed twice for the visitors); a lighter `--success` in dark (it is also the background of buttons with light text).
- Risk: low. In light, the badges stay at about 3.2:1, less than the 4.5:1 of WCAG AA. That is a change to the desktop look, and nobody asked for it yet.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-screen-bar · Each screen of a phone has its title at the top and its main action in the bar

- Agent: claude-opus-5-6
- Context: On a phone the screens other than the page cut their titles ("Rele…") and pushed their buttons out of the screen. Gimenes approved a mock that gives them the design of the page.
- Decision:
  - The header of a section shows the whole title and no description. The views and the search each have a row of their own.
  - The main action of the screen (New, Upload, Add, Save) is in the bar, in the place of "Page". A screen with no main action keeps "Page". The menu always has "Page".
  - A screen tells the bar what to show with `useBarSays` (`web/editor/bar-says.tsx`). The bar does not know the screens.
  - With more than one caller of `useBarSays`, the view that opened last speaks. When it leaves, the one under it speaks again.
  - The right button of the bar does nothing for 600 ms after it becomes a different button (`web/editor/ui/settled.tsx`). Before, a double tap on "Save" also pressed "Page". The questions use the same part.
  - A person who may only read has no main action in the bar.
  - Settings: when a field changes, the bar says "Not saved" and shows "Save". The drafts save themselves, but these settings change at once for everyone, so they keep a button.
  - The shared parts for the next screens are `Ask` (a question before something that cannot be undone), and `Tile`, `Facts`, `Chips` and `Pick` in `web/editor/pill.tsx`.
- Other options: Keep "Page" in the bar and put the action at the top (far from the thumb); a second floating button (two bars at the foot, as Assets had).
- Risk: low. Desktop has no change: the screenshots at 1440 px and 700 px were compared pixel by pixel.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-monitoring · The chart of a phone starts with the 5xx only

- Agent: claude-opus-5-6
- Context: On a phone the Overview of Monitoring has four numbers, the chart, and a row for each page. The approved mock shows only the 5xx in the chart. The desktop shows the 4xx and the 5xx on one scale.
- Decision:
  - The 4xx are off at first, and a tap on "4xx errors" shows them. There are so many more of them that a peak of 5xx was lost.
  - The numbers of the axis have a column of their own and are round. Over the plot, the line went through the lowest one.
  - A release of the chart opens in the drawer. Its card came with a mouse over it, and a finger has none.
  - The change of a number is black, not green or red: on white those colours are less than 4.5:1. An icon with the colour says better or worse, and a word says it to a screen reader. A high 5xx or p95 says "high" in its row and its drawer, with the limits of the desktop.
  - While the same period is read again, the last answer stays, also when the read fails (a toast says so). The skeleton closed the open page each minute. The desktop still shows its skeleton.
  - With no data at all, the screen says so. The blocks hide, and a blank page was left.
  - The controls of Logs are 44 px, because "See logs" goes there. Traffic is as it was.
- Other options: Remove the 4xx from the phone (a person loses them); the whole table in a wide row that scrolls (the columns were out of sight).
- Risk: low.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-experiments-calendar · A half circle sets the share of an experiment, and the month and the list are one screen

- Agent: claude-opus-5-6
- Context: On a phone, the names of the experiments were cut to a few letters by a short slider, and the month needed 700 px. Gimenes approved a mock of both screens, with a gauge for the share.
- Decision:
  - A row opens a drawer. In it a half circle shows who sees the variant (colour) and who sees the original (grey). The buttons −1% and +1% and a number that a person can type are for exact values.
  - Only the white knob turns the half circle. Thus a finger that scrolls over it changes nothing. The share is saved when the finger lets go, not for each step.
  - The half circle is one slider for the keyboard and for a screen reader.
  - Calendar has no switch on a phone. The month fits the width, with a thin bar for each campaign. The list under it has the names, and is what a person taps.
  - The dates use the picker of the phone. A field that is half typed does not clear the date.
  - The drawer ignores taps for 600 ms after it opens, because a double tap on a row would press a button that appears under the finger.
  - A delete does not ask. The bar shows "Undo", because the change is only in the draft.
- Other options: A long slider (Gimenes asked for a gauge); bars with names in the month (too small to read and to tap at 390 px).
- Risk: low. A wide screen keeps its slider, its switch and its month.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · drop-outline · The outline of a file drop is over the whole dialog, not over its list

- Agent: claude-opus-5-6
- Context: The outline of a drop was under the files and the upload bar, and the list cut it. Gimenes asked for an outline that nothing covers or cuts.
- Decision:
  - One piece, `web/editor/ui/file-drop.tsx`, draws the outline in Assets and in the picker of a field. It is the last thing in the box and outside the part that scrolls.
  - In the picker, the box is the dialog. A drop on the title or on "Cancel" also sends the file. Before, the browser opened the file in the place of the editor.
  - The content under the outline is paler while a file is over it.
  - A picture dragged from the page itself is not a file to upload, though Chrome gives it as one. A file that no part of the page takes is stopped: the browser would open it in the place of the editor.
- Other options: A higher `z-index` on the old outline (the list still cuts it).
- Risk: low.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-assets · A replace on a phone is asked by its comparison

- Agent: claude-opus-5-6
- Context: A replaced file changes the live site at once. A delete asks with `Ask`. The replace already has a step where the person compares the two files.
- Decision: On a phone the comparison is a drawer over the file. It says that the live site changes at once, and "Replace" is off until a file is chosen. There is no second question. The drawer of a file also shows its whole address, which the mock does not have: a long name is cut in the title, and a browser can refuse the clipboard.
- Other options: `Ask` after the comparison (two questions for one action); keep the sheet of the desktop (its columns do not fit).
- Risk: low.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-releases · On a phone, a release opens before it can roll back

- Agent: claude-opus-5-6
- Context: In Releases on a phone, a small "Roll back" button was on each row, near the finger that scrolls. The live release looked like the others. Gimenes approved a mock of this screen.
- Decision:
  - The live release is a card at the top. The other releases are rows, in groups by day, with the whole title.
  - A row opens a drawer with the identifier, what is live now, and "Roll back". "Roll back" asks first, as before. "Cancel" goes back to the drawer.
  - If the open release goes live in the meantime, the drawer and the question close.
  - The drawer has no "Roll back" for a release that cannot be read, or for a person without the right to roll back. One line says why. A wide screen shows the button to a person without the right, as before, and the server refuses.
  - If the live release is not in the loaded part of the list, the card shows its identifier.
  - For 600 ms after a question or the drawer of a list closes, the screen and the bar under it ignore a tap in the same place (40 px). A tap in another place counts at once. The panels of the bar (sections, menu, review) do not do this, because people go fast from one to the next. The second tap of a double tap must not press what was under the drawer.
  - At 640 px or less, the status colours of text in light are darker, for the 4.5:1 of WCAG AA. A wide screen keeps its colours, because nobody asked to change the desktop look.
- Other options: "Roll back" on each row with a larger target (still near the finger that scrolls).
- Risk: low. A wide screen has no change.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · fix/links-and-own-drafts · A draft is a person's own when they created it

- Agent: claude-opus-5-6
- Context: The editor took a draft as the person's own when its name started with their prefix. A longer name with the same start is another person's. In an MCP host the prefix is the same word for everyone.
- Decision:
  - The access answer has the person's Studio user id (`userId`, from the app token). A draft whose `createdBy` is that id is theirs, whatever its name is.
  - Only when one of the two ids is not known, the name decides: the prefix, then exactly 8 random characters. Studio's names and ours have this shape. With no email, no name decides.
  - The drafts of Studio's Blog view (`blog-draft-…`) are the person's own, but the editor does not open one by itself, as before.
  - The editor opens by itself only a draft whose name ends in the 8 random characters. A draft with another name (`pr-13`) can be one that an automation made with the person's key. It is in the person's list, and it opens when they pick it.
  - A draft that is already the one used last in a browser still opens, also when it is another person's: nothing says if the person picked it.
- Other options: only the exact shape of the name (two people with the same name at two email domains still look the same); clear every draft used last (people lose the draft that they picked).
- Risk: low. `createdBy` and the token's user id are the same id: Studio has written its `user.id` in both since its first draft (its `routes/cms.ts` and `hosted/app-token.ts`). A person whose account Studio joined to another one can get a new draft; the older one stays in the list.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · fix/links-and-own-drafts · The sign-in keeps the whole address

- Agent: claude-opus-5-6
- Context: The sign-in went back to the home page when the address had characters such as `*`, `,` or `:` in its query, and it lost the `#`.
- Decision:
  - The address is parsed as a browser does, and it must stay on this site. Every character that a browser writes in an address is accepted.
  - An address over 3,800 characters in the login's cookie comes back as its path alone. A browser drops a cookie over 4 KB, and the sign-in fails.
- Other options: keep the address in the page's storage (the Worker's own pages also use this way back); a longer list of allowed characters (the next one is lost again).
- Risk: low.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-content-blog · In Content on a phone, a page opens as itself

- Agent: claude-opus-5-6
- Context: On a phone, Content opened a page as a form, with no view of the page. Its lists, and the lists of Blog, did not look like the lists of the drawers. Gimenes approved a mock, and accepted the recommendation that a page opens on the screen "Page".
- Decision:
  - A tap on a page in Content opens the screen "Page" with the sections of that page in the drawer. A new page opens in the same way.
  - The global SEO, saved blocks and the entries of the other types have no page to show, so they open as a form. A link to a field of a page also opens the form, because the link names a field.
  - Blog has the title of the open record at the top, with the way back and a "⋯" menu. The group of its fields is open.
  - The "⋯" menu of the sections has the link and the JSON of the page, because a tap does not open its form.
  - For 600 ms after a tap opens a drawer or another screen, a second tap in the same place (40 px) does nothing.
  - When a delete worked and only the read of the index after it failed, the delete is not an error.
  - A person who may only read gets no "New" and no "Delete" in Blog, and the fields take nothing. This is also so on a wide screen.
  - If a deleted record was as the live site has it, "Undo" discards the change, so the draft has no change left.
  - On a phone, a deleted record of Blog shows "Undo" in the bar. A wide screen deletes as before.
- Other options: Keep the form in Content and add a "See the page" button (two ways to edit one page on a small screen).
- Risk: low. When a person goes back to Content from the page, Content shows the list that the page was opened from, with its search and its place. A visit to a third screen forgets that place.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · fix/forget-the-old-draft · One check forgets another person's draft that opened by itself

- Agent: claude-opus-5-6
- Context: Before "A draft is a person's own when they created it", a browser could open another person's draft and keep it as the draft used last. It would open there forever.
- Decision:
  - One check for each site in a browser (`oldPick`), the first time that the draft used last is in the list and the person can write. It finds the draft when both user ids are known and different, and the name starts with the person's prefix or with `sites-` (the old rule). The stored name is removed only together with the notice.
  - A draft with edits that are not saved in this browser stays, and a later visit checks again. A browser that cannot keep the mark of the check keeps the draft.
  - A notice says whose draft it was. Its button opens it again, as a pick.
- Other options: ask before the change (one more question for a mistake of ours); forget every draft used last (people lose their pick).
- Risk: low. A person who picked such a draft on purpose sees the notice once.
- Undo: Revert the pull request. The check can be deleted after some months.
- Status: open

### 2026-12-30 · fix/forget-the-old-draft · A draft that cannot be created is tried three times, then waits for the person

- Agent: claude-opus-5-6
- Context: Preview, Content and Settings ask for the person's draft when they open. After a failure they asked again at once, with no pause and no end, and the screen showed only its skeleton.
- Decision:
  - Three tries of the same draft name, 0.5 s and 2 s apart. "Try again" uses that name too. A refusal (4xx, but not 408 or 429) is not tried again.
  - Then the screen shows the reason and "Try again". The screens do not ask again by themselves.
  - The tries stop when the person opens another draft, changes the site or closes the editor.
- Other options: more tries with longer pauses (the person looks at a skeleton for longer).
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · phone-focus-back · A drawer gives the focus back to the button that was pressed

- Agent: claude-opus-5-6
- Context: Safari gives no focus to a button that is tapped or clicked. A drawer or a question that closed gave the focus to the page, not to the button that opened it. A person who uses a keyboard or a screen reader lost their place.
- Decision:
  - The frame of the editor notes the last button or link that was pressed (`web/editor/ui/opener.ts`). A drawer (`PillOver`) or a question (`Ask`) that opens in the next second gives the focus back to it. If there was no press in that second, it gives the focus back to the element that had it.
  - The shared drawer does this. A screen does not have to do it.
  - If the button is gone (its row was deleted), the title of the screen takes the focus.
  - In Hosting, "Cancel" on a question over a form gives the focus back to the field, not to the button that asked.
  - After a "yes", the field does not take the focus. While a form of Hosting saves, its fields are read-only. If not, the text that a person types at that time is lost.
  - The bar is visible at once when a drawer closes, and only its opacity changes slowly. A hidden button cannot take the focus.
- Other options: Give the focus to each button when it is pressed (each screen must do it, and a new screen can forget it).
- Risk: low.

### 2026-12-30 · fix/preview-no-swap-after-own-publish · No HTML swap for the pointer of this tab's own publish

- Agent: claude-opus-5-5
- Context: After each publish of this tab, the store reads the draft again and the preview address gets a new `__draft` pointer. The preview asked the page for an HTML swap (`trigger: "pointer"`). On a site whose draft render is slow just after a publish, many of these swaps hung until the 15 s timeout of the bar, and then the frame loaded again. The swap changes nothing on the screen: live over the emptied draft is what the frame shows.
- Decision:
  - The store records the exact pointer that the read after the publish brings (`ownPublishPointer()`). It records it only when the publish answered `published` with `draftEmptied: true`, and only when the read answered for the draft that is still open. It records nothing after `up-to-date`, a refused or lost publish, or a read that failed.
  - The preview does not swap or load a new address on the same page when all of these are true: its trigger is `pointer`, only the draft version moved (`onlyDraftVersionMoved`), and its version is that recorded pointer, at most 5 s (`OWN_PUBLISH_TRIGGER_MS`) after the record. It only remembers the new address. Each pointer is kept back once.
  - A pointer that `fromSaveNow` gives to a save (`trigger: "save"`) still swaps, also when it is the publish's pointer.
  - The read after the publish now sets the draft only when that draft is still open (before, a late answer could show the previous draft again).
- Other options: A time window after any publish (a review found that a pointer of another person could be kept back when the publish's own pointer was not: `up-to-date`, a failed read, a pointer seen as a save's). Do not read the draft again after a publish (a change in the store, which other parts of the editor read). Put a timeout in the page's swap (blocks; not this repository).
- Risk: medium. If a save of another person lands in the draft between the publish and the read after it, the recorded pointer has it. The preview then shows it only at the next pointer change or reload.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · feat/links-to-a-place · A link names the draft, and another person's draft opens for reading only

- Agent: claude-opus-5-6
- Context: A person could not show a colleague what they were looking at: a link opened the page in the colleague's own draft. Until now a link named no draft. Gimenes reversed that on 2026-12-30.
- Decision:
  - The address has the page, its section, its variant, its real path, the device and the name of the draft. Not the slug and not the preview address: with those, anyone can read the draft with no login.
  - The editor saves by itself. A person who opens a link to look must not change a colleague's draft by accident, so that draft is for reading only until "Edit this draft". The store refuses the writes, not only the buttons.
  - A draft picked in the selector works as before: people already edit one draft together. Only the link starts locked.
  - "Edit this draft" and a pick hold for the tab, also after a reload, until the person opens another draft. A link to the draft used last starts unlocked, with the strip. The link's draft is never the draft used last.
  - A section is named by its place, its type and 32 bits of a hash of its content. The hash finds it after a move while nobody edits it.
- Other options: open the link in the person's own draft (they see another thing); let them edit at once (accidents); a stable id in each section (a change of the site's content).
- Risk: medium. The draft's name is in the address, so in the browser's history; a name gives no access. Two sections of one type that changed places and were edited after the link was made cannot be told apart: the link opens the one in the old place and asks the person to check it.
- Undo: Revert the pull request. Its links then open the page in the person's own draft.
- Status: open

### 2026-12-30 · fix/edit-open-draft-honest-answer · Honest answer, no terminal check on the server

- Agent: claude-opus-5-5
- Context: An agent called `edit_open_draft` from a sandbox terminal in a pipe. No card showed, so nothing was applied, but the answer said "Handed to the deco Editor". Thais approved an honest answer only: no new credential, no relay.
- Decision: The answer of `edit_open_draft` and `read_open_draft` says "Not applied yet" (or "Not read yet") and tells the model to wait for the editor's outcome line. It stays `isError: false`. The server does not try to detect a terminal call: Studio's proxy (`CONNECTION_TOOL_CALL`) sends the same request as a chat call. The rule for the model allows one plain `decocms tools call CONNECTION_TOOL_CALL` command with inline JSON, because Studio shows that command as the tool and its card. It forbids pipes, redirects, heredocs, `-d @file` and scripts.
- Other options: `isError: true` for calls through an OAuth grant (other hosts can possibly show the card, so this can refuse good calls; not verified); a guess from headers or `_meta` (no field tells the paths apart); "never from a terminal" (Studio itself tells sandbox runs to use the plain CLI command, so the two rules would conflict).
- Risk: low
- Undo: revert the commit; the old text of `handoffText` and `readText` comes back.
- Status: open

### 2026-12-30 · perf/section-open-tanstack · A closed block select draws one item

- Agent: claude-opus-5-5
- Context: The select of a union's blocks (a loader or a section field) is a Radix Select. Closed, Radix still draws every item into a detached fragment, to find the label of the selected one. A `Product[]` field of a site with many apps can have hundreds of loaders, so each open of a form drew hundreds of items per field. In a local benchmark, a form with 400 loaders opened in about 48 ms, and in about 12 ms with this change. RUM: `section_open` is about 150 ms on two commerce sites and 15-25 ms on the others; this change is a hypothesis for a part of that gap.
- Decision:
  - `RefSelect` (`fields/any-of-field.tsx`) controls `open`. Closed, it draws only the selected item (the trigger keeps its label). Open, it draws all of them.
  - Only this select changes. The enum and inline union selects have few items.
- Other options: a Combobox that searches (a larger change of the UI); keep the Select and accept the cost.
- Risk: low. A key typed on the closed trigger no longer jumps to an item that starts with it: the trigger opens the list with Enter, Space or an arrow, and the typeahead works in the open list.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · fix/preview-router-refresh-deadline · A router refresh gets 5 s, then the frame reloads

- Agent: claude-opus-5-5
- Context: A page that refreshes through its own router (`STUDIO_PAGE_REFRESH`) can hang. The refresh cannot be cancelled, so the preview stayed at the `started` stage until its 15 s safety net reloaded it. RUM `preview_render` rows with `trigger: save` ended as `timeout` on 4 sites, and people waited 17.5 s to 27 s.
- Decision:
  - The deadline is 5 s (`ROUTER_REFRESH_DEADLINE_MS`). Router refreshes that ended `ok` from 2026-12-29 11:10 UTC (the first row with `swap_mode`) to 2026-12-30 18:25 UTC (735 rows): p50 1.1 s, p90 3.1 s, p95 4.6 s, p99 8.2 s, max 14.6 s. 29 of them (3.9 %) took more than 5 s. A frame reload of those sites takes 1.6 s at p50 (`preview_load` `ok`, 14 days). Thus a refresh that takes more than about 6.6 s ends sooner with the reload, and a hung refresh ends about 10 s sooner. Since 2026-12-28 there were 29 `timeout` rows at the `started` stage, all on sites that use router mode: 15 with `trigger: save` (3 sites) and 14 with `trigger: pointer` (2 sites).
  - Follow-up: an adaptive deadline for each frame (https://github.com/decocms/editor/issues/335). Done in `fix/router-refresh-adaptive-cutoff` (below).
  - At the deadline, the module sends the existing `html-swap:error` with a new optional `reason: "router_refresh_timeout"`. The editor reloads the frame, as for each swap error. The RUM row is `error` with `error_kind: router_refresh_timeout`, and `apply_ms` is the time until the module stopped waiting.
  - A late end or failure of that refresh is ignored: no `end`, no second report.
- Other options: 8 s (only 8 of 735 refreshes cut, but a hung one waits 3 s more); 3 s (cuts 85 of 735, a reload for more than 10 % of the refreshes); a new message type instead of a `reason` (an older editor would not understand it).
- Risk: medium. A refresh that takes from 5 s to about 6.6 s now ends a little later, with a reload, and the page loses its client state (its scroll, for example).
- Undo: Revert the pull request, or set `ROUTER_REFRESH_DEADLINE_MS` to another value.
- Status: open

### 2026-12-30 · fix/phone-preview-tap · The page on screen stays usable during a reload

- Agent: claude-opus-5-6
- Context: A reload loads a second frame behind the page on screen, for up to 15 s. The editor then heard only the second frame: a tap on the page on screen painted its section but opened no form. The second frame was also on top (transparent, with no pointer events). In Chromium, a touch swipe sometimes scrolled that hidden frame. Both defects are older than today. The 5 s deadline of a router refresh (#333) made this reload start on sites whose refresh takes from 5 s to 15 s.
- Decision:
  - The channel also hears `wireframe:select` and `wireframe:link` from the page on screen, at the origin where its wireframe loaded. The wireframe messages of the editor go to both pages. Only the newest document gets the scroll to the section of a link, and only that document says that it landed.
  - The second frame is under the page on screen (`-z-10`).
- Other options: revert #333 (a hung refresh waits 15 s again, and the reload after it has the same defects); `visibility: hidden` on the second frame (it also corrected the scroll, but the browser can skip its drawing until it comes on screen).
  - Only a page on screen that was loaded for the open page (the same block and the same path, kept with the frame) is heard. When another page opens, the old one gets `wireframe:deactivate`.
  - After a delete, a move or another variant, the old document can have another section at the same index. A pick from it is dropped when its `manifestKey` is not one of the keys of the open section with that index. `wireframe:link` now has that key too.
- Known limit: two sections of the same type have the same key. During a reload after such a change, a tap on one of them can open the other one.
- Risk: medium, only while a frame loads.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · feat/releases-table · Releases on a wide screen is Studio's table

- Agent: claude-opus-5-5
- Context: The product owner designed Studio's Releases tab (decocms/studio#8550): one table (Release, Who and when, Status) whose rows open in place. On v8 sites the editor's Releases shows instead, and it was a day-grouped timeline. She asked that the editor's screen be her design. Inside Studio, the editor shows no section navigation, so Releases was reachable there only on a phone.
- Decision:
  - A wide screen shows her table in a card, newest first: a dot and the title (the first line of the message), the author's name and a relative time, a Status column, and the action. A row opens in place to its note (the other lines of the message, or "No note beyond the title."), who published it with the day, time and origin, and "Same content as the release from …" for a release made from another one, which opens that one.
  - The editor keeps its own words where they differ from hers: "Live" (not "Latest") and "Roll back" (not "Make current"). The rollback question, its text, its wait before a yes counts, the call and what happens after it do not change. Thus the safety path and its tests stay the same. Her column names, "Note", "Published by", "No note beyond the title.", "Same content as …" and her empty state text are copied, in English and Portuguese.
  - The rows keep their order, newest first. The live release is not moved to the top: after a rollback it can be an older row, with the green dot and the Live badge. When the live release is not in the loaded part of the list, a line above the table names its identifier.
  - On a wide screen, a person without the right to roll back sees no "Roll back" button, and an open row says why. Before, the button showed and the server refused (entry "phone-releases").
  - Not copied: "Preview this version" (the editor has no link to a release's preview) and a date for an unreadable release (its row shows only that it cannot be read).
  - A phone keeps the card, the day groups and the drawer.
  - The draft bar's menu has "Releases" in every section that has a draft bar. Where the page has no section navigation (the MCP app inside Studio, wider than a phone), Releases has "Back", which goes to the section it was opened from.
- Other options: the live release pinned on top (her design has no such row; it breaks the order of the table); her words "Latest" and "Make current" (the editor's question and toasts say "live" and "roll back"; mixing them on one screen confuses); a link in the header of each section instead of the menu (more places change).
- Risk: low. The rollback path does not change; only the layout of a wide screen and one menu item are new.
- Undo: Revert the pull request.
- Status: open

### 2026-12-30 · feat/releases-table · Each release says what it changed, from its index

- Agent: claude-opus-5-5
- Context: The product owner chose proposal B (Studio's table, Roll back on hover; later widened to fill the section, as she found the 1040 px column floating) and asked that each release say, for the person who runs the site, what changed. A release's record has only its author, origin, date and message; most messages say little ("Fix typo on home").
- Decision:
  - What changed is computed, not written: a release's `index.json` (block name → content hash, with type and path) is compared with the index of the release before it (`meta.previous`). Every release has both, old ones too, so nothing changes in publish and nothing has to be backfilled. The bodies of at most 8 changed entries are read (pages first), so a changed page names the sections it changed, added and removed (a multivariate page's variants and lazy wrappers opened) and says when its SEO or its other settings changed. At most 40 changes are listed; the rest are counted.
  - The Worker computes it (`GET releases/:id/changes`, the tool `release_changes`, `editor:site.read`), not the site's object: it only reads immutable objects (through the delivery CDN first), and it stays off the queue of the site's writes. A release never changes, so the answer is kept per isolate and in the colo's cache by release id. The table asks only for the rows on screen (and an open row), three at a time.
  - The row's line is the summary ("Home: Hero Banner and SEO · Footer", "1 new page: /chuva", "First version of the site"); a rollback's line is "Same content as <title>". Until the summary is known, or when it can't be read, the line is the note's first line. An open row lists "What changed" above the note.
  - Roll back shows on hover and when the focus is in the row (Tab reaches it), and always on touch screens and below 1024 px. Not copied from the mockup: the origin filter, the count of releases, "Preview this version" and the short id.
- Other options: write a change summary into the release's message at publish time (only new releases would have it, and the publish path would change); compute it in the browser from `changes.list` (only works for a draft, not for a release).
- Risk: low. Reads only; a failed read shows the note as before.
- Undo: Revert the commit.
- Status: open

### 2026-12-31 · fix/preview-no-channel-retry · A page that loads without connecting is loaded again once

- Agent: claude-opus-5-5
- Context: RUM `preview_load` on 30/12/2026 had 4 `no_channel` rows across 2 sites. Those pages answered in 0.3–0.7 s, faster than the same tabs' successful loads, which points to a transient error page or a draft preview still starting. One reload usually connected, but the person saw "The page did not connect to the editor" first.
- Decision:
  - The first time the shown frame of a target (the preview's site and page path, the draft pointer's location, the draft name; not the draft version or the variants) loads without `deco:ready` within the grace, the preview waits 2 s (`PREVIEW_AUTO_RETRY_MS`) and runs the same reload as "Try again", with no message. A late `deco:ready` in those 2 s cancels it. Only if the reloaded page is silent too does the message show. At most one automatic retry per target; a new target gets its own. Manual "Try again" is not limited and does not reset it.
  - A page that never loads (the 15 s "did not respond") is not retried by itself: that is a hung server, and the 2026-12-28 entry chose no automatic retry there.
  - RUM: the silent load keeps its `error` / `no_channel` row. The retried load is a new `preview_load` row with `retried: true` (a new schema prop, boolean); its duration starts at the retry. So one mount of the preview can have two rows; count `retried` rows apart.
- Other options: retry at once after the grace (the 2 s gives a draft preview that is still starting time to come up); no new row (the outcome of the retry would be invisible in RUM); a retry on the timeout path too.
- Risk: low. A site that never connects shows the message 2 s plus one load later than before, and gets one more request.
- Undo: Revert the pull request.
- Status: open

### 2026-12-31 · fix/router-refresh-adaptive-cutoff · The router refresh's deadline follows the page's own refreshes

- Agent: claude-opus-5-5
- Context: #333 (`fix/preview-router-refresh-deadline`, above) gave a router refresh a fixed 5 s. RUM of its first 24 h: `preview_render` failures 3.9 % → 3.3 %, pointer failures after a publish 10 → 0, mean render 1.75 s → 1.6 s. But all 3 `router_refresh_timeout` rows were on sites whose refreshes are slow, not hung: on one, the refreshes that ended in the same session took 3.7-5.0 s (mean 3.8 s), and the one cut would have ended at about 5.75 s. The reload after it took longer than the refresh.
- Decision:
  - The deadline of a refresh is `routerDeadlineMs`: 5 s (`ROUTER_REFRESH_DEADLINE_MS`) when the document has no refresh that ended, else 2× (`ROUTER_REFRESH_DEADLINE_FACTOR`) the slowest of its last 5 (`ROUTER_REFRESH_HISTORY`) that ended, from 5 s to 12 s (`ROUTER_REFRESH_DEADLINE_MAX_MS`). For the site above: 10 s.
  - The history lives in the html-swap module of the page, so it covers one document: a frame load (a reload, another page or site) starts it again at 5 s. A refresh that was cut, or that failed, does not count.
  - The slowest, not a percentile: with 5 values a percentile is the slowest or close to it, and a cut slow refresh costs more (a reload, client state lost) than a hung one that waits a few more seconds.
  - 12 s, not 15 s: Studio's safety net (`PREVIEW_BUSY_TIMEOUT_MS`, 15 s) starts at the save, before the refresh. Under it, a hung refresh still ends as `router_refresh_timeout` with an at-once reload, not as a `timeout`.
  - Each router swap sends its deadline in `timing.cutoff_ms`; `preview_render` has it as the RUM prop `cutoff_ms`.
- Other options: a fixed 8 s (#333's option; it cuts hung refreshes later on every site); keep the history in the editor and send the deadline with `html-swap:refresh` (it would survive a reload, but changes the message and needs a new module and a new editor together).
- Risk: low. With no history nothing changes. A hung refresh on a slow site now waits up to 2× its slow refreshes (at most 12 s) before the reload.
- Undo: Revert the pull request, or set `ROUTER_REFRESH_DEADLINE_FACTOR` to 0 (the fixed 5 s of #333).
- Status: open
