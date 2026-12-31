/**
 * Studio's modules for the site iframe: code of the site editor that runs
 * inside a Blocks v8 site's page, loaded through the page's Studio channel
 * (`./channel.ts`, vendored from `@decocms/blocks/protocol`). Studio hosts
 * them on its own origin at a versioned URL ({@link studioModuleUrl}); the
 * preview asks the page for both once it says `deco:ready`.
 *
 * - `wireframe`: outlines the page's editable sections on hover, reports the
 *   hovered and the clicked one, and reports a clicked link instead of
 *   following it, so the editor opens that page.
 * - `html-swap`: after a save, shows the page's new content: through the
 *   page's own router when its binding offers one (`STUDIO_PAGE_REFRESH`),
 *   else by fetching its new HTML and swapping the document inside a View
 *   Transition (at once where the API is missing), reporting start and end,
 *   so the preview's progress bar tracks it.
 *
 * Every message type is the module's name, `:`, the message.
 */
/** The modules' message format; a breaking change moves every URL to a new version. */
export const STUDIO_MODULES_VERSION = "v1";

/** Where Studio serves the modules, on its own origin. */
export const STUDIO_MODULES_PATH = "/studio-modules";

export const STUDIO_MODULE_NAMES = ["wireframe", "html-swap"] as const;

export type StudioModuleName = (typeof STUDIO_MODULE_NAMES)[number];

/**
 * A module's absolute URL: `<studio>/studio-modules/v1/<name>.js`, with
 * Studio's build version as the query, so a deploy reaches pages at once
 * (the page imports a URL once per document).
 */
export function studioModuleUrl(
  studioOrigin: string,
  name: StudioModuleName,
  build: string,
): string {
  const url = new URL(
    `${STUDIO_MODULES_PATH}/${STUDIO_MODULES_VERSION}/${name}.js`,
    studioOrigin,
  );
  if (build) url.searchParams.set("build", build);
  return url.href;
}

/** A section's kind, which picks its outline's color. */
export type WireframeSectionKind = "normal" | "global" | "variant";

/** Studio → wireframe. */
export type WireframeIn =
  /** The Blocks panel edits the page: outline sections, block navigation. */
  | { type: "wireframe:activate" }
  /** The Blocks panel closed: the page is the page again. */
  | { type: "wireframe:deactivate" }
  /**
   * The page's editable sections, indexed like the page's sections array:
   * each one's label (a saved section's name, `""` for the DOM's own), kind,
   * and the manifest keys it may render (`[]` any, `null` none), which align
   * them within the DOM (`section-alignment.ts`).
   */
  | {
      type: "wireframe:sections";
      labels: string[];
      kinds: WireframeSectionKind[];
      keys: (string[] | null)[];
    }
  /** The pointer left the frame (a cross-origin frame can't see that itself). */
  | { type: "wireframe:clear-hover" }
  /**
   * A section picked in the Blocks panel: scroll it smoothly to the top of
   * the frame, its start aligned with the frame's. Indexed like
   * `wireframe:sections`; a section the page doesn't render is ignored.
   * `flash`: a link to a section (deco Editor). The page may still load: it
   * goes to the section again when its router puts it back at the top, waits
   * for one that is not there yet, outlines it for a moment, and says
   * `wireframe:landed` when it is done.
   */
  | { type: "wireframe:scroll-to"; sectionIndex: number; flash?: boolean }
  /**
   * deco Editor on a phone, where nothing hovers: while the page is edited,
   * every section has an outline with its name (indexed like
   * `wireframe:sections`), and `selected` a solid one. `null`: none. `scale`:
   * how much the editor shrinks the frame, so that names stay readable.
   */
  | {
      type: "wireframe:outlines";
      names: string[] | null;
      selected: number | null;
      scale: number;
    }
  /**
   * deco Editor on a phone: something covers the foot of the frame. The page
   * can scroll `bottom` px (its own) more, so its last section can be seen.
   */
  | { type: "wireframe:inset"; bottom: number };

/** Wireframe → Studio. */
export type WireframeOut =
  /** The section under the pointer, `null` for none. */
  | { type: "wireframe:hover"; sectionIndex: number | null }
  /** A click in a section. `clickSeq` counts clicks: two on one section are two selections. */
  | {
      type: "wireframe:select";
      sectionIndex: number;
      manifestKey: string;
      clickSeq: number;
    }
  /**
   * A click on a link to another page (an absolute URL), which the page did
   * not follow. `sectionIndex` is the editable section it is in, `null`
   * outside one or while the panel is closed. It comes in place of
   * `wireframe:select`: the editor decides whether to select or to navigate.
   * `manifestKey` is that section's.
   */
  | { type: "wireframe:link"; href: string; sectionIndex: number | null; manifestKey?: string }
  /** The `flash` scroll to `sectionIndex` ended: the page stays there, or the person took over. */
  | { type: "wireframe:landed"; sectionIndex: number };

