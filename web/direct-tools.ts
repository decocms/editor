// Saves and publishes of the MCP app inside deco Studio, straight to this Worker (src/cms/direct-ticket.ts): a `fetch`
// from the page's own origin (`/app`) to `POST /api/:org/:site/tools/:name`, with a direct ticket in a header, instead
// of app.callServerTool -> postMessage -> Studio -> /mcp (~0.3 s less per call, perf loop H-SV1).
//
// - The ticket comes through Studio's proxy (the tool `direct_ticket`), in the background: a call never waits for it.
//   Until there is one, and for every other tool, the call goes through the proxy as before.
// - It is kept in memory only (never in storage or a URL), and asked again a minute before it ends.
// - Any answer that is not the CMS's own (the network, a refused or old ticket, a draft only Studio's table knows, a
//   page that is not JSON) goes through the proxy instead. After MAX_FAILURES such failures in a row, this page stops
//   trying for the rest of its life. A site or a host with no ticket (srcdoc page, other MCP host, site on hold) never tries.
import { toolAnswer, type CmsToolName, type CmsTransport } from "./editor/cms";
import { DIRECT_TICKET_HEADER, DIRECT_TOOLS } from "../src/cms/names";

/** Ask for a new ticket when less than this is left. */
export const REFRESH_BEFORE_MS = 60_000;
/** Don't send a ticket with less than this left: it could end on the way. */
const MIN_LEFT_MS = 5_000;
/** After a ticket was not given (Studio slow, a sign-in needed), wait this long before asking again. */
export const RETRY_TICKET_MS = 30_000;
/** Failures of the direct path in a row after which the page uses only the proxy. */
export const MAX_FAILURES = 3;

/** The CMS's answers that the proxy may answer differently: the call goes there instead. */
const PROXY_CODES = new Set([
  "ticket_invalid", // ended, changed or signed with an older secret
  "unauthenticated",
  "mixed_credentials",
  "direct_tool_not_allowed",
  "bad_origin",
  "draft_not_found", // a draft only Studio's table lists: the proxy (with Studio's sign-in) takes it in
  "site_not_on_editor",
  "storage_unconfigured",
]);

type ToolResult = Parameters<typeof toolAnswer>[0];

export interface DirectDeps {
  /** A tool call of a site through the host's proxy, as the Host's CMS transport answers it. */
  proxy: (org: string, site: string) => CmsTransport;
  /** The `direct_ticket` call through the host's proxy, with no sign-in prompt (raw tool result). */
  ticket: (org: string, site: string) => Promise<ToolResult>;
  /** This Worker's origin when the page is served from it (`/app`); null in a srcdoc page or another host. */
  origin: string | null;
  fetch?: typeof fetch;
  now?: () => number;
}

interface SiteState {
  ticket: string | null;
  /** Epoch ms. */
  expiresAt: number;
  asking: Promise<void> | null;
  /** Epoch ms: no new ask before this (after a failed one). */
  retryAt: number;
  /** No ticket for this site from this host: never try again. */
  off: boolean;
}

/**
 * The page's own origin when it is the Worker's (the `/app` page Studio renders with iframe `src`), else null. A
 * srcdoc page has origin "null"; inside another host's sandbox the origin is not the editor's.
 */
export function directOrigin(pageOrigin: string, editorOrigin: string | null): string | null {
  return pageOrigin !== "null" && editorOrigin !== null && pageOrigin === editorOrigin && /^https?:\/\//.test(pageOrigin) ? pageOrigin : null;
}

/** One per page: `cms(org, site)` gives the Host's CMS transport of that site. */
export function directTools(deps: DirectDeps) {
  const now = deps.now ?? Date.now;
  const f = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sites = new Map<string, SiteState>();
  let failures = 0;
  const pageOff = () => deps.origin === null || failures >= MAX_FAILURES;

  const stateOf = (org: string, site: string) => {
    const key = `${org}/${site}`;
    let s = sites.get(key);
    if (!s) sites.set(key, (s = { ticket: null, expiresAt: 0, asking: null, retryAt: 0, off: false }));
    return s;
  };

  /** Asks for a ticket in the background when there is none, or it ends soon. */
  const refresh = (org: string, site: string, s: SiteState) => {
    if (s.off || s.asking || pageOff() || now() < s.retryAt) return;
    if (s.ticket && s.expiresAt - now() > REFRESH_BEFORE_MS) return;
    s.asking = deps
      .ticket(org, site)
      .then((r) => {
        const body = r.structuredContent as { ticket?: unknown; expiresAt?: unknown; status?: unknown } | undefined;
        if (!r.isError && typeof body?.ticket === "string" && typeof body.expiresAt === "string") {
          const at = Date.parse(body.expiresAt);
          if (Number.isFinite(at)) {
            s.ticket = body.ticket;
            s.expiresAt = at;
            s.retryAt = 0;
            return;
          }
        }
        // A refusal that will not change on this page (another host, a site on hold, no such tool): stop asking.
        const status = typeof body?.status === "number" ? body.status : 0;
        if (r.isError && (status === 403 || status === 404 || status === 409 || status === 503)) s.off = true;
        s.retryAt = now() + RETRY_TICKET_MS;
      })
      .catch(() => {
        s.retryAt = now() + RETRY_TICKET_MS;
      })
      .finally(() => {
        s.asking = null;
      });
  };

  const failed = (s: SiteState, dropTicket: boolean) => {
    failures++;
    if (dropTicket) s.ticket = null;
  };

  return {
    cms:
      (org: string, site: string): CmsTransport =>
      async (tool: CmsToolName, args: Record<string, unknown>) => {
        const s = stateOf(org, site);
        const proxied = () => deps.proxy(org, site)(tool, args);
        if (pageOff() || s.off) return proxied();
        refresh(org, site, s);
        if (!DIRECT_TOOLS.has(tool) || !s.ticket || s.expiresAt - now() < MIN_LEFT_MS) return proxied();
        let res: Response;
        try {
          res = await f(`${deps.origin}/api/${encodeURIComponent(org)}/${encodeURIComponent(site)}/tools/${tool}`, {
            method: "POST",
            headers: { "content-type": "application/json", [DIRECT_TICKET_HEADER]: s.ticket },
            body: JSON.stringify(args),
            credentials: "omit",
            cache: "no-store",
          });
        } catch {
          // Offline, blocked or cut: the proxy, as a retry would.
          failed(s, false);
          return proxied();
        }
        const json = (await res.json().catch(() => null)) as ToolResult | null;
        if (!json || typeof json !== "object" || (!("structuredContent" in json) && !("isError" in json))) {
          failed(s, res.status === 401 || res.status === 403);
          return proxied();
        }
        const answer = toolAnswer(json);
        const code = (answer.body as { code?: unknown } | null)?.code;
        if (answer.status >= 400 && typeof code === "string" && PROXY_CODES.has(code)) {
          // A draft only Studio's table knows is not a failure of this path.
          if (code !== "draft_not_found") failed(s, true);
          return proxied();
        }
        failures = 0;
        return { ...answer, timing: res.headers.get("server-timing") ?? answer.timing, transport: "direct" as const };
      },
  };
}
