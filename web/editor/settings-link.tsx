import { tr } from "@/i18n/use-t.ts";
import { createContext, useContext, type ReactNode } from "react";
import { decodePart } from "../route";
import { Empty } from "./empty";

/** The id of the Settings input for the site's preview URL (preview server). */
export const PREVIEW_URL_FIELD = "preview-server";

// The Settings field to focus once Settings opens (set by openSettings, taken by the Settings section on mount).
let pending: string | null = null;
/** The Settings field asked for (by a link here, or `#<field>` in the address), once. */
export function takeSettingsFocus(hash = typeof location === "undefined" ? "" : location.hash): string | null {
  const f = pending ?? (hash.startsWith("#") && hash.length > 1 ? decodePart(hash.slice(1)) : null);
  pending = null;
  return f;
}

const SITE_DATA = "site-data";
type Address = Pick<Location, "search" | "hash">;
/** Whether the address opens Settings on Site data: `?view=site-data`, or `#site-data`. */
export const opensSiteData = (at: Address | undefined = typeof location === "undefined" ? undefined : location) => !!at && (new URLSearchParams(at.search).get("view") === SITE_DATA || at.hash === `#${SITE_DATA}`);
/** The address's query with Site data open or not. */
export function siteDataSearch(open: boolean, search = ""): string {
  const q = new URLSearchParams(search);
  if (open) q.set("view", SITE_DATA);
  else q.delete("view");
  return q.size ? `?${q}` : "";
}

type OpenSettings = (field?: string) => void;
const Ctx = createContext<OpenSettings | null>(null);
/** How a section opens Settings (the caller's section navigation). Set by SectionView (../editor.tsx). */
export function SettingsLinkProvider({ onSection, children }: { onSection(s: "settings"): void; children: ReactNode }) {
  const open: OpenSettings = (field) => {
    pending = field ?? null;
    onSection("settings");
  };
  return <Ctx.Provider value={open}>{children}</Ctx.Provider>;
}

/** The canvas without a preview URL in the site's settings: says so and links to the Settings field, in place of the
 * page preview (the canvas never falls back to the live site). */
export function NoPreviewUrl() {
  const open = useContext(Ctx);
  return (
    <Empty
      kind="setup"
      title={tr("settingsLink.noPreviewUrlSet")}
      body={tr("settingsLink.setYourSitesPreviewUrlTo")}
      className="h-full"
      actions={open ? [{ label: tr("settingsLink.openSettings"), primary: true, onClick: () => open(PREVIEW_URL_FIELD) }] : []}
    />
  );
}

/** How a section opens Releases (`open`), and how Releases goes back to where the person was (`back`, only where the
 * page shows no section navigation: the editor inside Studio). Set by SectionView (../editor.tsx). */
export type ReleasesLink = { open(): void; back: (() => void) | null };
const ReleasesCtx = createContext<ReleasesLink | null>(null);
export const ReleasesLinkProvider = ReleasesCtx.Provider;
/** The link to Releases, or null outside a SectionView. */
export const useReleasesLink = () => useContext(ReleasesCtx);
