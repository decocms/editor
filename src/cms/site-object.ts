// The site's Durable Object (`CMS_SITE`, one per site, placed in Eastern North America next to the delivery bucket). For
// a site this editor owns (src/cms/direct.ts), it runs every CMS route after the Worker verified the person's app token
// from deco Studio: Studio's own routes (./studio/routes-cms.ts, vendored with the gates injected), over the R2 bucket
// and the drafts index in its SQLite (./drafts-table.ts), plus routes of its own: `PATCH drafts/:name` (label and color)
// and `GET`/`PATCH settings` (the site's settings, which this editor owns). Only this Worker reaches it (no public
// route); it trusts the context the Worker sends (`x-editor-ctx`), and nothing reaches it before the token is verified.
//
// Every request names the organization of the token (its Studio id): the first write records it as the owner
// (`id:<id>`), and any request (read or write) of another organization is refused (409 site_owner_changed). The object
// also records the site it serves on first use and refuses a path naming another site.
//
// The site's settings (preview server, production address, instant preview) live here. The first request that brings
// them in its token (Studio's project values) imports them once; from then on only `PATCH settings` changes them.
//
// Writes of one draft name run one at a time here (create, delete, rename, publish, saves): `ensure` never hands back a
// row that a `discard` is deleting. Publishes of different names stay concurrent; latest.json's `If-Match` orders them.
//
// Open tabs watch the site through WebSockets that this object holds with the hibernation API (./watch.ts): after a save,
// a publish or a rollback, each one is told what changed. A tab says where its person is, and the others are told. With no
// tab open, nothing is done. An agent's change for the person's open editor (`edit_open_draft`, ./relay.ts) goes to one
// tab of that person here, and its answer goes back to the tool's call: the object applies nothing itself. The draft
// key that lets a Studio chat do that (./draft-keys.ts) lives here only as a hash on the tab's own socket, no storage.
//
// While a site is held on Studio's routes (CMS_EDITOR_SITES, see direct.ts) the Worker still sends its checked saves
// here as a job on `/rpc` (./legacy.ts).
import { Hono } from "hono";
import type { SeedSettings } from "../app-token";
import type { Env } from "../env";
import { draftsTable, migrate, parseLabelPatch, type DraftsTable, type SiteSettingsRecord } from "./drafts-table";
import { draftReadsOnce } from "./draft-reads";
import { runRpcJob, type RpcJob } from "./legacy";
import { type HostsSync, syncPreviewHosts, withDraftHosts } from "./preview-trust";
import { createR2DeliveryStore } from "./r2-store";
import { effectivePreviewAddresses, parseSettingsPatch, settingsHosts } from "./settings";
import { bodyCacheBytes, readLatest } from "./studio/cms-release";
import { createDeliveryPurge, type DeliveryPurge } from "./studio/delivery-purge";
import { bareEtag, CACHE_SCHEMA, deliveryKeys, type DeliveryStore } from "./studio/delivery-store";
import { createCmsRoutes, type CmsEnv, type CmsSite as CmsSiteContext } from "./studio/routes-cms";
import type { CmsVia } from "./studio/shared";
import { changeOf, tabMessage, WATCH_HEADER } from "./watch";
import { MAX_RELAY_REPLY, WATCH_PROTOCOL, WATCH_RENEW, type Place, type Presence, type RelayMessage, type WatchMessage } from "./watch-messages";
import { isHandoff, RELAY_WAIT_MS, type Handoff, type Outcome } from "../handoff";
import { BAD_KEYS_PER_MINUTE, DRAFT_KEY_HEADER, keyMac, pickTab, RELAY_HEADER, RELAYS_AT_ONCE, RELAYS_PER_MINUTE } from "./relay";
import { bindKey, draftKeyHash, DRAFT_KEY, keyAlive, type KeyClaim } from "./draft-keys";

/** What the Worker proved from the app token before it called the object (header `x-editor-ctx`, URI-encoded JSON). */
export interface EditorContext {
  userId: string;
  via: CmsVia;
  /** The token's organization: its Studio id (the owner) and slug (to upgrade an owner recorded by slug). */
  owner: { id: string; slug: string };
  /** The site's Studio project id, from the token, or null. */
  projectId: string | null;
  /** The settings in the token, for the one-time import, or null. */
  seed: SeedSettings | null;
  /** The token holds editor:settings.write: settings answers then name who changed them last. */
  settingsWriter?: boolean;
}

export const CTX_HEADER = "x-editor-ctx";
/** Marks the Worker's internal save job of a site on hold (`/rpc`, ./legacy.ts); with it, `x-editor-ctx` is required too. */
/** Set only by the Worker (src/cms/studio-drafts.ts): the internal routes of Studio's drafts (list with `dismissed`, `adopt`). */
export const STUDIO_DRAFTS_HEADER = "x-editor-studio-drafts";
export const RPC_JOB_HEADER = "x-editor-rpc-job";

/** Is the edge purge configured? Without it, publish and rollback are refused before they write. */
export const purgeConfigured = (env: Pick<Env, "CF_PURGE_API_TOKEN" | "CF_DELIVERY_ZONE_ID">) => !!(env.CF_PURGE_API_TOKEN && env.CF_DELIVERY_ZONE_ID);

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The content protocol's route of a draft (a save batch). */
const isRpc = (method: string, path: string) => method === "POST" && /^\/[^/]+\/drafts\/[^/]+\/rpc$/.test(path);

/** The routes that move latest.json. */
const isRelease = (method: string, path: string) => method === "POST" && (/^\/[^/]+\/drafts\/[^/]+\/publish$/.test(path) || /^\/[^/]+\/releases\/[^/]+\/rollback$/.test(path));

