// The open tabs that a site's object tells (src/cms/site-object.ts, `watch` and `announce`), over the real routes.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Sql } from "../../src/cms/drafts-table";
import { CmsSite, CTX_HEADER, type EditorContext } from "../../src/cms/site-object";
import { WATCH_HEADER } from "../../src/cms/watch";
import { RELAY_HEADER, RELAYS_AT_ONCE } from "../../src/cms/relay";
import { HANDOFF_KIND, type Handoff } from "../../src/handoff";
import { WATCH_PROTOCOL, WATCH_RENEW } from "../../src/cms/watch-messages";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { fakeR2 } from "./fake-r2";

/** A server socket as the object sees it. */
class Socket {
  sent: Array<Record<string, any>> = [];
  closed: number | null = null;
  tags: string[] = [];
  private kept = "null";
  serializeAttachment = (v: unknown) => void (this.kept = JSON.stringify(v));
  deserializeAttachment = () => JSON.parse(this.kept);
  send = (m: string) => void this.sent.push(JSON.parse(m));
  close = (code: number) => void (this.closed = code);
}
const ctx = (userId: string): EditorContext => ({ userId, via: "editor", owner: { id: "org_1", slug: "acme-org" }, projectId: null, seed: null, settingsWriter: false });
const real = { fetch: globalThis.fetch, Response: globalThis.Response };

beforeEach(() => {
  clearRevisionCache();
  globalThis.fetch = (async (u: RequestInfo | URL) => (String(u).startsWith("https://api.cloudflare.com/") ? Response.json({ success: true }) : new Response("", { status: 404 }))) as unknown as typeof fetch;
  Object.assign(globalThis, {
    WebSocketPair: class {
      0 = {};
      1 = new Socket();
    },
    // Only workerd makes a response that upgrades.
    Response: class extends real.Response {
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        super(body, init?.status === 101 ? { ...init, status: 200 } : init);
      }
    },
  });
});
afterEach(() => {
  Object.assign(globalThis, real);
  Reflect.deleteProperty(globalThis, "WebSocketPair");
});

function site() {
  const sockets: Socket[] = [];
  const db = new Database(":memory:");
  const sql: Sql = { exec: (q, ...b) => ({ toArray: () => db.query(q).all(...(b as never[])) as never[] }) };
  const state = {
    storage: { sql },
    acceptWebSocket: (ws: Socket, tags: string[]) => void sockets.push(Object.assign(ws, { tags })),
    getWebSockets: (tag?: string) => sockets.filter((s) => s.closed === null && (!tag || s.tags.includes(tag))),
  };
  const r2 = fakeR2();
  const object = new CmsSite(state as never, { DELIVERY: r2.bucket, CF_PURGE_API_TOKEN: "t", CF_DELIVERY_ZONE_ID: "z" } as never);
  const send = (path: string, init: RequestInit, who: string, more: Record<string, string> = {}) => object.fetch(new Request(`https://cms-site/acme/${path}`, { ...init, headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx(who))), ...more } }));
  const post = async (path: string, body: unknown, who: string) => (await send(path, { method: "POST", body: JSON.stringify(body) }, who, { "content-type": "application/json" })).json() as Promise<any>;
  let n = 0;
  const watch = async (who: string, until = Date.now() / 1000 + 300, ticket = `t${++n}`, writes = true) => {
    const res = await send("watch", {}, who, { [WATCH_HEADER]: `${ticket}.${Math.floor(until)}.${writes ? 1 : 0}` });
    return { res, socket: res.ok ? sockets.at(-1)! : null };
  };
  const save = (who: string, body: object, ifMatch: string | null = null) => post("drafts/d1/rpc", [{ jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { home: body }, ifMatch: { home: ifMatch } } }], who);
  /** A call with another method; answers the status. */
  const call = async (method: string, path: string, body: unknown, who: string) => (await send(path, { method, body: JSON.stringify(body) }, who, { "content-type": "application/json" })).status;
  /** An agent's change for `who`'s open editor (src/cms/relay.ts); the Worker verified `who`. */
  const relay = (h: Handoff, who: string) => send("relay", { method: "POST", body: JSON.stringify(h) }, who, { [RELAY_HEADER]: "1", "content-type": "application/json" });
  return { object, post, call, watch, save, sockets, r2, relay, send };
}
const changes = (s: Socket | null) => s!.sent.filter((m) => m.t !== "hello");

