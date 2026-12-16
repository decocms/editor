// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// The language comes from web/i18n/locale-store.ts.
import { getLocale, useLocale } from "../../i18n/locale-store.ts";
import { en, type TranslationKey } from "./en/index.ts";
import { interpolate, type InterpolationVars } from "./interpolate.ts";
import { LOCALE_TAG, type Locale } from "./locale.ts";
import { ptBr } from "./pt-br/index.ts";

export type TFunction = (key: TranslationKey, vars?: InterpolationVars) => string;

const translators: Record<Locale, TFunction> = {
  en: (key, vars) => interpolate(en[key], vars),
  "pt-BR": (key, vars) => interpolate(ptBr[key] ?? en[key], vars),
};

/** A text in the language of now: for code outside components too. Never keep the answer in a module-level constant. */
export const translate: TFunction = (key, vars) => translators[getLocale()](key, vars);
export const tr = translate;

/** A key with two texts, `<key>.one` and `<key>.other`, by its `count`. */
type PluralKey = { [K in TranslationKey]: K extends `${infer B}.one` ? B : never }[TranslationKey];
export function trn(key: PluralKey, count: number, vars?: InterpolationVars): string {
  return translate(`${key}.${count === 1 ? "one" : "other"}` as TranslationKey, { count, ...vars });
}

/** The tag for `Intl` and `toLocaleString`: dates and numbers follow the interface's language. */
export const localeTag = (): string => LOCALE_TAG[getLocale()];

/** `value` with `digits` decimals, and the interface's decimal mark. */
export const decimal = (value: number, digits: number): string => (getLocale() === "pt-BR" ? value.toFixed(digits).replace(".", ",") : value.toFixed(digits));

/** A new function when the language changes, so what is memoized on it is made again. */
export function useT(): TFunction {
  return translators[useLocale()];
}
export type { TranslationKey } from "./en/index.ts";