/** The context in the header, or null when its shape is wrong. */
export function parseContext(raw: string | null): EditorContext | null {
  if (!raw) return null;
  let v: Partial<EditorContext> | null;
  try {
    v = JSON.parse(decodeURIComponent(raw)) as Partial<EditorContext>;
  } catch {
    return null;
  }
  if (!v || typeof v.userId !== "string" || typeof v.via !== "string") return null;
  if (!v.owner || typeof v.owner.id !== "string" || !v.owner.id || typeof v.owner.slug !== "string") return null;
  return { userId: v.userId, via: v.via, owner: v.owner, projectId: typeof v.projectId === "string" ? v.projectId : null, seed: v.seed ?? null, settingsWriter: v.settingsWriter === true };
}

const DEFAULT_SETTINGS: Omit<SiteSettingsRecord, "updatedAt"> = { previewServerUrl: null, productionUrl: null, fastPreviewInPlace: false, source: "default", updatedBy: null };

/** Sockets of one site and of one person at most: a tab has one, so more is a fault (or abuse). */
const MAX_SOCKETS = 2_000;
const MAX_SOCKETS_PER_PERSON = 50;
/** A tab that says more than this in a minute is closed. */
const MAX_MESSAGES_PER_MINUTE = 120;

/** What a socket keeps through hibernation. */
interface Watcher {
  user: string;
  /** Unix seconds: the end of the app token behind its ticket. */
  until: number;
  /** Its ticket, used once; it is also the socket's name for the other tabs (it opens nothing any more). */
  ticket: string;
  writes: boolean;
  /** The tab applies the changes an agent sends to its person (./relay.ts). */
  relay?: boolean;
  /** The site of this object, as the socket's request named it (the draft key's MAC is for it). */
  site?: string;
  /** The org of the token that opened it (its Studio id and slug then). */
  org?: { id: string; slug: string };
  /**
   * The draft key that this socket stands for (./draft-keys.ts): its hash and when the tab made it. Only while the tab
   * takes changes, may write, and is in a draft; the key is for that draft.
   */
  key?: KeyClaim;
  /** Where the tab is, when it said so, and when its person last did something (unix seconds). */
  place?: Place;
  active?: number;
}

export class CmsSite {
  /** The tickets used here lately (with the open sockets' own, so a hibernation in between forgets none that matters). */
  private readonly usedTickets = new Set<string>();
  /** Messages per socket in the running minute. */
  private said = { minute: 0, count: new Map<string, number>() };
  private readonly table: DraftsTable;
  /** Per draft name: the tail of its queue of writes. */
  private readonly locks = new Map<string, Promise<unknown>>();
  /** When this instance started (ms) and the requests it took since: its age in each answer's `x-do-timing`. */
  private readonly started = Date.now();
  private requests = 0;
  /**
   * The changes sent to a tab that has not answered yet, by id: the tab's ticket, its person and draft, the blocks the
   * change names, and the versions that this person's saves of those blocks in that draft made meanwhile.
   */
  private readonly relays = new Map<string, { ticket: string; user: string; draft: string; blocks: Set<string>; saves: Map<string, Set<string>>; done(o: Outcome | null): void }>();
  /** Changes sent per person in the running minute. */
  private relayRate = { minute: 0, count: new Map<string, number>() };
  /** Wrong draft keys in the running minute. */
  private badKeys = { minute: 0, count: 0 };

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {
    migrate(state.storage.sql);
    this.table = draftsTable(state.storage.sql);
    // Answered by the runtime, with no wake-up of this object: it keeps an idle socket open.
    if (typeof WebSocketRequestResponsePair !== "undefined") state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    this.requests++;
    const entered = performance.now();
    const entry: Entry = { body: 0, sent: 0, wait: 0 };
    return withEntry(await this.serve(request, entry), entered, entry);
  }

  /** One request; `entry` gets the time its body took to arrive, its size, and the time it waited for its draft's lock. */
  private async serve(request: Request, entry: Entry): Promise<Response> {
    if (!this.env.DELIVERY) return Response.json({ error: "no CMS storage binding", code: "storage_unconfigured" }, { status: 503 });
    const url = new URL(request.url);
    const method = request.method;
    const ctx = parseContext(request.headers.get(CTX_HEADER));
    // A relayed change comes with a verified person (the context) or with a draft key that this object checks.
    const relaying = method === "POST" && request.headers.get(RELAY_HEADER) === "1" && /^\/[^/]+\/relay$/.test(url.pathname);
    if (!ctx && !relaying) return Response.json({ error: "no context", code: "bad_request" }, { status: 400 });
    if (url.pathname === "/rpc" && ctx) {
      if (method !== "POST" || request.headers.get(RPC_JOB_HEADER) !== "1") return Response.json({ error: "not found", code: "not_found" }, { status: 404 });
      return this.legacyRpc(request, ctx, entry);
    }
    // The object serves one site: the first request records its name, and a path that names another site (whatever
    // the Worker let through) is refused.
    let site: string;
    try {
      site = decodeURIComponent(url.pathname.split("/")[1] ?? "");
    } catch {
      site = "";
    }
    if (!site || !this.table.checkSite(site)) return Response.json({ error: "This object serves another site.", code: "site_mismatch" }, { status: 404 });
    // Bodies are read once here (the lock needs the name of `POST drafts`), then given to the routes as text.
    const arriving = performance.now();
    const text = method === "GET" || method === "HEAD" ? null : await request.text();
    entry.body = performance.now() - arriving;
    entry.sent = text?.length ?? 0;
    if (relaying) return this.relay(text, ctx, request.headers.get(DRAFT_KEY_HEADER));
    if (!ctx) return Response.json({ error: "no context", code: "bad_request" }, { status: 400 });
    const owner = this.table.checkOwner({ ...ctx.owner, projectId: ctx.projectId }, WRITE_METHODS.has(method));
    if (!owner.ok) {
      console.warn(JSON.stringify({ event: "cms.owner_refused", site, org: ctx.owner.id, user: ctx.userId }));
      return Response.json({ error: "This site's drafts belong to another organization.", code: "site_owner_changed" }, { status: 409 });
    }
    if (owner.event) console.log(JSON.stringify({ event: `cms.owner_${owner.event}`, site, org: ctx.owner.id, slug: ctx.owner.slug, project: ctx.projectId, user: ctx.userId }));
    if (request.headers.has(WATCH_HEADER)) return this.watch(request.headers.get(WATCH_HEADER)!, ctx, site);
    const settings = this.siteSettings(ctx);
    const name = lockName(method, url.pathname, text);
    const asked = performance.now();
    const run = () => {
      entry.wait = performance.now() - asked;
      return this.route(new Request(url, { method, headers: request.headers, body: text }), ctx, settings, url.pathname);
    };
    return this.announce(await (name ? this.locked(name, run) : run()), method, url.pathname, text, ctx);
  }

