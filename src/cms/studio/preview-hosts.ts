/**
 * The hosts a hosted Blocks v8 site shows drafts on: written by Studio as
 * `previewHosts` into the release metadata on delivery.decocms.com
 * (latest.json and each revisions/<sha>.json), which the site's remote loader
 * trusts. `readVersion` honours a `?__draft=` link or the draft cookie only on
 * a request whose host is in that list. Sites declare nothing.
 *
 * Where the hosts come from, all of them addresses Studio already knows:
 *
 *   - the project's preview server (`metadata.previewServerUrl`, the address
 *     the site editor's frame and preview links open drafts on);
 *   - the site's deco.cx domains (the `{site}.deco.site` host and any custom
 *     domain), when this Studio is linked to deco.cx;
 *   - this machine (`localhost`, `127.0.0.1`, `[::1]`, on any port): local
 *     editing loads the app a connected `deco serve` names, always on a
 *     loopback address and on a port each person picks, and its variant tabs
 *     and "Preview as" ride on a `?__draft=` link there. A deployed site
 *     never answers on these hosts, and who may see a draft is still decided
 *     by the signed grant inside each link.
 *
 * Each other entry is a URL's `host`: the lowercase hostname (punycode), with the
 * port only when the address names one, so it is an exact host pattern in
 * `@decocms/blocks`' format (no wildcards). The list is sorted and has no
 * duplicates, so the same addresses always write the same bytes.
 */

import type { LatestObject } from "./cms-release";
import {
  productionUrlFromDomain,
  resolvePreviewServerUrl,
} from "./shared";

/**
 * Local editing's addresses, without a port (in `@decocms/blocks`' format a
 * host without a port matches every port).
 */
export const LOOPBACK_PREVIEW_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** A hostname a host pattern can name: DNS labels, or an IPv6 address in brackets. */
const HOSTNAME_RE =
  /^(\[[0-9a-f:.]+\]|[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*)$/;

/**
 * An address's host (`name` or `name:port`, without a trailing dot), or null
 * when it isn't an http(s) address.
 */
function hostOf(address: string | null | undefined): string | null {
  const raw = address?.trim() ?? "";
  // Another scheme isn't a site address (`productionUrlFromDomain` would read
  // `ftp://x` as the host `ftp`).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) {
    return null;
  }
  const url = productionUrlFromDomain(raw);
  if (!url) return null;
  try {
    const { hostname, port } = new URL(url);
    const name = hostname.replace(/\.$/, "");
    if (!HOSTNAME_RE.test(name)) return null;
    return port === "" ? name : `${name}:${port}`;
  } catch {
    return null;
  }
}

/**
 * deco Editor addition: is `host` (a URL's `host`, with or without a port) one
 * exact host? `new URL()` accepts `https://*.example.com`, which the site would
 * read as a pattern for every host below it.
 */
export function isHostPattern(host: string): boolean {
  return HOSTNAME_RE.test(host.replace(/:\d+$/, "").replace(/\.$/, ""));
}

/** Sorted, deduplicated hosts of `addresses`; anything unreadable is left out. */
export function previewHostsOf(
  addresses: Iterable<string | null | undefined>,
): string[] {
  const hosts = new Set<string>();
  for (const address of addresses) {
    const host = hostOf(address);
    if (host) hosts.add(host);
  }
  return [...hosts].sort();
}

/**
 * The site's deco.cx domains, as deco.cx lists them. deco Editor: `live`, a
 * read of latest.json the caller already made (a publish attempt's, which its
 * `If-Match` checks), taken instead of reading it again.
 */
export type SiteDomainsReader = (
  site: string,
  live?: LatestObject,
) => Promise<string[]>;

/**
 * The preview hosts of a project's site. deco Editor: a failed read of the
 * `domains` (the live list and the drafts' hosts, in the bucket and the object
 * that the publish itself needs) fails the publish. Studio goes on with the
 * preview server's host alone, which would remove every draft's host.
 */
export async function sitePreviewHosts(input: {
  site: string;
  metadata: Record<string, unknown> | null | undefined;
  domains: SiteDomainsReader;
  live?: LatestObject;
}): Promise<string[]> {
  const domains = await input.domains(input.site, input.live);
  return previewHostsOf([
    ...LOOPBACK_PREVIEW_HOSTS,
    resolvePreviewServerUrl(
      input.metadata as Parameters<typeof resolvePreviewServerUrl>[0],
    ),
    ...domains,
  ]);
}
