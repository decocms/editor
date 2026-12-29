# Studio's hosted CMS code (vendored)

Copied from decocms/studio `cfb1d11` (2026-12-04; no change in `apps/api/src/hosted/` or `routes/cms.ts` since `cdbe096`):

- `apps/api/src/hosted/`: `block-meta.ts`, `block-version.ts`, `canonical.ts`, `cms-drafts.ts`, `cms-publish.ts`, `cms-release.ts`, `cms-releases.ts`, `cms-rpc.ts`, `cms-storage.ts`, `delivery-purge.ts`, `delivery-store.ts`, `preview-hosts.ts`, `revision-id.ts`, `save-guards.ts`, `via.ts`.
- `apps/api/src/api/routes/cms.ts` as `routes-cms.ts`.
- `shared.ts`: the few Studio modules outside these files that they import (its header lists them), copied unchanged.

Changes, and only these:

- Imports: `@decocms/blocks/protocol(/server)` is `@decocms/blocks-npm/protocol(/server)` (the npm package, 8.8.0 as Studio pins it; `@decocms/blocks/protocol` is the web shim here); `@/hosted/*` is `./*`; the other Studio modules come from `shared.ts`.
- `delivery-store.ts`: no S3 client and no settings (no key prefix, the public origin is delivery.decocms.com). The store is `../r2-store.ts`.
- `delivery-purge.ts`: no `deliveryPurge()` (it read Studio's settings); `createDeliveryPurge` gets the editor's secret and var (`../site-object.ts`).
- `preview-hosts.ts`: no `decoSiteDomains` (Supabase); `sitePreviewHosts` always gets `domains` (the editor's union of the site's deco.cx domains and the live `previewHosts`).
- `preview-hosts.ts` also has `isHostPattern`, and a failed read of `domains` fails the publish (Studio goes on without them, which would remove the drafts' hosts).
- `cms-publish.ts`: `previewHosts` can be a function, called in each attempt after the read of `latest.json`, with that read (`routes-cms.ts` `publishDeps` gives one; `preview-hosts.ts` `SiteDomainsReader` takes the read as `live`, so the editor's reader does not read latest.json again: the attempt's `If-Match` is on that read, so when the write lands latest.json still is those bytes).
- `cms-publish.ts`, the order of a publish's bucket calls (the steps in its header say which): the block objects (step 3) and the draft markers (step 8) are written in parallel (bounded); the reads of latest.json and of the draft (steps 1, 2) run at once; the block objects, the revision's `index.json` and the preview hosts' read run at once, then `meta.json`, then latest.json; the purge (step 7) runs with step 8, whose draft index write is `If-Match` the index read in step 2 (read again only on a 412). Every object the revision's `meta.json` or latest.json names still lands before them, and latest.json is still the only commit. Step 2 reads the draft with `likely` = the names this isolate last saw its index list (`cms-drafts.ts` `knownDraftNames`): the files go out with the index and latest.json. On a conflict, the bodies it carries and the release's meta are read at once (one read per hash), then taken in order.
- `cms-release.ts`: `writeRevisionIndex` and `writeRevisionMeta`, the two halves of `writeRevision` (unchanged), for that order.
- `cms-release.ts`: `LiveRelease.hostsListed` (does `latest.json` hold a `previewHosts` list?), and `bodyCacheBytes()` (the size of the body cache, for the site object's Server-Timing).
- `cms-drafts.ts`: `readDraftState` takes `likely`, the names the caller expects the index to list: their files are read with the index (then only a listed name it missed), and the answer is the plain read's. `readDraftIndex` and `updateDraftIndex` note the names they read or wrote per (site, slug) in this isolate (`knownDraftNames`, bounded), a publish's `likely`.
- `cms-storage.ts`, the reads of a request (a save batch: `blocks.apply`, `changes.list`, `cms.draft`): the draft is read with `likely` = the names the request last read or wrote in its index; `base()` starts the draft read that the snapshot after it takes (`changes.*` call one, then the other), so it goes out with latest.json; `pointerState()` (`cms.draft`) takes a latest.json read begun after the request's last commit instead of reading it again (still fresh in a request that did not write, or whose read came before its write).
- `via.ts`: `StudioContext` is the one field it reads (`shared.ts`).
- `routes-cms.ts`: `gates()` takes its verdict from an injected `options.gate` (the editor's Worker asks Studio for each check over HTTP, `../direct.ts`), then does what Studio's gates do after the checks (503 when `buckets()` is null, the context, `createCmsDrafts`). `draftTable`, `siteDomains` and `gate` are required options. The routes `PUT schema` (the editor's own `push_schema` tool replaces it, `../direct.ts`), `GET/POST site-tokens` and their helpers (`admitToOrganization`, `cmsPermission`, `siteTokens`) are removed: they stay Studio's. Every route handler is Studio's, unchanged. `cmsError` answers an unknown error with `{ error, code: "internal" }` and keeps the details in the log (Studio sends the error's message).

## Tests

Studio's tests for these files are in `test/cms/`: `cms-storage`, `cms-drafts`, `cms-publish`, `cms-releases`, `delivery-purge`, `preview-hosts`, and the route tests `cms.test.ts` and `cms-lifecycle.test.ts` over `cms-test-app.ts`, with the helpers `cms-test-helpers.ts` (`memoryDraftTable`) and `hosted-test-helpers.ts` (`purge`, `failPurge`). Changes: imports; `cms-test-app.ts` replaces Studio's gates with a stub `gate`, so `cms.test.ts` leaves out the cases of Studio's gate order (plan, project scope, org block, API key allowlist, `cmsPermission`) and of the removed routes (schema push, site tokens); `cms-lifecycle.test.ts` puts the schema into the bucket instead of the schema push, has no GitHub module to switch off, and waits 2 ms between its two publishes (revision ids sort by millisecond); `hosted-test-helpers.ts` has no `memoryKv`.

## To vendor again

1. Check what changed: `git log cfb1d11..main -- apps/api/src/hosted apps/api/src/api/routes/cms.ts packages/shared/src/{release-notes,deco-site-production-url,editor-v8}.ts apps/api/src/storage/ports.ts` in decocms/studio.
2. Copy the files above again (and their tests and helpers into `test/cms/`).
3. Redo the changes above (in `routes-cms.ts`, keep the editor's `gates()` and `CmsRoutesOptions`; take every route handler from Studio as it is). Check with `diff` that the rest is Studio's.
4. Change the commit in this README and in `docs/architecture.md`.
5. Run `bun run check` and `bun test`.