  /** Opens a tab's socket. The Worker checked the ticket, the origin and the access (./watch.ts). */
  private watch(header: string, ctx: EditorContext, site: string): Response {
    const [ticket = "", until, writes] = header.split(".");
    const open = this.state.getWebSockets();
    if (this.usedTickets.has(ticket) || open.some((ws) => watcherOf(ws)?.ticket === ticket)) return Response.json({ error: "This ticket was used.", code: "unauthenticated" }, { status: 401 });
    if (open.length >= MAX_SOCKETS || this.state.getWebSockets(ctx.userId).length >= MAX_SOCKETS_PER_PERSON) return Response.json({ error: "Too many open tabs.", code: "too_many" }, { status: 429 });
    if (this.usedTickets.size > 1_000) this.usedTickets.clear();
    this.usedTickets.add(ticket);
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.state.acceptWebSocket(server, [ctx.userId]);
    server.serializeAttachment({ user: ctx.userId, until: Number(until) || 0, ticket, writes: writes === "1", site, org: { id: ctx.owner.id, slug: ctx.owner.slug } } satisfies Watcher);
    tell(server, { t: "hello", you: ctx.userId, here: open.flatMap((ws) => presenceOf(watcherOf(ws)) ?? []) });
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": WATCH_PROTOCOL } });
  }

  /**
   * An agent's change (or read) for a person's open editor (./relay.ts). The person is `ctx` (the Worker verified an app
   * token or a grant), or the one of the draft key `key`: the person of the open socket that bound its hash. It goes to
   * one tab of that person only (with a key: a socket that bound it), and the answer is that tab's outcome, or null when
   * it did not answer in time.
   */
  private async relay(text: string | null, ctx: EditorContext | null, key: string | null): Promise<Response> {
    let h: unknown = null;
    try {
      h = JSON.parse(text ?? "null");
    } catch {}
    if (!isHandoff(h)) return Response.json({ error: "Not a change for the editor.", code: "bad_request" }, { status: 400 });
    let user: string;
    let keyHash: string | undefined;
    if (ctx) {
      if (!this.table.checkOwner({ ...ctx.owner, projectId: ctx.projectId }, false).ok) return Response.json({ error: "This site's drafts belong to another organization.", code: "site_owner_changed" }, { status: 409 });
      user = ctx.userId;
    } else {
      // The key first: a valid key is never refused because of wrong ones. A wrong key is the card road's, never an
      // error; past the budget it is not even logged. (The Worker already refused keys it did not sign for this site.)
      const why = await this.keyRefusal(key, h);
      if (typeof why === "string") {
        const minute = Math.floor(Date.now() / 60_000);
        if (this.badKeys.minute !== minute) this.badKeys = { minute, count: 0 };
        if (++this.badKeys.count <= BAD_KEYS_PER_MINUTE) console.warn(JSON.stringify({ event: "cms.relay", outcome: "key_refused", why }));
        return Response.json({ delivered: false, reason: "key-refused" });
      }
      ({ user, keyHash } = why);
    }
    const minute = Math.floor(Date.now() / 60_000);
    if (this.relayRate.minute !== minute) this.relayRate = { minute, count: new Map() };
    const sent = (this.relayRate.count.get(user) ?? 0) + 1;
    const waiting = [...this.relays.values()].filter((r) => r.user === user).length;
    if (sent > RELAYS_PER_MINUTE || waiting >= RELAYS_AT_ONCE) return Response.json({ error: "Too many changes sent to the editor at once. Wait a minute, then send one change at a time.", code: "too_many" }, { status: 429 });
    this.relayRate.count.set(user, sent);
    const tabs = (this.state.getWebSockets?.(user) ?? []).flatMap((socket) => {
      const t = watcherOf(socket);
      return t ? [{ tab: t, socket }] : [];
    });
    const pick = pickTab(tabs, user, h, Math.floor(Date.now() / 1000), keyHash);
    if (!("socket" in pick)) return Response.json(pick);
    const ticket = watcherOf(pick.socket)!.ticket;
    const id = crypto.randomUUID();
    try {
      pick.socket.send(JSON.stringify({ t: "relay", id, handoff: h } satisfies RelayMessage));
    } catch {
      return Response.json({ delivered: false, reason: "no-editor" });
    }
    const draft = h.draft;
    const blocks = new Set(h.read ?? h.changes.map((c) => c.block));
    const outcome = await new Promise<Outcome | null>((resolve) => {
      const timer = setTimeout(() => done(null), RELAY_WAIT_MS);
      const done = (o: Outcome | null) => {
        clearTimeout(timer);
        this.relays.delete(id);
        resolve(o);
      };
      this.relays.set(id, { ticket, user, draft, blocks, saves: new Map(), done });
    });
    console.log(JSON.stringify({ event: "cms.relay", user, by: ctx ? "token" : "draft_key", draft, read: !!h.read, outcome: outcome ? (outcome.status === "refused" ? `refused:${outcome.reason}` : outcome.status) : "no_answer" }));
    return Response.json({ delivered: true, outcome });
  }

