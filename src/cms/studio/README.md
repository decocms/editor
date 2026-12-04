# Studio's hosted CMS code (vendored)

Copied from decocms/studio `cdbe096` (2026-12-04), `apps/api/src/hosted/`: `block-meta.ts`, `block-version.ts`, `canonical.ts`, `cms-drafts.ts`, `cms-release.ts`, `cms-rpc.ts`, `cms-storage.ts`, `delivery-store.ts`, `revision-id.ts`, `save-guards.ts`.

Changes, and only these:

- Imports: `@decocms/blocks/protocol(/server)` is `@decocms/blocks-npm/protocol(/server)` (the npm package, 8.8.0 as Studio pins it; `@decocms/blocks/protocol` is the web shim here), and the Studio modules outside `hosted/` come from `shared.ts`.
- `delivery-store.ts`: no S3 client and no settings (no key prefix, the public origin is delivery.decocms.com). The store is `../r2-store.ts`.
- `cms-drafts.ts`: no `createCmsDrafts` (the drafts table is Postgres: Studio's routes).

Studio's tests for these files are in `test/cms/` (`cms-storage.test.ts`, `cms-drafts.test.ts`). To update: copy the files again from a newer commit, redo the changes above, run `bun test test/cms`.
