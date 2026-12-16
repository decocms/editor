// document.title for the standalone app: "<Section> · <site> · deco" on a site, "<org> · deco" on an org home.
import { tr } from "@/i18n/use-t.ts";
import { SECTIONS, type Section } from "./editor";

export function pageTitle(route: { org: string | null; site: string | null; section: Section }, names: { org?: string; site?: string } = {}): string {
  if (route.org && route.site) {
    const label = SECTIONS.find((s) => s.id === route.section)?.label ?? tr("common.preview");
    return `${label} · ${names.site || route.site} · deco`;
  }
  if (route.org) return `${names.org || route.org} · deco`;
  return "deco Editor";
}