  /**
   * Who a draft key stands for: the person of an open socket that bound its hash, on the draft and the org of the call,
   * within the key's life. Else why not (for the log). The org must still own this site's drafts.
   */
  private async keyRefusal(key: string | null, h: Handoff): Promise<{ user: string; keyHash: string } | string> {
    if (!key || !DRAFT_KEY.test(key)) return "no_key";
    const hash = await draftKeyHash(key);
    const nowS = Math.floor(Date.now() / 1000);
    const bound = (this.state.getWebSockets?.() ?? []).flatMap((ws) => {
      const w = watcherOf(ws);
      return w?.key?.hash === hash ? [w] : [];
    });
    const w = bound.find((b) => keyAlive(b.key!, nowS) && b.until > nowS);
    if (!w) return bound.length ? "ended" : "unknown";
    if (w.place?.draft !== h.draft) return "other_draft";
    if (!w.org || w.org.slug !== h.org || !this.table.checkOwner({ ...w.org, projectId: null }, false).ok) return "other_org";
    return { user: w.user, keyHash: hash };
  }

  /**
   * A tab's answer to a relayed change: only from the tab it was sent to, only for the draft and the blocks the change
   * names. A version stays only when the tab reported it AND this object saw that person save it in that draft meanwhile.
   */
  private relayed(ws: WebSocket, raw: string) {
    let m: { id?: unknown; outcome?: unknown } = {};
    try {
      m = JSON.parse(raw) as typeof m;
    } catch {
      return;
    }
    const pending = typeof m.id === "string" ? this.relays.get(m.id) : undefined;
    if (!pending || watcherOf(ws)?.ticket !== pending.ticket) return;
    const o = relayOutcome(m.outcome);
    if (!o) return pending.done({ status: "refused", reason: "error", detail: "The editor's answer was not readable." });
    if (o.status === "refused") return pending.done(o);
    if (o.draft !== pending.draft) return pending.done({ status: "refused", reason: "error", detail: "The editor answered for another draft." });
    if (o.status === "read") return pending.done({ ...o, blocks: Object.fromEntries(Object.entries(o.blocks).filter(([b]) => pending.blocks.has(b))) });
    const named = (list: string[]) => list.filter((b) => pending.blocks.has(b));
    const saved = named(o.status === "saved" ? o.blocks : (o.saved ?? []));
    // (a "pending" names the blocks that the tab applied and could not save: never "saved")
    const versions = Object.fromEntries(saved.flatMap((b) => (o.versions?.[b] && pending.saves.get(b)?.has(o.versions[b]) ? [[b, o.versions[b]]] : [])));
    const v = Object.keys(versions).length ? { versions } : {};
    if (o.status === "saved") return pending.done({ status: "saved", draft: o.draft, blocks: saved, ...v });
    if (o.status === "pending") return pending.done({ status: "pending", draft: o.draft, blocks: named(o.blocks), saved, ...v, ...(o.detail ? { detail: o.detail } : {}) });
    pending.done({ status: "conflict", draft: o.draft, blocks: named(o.blocks), saved, ...v });
  }

  /** Tells the open tabs what a successful call changed; the answer goes on as it is. Never fails the call. */
  private async announce(res: Response, method: string, path: string, text: string | null, ctx: EditorContext): Promise<Response> {
    // An answer without a body (204) can't be rebuilt with one, and says nothing: it goes on as it is.
    if (!ANNOUNCED.has(method) || !res.ok || res.status === 204 || res.body === null) return res;
    const open = this.state.getWebSockets?.() ?? []; // (the tests of the CMS routes give a state without sockets)
    if (!open.length) return res;
    const body = await res.text();
    try {
      const change = changeOf(method, path, text, JSON.parse(body), ctx.userId);
      if (change) for (const ws of open) tell(ws, change);
      // A save of a person whose editor applies a relayed change: the versions it made, for relayed() to check.
      if (change?.t === "saved" && change.blocks)
        for (const r of this.relays.values())
          if (r.user === ctx.userId && r.draft === change.draft)
            for (const [b, v] of Object.entries(change.blocks)) if (v && r.blocks.has(b)) r.saves.set(b, (r.saves.get(b) ?? new Set()).add(v));
    } catch (e) {
      console.warn(JSON.stringify({ event: "cms.watch.failed", path, error: e instanceof Error ? e.message : String(e) }));
    }
    return new Response(body, res);
  }

