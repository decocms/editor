// A link clicked in the draft preview: which page of the CMS it opens.
import { matchRoute } from "@decocms/blocks";

/** The path (with its query) of `href` on the previewed site, or null for a link to another site. `sites` are the
 * addresses the site answers at (the preview's and production's): content often links to itself by its full address. */
export function sitePathOf(href: string, sites: ReadonlyArray<string | null | undefined>): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const hosts = sites.flatMap((s) => {
    try {
      return s ? [new URL(s).host] : [];
    } catch {
      return [];
    }
  });
  if (!hosts.includes(url.host)) return null;
  // The editor sets the draft itself; and `//host/x` is read as another address, not as a path.
  url.searchParams.delete("__draft");
  return url.pathname.replace(/^\/{2,}/, "/") + url.search;
}

/** The page that answers `path`, chosen as the site's runtime does: exact segments, then `:param`, then a trailing `*`. */
export function pageAt<P extends { path: string }>(pages: readonly P[], path: string): P | null {
  const found = matchRoute(path, { routes: pages.filter((p) => p.path.startsWith("/")) as never[] });
  return found.kind === "match" ? (found.entry as unknown as P) : null;
}

/** Whether a page's path is a template (`/:slug/p`, `/busca/*`), which has no address of its own. */
export const isTemplatePath = (path: string) => /(^|\/)(:|\*)/.test(path);
