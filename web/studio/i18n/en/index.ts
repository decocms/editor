// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Only the namespaces the form uses, in English (Studio's source of truth).
import { experiments } from "./experiments.ts";
import { sectionsEditor } from "./sections-editor.ts";
import { contentTypes } from "./content-types.ts";
import { cmsSettings } from "./cms-settings.ts";

export const en = { ...sectionsEditor, ...experiments, ...contentTypes, ...cmsSettings } as const;
export type TranslationKey = keyof typeof en;