  /** A tab says where its person is: kept with its socket (no storage) and told to the others. Nothing else is read. */
  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const w = watcherOf(ws);
    if (!w) return;
    const minute = Math.floor(Date.now() / 60_000);
    if (this.said.minute !== minute) this.said = { minute, count: new Map() };
    const count = (this.said.count.get(w.ticket) ?? 0) + 1;
    this.said.count.set(w.ticket, count);
    if (count > MAX_MESSAGES_PER_MINUTE) return ws.close(1008, "too many messages");
    // Its token ended: it must prove its access again before it is heard.
    if (w.until * 1000 <= Date.now()) return ws.close(WATCH_RENEW, "renew");
    if (typeof raw === "string" && raw.startsWith('{"t":"relayed"') && raw.length <= MAX_RELAY_REPLY) return this.relayed(ws, raw);
    const m = tabMessage(raw);
    if (!m) return;
    const place = { draft: m.draft, page: m.page, section: m.section };
    const { key: _was, ...rest } = w;
    const next: Watcher = { ...rest, place, active: Math.floor(Date.now() / 1000) - m.idle, relay: m.relay === true };
    // The draft key of this socket: the one the tab sends now, for the draft it is in, while it takes changes and may
    // write; else none. The same hash on an open socket of this person (this one before, or a reconnect) keeps the
    // oldest start, so a key never lives longer than KEY_LIFE_S from when the tab made it.
    if (m.key && next.relay && next.writes && place.draft) {
      const earlier = this.state.getWebSockets(w.user).flatMap((o) => {
        const k = watcherOf(o)?.key;
        return k?.hash === m.key!.hash ? [k.since] : [];
      });
      const key = bindKey(m.key, Math.floor(Date.now() / 1000), earlier.length ? Math.min(...earlier) : undefined);
      if (key) next.key = key;
    }
    ws.serializeAttachment(next);
    // A key bound now: the server's MAC for the tab, which signs the key it gives the chat (./relay.ts signedDraftKey).
    if (next.key && next.key.hash !== w.key?.hash && next.site && this.env.SESSION_SECRET) {
      const { hash } = next.key;
      void keyMac(this.env, next.site, hash).then((mac) => tell(ws, { t: "key", hash, mac }));
    }
    const here = presenceOf(next);
    if (here) this.tellOthers(ws, { t: "here", ...here });
    // It left its draft: the others no longer see it there.
    else if (w.place?.draft) this.tellOthers(ws, { t: "gone", id: w.ticket });
  }
  webSocketClose(ws: WebSocket) {
    const w = watcherOf(ws);
    // A tab that closes before it answered: the tool says that nobody confirmed the change.
    for (const r of this.relays.values()) if (r.ticket === w?.ticket) r.done(null);
    if (w?.place?.draft) this.tellOthers(ws, { t: "gone", id: w.ticket });
  }
  webSocketError(ws: WebSocket) {
    this.webSocketClose(ws);
  }
  private tellOthers(from: WebSocket, message: WatchMessage) {
    for (const ws of this.state.getWebSockets()) if (ws !== from) tell(ws, message);
  }

  /** The site's settings: imported once from the token's seed when there are none yet; defaults until then. */
  private siteSettings(ctx: EditorContext): SiteSettingsRecord {
    const kept = this.table.settings();
    if (kept) return kept;
    const now = new Date().toISOString();
    if (!ctx.seed) return { ...DEFAULT_SETTINGS, updatedAt: now };
    const imported: SiteSettingsRecord = { ...ctx.seed, source: "studio", updatedAt: now, updatedBy: null };
    this.table.saveSettings(imported);
    console.log(JSON.stringify({ event: "cms.settings.imported", org: ctx.owner.id, user: ctx.userId, previewServerUrl: imported.previewServerUrl, productionUrl: imported.productionUrl }));
    return imported;
  }

  /** `fn` after every earlier write of `name` here has finished. */
  private async locked(name: string, fn: () => Promise<Response>): Promise<Response> {
    const before = this.locks.get(name) ?? Promise.resolve();
    const mine = before.then(fn, fn);
    const tail = mine.catch(() => {});
    this.locks.set(name, tail);
    try {
      return await mine;
    } finally {
      if (this.locks.get(name) === tail) this.locks.delete(name);
    }
  }

  private async route(request: Request, ctx: EditorContext, settings: SiteSettingsRecord, path: string): Promise<Response> {
    const timing = this.timing();
    const bucket = createR2DeliveryStore(this.env.DELIVERY!, timing.store);
    // A save batch reads each draft object once (./draft-reads.ts): only the content protocol's route.
    const store = isRpc(request.method, path) ? draftReadsOnce(bucket) : bucket;
    const release = isRelease(request.method, path);
    const purge = recordingPurge(createDeliveryPurge({ zoneId: this.env.CF_DELIVERY_ZONE_ID, apiToken: this.env.CF_PURGE_API_TOKEN }));
    const table = this.table;
    const preview = effectivePreviewAddresses(settings, ctx.seed);
    const previewHosts = (site: string) => this.syncDraftHosts(site, store, purge, settingsHosts(preview));
    // A deleted draft's own address leaves latest.json with the draft (below).
    const deleted = request.method === "DELETE" ? lockName("DELETE", path, null) : null;
    const hadAddress = deleted !== null && !!(await table.get(decodeURIComponent(path.split("/")[1] ?? ""), deleted))?.previewServerUrl;
    const app = new Hono<CmsEnv>();
    // The site's settings (the Worker checked editor:settings.write before a PATCH). Who changed them last is shown only
    // to someone who may change them (`settingsWriter`, from the token).
    const writer = ctx.settingsWriter === true;
    const shown = (r: SiteSettingsRecord) => (writer ? r : { ...r, updatedBy: undefined });
    app.get("/:site/settings", (c) => c.json(shown(settings)));
    app.patch("/:site/settings", async (c) => {
      const patch = parseSettingsPatch(await c.req.json().catch(() => null));
      if (!patch) return c.json({ error: "previewServerUrl and productionUrl must be http(s) addresses or null; fastPreviewInPlace a boolean.", code: "invalid_body" }, 400);
      // Read again after the body: another PATCH may have saved meanwhile.
      const before = this.table.settings() ?? settings;
      const next: SiteSettingsRecord = { ...before, ...patch, source: "editor", updatedAt: new Date().toISOString(), updatedBy: ctx.userId };
      this.table.saveSettings(next);
      this.retire(before, next);
      for (const key of ["previewServerUrl", "productionUrl"] as const) {
        if (before[key] !== next[key]) console.log(JSON.stringify({ event: "cms.settings.changed", site: c.req.param("site"), key, from: before[key], to: next[key], user: ctx.userId, org: ctx.owner.id }));
      }
      return c.json(shown(next));
    });
    // Studio's drafts (src/cms/studio-drafts.ts), only for the Worker: the client's routes never set this header.
    if (request.headers.get(STUDIO_DRAFTS_HEADER) === "1") {
      app.get("/:site/drafts", async (c) => c.json({ drafts: await table.list(c.req.param("site")), dismissed: table.dismissed() }, 200, { "cache-control": "no-store" }));
      app.post("/:site/drafts/:name/adopt", async (c) => {
        const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
        const name = c.req.param("name");
        const ok =
          b && typeof b.slug === "string" && /^[A-Za-z0-9_-]{22}$/.test(b.slug) && typeof b.createdBy === "string" && typeof b.via === "string" && typeof b.createdAt === "string" && !Number.isNaN(Date.parse(b.createdAt));
        if (!ok) return c.json({ error: "invalid adopt body", code: "invalid_body" }, 400);
        const row = table.adopt({
          site: c.req.param("site"),
          name,
          slug: b.slug as string,
          createdBy: b.createdBy as string,
          via: b.via as CmsVia,
          createdAt: b.createdAt as string,
          label: typeof b.label === "string" ? b.label : null,
          color: typeof b.color === "string" ? b.color : null,
        });
        if (row) console.log(JSON.stringify({ event: "cms.draft.adopted", site: row.site, name, user: ctx.userId, org: ctx.owner.id }));
        return row ? c.json(row) : c.json({ error: "Not adopted", code: "not_adopted" }, 409);
      });
    }
    // A draft's display name, color and own preview address (null: back to the site's). A new address is in latest.json
    // before the answer (`previewHosts` says so when it is not); the address is saved anyway, and to set it again retries.
    // `trustHost: false` keeps the address's host out of latest.json, and this call removes it if a trusted address of
    // the draft put it there (latest.json is public, and a coding session's dev server shows the site's source).
    app.patch("/:site/drafts/:name", async (c) => {
      const patch = parseLabelPatch(await c.req.json().catch(() => null));
      if (!patch)
        return c.json(
          { error: "A label (1-80 characters), a color (orange, violet, blue, pink, amber, teal), a previewServerUrl (an http(s) address, or null) and/or trustHost (a boolean).", code: "invalid_body" },
          400,
        );
      const row = table.setLabel(c.req.param("site"), c.req.param("name"), patch);
      const hosts = row && (patch.previewServerUrl !== undefined || patch.trustHost !== undefined) ? await previewHosts(row.site) : null;
      if (row && hosts) console.log(JSON.stringify({ event: "cms.draft.preview", site: row.site, name: row.name, to: row.previewServerUrl, trustHost: row.trustHost, hosts, user: ctx.userId, org: ctx.owner.id }));
      return row ? c.json(hosts ? { ...row, previewHosts: hosts } : row) : c.json({ error: "Draft not found", code: "draft_not_found" }, 404);
    });
    // `deco schema push --draft`: the draft's own schema, which its `schema.get` reads instead of the site's. The
    // Worker checked the body (a JSON object, the size) and editor:draft.write.
    app.put("/:site/drafts/:name/schema", async (c) => {
      const site = c.req.param("site");
      const name = c.req.param("name");
      const row = await table.get(site, name);
      if (!row) return c.json({ error: "Draft not found", code: "draft_not_found" }, 404);
      const body = await c.req.text();
      let schema: unknown;
      try {
        schema = JSON.parse(body);
      } catch {
        return c.json({ error: "The schema isn't JSON", code: "invalid_body" }, 400);
      }
      if (!schema || typeof schema !== "object" || Array.isArray(schema)) return c.json({ error: "The schema isn't a JSON object", code: "invalid_body" }, 400);
      const { etag } = await store.putText(deliveryKeys.draftSchema(site, row.slug), body, CACHE_SCHEMA);
      table.markOwnSchema(site, name);
      console.log(JSON.stringify({ event: "cms.draft.schema", site, name, user: ctx.userId, org: ctx.owner.id }));
      const blocksMajor = (schema as { blocksMajor?: unknown }).blocksMajor === 8 ? 8 : null;
      return c.json({ etag: bareEtag(etag), blocksMajor, draft: name }, 200, { "cache-control": "no-store" });
    });
    app.route(
      "/",
      createCmsRoutes({
        // Publish and rollback purge latest.json at the edge: without the purge configured they are refused (503
        // hosted_delivery_unconfigured) before they write anything. Everything else needs only the bucket.
        buckets: () => (release && !purgeConfigured(this.env) ? null : { store, purge }),
        draftTable: () => table,
        // The hosts of the current settings (the route adds loopback and the preview server), plus the hosts the live
        // release trusts that no past setting of this editor put there (Studio's, e.g. its deco.cx domains). A host of
        // a preview server or production address that was changed is not carried over.
        // A publish attempt gives its own read of latest.json (`known`, which its If-Match checks): not read again.
        siteDomains: async (site, known) => {
          const live = known ? known.release : await readLatest(store, site);
          const retired = table.retiredHosts();
          // The editor's addresses win; Studio's (the seed) fill what they lack, except a host this editor retired
          // (changed or removed here), which a fallback must not bring back.
          const own = new Set(settingsHosts(settings));
          const fallback = settingsHosts(effectivePreviewAddresses(settings, ctx.seed)).filter((h) => own.has(h) || !retired.includes(h));
          // A draft's own preview address (a pull request's deploy) is trusted as the preview server is, also when the
          // settings retired that host; the host of a draft that is gone is not.
          const current = live?.latest.previewHosts ?? [];
          table.noteDraftHosts(current);
          const trusted = trustedHosts(settings, [...fallback.filter((h) => !own.has(h)), ...current], retired);
          return withDraftHosts(trusted, { current: table.draftPreviewHosts(), added: table.addedDraftHosts() }, [...own, ...fallback]);
        },
        gate: async (c): Promise<CmsSiteContext> => ({
          organizationId: ctx.owner.id,
          site: c.req.param("site") ?? "",
          project: ctx.projectId ? { id: ctx.projectId, metadata: preview } : null,
          // The editor's settings win, Studio's (the seed) only fills what they lack; both hold without a linked Studio
          // project (a site whose token names none). See `effectivePreviewAddresses`.
          settings: preview,
          userId: ctx.userId,
          via: ctx.via,
        }),
      }),
    );
    let res = await app.fetch(request);
    if (release && res.ok) res = await this.afterRelease(res, path, purge, previewHosts);
    if (hadAddress && res.ok) {
      const site = decodeURIComponent(path.split("/")[1] ?? "");
      console.log(JSON.stringify({ event: "cms.draft.preview", site, name: deleted, to: null, hosts: await previewHosts(site), user: ctx.userId, org: ctx.owner.id }));
    }
    const out = new Response(res.body, res);
    out.headers.set("x-do-timing", timing.header());
    return out;
  }

  /**
   * This request's `x-do-timing` (src/cms/direct.ts puts it in Server-Timing, web/editor/perf.ts `saveTiming` reads it):
   * `<n> ops <ms>ms run <ms>ms` (the bucket operations, their summed time, the object's own run), then what tells a
   * slow run's causes apart: `max` the slowest operation (one slow R2 call, or all of them), `read` the KB of bodies
   * read (the draft's size), `age` and `reqs` this instance's seconds and requests since it started (an object that
   * slows as it ages, and is fast again after a restart), `cache` the KB of bodies this isolate holds (memory), `ws` the
   * open tabs' sockets. `fetch` adds what came before and after the run (`withEntry`).
   */
  private timing() {
    const t = performance.now();
    let n = 0;
    let ms = 0;
    let max = 0;
    let read = 0;
    return {
      store: {
        trace: (_op: string, d: number) => {
          n++;
          ms += d;
          max = Math.max(max, d);
        },
        onRead: (chars: number) => {
          read += chars;
        },
      },
      header: () => {
        const sockets = this.state.getWebSockets?.().length ?? 0; // (the tests of the CMS routes give a state without sockets)
        return [
          `${n} ops ${Math.round(ms)}ms run ${Math.round(performance.now() - t)}ms`,
          `max ${Math.round(max)}ms`,
          `read ${Math.round(read / 1024)}kb`,
          `age ${Math.round((Date.now() - this.started) / 1000)}s`,
          `reqs ${this.requests}`,
          `cache ${Math.round(bodyCacheBytes() / 1024)}kb`,
          `ws ${sockets}`,
        ].join(" ");
      },
    };
  }

  /** latest.json's `previewHosts` with the hosts of this site's drafts of now (./preview-trust.ts). */
  private async syncDraftHosts(site: string, store: DeliveryStore, purge: DeliveryPurge, kept: string[]): Promise<HostsSync> {
    if (!purgeConfigured(this.env)) return { ok: false, error: "hosted delivery not configured" };
    const table = this.table;
    return syncPreviewHosts({ store, purge, site }, (live) => {
      table.noteDraftHosts(live);
      return withDraftHosts(live, { current: table.draftPreviewHosts(), added: table.addedDraftHosts() }, kept);
    });
  }

  /**
   * After a publish or rollback: an `up-to-date` answer purges latest.json too (Studio's does not, so "publish again"
   * is the retry of a purge that failed) and puts back the drafts' hosts that another writer removed. A failed purge is
   * reported in the answer (`purge`).
   */
  private async afterRelease(res: Response, path: string, purge: ReturnType<typeof recordingPurge>, previewHosts: (site: string) => Promise<HostsSync>): Promise<Response> {
    const body = (await res.json()) as { result?: string; purge?: unknown } & Record<string, unknown>;
    const site = decodeURIComponent(path.split("/")[1] ?? "");
    if (body.result === "up-to-date") {
      const hosts = await previewHosts(site);
      // No list to write: the purge is still the retry of a failed one.
      if (!hosts.ok || hosts.state === "open") await purge.purge(deliveryKeys.latest(site)).catch(() => {});
    }
    console.log(JSON.stringify({ event: "cms.release", site, path, result: body.result, revision: body.revision ?? null, purge: purge.failure ?? "ok" }));
    if (purge.failure) body.purge = { ok: false, error: purge.failure };
    return Response.json(body, { status: res.status, headers: { "cache-control": "no-store" } });
  }

  /** The hosts that `before` trusted and `next` no longer does, kept as retired (a host set again is trusted again). */
  private retire(before: SiteSettingsRecord, next: SiteSettingsRecord) {
    const now = new Set(settingsHosts(next));
    const retired = new Set(this.table.retiredHosts());
    for (const h of settingsHosts(before)) if (!now.has(h)) retired.add(h);
    for (const h of now) retired.delete(h);
    this.table.saveRetiredHosts([...retired]);
  }

  /** The save job of a site on hold (./legacy.ts), after the Worker's checks: only for this object's site and user. */
  private async legacyRpc(request: Request, ctx: EditorContext, entry: Entry): Promise<Response> {
    const arriving = performance.now();
    const text = await request.text().catch(() => "");
    entry.body = performance.now() - arriving;
    entry.sent = text.length;
    let job: RpcJob | null;
    try {
      job = JSON.parse(text) as RpcJob | null;
    } catch {
      job = null;
    }
    if (!job || typeof job.site !== "string" || !this.table.checkSite(job.site) || job.userId !== ctx.userId) {
      return Response.json({ error: "bad job", code: "bad_request" }, { status: 400 });
    }
    const timing = this.timing();
    const store = createR2DeliveryStore(this.env.DELIVERY!, timing.store);
    const res = await runRpcJob(store, job);
    const out = new Response(res.body, res);
    out.headers.set("x-do-timing", timing.header());
    return out;
  }
}

