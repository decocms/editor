// What a release changed, in the words of the person who runs the site: one short line for the row of Releases
// ("Home: Hero Scene and SEO · Footer"), and one item per change when the row is open. The data is the tool
// `release_changes` (src/cms/release-changes.ts): the release's index compared with the one before it.
import { tr, trn } from "@/i18n/use-t.ts";
import { labelFromResolveType } from "@/components/sections-editor/section-types";
import { blockLabel, type ReleaseChanges } from "./cms";

type Change = ReleaseChanges["changes"][number];

/** At most this many parts in the row's line, and items when the row is open. */
export const SUMMARY_PARTS = 3;
export const MAX_ITEMS = 8;
/** At most this many section names in an open item's line. */
const MAX_SECTION_NAMES = 6;

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A page or block's name: the page's own title, else the block's name (`CMS` is the site's settings). */
export function changeLabel(c: Change): string {
  if (c.name === "CMS") return tr("releases.siteSettings");
  return capital(c.title ?? blockLabel(c.name));
}

/** A section's name from its type (`site/sections/HeroBanner.tsx`, `hero-scene`, a saved block's name). */
export const sectionLabel = (type: string) => labelFromResolveType(blockLabel(type));

/** "A, B and C"; past `max`, "A, B and 3 more". */
function joinNames(names: string[], max: number): string {
  const shown = names.slice(0, max);
  if (names.length > max) return `${shown.join(", ")} ${tr("releases.andMore", { count: names.length - max })}`;
  return shown.length <= 1 ? (shown[0] ?? "") : tr("publishDialog.and", { first: shown.slice(0, -1).join(", "), last: shown.at(-1)! });
}

/** What changed in an edited page, short: one section by name, else how many; SEO; other settings. Null when its
 * bodies were not read. */
export function pageDetail(c: Change): string | null {
  if (!c.sections && !c.fields) return null;
  const parts: string[] = [];
  const s = c.sections;
  // The same section changed in every variant of a page is one change to the person.
  const names = s ? [...new Set([...s.changed, ...s.added, ...s.removed])] : [];
  if (names.length === 1) parts.push(sectionLabel(names[0]!));
  else if (names.length > 1) parts.push(trn("releases.sectionCount", names.length));
  else if (s?.moved) parts.push(tr("releases.sectionOrder"));
  if (c.fields?.includes("seo")) parts.push(tr("releases.seo"));
  if (c.fields?.some((f) => f !== "seo")) parts.push(tr("releases.pageSettings"));
  return parts.length ? joinNames(parts, parts.length) : null;
}

/** The row's line: the first few changes, "and N more". Null when the changes are not known: the caller shows the
 * note instead. */
export function changeSummary(c: ReleaseChanges | null | undefined): string | null {
  if (!c) return null;
  if (!c.previous) return tr("releases.firstRelease");
  if (!c.changes.length) return tr("releases.noContentChange");
  const parts: string[] = [];
  const newPages = c.changes.filter((x) => x.kind === "page" && x.status === "new");
  const gonePages = c.changes.filter((x) => x.kind === "page" && x.status === "removed");
  for (const x of c.changes) {
    if (x.kind === "page" && x.status === "edited") {
      const d = pageDetail(x);
      parts.push(d ? `${changeLabel(x)}: ${d}` : changeLabel(x));
    } else if (x === newPages[0]) parts.push(trn("releases.newPages", newPages.length, { name: x.path ?? changeLabel(x) }));
    else if (x === gonePages[0]) parts.push(trn("releases.removedPages", gonePages.length, { name: x.path ?? changeLabel(x) }));
    else if (x.kind === "block") parts.push(x.status === "new" ? tr("releases.newItem", { name: changeLabel(x) }) : x.status === "removed" ? tr("releases.removedItem", { name: changeLabel(x) }) : changeLabel(x));
  }
  const rest = parts.length - SUMMARY_PARTS + c.more;
  return [...parts.slice(0, SUMMARY_PARTS), ...(rest > 0 ? [tr("releases.andMore", { count: rest })] : [])].join(" · ");
}

export interface ChangeItem {
  key: string;
  kind: "page" | "block";
  label: string;
  /** A page's path (none for the home: its title says it). */
  path: string | null;
  /** New, removed, or what changed in it (sections by name, SEO, settings). */
  lines: string[];
}

/** The open row's list: one item per change (at most `MAX_ITEMS`), and how many more there are. */
export function changeItems(c: ReleaseChanges): { items: ChangeItem[]; more: number } {
  const items = c.changes.slice(0, MAX_ITEMS).map((x): ChangeItem => {
    const lines: string[] = [];
    if (x.status === "new") lines.push(x.kind === "page" ? tr("releases.newPage") + (x.sectionCount ? ` · ${trn("releases.sectionCount", x.sectionCount)}` : "") : tr("releases.statusNew"));
    else if (x.status === "removed") lines.push(x.kind === "page" ? tr("releases.removedPage") : tr("releases.statusRemoved"));
    else if (x.sections) {
      const s = x.sections;
      const list = (k: "releases.sectionsChanged" | "releases.sectionsAdded" | "releases.sectionsRemoved", names: string[]) => names.length && lines.push(tr(k, { names: joinNames([...new Set(names.map(sectionLabel))], MAX_SECTION_NAMES) }));
      list("releases.sectionsChanged", s.changed);
      list("releases.sectionsAdded", s.added);
      list("releases.sectionsRemoved", s.removed);
      if (!lines.length && s.moved) lines.push(capital(tr("releases.sectionOrder")));
    }
    if (x.kind === "page" && x.status === "edited" && x.fields?.length) {
      const f = [...(x.fields.includes("seo") ? [tr("releases.seo")] : []), ...(x.fields.some((k) => k !== "seo") ? [tr("releases.pageSettings")] : [])];
      lines.push(capital(joinNames(f, f.length)));
    }
    return { key: x.name, kind: x.kind, label: changeLabel(x), path: x.kind === "page" && x.path !== "/" ? (x.path ?? null) : null, lines };
  });
  return { items, more: c.changes.length - items.length + c.more };
}