/** Studio → HTML swap. */
export type HtmlSwapIn =
  /**
   * Show the page's current content: fetch its HTML again and swap it in.
   * With `url` (a new URL of the page: a save moved the draft pointer in it),
   * that URL's HTML, on the page's own origin only; a later refresh without
   * one reads it again. The page's address stays as it loaded, unless the
   * page refreshes itself through its router (`STUDIO_PAGE_REFRESH`), which
   * moves it to that URL.
   */
  { type: "html-swap:refresh"; id: number; url?: string };

/**
 * Where a swap's time went in the page, for Studio's RUM (`preview_render`):
 * durations in ms of the page's clock, sizes and counts. Numbers only: no
 * URL, no content. Each one is absent when the swap did not get to it (a
 * failed fetch has no `body_ms`; the page's router does all in `apply_ms`).
 * A module of an older build sends none: Studio leaves them out.
 *
 * - `mode`: `html` the module fetched and swapped the document, `router` the
 *   page's own refresh (`STUDIO_PAGE_REFRESH`) did it.
 * - `ttfb_ms`: the fetch of the page's HTML until its response headers (the
 *   site's server render and the network).
 * - `body_ms`: the headers until the body was read; `html_kb`: its size (KB,
 *   decoded).
 * - `site_server_ms`: the `total` of the response's `Server-Timing`, when the
 *   site sends one.
 * - `css_ms`: the body read until the stylesheets of the new HTML were
 *   fetched (its head parsed too); `css_n`: how many.
 * - `apply_ms`: the DOM swap and its View Transition until the page says
 *   `end` (the router's refresh, all of it, in `router` mode).
 * - `cutoff_ms`: in `router` mode, the deadline the router's refresh had
 *   (past it: `router_refresh_timeout`).
 */
export interface HtmlSwapTiming {
  mode?: "html" | "router";
  ttfb_ms?: number;
  body_ms?: number;
  html_kb?: number;
  site_server_ms?: number;
  css_ms?: number;
  css_n?: number;
  apply_ms?: number;
  cutoff_ms?: number;
}

/** The numeric fields of {@link HtmlSwapTiming}. */
export const HTML_SWAP_TIMING_FIELDS = [
  "ttfb_ms",
  "body_ms",
  "html_kb",
  "site_server_ms",
  "css_ms",
  "css_n",
  "apply_ms",
  "cutoff_ms",
] as const satisfies readonly Exclude<keyof HtmlSwapTiming, "mode">[];

/**
 * Why HTML swap gave up, when the module knows (`html-swap:error`'s
 * `reason`): `router_refresh_timeout` the page's own refresh
 * (`STUDIO_PAGE_REFRESH`) did not end in the module's deadline. Without one,
 * the page failed some other way.
 */
export const HTML_SWAP_ERROR_REASONS = ["router_refresh_timeout"] as const;

export type HtmlSwapErrorReason = (typeof HTML_SWAP_ERROR_REASONS)[number];

/**
 * HTML swap → Studio, for the refresh `id`. A refresh superseded by a later
 * one reports nothing. `end` and `error` carry where its time went
 * (`timing`); a module of an older build sends them without it. `error` may
 * say why ({@link HtmlSwapErrorReason}); an older build sends none.
 */
export type HtmlSwapOut =
  | { type: "html-swap:start"; id: number }
  | { type: "html-swap:end"; id: number; timing?: HtmlSwapTiming }
  | {
      type: "html-swap:error";
      id: number;
      message: string;
      reason?: HtmlSwapErrorReason;
      timing?: HtmlSwapTiming;
    };

/** Every module message Studio sends or receives. */
export type StudioModuleMessage =
  | WireframeIn
  | WireframeOut
  | HtmlSwapIn
  | HtmlSwapOut;

/**
 * The DOM event HTML swap dispatches on `window` around a swap, for the other
 * modules in the page (the wireframe re-attaches its outline to the new document).
 */
export const HTML_SWAP_EVENT = "deco-studio:html-swap";

export interface HtmlSwapEventDetail {
  phase: "start" | "end";
}