/** What a request did before its run (`fetch`): its body's arrival (ms) and size (characters), its wait for the lock (ms). */
interface Entry {
  body: number;
  sent: number;
  wait: number;
}

/**
 * An answer with a run (`x-do-timing`), with what came before and after that run added: `in` the object's whole time
 * from the request's arrival to its answer, `wait` the wait for the draft's lock, `body` the time the request's body
 * took to arrive and `sent` its KB. The call's time in the Worker (`do` in Server-Timing) minus `in` is the hop between
 * the Worker and the object. Any other answer (an early refusal, a socket) goes on as it is.
 */
function withEntry(res: Response, entered: number, entry: Entry): Response {
  const timing = res.headers.get("x-do-timing");
  if (timing === null || res.webSocket) return res;
  const out = new Response(res.body, res);
  const ms = (n: number) => `${Math.round(n)}ms`;
  out.headers.set("x-do-timing", `${timing} in ${ms(performance.now() - entered)} wait ${ms(entry.wait)} body ${ms(entry.body)} sent ${Math.round(entry.sent / 1024)}kb`);
  return out;
}

const watcherOf = (ws: WebSocket) => ws.deserializeAttachment() as Watcher | null;

const REASONS = new Set(["no-editor", "other-site", "no-draft", "other-draft", "read-only", "expired", "unsaved-edits", "invalid", "error"]);
const names = (v: unknown): string[] | null => (Array.isArray(v) && v.every((n) => typeof n === "string") ? (v as string[]) : null);
const versionsOf = (v: unknown): Record<string, string> | undefined => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out = Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string" && x.length <= 200)) as Record<string, string>;
  return Object.keys(out).length ? out : undefined;
};

