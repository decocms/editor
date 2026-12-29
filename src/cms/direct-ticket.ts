// The direct ticket: inside deco Studio, the editor's page (`/app`, on this Worker's own origin) saves and publishes with
// a `fetch` to this Worker, not through Studio's proxy (app.callServerTool -> postMessage -> Studio -> /mcp), which
// costs ~0.3 s per call (perf loop, H-SV1). The page holds no Studio token (AGENTS.md rule 3), so:
//
// 1. Through Studio's proxy, the page calls the tool `direct_ticket`. The gate is the same as every CMS call: Studio's
//    app token, verified here (`editor:site.read`). Only a call from Studio's proxy (an app token in `x-deco-app-token`
//    and Studio's own token beside it) gets a ticket; the CLI and the standalone page do not need one.
// 2. The answer is a ticket, signed by this Worker (HMAC, SESSION_SECRET, its own prefix), for one person, one
//    organization and one site, with the site's permissions of that app token. It ends when the app token ends (at most
//    5 minutes: Studio's limit), so a revoked access ends here as it does on every CMS route. It carries no token.
// 3. The page sends it in the header `x-deco-editor-ticket` (never in a URL) to `POST /api/:org/:site/tools/:name`,
//    for DIRECT_TOOLS only, from its own origin (the Origin check stays). The cookie is then never read. The tool runs
//    as through the proxy: the same permission check (`permOf`) on the ticket's permissions, the same site object.
// 4. Any failure of the direct call that is not the CMS's own answer goes through the proxy instead (web/direct-tools.ts).
import { PERMS, SITE_SLUG, ORG_SLUG, type AppAccess, type AppClaims } from "../app-token";
import type { Env } from "../env";
import { b64url, hmac, safeEqual } from "../session";
import { fail, ownsSite } from "./direct";

export { DIRECT_TICKET_HEADER, DIRECT_TOOLS } from "./names";
/** The longest life of a ticket, whatever the app token's: Studio issues app tokens of 5 minutes at most. */
export const DIRECT_TICKET_MAX_S = 5 * 60;
/** Tickets longer than this are refused before any work. */
const MAX_TICKET_CHARS = 4096;

interface Ticket {
  v: 1;
  org: string;
  orgId: string;
  site: string;
  sub: string;
  cred: AppClaims["cred"];
  projectId: string | null;
  perms: string[];
  /** Unix seconds: the end of the app token the ticket came from (or earlier). */
  exp: number;
  id: string;
}

// The prefix keeps this signature apart from the session cookie's and the watch ticket's, which the same secret signs.
const sign = (env: Pick<Env, "SESSION_SECRET">, payload: string) => hmac(env.SESSION_SECRET, `direct-ticket.v1.${payload}`);
const encode = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));
const decode = (s: string): unknown => {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error("not base64url");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad), (c) => c.charCodeAt(0))));
};
const nowS = (now = Date.now()) => Math.floor(now / 1000);

/** The answer of `direct_ticket`. The caller verified the app token for this org and site (editor:site.read). */
export async function directTicket(env: Env, org: string, site: string, access: AppAccess, now = Date.now()): Promise<Response> {
  if (!ownsSite(env, site)) return fail(409, "site_not_on_editor", "This site's drafts are still Studio's: there is no direct ticket.");
  if (!env.SESSION_SECRET) return fail(503, "storage_unconfigured", "This deco Editor gives no direct ticket here.");
  const exp = Math.min(access.claims.exp, nowS(now) + DIRECT_TICKET_MAX_S);
  if (exp <= nowS(now)) return fail(401, "unauthenticated", "The deco Editor token has ended.");
  const ticket: Ticket = {
    v: 1,
    org,
    orgId: access.claims.org.id,
    site,
    sub: access.claims.sub,
    cred: access.claims.cred,
    projectId: access.grant.projectId,
    perms: [...access.grant.perms].sort(),
    exp,
    id: crypto.randomUUID(),
  };
  const payload = encode(ticket);
  return Response.json({ ticket: `${payload}.${await sign(env, payload)}`, expiresAt: new Date(exp * 1000).toISOString() }, { headers: { "cache-control": "no-store" } });
}

/**
 * The access of a ticket that this Worker signed for this org and site and that is still good, or null. The access has
 * the ticket's site only, its permissions, and no settings (the site's object imports settings from an app token only).
 */
export async function readDirectTicket(env: Pick<Env, "SESSION_SECRET">, raw: string, org: string, site: string, now = Date.now()): Promise<AppAccess | null> {
  if (!env.SESSION_SECRET || raw.length > MAX_TICKET_CHARS || !ORG_SLUG.test(org) || !SITE_SLUG.test(site)) return null;
  const [payload, sig, ...rest] = raw.split(".");
  if (!payload || !sig || rest.length || !safeEqual(sig, await sign(env, payload))) return null;
  let t: Ticket;
  try {
    t = decode(payload) as Ticket;
  } catch {
    return null;
  }
  if (!t || t.v !== 1 || t.org !== org || t.site !== site || typeof t.exp !== "number" || t.exp <= nowS(now)) return null;
  if (typeof t.sub !== "string" || typeof t.orgId !== "string" || !Array.isArray(t.perms) || !t.perms.includes(PERMS.read)) return null;
  if (t.cred !== "mcpOAuth" && t.cred !== "apiKey" && t.cred !== "session") return null;
  const grant = { projectId: typeof t.projectId === "string" ? t.projectId : null, perms: new Set(t.perms.filter((p) => typeof p === "string")), settings: null };
  const claims: AppClaims = { sub: t.sub, org: { id: t.orgId, slug: t.org }, sites: new Map([[site, grant]]), cred: t.cred, exp: t.exp, jti: t.id, sitesTruncated: false };
  return { claims, grant };
}