describe("a site's open tabs", () => {
  test("the first message says who the token says this is", async () => {
    const { res, socket } = await site().watch("usr_ana");
    expect(res.headers.get("sec-websocket-protocol")).toBe(WATCH_PROTOCOL);
    expect(socket!.sent).toEqual([{ t: "hello", you: "usr_ana", here: [] }]);
  });

  test("a save, a publish and a rollback reach every tab; a refused save and a read reach none", async () => {
    const s = site();
    await s.post("drafts", { name: "d1" }, "usr_ana");
    const [ana, bia] = [await s.watch("usr_ana"), await s.watch("usr_bia")];
    const [saved] = await s.save("usr_ana", { __resolveType: "page", name: "Home", text: "private words" });
    const version = saved.result.versions.home;
    for (const t of [ana, bia]) expect(changes(t.socket)).toEqual([{ t: "saved", draft: "d1", blocks: { home: version }, by: "usr_ana", at: expect.any(Number) }]);
    expect(JSON.stringify(bia.socket!.sent)).not.toContain("private words");

    const [refused] = await s.save("usr_bia", { name: "x" });
    expect(refused.error.code).toBe(-32002);
    await s.post("drafts/d1/rpc", [{ jsonrpc: "2.0", id: 1, method: "cms.index", params: {} }], "usr_bia");
    expect(changes(ana.socket)).toHaveLength(1);

    const first = await s.post("drafts/d1/publish", { message: "" }, "usr_bia");
    expect(first.result).toBe("published");
    expect(changes(ana.socket)[1]).toEqual({ t: "released", draft: "d1", by: "usr_bia", at: expect.any(Number) });
    await s.save("usr_ana", { __resolveType: "page", name: "Home 2" });
    await s.post("drafts/d1/publish", { message: "" }, "usr_ana");
    expect((await s.post(`releases/${first.revision}/rollback`, { message: "" }, "usr_ana")).result).toBe("published");
    expect(changes(ana.socket).at(-1)).toMatchObject({ t: "released", draft: null });
  });

  test("a ticket opens one socket", async () => {
    const s = site();
    expect((await s.watch("usr_ana", undefined, "same")).res.ok).toBe(true);
    expect((await s.watch("usr_ana", undefined, "same")).res.status).toBe(401);
    expect(s.sockets).toHaveLength(1);
  });

  test("after the app token ended, a tab is told nothing: its socket closes and it must ask again", async () => {
    const s = site();
    await s.post("drafts", { name: "d1" }, "usr_ana");
    const { socket } = await s.watch("usr_bia");
    socket!.serializeAttachment({ ...socket!.deserializeAttachment(), until: Math.floor(Date.now() / 1000) - 1 });
    await s.save("usr_ana", { name: "Home" });
    expect(changes(socket)).toEqual([]);
    expect(socket!.closed).toBe(WATCH_RENEW);
  });
});

