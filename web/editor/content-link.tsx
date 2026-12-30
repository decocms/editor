// Content links (decocms/studio#8721 and #8724, in this editor's address): a URL that opens Content on a block, a section
// of a page and a field inside it, scrolls the field into view and outlines it for a moment.
//
//   /<org>/<site>/content?block=<block key>[&section=<index>][&field=<path>]
//
// `block` is a page or a saved block (a section saved to reuse, a singleton such as the header). `section` is the index
// of a page's section (its first variant: what a link opens). `field` is the path the form writes in its fields' ids,
// e.g. `slides.2.cta.label`, relative to the section's or the block's value. A link names no draft: whoever opens it
// gets their own. The address keeps nothing of it once it is open.
import { createContext, useContext, type ReactNode } from "react";
import { editorOrigin } from "../studio-modules-origin";

export interface ContentLink {
  block: string;
  section?: number;
  field?: string;
}

/** The site whose content links this editor makes (set by SiteEditor). */
const LinkSite = createContext<{ org: string; site: string } | null>(null);
export const LinkSiteProvider = LinkSite.Provider;

/** Where the open form is: what a link to one of its fields names besides the field. Unset where no link opens it. */
const LinkScope = createContext<{ block: string; section?: number } | null>(null);
export function LinkScopeProvider({ block, section, children }: { block: string; section?: number; children: ReactNode }) {
  return <LinkScope.Provider value={{ block, section }}>{children}</LinkScope.Provider>;
}
export const useLinkScope = () => useContext(LinkScope);

/** The field a link asked for, still to show: taken by the first form that shows it. */
export interface PendingField {
  path: string;
  /** The form showed it (or got as close as it could). */
  done(): void;
}
const Pending = createContext<PendingField | null>(null);
export const PendingFieldProvider = Pending.Provider;
export const usePendingField = () => useContext(Pending);

/** The absolute address of a content link. */
export function contentLinkUrl(origin: string, org: string, site: string, link: ContentLink): string {
  const q = new URLSearchParams({ block: link.block });
  if (link.section !== undefined) q.set("section", String(link.section));
  if (link.field) q.set("field", link.field);
  return `${origin}/${encodeURIComponent(org)}/${encodeURIComponent(site)}/content?${q}`;
}

/** The link in an address's query, or null. A section that is not a whole number ≥ 0 is left out. */
export function parseContentLink(search: string): ContentLink | null {
  const q = new URLSearchParams(search);
  const block = q.get("block");
  if (!block) return null;
  const s = q.get("section");
  const section = s !== null && /^\d+$/.test(s) ? Number(s) : undefined;
  const field = q.get("field")?.trim() || undefined;
  return { block, ...(section !== undefined ? { section } : {}), ...(field ? { field } : {}) };
}

/** Builds links to this site's content; null outside a site (nothing to link to). A link goes to the editor's own
 * address, also from a host's frame, whose address opens nothing. */
export function useContentLink(): ((link: ContentLink) => string) | null {
  const at = useContext(LinkSite);
  if (!at || typeof location === "undefined") return null;
  return (link) => contentLinkUrl(editorOrigin(), at.org, at.site, link);
}

let taken = false;
/** The link in this page's address, once (the first Content that opens takes it), and the address without it. */
export function takeContentLink(): ContentLink | null {
  if (taken || typeof location === "undefined") return null;
  taken = true;
  const link = parseContentLink(location.search);
  if (!link) return null;
  const q = new URLSearchParams(location.search);
  for (const k of ["block", "section", "field"]) q.delete(k);
  const rest = q.toString();
  history.replaceState(history.state, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
  return link;
}

/** For tests: the next takeContentLink reads the address again. */
export function resetContentLink() {
  taken = false;
}
