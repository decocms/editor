# Studio editor code (vendored)

Copied **unchanged** from decocms/studio `origin/main` (2026-11-27):

- `components/sections-editor/**`: Studio's blocks form (`schema-form.tsx` and everything it imports: fields/*, rich text toolbar, matcher and variant editors, named rules, breadcrumbs, schema resolution, page types, defaults).
- `components/experiments/split-donut.tsx`, `components/sandbox/content/{redirect-data,content-types,content-types-sidebar,cms-settings}.ts(x)`, `lib/{dnd-drop-animation,localstorage-keys,safe-image-url}.ts`, `cms/block-body.ts`.
- `studio-modules/{channel,messages,wireframe,html-swap}.ts` and `components/sandbox/preview/{studio-channel-host,section-alignment,section-candidates}.ts` (2026-11-28): the Studio channel's host and the two modules a framed v8 page imports (built by `scripts/build.ts` into `dist/studio-modules/v1/<name>.js`).
- `i18n/en/{sections-editor,experiments}.ts`, `i18n/interpolate.ts`, `i18n/locale.ts` (the form's English strings).
- `shared/*` from `packages/shared/src` (imported as `@decocms/shared/...`): `blocks-major.ts`, `decofile/*`, `deco-site-production-url.ts`, `utils/slugify.ts`.

Newer copies than the date above:

- `components/sections-editor/schema-form-breadcrumb.ts` (2026-12-16): decocms/studio#8947 and decocms/studio#8968.

Parts of newer Studio changes:

- `components/sections-editor/object-field-expansion.tsx` and the `expansion` prop of `schema-form.tsx`: decocms/studio#8719.
- `components/sections-editor/field-deep-link.ts` (unchanged), `content-link.tsx` (without Studio's router-based `useContentLink`: links are built in `web/editor/content-link.tsx`, and copied with `lib/copy-text.ts`, which also works in a host's frame; its message says that the link opens this draft), the `data-field-path` wrapper and gutter link button in `schema-form.tsx`, `initialExpanded` in `object-field-expansion.tsx` and `onCopyLink` in `section-list.tsx`: decocms/studio#8721 and #8724.
- `readOnly` in `section-list.tsx` is ours (deco Editor's view-only mode). `markOf` (and `mark`) in it is ours too: who else is in a section.
- `AnyOfField` in `fields/any-of-field.tsx` is ours: it always goes through `ConnectedAnyOfField`, also without a `sandbox`. Studio uses it only with a sandbox, and this editor has none, so a field bound to a saved block opened its index stub (empty fields). Now `CmsBlockBoundary` loads the body first.
- `focused: compact` on the item editor of `fields/array-field.tsx` (an open item of a `Section[]` list shows its props, not a "Section" row that opens another one): the same change as decocms/studio#9097.
- In `named-rule-picker.ts`, `localInputToIso` refuses a year before 1000. This is ours: a date field gives the year 2 while a person types 2026.
- `hooks/use-stable-callback.ts`, and `SchemaFormFields` and `SchemaFormField` in `schema-form.tsx`: decocms/studio#8882. Here `SchemaFormField` has an explicit `memo`, because this repository has no React Compiler.

To update: copy the same files again from a newer commit (the import closure of `schema-form.tsx`), keep the shims, run `bun run check`.

## Shims (ours)

Studio app modules the form imports, replaced by small modules at the same path (each starts with `// SHIM (deco Editor)`). They adapt the form to deco Editor' editor through `web/editor/form-host.tsx` and `web/editor/assets.tsx`:

| Path | What it does here |
|---|---|
| `i18n/use-t.ts` | the interface's two languages, English and pt-BR, from `web/i18n/locale-store.ts`; also `tr` (outside components), `trn` (plurals), `localeTag` and `decimal` |
| `i18n/en/index.ts`, `i18n/pt-br/index.ts` | the namespaces of the copied code and the editor's own texts (`web/i18n/{en,pt-br}.ts`) |
| `i18n/pt-br/{sections-editor,experiments,content-types,cms-settings}.ts` | Studio's Portuguese for the keys of the English files here, with "experimento" for "teste A/B"; our own text for the keys that only this copy has |
| `hooks/use-new-blocks-editor.ts` | always the new editor (Studio's choice for every v8 site) |
| `hooks/use-preferences.ts` | `readLanguage()` → the interface's language |
| `hooks/use-public-config.ts` | no Google Maps key (map field uses its inputs) |
| `hooks/use-local-storage.ts` | plain `localStorage` state, no react-query |
| `components/file-picker/file-picker-dialog.tsx` | deco Editor' `AssetPicker`; the field gives it the upload |
| `cms/use-asset-upload.ts` | no `deco serve` and no uploads; `/assets/...` paths load from the site's origin |
| `cms/use-content-backend.ts` | always the hosted protocol backend |
| `cms/hosted-content.ts` | re-exports the stub helpers of `block-body.ts` |
| `cms/block-boundary.tsx` | loads saved blocks (index stubs) through the editor, spinner meanwhile |
| `lib/query-keys.ts` | only the two keys the form uses |
| `sdk/index.ts`, `sdk/hooks/use-virtual-mcp.ts`, `sdk/sandbox-url.ts` | project metadata the form reads; no sandboxes |
| `components/agent-icon.tsx` | matcher icons only, instead of `import *` of all @untitledui/icons (~650 KB) |
| `augment.d.ts` | the tiptap Highlight command types |

Edited copies (keep these changes when you copy the files again):

- `components/sections-editor/inline-breadcrumb.tsx`: the back arrow goes up one level of the trail, not to the top (Gimenes, deco.chat message 4595).
- `components/sections-editor/fields/any-of-field.tsx`: `RefSelect`, the select of a union's blocks. Closed, it draws only the selected item; open, all of them (a closed Radix Select draws every item, and a union can have hundreds).
- `components/sections-editor/fields/rich-text-field.tsx`: the editable area has the field's `id` (`path`), so the form gives the focus and the caret back to it after a merge with someone else's change (`web/editor/form-panel.tsx`).

- `studio-modules/{messages,wireframe}.ts`, `components/sandbox/preview/studio-channel-host.ts`: the `wireframe:link` message (a clicked link is reported, so the editor opens that page). In `messages.ts` and `wireframe.ts` also `wireframe:outlines` and `wireframe:inset`, for the editor on a phone.
- `components/sections-editor/sections-editor-panels.tsx`: the error of a page's path has `role="alert"` (the phone's pill does not close over it).
- `components/sections-editor/add-section-modal.tsx`: the `frame` prop shows its search and its grid in another frame than the dialog (the phone's pill), in two columns.
- `lib/grip-sort.tsx` is ours: how a list is sorted on a phone, with a grip on each row. dnd-kit stays on desktop.
- `components/sections-editor/section-variant-list.tsx`, `fields/array-field.tsx`, `fields/array-row.tsx`: on a phone (`useSortHost()` is not null), a row has that grip, no dnd-kit listener, and "Up" and "Down" in its menu. `editor-list-row.tsx`: `EditorRowMoves`, `PHONE_MENU_ITEM`, `phoneRow`; on a phone its menu button is 44 px and always in sight, and a row scrolls with a swipe.
- `studio-modules/wireframe.ts`: the scroll offset is held while a save refreshes the page, and kept fresh while the page is open; a refresh during a `wireframe:scroll-to` keeps that section as the destination instead of the offset halfway there.
- `studio-modules/{messages,wireframe}.ts`: `flash` in `wireframe:scroll-to` is for a link to a section. It outlines the section for 2 seconds. `studio-modules/landing.ts` (ours) goes to the section again when the page puts itself back at its top while it loads, for 10 seconds or until the person uses the page. Then the page says `wireframe:landed`, which `studio-channel-host.ts` passes on.
- `studio-modules/wireframe.ts`: while active, each aligned section has `data-deco-section-index="<i>"` (`tagSections`), for the edit inside the preview (`web/editor/preview-edit-protocol.ts`). The tags are set again after an alignment, an HTML swap and a DOM change (next frame), and removed on deactivate.
- `studio-modules/wireframe.ts`: the hover outline and its badge are children of `<html>`, not `<body>`. A site that zooms its body (CSS `zoom`) does not scale the outline a second time. The section's rect goes to viewport pixels for both kinds of zoom: a hidden probe tells if `getBoundingClientRect()` includes zoom (Chrome 128+, Firefox) or not (older WebKit), and else the rect is multiplied by the zoom of the section and its ancestors. The lengths are divided by `<html>`'s zoom. Then the outline is measured once, and an offset or scale that is left is corrected by the measured ratio.
- `components/sections-editor/section-required-status.ts`: the warning of a section row follows saved blocks and lazy wrappers to the real section, and `unloadedSectionBlock` names the saved block that is not loaded on that way (the list loads it, `web/editor/list-blocks.ts`).
- `components/sections-editor/resolve-schema.ts`: our `enumNames`, the memo of `buildProperty`, with the cycle guards of decocms/studio#8887, and the `widget` key (`@widget <name>` of the field, of its `$ref` type, or of the one branch of `T | null`).
- `components/sections-editor/schema-form.tsx`: `renderField` shows `SiteWidgetField` (`web/editor/site-widget-field.tsx`) for a field with a valid `widget` when `previewBaseUrl` is set, before the `inline-union` and format checks.
- `components/sections-editor/{format-matcher.ts,matcher-picker.tsx,section-variant-list.tsx}`, `components/sections-editor/fields/multivariate-field-wrapper.tsx`: the `never` rule reads "Never" (not "Hidden"), and a renamed variant also shows what its rule does.
- `components/sections-editor/fields/{image-field,file-field,media-transform-controls,media-filename}.ts(x)`, with the new `media-actions.tsx`, `use-media-picker.ts` and `lib/copy-text.ts`, and `i18n/en/sections-editor.ts` (`mediaActions.*`): no URL input in the form. The actions (replace, copy URL, options, remove) are over the preview, and the URL is in the picker dialog. `click-to-replace-overlay.tsx` is deleted. Files dropped on a field upload in the picker dialog. `use-image-upload.ts`, `resolve-target-config-id.ts` and the `deco serve` upload and file dialog are deleted.

- `shims/blocks-protocol.ts` (SHIM): `@decocms/blocks/protocol` (tsconfig path), only `Change` (ours) and `spellingKey`.
- `i18n/en/content-types.ts` (SHIM): Studio's English strings for the Content types sidebar.
- `components/settings/settings-section.tsx`, `components/sandbox/content/blog/save-status.tsx` (2026-12-07): the pieces of Studio's Settings page (`cms-settings-page.tsx`, ported to `web/editor/cms-settings-page.tsx`: same page, the editor's draft autosave instead of `useDebouncedSaveBlock`).
- `i18n/en/cms-settings.ts` (SHIM): Studio's English strings for the Settings page and the save status.

Studio code used outside `web/studio`:

- `web/editor/conflict-preview.ts`: the value previews and the word diff of Studio's `form-conflict.ts`, unchanged. `web/editor/conflict-dialog.tsx` adapts `form-conflict-dialog.tsx` (decocms/studio#7918, #8074, #8252).
