// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
import { editorPtBr } from "../../../i18n/pt-br.ts";
import type { TranslationKey } from "../en/index.ts";
import { cmsSettings } from "./cms-settings.ts";
import { contentTypes } from "./content-types.ts";
import { experiments } from "./experiments.ts";
import { sectionsEditor } from "./sections-editor.ts";

export const ptBr: Record<TranslationKey, string> = { ...sectionsEditor, ...experiments, ...contentTypes, ...cmsSettings, ...editorPtBr };