describe("who is here", () => {
  const here = (over: object = {}) => JSON.stringify({ t: "here", draft: "d1", page: "home", section: { i: 2, name: "Hero" }, idle: 0, ...over });
  const say = (s: ReturnType<typeof site>, ws: Socket | null, m: string) => s.object.webSocketMessage(ws as never, m);

  test("a tab says where it is: the others learn it, with the identity of its token, and a new tab gets all of them", async () => {
    const s = site();
    const [ana, bia] = [await s.watch("usr_ana"), await s.watch("usr_bia")];
    // The identity in a message counts for nothing.
    say(s, ana.socket, here({ user: "usr_boss", writes: false, id: "x" }));
    const told = { id: "t1", user: "usr_ana", writes: true, draft: "d1", page: "home", section: { i: 2, name: "Hero" }, idle: 0 };
    expect(changes(bia.socket)).toEqual([{ t: "here", ...told }]);
    expect(changes(ana.socket)).toEqual([]);
    const lia = await s.watch("usr_lia", undefined, undefined, false);
    expect(lia.socket!.sent[0]).toEqual({ t: "hello", you: "usr_lia", here: [told] });
    say(s, lia.socket, here());
    expect(changes(bia.socket).at(-1)).toMatchObject({ user: "usr_lia", writes: false });
  });

  test("a tab that closes is gone for the others", async () => {
    const s = site();
    const [ana, bia] = [await s.watch("usr_ana"), await s.watch("usr_bia")];
    say(s, ana.socket, here());
    ana.socket!.closed = 1001;
    s.object.webSocketClose(ana.socket as never);
    expect(changes(bia.socket).at(-1)).toEqual({ t: "gone", id: "t1" });
  });

  test("a socket writes nothing, and anything that is not a place is dropped", async () => {
    const s = site();
    const [ana, bia] = [await s.watch("usr_ana"), await s.watch("usr_bia")];
    for (const m of ["", "no json", "[]", JSON.stringify({ t: "saved", draft: "d1", blocks: { home: "v" } }), JSON.stringify({ t: "released" }), here({ page: "x".repeat(5_000) })]) say(s, ana.socket, m);
    expect(changes(bia.socket)).toEqual([]);
  });

  test("a tab whose token ended is not heard: it must renew", async () => {
    const s = site();
    const [ana, bia] = [await s.watch("usr_ana"), await s.watch("usr_bia")];
    ana.socket!.serializeAttachment({ ...ana.socket!.deserializeAttachment(), until: 1 });
    say(s, ana.socket, here());
    expect(ana.socket!.closed).toBe(WATCH_RENEW);
    expect(changes(bia.socket)).toEqual([]);
  });

  test("a tab that says too much is closed", async () => {
    const s = site();
    const { socket } = await s.watch("usr_ana");
    for (let i = 0; i < 130 && socket!.closed === null; i++) say(s, socket, here());
    expect(socket!.closed).toBe(1008);
  });
});

describe("a draft's own schema and preview address", () => {
  test("a schema push to one draft tells its name, after it succeeded; a refused push tells nothing", async () => {
    const s = site();
    await s.r2.bucket.put("sites/acme/schema.json", JSON.stringify({ blocksMajor: 8, v: "main" }));
    await s.post("drafts", { name: "pr" }, "usr_ana");
    await s.post("drafts", { name: "other" }, "usr_ana");
    const { socket } = await s.watch("usr_bia");
    expect(await s.call("PUT", "drafts/nope/schema", { v: 1 }, "usr_ana")).toBe(404);
    expect(await s.call("PUT", "drafts/pr/schema", [1], "usr_ana")).toBe(400);
    expect(changes(socket)).toEqual([]);
    expect(await s.call("PUT", "drafts/pr/schema", { blocksMajor: 8, v: "pr" }, "usr_ana")).toBe(200);
    expect(changes(socket)).toEqual([{ t: "schema", draft: "pr", by: "usr_ana", at: expect.any(Number) }]);
    // The site's schema and the other draft's do not change.
    expect(JSON.parse(s.r2.objects.get("sites/acme/schema.json")!.text).v).toBe("main");
    const schemaOf = async (draft: string) => (await s.post(`drafts/${draft}/rpc`, [{ jsonrpc: "2.0", id: 1, method: "schema.get", params: {} }], "usr_bia"))[0].result.schema.v;
    expect(await schemaOf("other")).toBe("main");
    expect(await schemaOf("pr")).toBe("pr");
  });

  test("a new preview address tells the draft and the address; a label change or a refused one tells nothing", async () => {
    const s = site();
    await s.post("drafts", { name: "pr" }, "usr_ana");
    const { socket } = await s.watch("usr_bia");
    expect(await s.call("PATCH", "drafts/pr", { label: "PR 1" }, "usr_ana")).toBe(200);
    expect(await s.call("PATCH", "drafts/pr", { previewServerUrl: "ftp://x" }, "usr_ana")).toBe(400);
    expect(await s.call("PATCH", "drafts/nope", { previewServerUrl: "https://pr-1.acme.example.com" }, "usr_ana")).toBe(404);
    expect(changes(socket)).toEqual([]);
    expect(await s.call("PATCH", "drafts/pr", { previewServerUrl: "https://pr-1.acme.example.com" }, "usr_ana")).toBe(200);
    expect(await s.call("PATCH", "drafts/pr", { previewServerUrl: null }, "usr_ana")).toBe(200);
    expect(changes(socket)).toEqual([
      { t: "preview", draft: "pr", previewServerUrl: "https://pr-1.acme.example.com", by: "usr_ana", at: expect.any(Number) },
      { t: "preview", draft: "pr", previewServerUrl: null, by: "usr_ana", at: expect.any(Number) },
    ]);
  });
});

