// The site's watch channel: a WebSocket from each open tab to the site's Durable Object, so a tab knows that its page
// changed (another tab, person or agent saved the same draft; somebody published or rolled back). It only warns: the
// conditional saves and the publish check decide, as before. A message names what changed (draft, block names, versions,
// who, when), never content; the tab reads content through the CMS tools.
//
// Who may open it: a browser cannot set headers on a WebSocket, so the tab first calls the tool `watch_site` (the same
// gate as every CMS call: the app token, then editor:site.read), which answers a ticket. The ticket is signed by this
// Worker, names one person, organization and site, opens one socket within 30 seconds, and travels in
// `Sec-WebSocket-Protocol`, never in a URL. The socket gets messages only while the app token behind its ticket was
// valid (at most 5 minutes): after that, the next message closes it instead, and the tab asks for a new ticket. So an
// access that was revoked ends here as it does on the CMS routes, and an idle tab costs nothing. A tab that takes an
// agent's changes (./relay.ts) opens its next socket before that end, so it stays reachable while it is idle.
import type { Env } from "../env";
import { b64url, hmac, safeEqual } from "../session";
import { fail, ownsSite } from "./direct";
import { CTX_HEADER, type EditorContext } from "./site-object";
import { TOMBSTONE_VERSION } from "@decocms/blocks-npm/protocol";
import { keyClaim, type KeyClaim } from "./draft-keys";
import { MAX_TAB_MESSAGE, WATCH_PROTOCOL, WATCH_TICKET_PREFIX, type Change, type TabMessage } from "./watch-messages";

/** How long a ticket may open a socket. */
export const TICKET_LIFE_S = 30;
/** Set only by the Worker on the request that opens a socket: `<ticket id>.<until, unix seconds>.<1 when the person may write>`. */
export const WATCH_HEADER = "x-editor-watch";
/** A change of more blocks than this names none: the tab compares. */
const MAX_NAMES = 200;

interface Ticket {
  org: string;
  site: string;
  ctx: EditorContext;
  /** Unix seconds: the last moment this ticket opens a socket. */
  exp: number;
  /** Unix seconds: the end of the app token that the ticket came from. */
  until: number;
  /** The token has editor:draft.write (only shown to others: a socket writes nothing). */
  writes: boolean;
  id: string;
}

// The prefix keeps this signature apart from the session cookie's, which the same secret signs.
const sign = (env: Pick<Env, "SESSION_SECRET">, payload: string) => hmac(env.SESSION_SECRET, `watch-ticket.v1.${payload}`);
const encode = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));
const decode = (s: string): unknown => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));

const nowS = () => Math.floor(Date.now() / 1000);

/** The answer of `watch_site`. The caller verified the app token (editor:site.read); `token`: its end, and whether it may write. */
export async function watchTicket(env: Env, org: string, site: string, ctx: EditorContext, token: { exp: number; writes: boolean }): Promise<Response> {
  if (!ownsSite(env, site)) return fail(409, "site_not_on_editor", "This site's drafts are still Studio's: there is no watch channel.");
  if (!env.DELIVERY || !env.CMS_SITE || !env.SESSION_SECRET) return fail(503, "storage_unconfigured", "This deco Editor has no watch channel here.");
  // Nothing of the settings goes along: the socket reads none.
  const ticket: Ticket = { org, site, ctx: { ...ctx, seed: null, settingsWriter: false }, exp: nowS() + TICKET_LIFE_S, until: token.exp, writes: token.writes, id: crypto.randomUUID() };
  const payload = encode(ticket);
  // `until`: the tab opens a new socket before it, while it takes an agent's changes (web/editor/watch.ts).
  return Response.json({ ticket: `${payload}.${await sign(env, payload)}`, until: ticket.until }, { headers: { "cache-control": "no-store" } });
}

/** A ticket that this Worker signed for this org and site and that is still good, or null. */
async function readTicket(env: Env, raw: string, org: string, site: string): Promise<Ticket | null> {
  const [payload, sig, ...rest] = raw.split(".");
  if (!payload || !sig || rest.length || !env.SESSION_SECRET || !safeEqual(sig, await sign(env, payload))) return null;
  try {
    const t = decode(payload) as Ticket;
    return t.org === org && t.site === site && t.exp >= nowS() ? t : null;
  } catch {
    return null;
  }
}