/** A tab's outcome, with only the known fields; null when it is not one. */
export function relayOutcome(v: unknown): Outcome | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const draft = typeof o.draft === "string" ? o.draft : null;
  const versions = versionsOf(o.versions);
  const v2 = versions ? { versions } : {};
  if (o.status === "saved" && draft && names(o.blocks)) return { status: "saved", draft, blocks: names(o.blocks)!, ...v2 };
  if (o.status === "conflict" && draft && names(o.blocks)) return { status: "conflict", draft, blocks: names(o.blocks)!, ...(names(o.saved) ? { saved: names(o.saved)! } : {}), ...v2 };
  if (o.status === "pending" && draft && names(o.blocks))
    return { status: "pending", draft, blocks: names(o.blocks)!, ...(names(o.saved) ? { saved: names(o.saved)! } : {}), ...v2, ...(typeof o.detail === "string" ? { detail: o.detail.slice(0, 500) } : {}) };
  if (o.status === "read" && draft && o.blocks && typeof o.blocks === "object" && !Array.isArray(o.blocks)) return { status: "read", draft, blocks: o.blocks as Record<string, unknown> };
  if (o.status === "refused" && typeof o.reason === "string" && REASONS.has(o.reason))
    return { status: "refused", reason: o.reason as Extract<Outcome, { status: "refused" }>["reason"], ...(typeof o.detail === "string" ? { detail: o.detail.slice(0, 500) } : {}), ...(typeof o.openDraft === "string" ? { openDraft: o.openDraft.slice(0, 255) } : {}) };
  return null;
}

