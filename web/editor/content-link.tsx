// "Copy link": a URL that opens the same place for someone else, with the same draft (./place.ts has its format).
//
//   /<org>/<site>/editor?block=<page>…   from Preview: the page, its section and a field in it
//   /<org>/<site>/content?block=<key>…   from Content: a page, or a saved block (a singleton such as the header)
//
// The view that is open says what its links have besides the block (`LinkPlaceProvider`). They always go to the editor's
// own address, also from a host's frame.
import { createContext, useContext, type ReactNode } from "react";
import { editorOrigin } from "../studio-modules-origin";
import { placeUrl, type Place, type SectionRef } from "./place";

export interface ContentLink {
  block: string;
  section?: number;
  field?: string;
}

/** The site whose content links this editor makes (set by SiteEditor). */
const LinkSite = createContext<{ org: string; site: string } | null>(null);
export const LinkSiteProvider = LinkSite.Provider;

/** The open view, for its links. Functions, so that a link has what is open when it is copied. */
export interface LinkPlace {
  tab: "editor" | "content";
  /** What a link to the open block has besides it: the draft, and in Preview the variant, the address and the device. */
  open(): Place;
  /** How a link names the section at `index` of the open block. */
  section(index: number): SectionRef | undefined;
}
const LinkPlaceCtx = createContext<LinkPlace | null>(null);
export const LinkPlaceProvider = LinkPlaceCtx.Provider;

/** Where the open form is: what a link to one of its fields names besides the field. Unset where no link opens it. */
const LinkScope = createContext<{ block: string; section?: number } | null>(null);
export function LinkScopeProvider({ block, section, children }: { block: string; section?: number; children: ReactNode }) {
  return <LinkScope.Provider value={{ block, section }}>{children}</LinkScope.Provider>;
}
export const useLinkScope = () => useContext(LinkScope);

/** The scope of a saved block's own form. Preview opens it from its page, so there a link names the page and the section. */
export function SavedBlockScope({ name, children }: { name: string; children: ReactNode }) {
  const inPage = useContext(LinkScope);
  const preview = useContext(LinkPlaceCtx)?.tab === "editor";
  return <LinkScopeProvider {...(preview && inPage ? inPage : { block: name })}>{children}</LinkScopeProvider>;
}

/** The field a link asked for, still to show: taken by the first form that shows it. */
export interface PendingField {
  path: string;
  /** The form showed it (or got as close as it could). */
  done(): void;
}
const Pending = createContext<PendingField | null>(null);
export const PendingFieldProvider = Pending.Provider;
export const usePendingField = () => useContext(Pending);

/** Builds links to this site's content; null outside a site (nothing to link to). `own`: for the view itself, over its
 * provider. */
export function useContentLink(own?: LinkPlace): ((link: ContentLink) => string) | null {
  const at = useContext(LinkSite);
  const over = useContext(LinkPlaceCtx);
  const view = own ?? over;
  if (!at || typeof location === "undefined") return null;
  return ({ block, section, field }) => {
    const open: Place = view?.open() ?? {};
    // Another block than the open one (a saved block's form): only the draft is the same.
    const base: Place = open.block === block ? open : { draft: open.draft };
    const ref = section === undefined ? undefined : (view?.section(section) ?? { index: section });
    return placeUrl(editorOrigin(), at.org, at.site, view?.tab ?? "content", { ...base, block, section: ref, field });
  };
}
