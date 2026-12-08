import { createContext, useContext, type ReactNode } from "react";
import { Empty } from "./empty";

/** The id of the Settings input for the site's preview URL (preview server). */
export const PREVIEW_URL_FIELD = "preview-server";

// The Settings field to focus once Settings opens (set by openSettings, taken by the Settings section on mount).
let pending: string | null = null;
/** The Settings field asked for (by a link here, or `#<field>` in the address), once. */
export function takeSettingsFocus(hash = typeof location === "undefined" ? "" : location.hash): string | null {
  const f = pending ?? (hash.startsWith("#") && hash.length > 1 ? decodeURIComponent(hash.slice(1)) : null);
  pending = null;
  return f;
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
      title="No preview URL set"
      body="Set your site's preview URL to see pages here."
      className="h-full"
      actions={open ? [{ label: "Open Settings", primary: true, onClick: () => open(PREVIEW_URL_FIELD) }] : []}
    />
  );
}

// The page to open once the Editor section mounts (set by a page link, read by ContentView's first render).
let pendingPage: string | null = null;
/** The page a link asked the Editor to open, without taking it (a first render may run twice). */
export const peekPageFocus = () => pendingPage;
export const clearPageFocus = () => {
  pendingPage = null;
};

type OpenPage = (name: string | null) => void;
const PageCtx = createContext<OpenPage | null>(null);
/** How a section opens one page (or just the Editor, with null) in the Editor section. Set by SectionView. */
export function PageLinkProvider({ onSection, children }: { onSection(s: "editor"): void; children: ReactNode }) {
  const open: OpenPage = (name) => {
    pendingPage = name;
    onSection("editor");
  };
  return <PageCtx.Provider value={open}>{children}</PageCtx.Provider>;
}
/** Opens a page in the Editor, or null outside a PageLinkProvider. */
export const useOpenPage = () => useContext(PageCtx);