describe("an agent's change for the person's open editor (relay)", () => {
  const here = (over: object = {}) => JSON.stringify({ t: "here", draft: "d1", page: "home", section: null, idle: 0, relay: true, ...over });
  const say = (s: ReturnType<typeof site>, ws: Socket | null, m: string) => s.object.webSocketMessage(ws as never, m);
  const handoff = (over: Partial<Handoff> = {}): Handoff => ({ kind: HANDOFF_KIND, id: crypto.randomUUID(), issuedAt: Date.now(), org: "acme-org", site: "acme", draft: "d1", summary: "Home title", changes: [{ block: "home", path: "/title", value: "Sale" }], ...over });
  const relayed = (ws: Socket | null) => ws!.sent.filter((m) => m.t === "relay");
  /** Waits until the object sent the change to a tab. */
  const sentTo = async (ws: Socket | null) => {
    for (let i = 0; i < 50 && !relayed(ws).length; i++) await new Promise((r) => setTimeout(r, 1));
    return relayed(ws).at(-1)!;
  };

  test("goes to the person's tab in that draft, which saves it as the person; the answer has the new version", async () => {
    const s = site();
    await s.post("drafts", { name: "d1" }, "usr_ana");
    const [ana, bia] = [await s.watch("usr_ana"), await s.watch("usr_bia")];
    say(s, ana.socket, here());
    say(s, bia.socket, here());
    const h = handoff();
    const answer = s.relay(h, "usr_ana");
    const m = await sentTo(ana.socket);
    expect(m).toEqual({ t: "relay", id: expect.any(String), handoff: h });
    // The tab saves with its own token (a normal save through the object), then answers.
    const [save] = await s.save("usr_ana", { __resolveType: "page", title: "Sale" });
    say(s, ana.socket, JSON.stringify({ t: "relayed", id: m.id, outcome: { status: "saved", draft: "d1", blocks: ["home"] } }));
    const res = await answer;
    expect(await res.json()).toEqual({ delivered: true, outcome: { status: "saved", draft: "d1", blocks: ["home"], versions: { home: save.result.versions.home } } });
    // Another person's tab never got it, nor the presence of the relay.
    expect(relayed(bia.socket)).toEqual([]);
    expect(JSON.stringify(bia.socket!.sent)).not.toContain('"relay"');
  });

  test("never to another person's editor: with only someone else's tab open, nobody gets it", async () => {
    const s = site();
    const bia = await s.watch("usr_bia");
    say(s, bia.socket, here());
    expect(await (await s.relay(handoff(), "usr_ana")).json()).toEqual({ delivered: false, reason: "no-editor" });
    expect(relayed(bia.socket)).toEqual([]);
  });

  test("an older tab (it did not say it takes changes) gets none: the card may still try", async () => {
    const s = site();
    const ana = await s.watch("usr_ana");
    say(s, ana.socket, here({ relay: undefined }));
    expect(await (await s.relay(handoff(), "usr_ana")).json()).toEqual({ delivered: false, reason: "no-editor" });
    expect(relayed(ana.socket)).toEqual([]);
  });

  test("another draft open, no draft, a tab that may only read: why, and no tab gets it", async () => {
    const s = site();
    const ana = await s.watch("usr_ana");
    say(s, ana.socket, here({ draft: "d2" }));
    expect(await (await s.relay(handoff(), "usr_ana")).json()).toEqual({ delivered: false, reason: "other-draft", openDraft: "d2" });
    say(s, ana.socket, here({ draft: null }));
    expect(await (await s.relay(handoff(), "usr_ana")).json()).toEqual({ delivered: false, reason: "no-draft" });
    const viewer = await s.watch("usr_lia", undefined, undefined, false);
    say(s, viewer.socket, here());
    expect(await (await s.relay(handoff(), "usr_lia")).json()).toEqual({ delivered: false, reason: "read-only" });
    expect(relayed(ana.socket)).toEqual([]);
    expect(relayed(viewer.socket)).toEqual([]);
    // A read needs no write.
    const read = s.relay(handoff({ changes: [], read: ["home"] }), "usr_lia");
    const m = await sentTo(viewer.socket);
    const big = { title: "x".repeat(10_000) };
    say(s, viewer.socket, JSON.stringify({ t: "relayed", id: m.id, outcome: { status: "read", draft: "d1", blocks: { home: big } } }));
    expect(await (await read).json()).toEqual({ delivered: true, outcome: { status: "read", draft: "d1", blocks: { home: big } } });
  });

  test("of the person's tabs in the draft, the one used last; an answer from any other tab, or a wrong id, counts for nothing", async () => {
    const s = site();
    const [older, newer] = [await s.watch("usr_ana"), await s.watch("usr_ana")];
    say(s, older.socket, here({ idle: 600 }));
    say(s, newer.socket, here({ idle: 0 }));
    const answer = s.relay(handoff(), "usr_ana");
    const m = await sentTo(newer.socket);
    expect(relayed(older.socket)).toEqual([]);
    say(s, older.socket, JSON.stringify({ t: "relayed", id: m.id, outcome: { status: "saved", draft: "d1", blocks: ["home"] } }));
    say(s, newer.socket, JSON.stringify({ t: "relayed", id: "nope", outcome: { status: "saved", draft: "d1", blocks: ["home"] } }));
    say(s, newer.socket, JSON.stringify({ t: "relayed", id: m.id, outcome: { status: "refused", reason: "unsaved-edits", detail: "home", extra: "x" } }));
    expect(await (await answer).json()).toEqual({ delivered: true, outcome: { status: "refused", reason: "unsaved-edits", detail: "home" } });
  });

  test("the tab closes before it answers: delivered, and nobody confirmed it", async () => {
    const s = site();
    const ana = await s.watch("usr_ana");
    say(s, ana.socket, here());
    const answer = s.relay(handoff(), "usr_ana");
    await sentTo(ana.socket);
    ana.socket!.closed = 1001;
    s.object.webSocketClose(ana.socket as never);
    expect(await (await answer).json()).toEqual({ delivered: true, outcome: null });
  });

  test("at most a few at once per person, and nothing that is not a change", async () => {
    const s = site();
    const ana = await s.watch("usr_ana");
    say(s, ana.socket, here());
    const waiting = Array.from({ length: RELAYS_AT_ONCE }, () => s.relay(handoff(), "usr_ana"));
    await new Promise((r) => setTimeout(r, 5));
    expect((await s.relay(handoff(), "usr_ana")).status).toBe(429);
    expect((await s.send("relay", { method: "POST", body: JSON.stringify({ kind: "x" }) }, "usr_ana", { [RELAY_HEADER]: "1" })).status).toBe(400);
    for (const m of relayed(ana.socket)) say(s, ana.socket, JSON.stringify({ t: "relayed", id: m.id, outcome: { status: "saved", draft: "d1", blocks: [] } }));
    await Promise.all(waiting);
  });

  test("without the Worker's header the path is no relay", async () => {
    const s = site();
    const ana = await s.watch("usr_ana");
    say(s, ana.socket, here());
    const res = await s.send("relay", { method: "POST", body: JSON.stringify(handoff()) }, "usr_ana", { "content-type": "application/json" });
    expect(res.status).not.toBe(200);
    expect(relayed(ana.socket)).toEqual([]);
  });
});