const presenceOf = (w: Watcher | null): Presence | null =>
  w?.place?.draft ? { id: w.ticket, user: w.user, writes: w.writes, ...w.place, idle: Math.max(0, Math.floor(Date.now() / 1000) - (w.active ?? 0)) } : null;

/** The methods whose success can be news (./watch.ts `changeOf`): saves, publishes, a draft's own schema and preview address. */
const ANNOUNCED = new Set(["POST", "PUT", "PATCH"]);

/** Sends to a tab, or closes a socket whose app token ended: nothing is told without a token that is valid now. */
function tell(ws: WebSocket, message: WatchMessage) {
  try {
    if ((watcherOf(ws)?.until ?? 0) * 1000 <= Date.now()) ws.close(WATCH_RENEW, "renew");
    else ws.send(JSON.stringify(message));
  } catch {} // closing already
}

/** Hosts a release may trust: the settings' hosts, plus the live ones that no changed setting of this editor added. */
export function trustedHosts(settings: Pick<SiteSettingsRecord, "previewServerUrl" | "productionUrl">, live: readonly string[], retired: readonly string[]): string[] {
  const gone = new Set(retired);
  const current = settingsHosts(settings);
  return [...new Set([...current, ...live.filter((h) => !gone.has(h))])];
}

/** The purge, with its last failure kept (the publish code only logs it). */
export function recordingPurge(inner: DeliveryPurge): DeliveryPurge & { failure: string | null } {
  const out = {
    failure: null as string | null,
    async purge(key: string) {
      try {
        await inner.purge(key);
        out.failure = null;
      } catch (e) {
        out.failure = e instanceof Error ? e.message : String(e);
        throw e;
      }
    },
  };
  return out;
}

/** The draft name whose writes this request joins the queue of, or null (reads, releases). */
export function lockName(method: string, path: string, body: string | null): string | null {
  if (method === "GET" || method === "HEAD") return null;
  const parts = path.split("/").slice(2); // ["drafts", name?, action?]
  if (parts[0] !== "drafts") return null;
  if (parts.length === 1 && method === "POST") {
    try {
      const name = (JSON.parse(body ?? "{}") as { name?: unknown }).name;
      return typeof name === "string" ? name : null;
    } catch {
      return null;
    }
  }
  if (!parts[1]) return null;
  let name: string;
  try {
    name = decodeURIComponent(parts[1]);
  } catch {
    return null;
  }
  // A save that only reads (the boot batch, cms.blocks) does not wait behind a publish.
  if (parts[2] === "rpc" && !hasWrites(body)) return null;
  return name;
}

/** A batch that writes the draft (`blocks.apply`, `changes.discard`). */
export function hasWrites(text: string | null): boolean {
  let body: unknown;
  try {
    body = JSON.parse(text ?? "null");
  } catch {
    return false;
  }
  const calls = Array.isArray(body) ? body : [body];
  return calls.some((c) => {
    const m = (c as { method?: unknown } | null)?.method;
    return m === "blocks.apply" || m === "changes.discard";
  });
}
