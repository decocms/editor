// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
import { getLocale } from "../../i18n/locale-store.ts";
import type { Locale } from "@/i18n/locale.ts";

export function readLanguage(): Locale {
  return getLocale();
}
