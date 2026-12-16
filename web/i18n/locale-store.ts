// The interface's language. Inside an MCP host it is the host's (`locale` in its context: deco Studio sends the person's
// choice there); standalone it is the person's choice in the account menu, else the browser's. Any other language is
// English.
import { useSyncExternalStore } from "react";
import { detectLocale, type Locale } from "@/i18n/locale.ts";

/** The choice of the account menu (standalone). */
const KEY = "editor.locale";

/** A BCP 47 tag as one of the interface's languages: any Portuguese reads pt-BR, the rest English. */
export const localeOf = (tag: unknown): Locale | null => (typeof tag === "string" && tag.trim() ? (tag.trim().toLowerCase().split(/[-_]/)[0] === "pt" ? "pt-BR" : "en") : null);

let current: Locale = "en";
const listeners = new Set<() => void>();

export const getLocale = (): Locale => current;

export function setLocale(locale: Locale): void {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  if (locale === current) return;
  current = locale;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The language, and a new render when it changes. The root of each app calls it. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

/** Standalone: the saved choice, else the browser's language. */
export function startBrowserLocale(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {}
  setLocale(localeOf(saved) ?? detectLocale());
}

/** Standalone: the person picks a language in the account menu. */
export function chooseLocale(locale: Locale): void {
  try {
    localStorage.setItem(KEY, locale);
  } catch {}
  setLocale(locale);
}

/** An MCP host's context, whole or a change: its `locale`, when it sends one. */
export function followHostLocale(ctx: { locale?: unknown } | undefined): void {
  const locale = localeOf(ctx?.locale);
  if (locale) setLocale(locale);
}
