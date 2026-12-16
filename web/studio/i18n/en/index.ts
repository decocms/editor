// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// The namespaces of Studio's code here, and the editor's own texts (web/i18n/en.ts). ../pt-br/index.ts has the same keys.
import { editorEn } from "../../../i18n/en.ts";
import { experiments } from "./experiments.ts";
import { sectionsEditor } from "./sections-editor.ts";
import { contentTypes } from "./content-types.ts";
import { cmsSettings } from "./cms-settings.ts";

export const en = { ...sectionsEditor, ...experiments, ...contentTypes, ...cmsSettings, ...editorEn } as const;
export type TranslationKey = keyof typeof en;
