// The host names of the allowed hosts list. Pure: the "Site data" screen checks what a person types with the rule that
// Deco Analytics applies when it saves (decocms/analytics shared/origins.ts). A listed host includes its subdomains.

/** The most hosts one list takes. */
export const MAX_DATA_HOSTS = 100;

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** Two labels or more, the last one starting with a letter: no IP address, no `com` alone. */
const HOST = new RegExp(`^(?:${LABEL}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`);
export const isDataHost = (h: string) => h.length <= 253 && (h === "localhost" || HOST.test(h));

/** What a person typed or pasted (a host, `*.host` or a whole address) as a host of the list, or null. */
export function dataHostOf(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/^\*\./, "");
  if (!t || /\s/.test(t)) return null;
  try {
    const { hostname } = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(t) ? t : `https://${t}`);
    return isDataHost(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

/** Domains under which anybody has a site: in the list, each would allow them all. The common ones, not every one. */
const SHARED = new Set(["workers.dev", "pages.dev", "vercel.app", "netlify.app", "github.io", "web.app", "deco.site", "deco.page", "decocms.com", "apps.decocms.com", "deco-cx.workers.dev", "myshopify.com", "vtex.app", "myvtex.com"]);
export const isSharedDomain = (host: string) => SHARED.has(host) || /^(?:com|net|org|gov|edu|co|ind|art|eco)\.[a-z]{2}$/.test(host);

/** Whether the list already takes this host: itself or a domain above it. */
export const hostListed = (host: string, listed: readonly string[]) => listed.some((d) => host === d || host.endsWith(`.${d}`));
