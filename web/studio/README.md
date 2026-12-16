# Studio editor code (vendored)

Copied **unchanged** from decocms/studio `origin/main` (2026-11-27):

- `components/sections-editor/**`: Studio's blocks form (`schema-form.tsx` and everything it imports: fields/*, rich text toolbar, matcher and variant editors, named rules, breadcrumbs, schema resolution, page types, defaults).
- `components/experiments/split-donut.tsx`, `components/file-picker/match-site-slug-config.ts`, `components/sandbox/content/{redirect-data,content-types,content-types-sidebar,cms-settings}.ts(x)`, `lib/{dnd-drop-animation,localstorage-keys,safe-image-url}.ts`, `cms/block-body.ts`.
- `studio-modules/{channel,messages,wireframe,html-swap}.ts` and `components/sandbox/preview/{studio-channel-host,section-alignment,section-candidates}.ts` (2026-11-28): the Studio channel's host and the two modules a framed v8 page imports (built by `scripts/build.ts` into `dist/studio-modules/v1/<name>.js`).
- `i18n/en/{sections-editor,experiments}.ts`, `i18n/interpolate.ts`, `i18n/locale.ts` (the form's English strings).
- `shared/*` from `packages/shared/src` (imported as `@decocms/shared/...`): `blocks-major.ts`, `decofile/*`, `deco-site-production-url.ts`, `utils/slugify.ts`.

Parts of newer Studio changes:

- `components/sections-editor/object-field-expansion.tsx` and the `expansion` prop of `schema-form.tsx`: decocms/studio#8719.
- `hooks/use-stable-callback.ts`, and `SchemaFormFields` and `SchemaFormField` in `schema-form.tsx`: decocms/studio#8882. Here `SchemaFormField` has an explicit `memo`, because this repository has no React Compiler.

To update: copy the same files again from a newer commit (the import closure of `schema-form.tsx`), keep the shims, run `bun run check`.

## Shims (ours)

Studio app modules the form imports, replaced by small modules at the same path (each starts with `// SHIM (deco Editor)`). They adapt the form to deco Editor' editor through `web/editor/form-host.tsx` and `web/editor/assets.tsx`:

| Path | What it does here |
|---|---|
| `i18n/use-t.ts`, `i18n/en/index.ts` | English only, the form's two namespaces |
| `hooks/use-new-blocks-editor.ts` | always the new editor (Studio's choice for every v8 site) |
| `hooks/use-preferences.ts` | `readLanguage()` → `en` |
| `hooks/use-public-config.ts` | no Google Maps key (map field uses its inputs) |
| `hooks/use-local-storage.ts` | plain `localStorage` state, no react-query |
| `hooks/use-file-configs.ts`, `hooks/use-file-picker.ts` | one storage, the site's (`site`); uploads through deco Editor' assets API |
| `components/file-picker/file-picker-dialog.tsx` | deco Editor' `AssetPicker` |
| `cms/use-asset-upload.ts` | no `deco serve`; `/assets/...` paths load from the site's origin |
| `cms/use-content-backend.ts` | always the hosted protocol backend |
| `cms/hosted-content.ts` | re-exports the stub helpers of `block-body.ts` |
| `cms/block-boundary.tsx` | loads saved blocks (index stubs) through the editor, spinner meanwhile |
| `lib/query-keys.ts` | only the two keys the form uses |
| `sdk/index.ts`, `sdk/hooks/use-virtual-mcp.ts`, `sdk/sandbox-url.ts` | project metadata the form reads (`assetStorageConfigId: "site"`); no sandboxes |
| `components/agent-icon.tsx` | matcher icons only, instead of `import *` of all @untitledui/icons (~650 KB) |
| `augment.d.ts` | the tiptap Highlight command types |

Edited copies (keep these changes when you copy the files again):

- `studio-modules/{messages,wireframe}.ts`, `components/sandbox/preview/studio-channel-host.ts`: the `wireframe:link` message (a clicked link is reported, so the editor opens that page).
- `components/sections-editor/section-required-status.ts`: the warning of a section row follows saved blocks and lazy wrappers to the real section, and `unloadedSectionBlock` names the saved block that is not loaded on that way (the list loads it, `web/editor/list-blocks.ts`).
- `components/sections-editor/{format-matcher.ts,matcher-picker.tsx,section-variant-list.tsx}`, `components/sections-editor/fields/multivariate-field-wrapper.tsx`: the `never` rule reads "Never" (not "Hidden"), and a renamed variant also shows what its rule does.
- `components/sections-editor/fields/{image-field,file-field,media-transform-controls,media-filename}.ts(x)`, with the new `media-actions.tsx`, `uploading-overlay.tsx` and `lib/copy-text.ts`, and `i18n/en/sections-editor.ts` (`mediaActions.*`): no URL input in the form. The actions (replace, copy URL, options, remove) are over the preview, and the URL is in the picker dialog. `click-to-replace-overlay.tsx` is deleted. The `deco serve` file dialog is gone from the two fields (a drop still uses `useServeAssetUpload`).

- `shims/blocks-protocol.ts` (SHIM): `@decocms/blocks/protocol` (tsconfig path), only `Change` (ours) and `spellingKey`.
- `i18n/en/content-types.ts` (SHIM): Studio's English strings for the Content types sidebar.
- `components/settings/settings-section.tsx`, `components/sandbox/content/blog/save-status.tsx` (2026-12-07): the pieces of Studio's Settings page (`cms-settings-page.tsx`, ported to `web/editor/cms-settings-page.tsx`: same page, the editor's draft autosave instead of `useDebouncedSaveBlock`).
- `i18n/en/cms-settings.ts` (SHIM): Studio's English strings for the Settings page and the save status.
