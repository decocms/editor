# Studio UI kit (vendored)

Copied from decocms/studio `packages/ui/src` at commit c6471c18b3 (2026-11-27), without stories and tests (AGENTS.md, rule 9).
Import it as `@decocms/ui/...`, the same path that Studio uses, so code copied from Studio works unchanged.
To update: copy the same folders again from a newer Studio commit and change the commit here.

Our texts in these copies follow the interface's language (`tr` from `@/i18n/use-t.ts`; keep this when you copy them again): `calendar`, `combobox`, `date-time-picker`, `datetime-input`, `dialog`, `search-toggle`, `sheet`, `lib/time-expressions.ts`.

Not copied (need packages this app does not use): chart, input-otp, carousel, markdown, time-range-picker.

Local changes to keep when you copy them again: `styles/global.css` (`glass` is a solid panel with no blur: the editor has no glass effect for now) and `components/composer.tsx` (no `backdrop-blur`).
