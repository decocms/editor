// The site's settings, which this editor owns (Gimenes, 2026-12-05): they live in the site's Durable Object
// (./site-object.ts, ./drafts-table.ts), imported once from the Studio project through the app token, and change only
// here (Settings in the editor, `PATCH /api/:org/:site/settings`, the `update_site_settings` tool), with the permission
// `editor:settings.write`.
import { isHostPattern } from "./studio/preview-hosts";
import { resolvePreviewServerUrl, sanitizeSiteUrl } from "./studio/shared";

/** The site settings the editor shows and changes. */
export interface SiteSettings {
  /** The site's address, where the editor previews drafts. */
  previewServerUrl: string | null;
  /** The deco.cx production address; drafts preview on it when no preview server is set. */
  productionUrl: string | null;
  /** "Instant preview (experimental)": refresh edits in place through the site's /live/previews route. */
  fastPreviewInPlace: boolean;
}

export type SiteSettingsPatch = Partial<SiteSettings>;

/** A site address: an http(s) URL, kept as its origin. Null clears it; undefined is a wrong value. */
export function cleanSiteUrl(value: unknown): string | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const raw = /^[a-z][a-z0-9+.-]*:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    if (u.username || u.password) return undefined;
    // The host goes into a release's `previewHosts`, where `*` is a wildcard: only one exact host is an address.
    if (!isHostPattern(u.host)) return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** The body of a settings change, or null when a key is wrong. Unknown keys are refused. */
export function parseSettingsPatch(body: unknown): SiteSettingsPatch | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const out: SiteSettingsPatch = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "previewServerUrl" || k === "productionUrl") {
      const url = cleanSiteUrl(v);
      if (url === undefined) return null;
      out[k] = url;
    } else if (k === "fastPreviewInPlace" && typeof v === "boolean") out.fastPreviewInPlace = v;
    else return null;
  }
  return Object.keys(out).length ? out : null;
}

/** The hosts (with port) of the settings' addresses, for a release's `previewHosts`. */
export function settingsHosts(s: Pick<SiteSettings, "previewServerUrl" | "productionUrl">): string[] {
  return [s.previewServerUrl, s.productionUrl].flatMap((u) => {
    if (!u) return [];
    try {
      return [new URL(u).host];
    } catch {
      return [];
    }
  });
}

/** Where drafts preview: the preview server, else the production address (Studio's `resolvePreviewServerUrl`), as an origin. */
export function previewOriginOf(s: Pick<SiteSettings, "previewServerUrl" | "productionUrl">): string | null {
  const url = resolvePreviewServerUrl(s);
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

type PreviewAddresses = Pick<SiteSettings, "previewServerUrl" | "productionUrl">;

/**
 * THE precedence of the preview addresses (previewServerUrl, productionUrl), used by draft previews and by a release's
 * `previewHosts`, key by key:
 *   1. the editor's own settings (this site's Durable Object), when they hold a usable http(s) address;
 *   2. else the Studio project's (the token's seed / `project.metadata`), read only as a fallback;
 *   3. else null.
 * An empty, whitespace-only or unusable editor value counts as unset. Nothing here writes to Studio.
 */
export function effectivePreviewAddresses(
  editor: Partial<PreviewAddresses> | null | undefined,
  studio: Partial<PreviewAddresses> | null | undefined,
): PreviewAddresses {
  const pick = (key: keyof PreviewAddresses) => sanitizeSiteUrl(editor?.[key]) ?? sanitizeSiteUrl(studio?.[key]);
  return { previewServerUrl: pick("previewServerUrl"), productionUrl: pick("productionUrl") };
}
