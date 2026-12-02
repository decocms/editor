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

### 2026-12-02 · feat/local-backend · Local backend for legacy sites, against rule 5

- Agent: claude-fable-5-2
- Context: A human asked for a prototype that edits a legacy (v7) site from a local checkout, in a branch. `AGENTS.md` rule 5 says the scope is v8 only, and rule 1 allows tests only on `demo-storefront`.
- Decision: Add the prototype as a separate server entry (`src/local.ts`, `src/local-cms.ts`) and a `local` host kind. The Worker path does not change. The test ran on a local checkout of a public template site, with its dev server on loopback; no hosted site was opened.
- Other options: Change the Worker to serve legacy sites (not selected: it changes the hosted path). A separate repository (not selected: the prototype must reuse this UI).
- Risk: medium
- Undo: Delete the branch. Nothing was pushed or deployed.
- Status: open

### 2026-12-02 · feat/local-backend · Own file layer, not `@decocms/blocks` storage

- Agent: claude-fable-5-2
- Context: The local backend needs atomic writes, git blob hashes and the `HEAD` base for files in `.deco/blocks`.
- Decision: Write that small layer in `src/local-cms.ts` with `node:fs` and the `git` command.
- Other options: Add `@decocms/blocks` as a dependency for `protocol/storage/fs` (not selected: a new dependency for approximately 100 lines, and legacy files need their own JSON style kept).
- Risk: low
- Undo: Replace `LocalBlocks` with the package's storage.
- Status: open

### 2026-12-02 · feat/local-backend · Preview mode found by one request

- Agent: claude-fable-5-2
- Context: Only newer runtimes of legacy sites have the draft pull (`?__draft=`). Older ones show an edit only after the dev server reads the files again.
- Decision: In `auto` mode the server sends one request with a draft pointer to the site and looks if the runtime asked `/decofile`. If not, it uses the reload mode. `EDITOR_PREVIEW_MODE` overrides the result.
- Other options: Compare the runtime version from `/live/_meta` (not selected: the first version with the draft pull on local hosts is not recorded here). Reload mode only (not selected: the draft pull shows a save without a wait for the file watcher).
- Risk: low
- Undo: Set `EDITOR_PREVIEW_MODE=reload`, or remove `probeDraft`.
- Status: open

### 2026-12-02 · feat/local-backend · Executable of the local backend: one pack file, no signature

- Agent: claude-fable-5-2
- Context: A human asked for one executable for each target (`bun build --compile`) with the built app inside, for a person who has no Bun and no clone.
- Decision: `scripts/build-local.ts` writes every file of `dist/` (13 MB of Monaco too) into one pack file and embeds it. The entry file is made at build time in `out/local/`, so the type check needs no built file. macOS files get an ad hoc signature (`codesign --sign -`), because `codesign -v` refuses the file that Bun writes. If the dev server of the site does not answer, the command shows a warning and continues.
- Other options: One embedded import for each file (not selected: 113 imports, and the loader of each file type can change the bytes). Leave Monaco out (not selected: the JSON view fails without it, and the file is 77 MB or more with Bun in any case). Stop if the dev server does not answer (not selected: the person can start the two programs in any order).
- Risk: low
- Undo: Remove `src/local-cli.ts`, `scripts/build-local.ts`, the `build:local` script and `LocalConfig.assets`.
- Status: open