/** `GET /api/:org/:site/watch`: every check is made here, before the request reaches the site's object. */
export async function openWatch(request: Request, env: Env, org: string, site: string): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return fail(426, "upgrade_required", "This address is a WebSocket.");
  // Browsers always send it on a WebSocket, also cross-site: only this app's own pages.
  if (request.headers.get("origin") !== new URL(request.url).origin) return fail(403, "bad_origin", "Only deco Editor's own pages open this.");
  const offered = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((s) => s.trim());
  const raw = offered.find((p) => p.startsWith(WATCH_TICKET_PREFIX))?.slice(WATCH_TICKET_PREFIX.length);
  const ticket = raw && offered.includes(WATCH_PROTOCOL) ? await readTicket(env, raw, org, site) : null;
  if (!ticket) return fail(401, "unauthenticated", "The ticket is missing, wrong or too old.");
  if (!ownsSite(env, site) || !env.DELIVERY || !env.CMS_SITE) return fail(503, "storage_unconfigured", "This deco Editor has no watch channel here.");
  const ns = env.CMS_SITE;
  return ns.get(ns.idFromName(site), { locationHint: "enam" }).fetch(`https://cms-site/${encodeURIComponent(site)}/watch`, {
    headers: { upgrade: "websocket", [CTX_HEADER]: encodeURIComponent(JSON.stringify(ticket.ctx)), [WATCH_HEADER]: `${ticket.id}.${ticket.until}.${ticket.writes ? 1 : 0}` },
  });
}

type Rpc = { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { data?: unknown } };
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Rpc[] => (Array.isArray(v) ? v : [v]).map((c) => rec(c) as Rpc);

/** The blocks a batch on a draft wrote, with their new versions (null: deleted, discarded or not known), or null. */
function writtenBlocks(request: unknown, answer: unknown): Record<string, string | null> | null {
  const answers = list(answer);
  const out: Record<string, string | null> = {};
  for (const call of list(request)) {
    const a = answers.find((x) => x.id === call.id);
    if (!a) continue;
    const params = rec(call.params);
    // A save that stopped part way names what it wrote (`data.landed`).
    const landed = rec(a.error?.data).landed;
    if (Array.isArray(landed)) for (const n of landed) out[String(n)] = null;
    if (a.error) continue;
    if (call.method === "blocks.apply") {
      for (const n of Array.isArray(params.delete) ? params.delete : []) out[String(n)] = null;
      for (const [n, v] of Object.entries(rec(rec(a.result).versions))) out[n] = typeof v === "string" && v !== TOMBSTONE_VERSION ? v : null;
    } else if (call.method === "changes.discard") for (const n of Array.isArray(params.names) ? params.names : []) out[String(n)] = null;
  }
  return Object.keys(out).length ? out : null;
}

/** What a successful call changed for the other tabs, or null. `path` is the object's (`/<site>/drafts/...`). */
export function changeOf(method: string, path: string, request: string | null, answer: unknown, by: string): Change | null {
  const [, root, id, action] = path.split("/").slice(1);
  const at = nowS();
  // A draft's own schema and preview address. The site's schema (`PUT schema`) is the Worker's, not this object's: no news.
  if (method === "PUT") return root === "drafts" && id && action === "schema" ? { t: "schema", draft: decodeURIComponent(id), by, at } : null;
  if (method === "PATCH") {
    if (root !== "drafts" || !id || action !== undefined || !request || !("previewServerUrl" in rec(JSON.parse(request)))) return null;
    const url = rec(answer).previewServerUrl;
    return { t: "preview", draft: decodeURIComponent(id), previewServerUrl: typeof url === "string" ? url : null, by, at };
  }
  if (method !== "POST") return null;
  if ((root === "drafts" && action === "publish") || (root === "releases" && action === "rollback")) {
    if (rec(answer).result !== "published") return null;
    return { t: "released", by, at, draft: root === "drafts" ? decodeURIComponent(id!) : null };
  }
  if (root !== "drafts" || action !== "rpc" || !request) return null;
  const blocks = writtenBlocks(JSON.parse(request), answer);
  if (!blocks) return null;
  return { t: "saved", draft: decodeURIComponent(id!), blocks: Object.keys(blocks).length > MAX_NAMES ? null : blocks, by, at };
}

const withKey = (key: KeyClaim | null) => (key ? { key } : {});

/** A tab's message, with only the known fields, cut to length; null when it is not one. */
export function tabMessage(raw: unknown): TabMessage | null {
  if (typeof raw !== "string" || raw.length > MAX_TAB_MESSAGE) return null;
  let m: Record<string, unknown>;
  try {
    m = rec(JSON.parse(raw));
  } catch {
    return null;
  }
  if (m.t !== "here") return null;
  const text = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : null);
  const s = rec(m.section);
  const name = text(s.name, 120);
  const i = Number(s.i);
  return {
    t: "here",
    draft: text(m.draft, 255),
    page: text(m.page, 512),
    section: name && Number.isInteger(i) && i >= 0 && i < 10_000 ? { i, name } : null,
    idle: Math.min(86_400, Math.max(0, Math.floor(Number(m.idle)) || 0)),
    ...(m.relay === true ? { relay: true } : {}),
    ...withKey(keyClaim(m.key)),
  };
}
