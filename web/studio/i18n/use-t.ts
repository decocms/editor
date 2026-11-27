// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// English only: deco Editor has no language preference.
import { en, type TranslationKey } from "./en/index.ts";
import { interpolate, type InterpolationVars } from "./interpolate.ts";

export function translate(key: TranslationKey, vars?: InterpolationVars): string {
  return interpolate(en[key], vars);
}
export function useT() {
  return translate;
}
export type TFunction = ReturnType<typeof useT>;
export type { TranslationKey } from "./en/index.ts";
