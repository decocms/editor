// The open tabs that a site's object tells (src/cms/site-object.ts, `watch` and `announce`), over the real routes.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Sql } from "../../src/cms/drafts-table";
import { CmsSite, CTX_HEADER, type EditorContext } from "../../src/cms/site-object";
import { WATCH_HEADER } from "../../src/cms/watch";
import { BAD_KEYS_PER_MINUTE, DRAFT_KEY_HEADER, keyMac, RELAY_HEADER, RELAYS_AT_ONCE, RELAYS_PER_MINUTE } from "../../src/cms/relay";
import { draftKeyHash, KEY_LIFE_S, newDraftKey } from "../../src/cms/draft-keys";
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
  const object = new CmsSite(state as never, { DELIVERY: r2.bucket, CF_PURGE_API_TOKEN: "t", CF_DELIVERY_ZONE_ID: "z", SESSION_SECRET: "test-secret" } as never);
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
  /** An agent's change for `who`'s open editor; the Worker verified `who` (an app token or a grant). */
  const relay = (h: Handoff, who: string) => send("relay", { method: "POST", body: JSON.stringify(h) }, who, { [RELAY_HEADER]: "1", "content-type": "application/json" });
  /** The same with only a draft key (a Studio chat run): no verified person reaches the object. */
  const relayWithKey = (h: Handoff, key: string | null) =>
    object.fetch(new Request("https://cms-site/acme/relay", { method: "POST", body: JSON.stringify(h), headers: { [RELAY_HEADER]: "1", "content-type": "application/json", ...(key ? { [DRAFT_KEY_HEADER]: key } : {}) } }));
  return { object, post, call, watch, save, sockets, r2, relay, relayWithKey, send };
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
  const nowS = () => Math.floor(Date.now() / 1000);
  /** A key that a tab made, and what it says over its socket (only the hash). */
  const makeKey = async (since = nowS()) => {
    const key = newDraftKey();
    return { key, claim: { hash: await draftKeyHash(key), since } };
  };
  const say = (s: ReturnType<typeof site>, ws: Socket | null, m: string) => s.object.webSocketMessage(ws as never, m);
  const handoff = (over: Partial<Handoff> = {}): Handoff => ({ kind: HANDOFF_KIND, id: crypto.randomUUID(), issuedAt: Date.now(), org: "acme-org", site: "acme", draft: "d1", summary: "Home title", changes: [{ block: "home", path: "/title", value: "Sale" }], ...over });
  const relayed = (ws: Socket | null) => ws!.sent.filter((m) => m.t === "relay");
  const sentTo = async (ws: Socket | null, n = 1) => {
    for (let i = 0; i < 100 && relayed(ws).length < n; i++) await new Promise((r) => setTimeout(r, 1));
    return relayed(ws).at(-1)!;
  };
  const answer = (s: ReturnType<typeof site>, ws: Socket | null, id: string, outcome: unknown) => say(s, ws, JSON.stringify({ t: "relayed", id, outcome }));
  /** A tab of `who` on d1 that takes changes. */
  const tabOf = async (s: ReturnType<typeof site>, who: string, over: object = {}) => {
    const t = await s.watch(who);
    say(s, t.socket, here(over));
    return t.socket;
  };

  describe("with a verified person (an app token or a grant)", () => {
    test("goes to that person's tab in the draft, never to another person's; 'saved' carries the version the object saw", async () => {
      const s = site();
      await s.post("drafts", { name: "d1" }, "usr_ana");
      const [ana, bia] = [await tabOf(s, "usr_ana"), await tabOf(s, "usr_bia")];
      const h = handoff();
      const res = s.relay(h, "usr_ana");
      const m = await sentTo(ana);
      expect(m).toEqual({ t: "relay", id: expect.any(String), handoff: h });
      const [save] = await s.save("usr_ana", { __resolveType: "page", title: "Sale" });
      const v = save.result.versions.home;
      answer(s, ana, m.id, { status: "saved", draft: "d1", blocks: ["home"], versions: { home: v } });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "saved", draft: "d1", blocks: ["home"], versions: { home: v } } });
      expect(relayed(bia)).toEqual([]);
      expect(JSON.stringify(bia!.sent)).not.toContain('"relay"');
    });

    test("a version the object did not see that person save, or of another person's save, is left out", async () => {
      const s = site();
      await s.post("drafts", { name: "d1" }, "usr_ana");
      const ana = await tabOf(s, "usr_ana");
      const res = s.relay(handoff(), "usr_ana");
      const m = await sentTo(ana);
      // Another person saves the block meanwhile: not this relay's save.
      const [theirs] = await s.save("usr_bia", { __resolveType: "page", title: "Theirs" });
      answer(s, ana, m.id, { status: "saved", draft: "d1", blocks: ["home"], versions: { home: theirs.result.versions.home } });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "saved", draft: "d1", blocks: ["home"] } });

      const res2 = s.relay(handoff(), "usr_ana");
      const m2 = await sentTo(ana, 2);
      answer(s, ana, m2.id, { status: "saved", draft: "d1", blocks: ["home"], versions: { home: "made-up" } });
      expect(await (await res2).json()).toEqual({ delivered: true, outcome: { status: "saved", draft: "d1", blocks: ["home"] } });
    });

    test("a partial conflict: the saved blocks and the ones that wait, each only if the change named it", async () => {
      const s = site();
      const ana = await tabOf(s, "usr_ana");
      const res = s.relay(handoff({ changes: [{ block: "home", path: "/a", value: 1 }, { block: "about", path: "/b", value: 2 }] }), "usr_ana");
      const m = await sentTo(ana);
      answer(s, ana, m.id, { status: "conflict", draft: "d1", blocks: ["about", "secret"], saved: ["home", "other"] });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "conflict", draft: "d1", blocks: ["about"], saved: ["home"] } });
    });

    test("an answer for another draft, an unreadable one, one from another tab or with a wrong id: never 'saved'", async () => {
      const s = site();
      const [older, newer] = [await tabOf(s, "usr_ana", { idle: 600 }), await tabOf(s, "usr_ana", { idle: 0 })];
      const res = s.relay(handoff(), "usr_ana");
      const m = await sentTo(newer);
      expect(relayed(older)).toEqual([]);
      answer(s, older, m.id, { status: "saved", draft: "d1", blocks: ["home"] });
      answer(s, newer, "nope", { status: "saved", draft: "d1", blocks: ["home"] });
      answer(s, newer, m.id, { status: "saved", draft: "d2", blocks: ["home"] });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "refused", reason: "error", detail: "The editor answered for another draft." } });
      const res2 = s.relay(handoff(), "usr_ana");
      const m2 = await sentTo(newer, 2);
      answer(s, newer, m2.id, { status: "done!" });
      expect((await (await res2).json()).outcome).toMatchObject({ status: "refused", reason: "error" });
    });

    test("applied but not saved (a save that failed): 'pending', never 'saved', only the named blocks", async () => {
      const s = site();
      const ana = await tabOf(s, "usr_ana");
      const res = s.relay(handoff(), "usr_ana");
      const m = await sentTo(ana);
      answer(s, ana, m.id, { status: "pending", draft: "d1", blocks: ["home", "secret"], saved: [], detail: "HTTP 503" });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "pending", draft: "d1", blocks: ["home"], saved: [], detail: "HTTP 503" } });
    });

    test("a read keeps only the blocks it asked for", async () => {
      const s = site();
      const ana = await tabOf(s, "usr_ana");
      const res = s.relay(handoff({ changes: [], read: ["home"] }), "usr_ana");
      const m = await sentTo(ana);
      answer(s, ana, m.id, { status: "read", draft: "d1", blocks: { home: { a: 1 }, other: { b: 2 } } });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "read", draft: "d1", blocks: { home: { a: 1 } } } });
    });

    test("another draft open, no draft, a tab that may only read, an older tab: why, and no tab gets it", async () => {
      const s = site();
      const ana = await tabOf(s, "usr_ana", { draft: "d2" });
      expect(await (await s.relay(handoff(), "usr_ana")).json()).toEqual({ delivered: false, reason: "other-draft", openDraft: "d2" });
      say(s, ana, here({ draft: null }));
      expect(await (await s.relay(handoff(), "usr_ana")).json()).toEqual({ delivered: false, reason: "no-draft" });
      const viewer = await s.watch("usr_lia", undefined, undefined, false);
      say(s, viewer.socket, here());
      expect(await (await s.relay(handoff(), "usr_lia")).json()).toEqual({ delivered: false, reason: "read-only" });
      const old = await s.watch("usr_bia");
      say(s, old.socket, here({ relay: undefined }));
      expect(await (await s.relay(handoff(), "usr_bia")).json()).toEqual({ delivered: false, reason: "no-editor" });
      for (const t of [ana, viewer.socket, old.socket]) expect(relayed(t)).toEqual([]);
    });

    test("an idle tab whose ticket ended is not used; its renewed socket (the same tab) is", async () => {
      const s = site();
      const stale = await tabOf(s, "usr_ana");
      stale!.serializeAttachment({ ...stale!.deserializeAttachment(), until: Math.floor(Date.now() / 1000) - 1 });
      expect(await (await s.relay(handoff(), "usr_ana")).json()).toEqual({ delivered: false, reason: "no-editor" });
      const fresh = await tabOf(s, "usr_ana");
      const res = s.relay(handoff(), "usr_ana");
      const m = await sentTo(fresh);
      expect(relayed(stale)).toEqual([]);
      answer(s, fresh, m.id, { status: "refused", reason: "unsaved-edits", detail: "home" });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "refused", reason: "unsaved-edits", detail: "home" } });
    });

    test("the tab closes before it answers: delivered, and nobody confirmed it", async () => {
      const s = site();
      const ana = await tabOf(s, "usr_ana");
      const res = s.relay(handoff(), "usr_ana");
      await sentTo(ana);
      ana!.closed = 1001;
      s.object.webSocketClose(ana as never);
      expect(await (await res).json()).toEqual({ delivered: true, outcome: null });
    });

    test(`at most ${RELAYS_AT_ONCE} at once and ${RELAYS_PER_MINUTE} a minute per person; nothing that is not a change`, async () => {
      const s = site();
      const ana = await tabOf(s, "usr_ana");
      const waiting = Array.from({ length: RELAYS_AT_ONCE }, () => s.relay(handoff(), "usr_ana"));
      await sentTo(ana, RELAYS_AT_ONCE);
      expect((await s.relay(handoff(), "usr_ana")).status).toBe(429);
      for (const m of relayed(ana)) answer(s, ana, m.id, { status: "refused", reason: "invalid", detail: "x" });
      await Promise.all(waiting);
      expect((await s.send("relay", { method: "POST", body: JSON.stringify({ kind: "x" }) }, "usr_ana", { [RELAY_HEADER]: "1" })).status).toBe(400);
      // The rest of the minute: one at a time, the tab answers each.
      let status = 200;
      for (let i = 0; i < RELAYS_PER_MINUTE && status === 200; i++) {
        const res = s.relay(handoff(), "usr_ana");
        const before = relayed(ana).length;
        const r = await Promise.race([res, (async () => (await sentTo(ana, before + 1), null))()]);
        if (r) status = r.status;
        else {
          answer(s, ana, relayed(ana).at(-1)!.id, { status: "refused", reason: "invalid", detail: "x" });
          status = (await res).status;
        }
      }
      expect(status).toBe(429);
    });

    test("without the Worker's header the path is no relay", async () => {
      const s = site();
      const ana = await tabOf(s, "usr_ana");
      const res = await s.send("relay", { method: "POST", body: JSON.stringify(handoff()) }, "usr_ana", { "content-type": "application/json" });
      expect(res.status).not.toBe(200);
      expect(relayed(ana)).toEqual([]);
    });
  });

  describe("with a draft key (a Studio chat run: no verified person)", () => {
    const refused = { delivered: false, reason: "key-refused" };

    test("the tab sends only the hash over its socket; the change reaches only the socket that bound it", async () => {
      const s = site();
      await s.post("drafts", { name: "d1" }, "usr_ana");
      const { key, claim } = await makeKey();
      const [mine, other] = [await tabOf(s, "usr_ana", { key: claim, idle: 600 }), await tabOf(s, "usr_ana", { idle: 0 })];
      const h = handoff();
      const res = s.relayWithKey(h, key);
      const m = await sentTo(mine);
      expect(relayed(other)).toEqual([]);
      answer(s, mine, m.id, { status: "refused", reason: "unsaved-edits", detail: "home" });
      expect(await (await res).json()).toEqual({ delivered: true, outcome: { status: "refused", reason: "unsaved-edits", detail: "home" } });
      expect(JSON.stringify(mine!.sent)).not.toContain(key);
    });

    test("a wrong key, no key, a key for another draft or org: nothing is sent, the card may try", async () => {
      const s = site();
      const { key, claim } = await makeKey();
      const ana = await tabOf(s, "usr_ana", { key: claim });
      expect(await (await s.relayWithKey(handoff(), null)).json()).toEqual(refused);
      expect(await (await s.relayWithKey(handoff(), `dk_${"A".repeat(43)}`)).json()).toEqual(refused);
      expect(await (await s.relayWithKey(handoff({ draft: "d2" }), key)).json()).toEqual(refused);
      expect(await (await s.relayWithKey(handoff({ org: "other-org" }), key)).json()).toEqual(refused);
      expect(relayed(ana)).toEqual([]);
    });

    test("a socket binds no key while it may only read, takes no changes or has no draft", async () => {
      const s = site();
      const { key, claim } = await makeKey();
      const viewer = await s.watch("usr_ana", undefined, undefined, false);
      say(s, viewer.socket, here({ key: claim }));
      expect(await (await s.relayWithKey(handoff(), key)).json()).toEqual(refused);
      const t = await tabOf(s, "usr_ana", { key: claim, relay: false });
      expect(await (await s.relayWithKey(handoff(), key)).json()).toEqual(refused);
      say(s, t, here({ key: claim, draft: null }));
      expect(await (await s.relayWithKey(handoff(), key)).json()).toEqual(refused);
    });

    test("turned off, rotated, or the tab moved to another draft: the old key ends at once (by its hash)", async () => {
      const s = site();
      const a = await makeKey();
      const ana = await tabOf(s, "usr_ana", { key: a.claim });
      say(s, ana, here());
      expect(await (await s.relayWithKey(handoff(), a.key)).json()).toEqual(refused);
      // A rotation: the new key works, the old one is refused.
      const b = await makeKey();
      say(s, ana, here({ key: a.claim }));
      say(s, ana, here({ key: b.claim }));
      expect(await (await s.relayWithKey(handoff(), a.key)).json()).toEqual(refused);
      const res = s.relayWithKey(handoff(), b.key);
      answer(s, ana, (await sentTo(ana)).id, { status: "refused", reason: "invalid", detail: "x" });
      expect((await (await res).json()).delivered).toBe(true);
      // Another draft, with its own key in the same message: the old key is gone, the new one is for d2 only.
      const c = await makeKey();
      say(s, ana, here({ draft: "d2", key: c.claim }));
      expect(await (await s.relayWithKey(handoff(), b.key)).json()).toEqual(refused);
      expect(await (await s.relayWithKey(handoff(), c.key)).json()).toEqual(refused);
      const res2 = s.relayWithKey(handoff({ draft: "d2" }), c.key);
      answer(s, ana, (await sentTo(ana, 2)).id, { status: "refused", reason: "invalid", detail: "x" });
      expect((await (await res2).json()).delivered).toBe(true);
    });

    test("review #342 P2 'after a short reconnect the key ends in 90 s': the new socket sends the same key and it keeps working (no timer); when the tab's sockets close, the key ends", async () => {
      const s = site();
      const { key, claim } = await makeKey();
      const first = await tabOf(s, "usr_ana", { key: claim });
      first!.closed = 1006;
      s.object.webSocketClose(first as never);
      expect(await (await s.relayWithKey(handoff(), key)).json()).toEqual(refused);
      const second = await tabOf(s, "usr_ana", { key: claim });
      const res = s.relayWithKey(handoff(), key);
      answer(s, second, (await sentTo(second)).id, { status: "refused", reason: "invalid", detail: "x" });
      expect((await (await res).json()).delivered).toBe(true);
      second!.closed = 1000;
      s.object.webSocketClose(second as never);
      expect(await (await s.relayWithKey(handoff(), key)).json()).toEqual(refused);
    });

    test(`a key lives at most ${KEY_LIFE_S} s from when the tab made it, through reconnects`, async () => {
      const s = site();
      const old = await makeKey(nowS() - KEY_LIFE_S - 1);
      await tabOf(s, "usr_ana", { key: old.claim });
      expect(await (await s.relayWithKey(handoff(), old.key)).json()).toEqual(refused);
      // An open socket keeps the oldest start of the same hash: a later claim does not make it younger.
      const k = await makeKey(nowS() - 100);
      const a = await tabOf(s, "usr_ana", { key: k.claim });
      const b = await tabOf(s, "usr_ana", { key: { ...k.claim, since: nowS() } });
      expect(b!.deserializeAttachment().key.since).toBe(k.claim.since);
      // The key ends at its start + KEY_LIFE_S, though its sockets stay open.
      for (const ws of [a, b]) ws!.serializeAttachment({ ...ws!.deserializeAttachment(), key: { ...k.claim, since: nowS() - KEY_LIFE_S } });
      expect(await (await s.relayWithKey(handoff(), k.key)).json()).toEqual(refused);
      // A start far ahead of this clock binds nothing.
      const ahead = await makeKey(nowS() + 3600);
      await tabOf(s, "usr_ana", { key: ahead.claim });
      expect(await (await s.relayWithKey(handoff(), ahead.key)).json()).toEqual(refused);
    });

    test("review #342 P2 'switching drafts can end the new draft's key': the switch, or off then on at once, never ends the newest key", async () => {
      const s = site();
      const a = await makeKey();
      const ana = await tabOf(s, "usr_ana", { key: a.claim });
      // The tab opens d2: one message with the new draft and its new key. There is no separate "off" that can come late.
      const b = await makeKey();
      say(s, ana, here({ draft: "d2", key: b.claim }));
      // Off then on quickly: a here without key, then one with a new key, in order on the same socket.
      say(s, ana, here({ draft: "d2" }));
      const c = await makeKey();
      say(s, ana, here({ draft: "d2", key: c.claim }));
      for (const old of [a.key, b.key]) expect(await (await s.relayWithKey(handoff({ draft: "d2" }), old)).json()).toEqual(refused);
      const res = s.relayWithKey(handoff({ draft: "d2" }), c.key);
      answer(s, ana, (await sentTo(ana)).id, { status: "refused", reason: "invalid", detail: "x" });
      expect((await (await res).json()).delivered).toBe(true);
    });

    test("binding a key answers that socket only with the server's MAC of its hash for this site", async () => {
      const s = site();
      const { claim } = await makeKey();
      const [ana, other] = [await tabOf(s, "usr_ana", { key: claim }), await tabOf(s, "usr_ana")];
      for (let i = 0; i < 50 && !ana!.sent.some((m) => m.t === "key"); i++) await new Promise((r) => setTimeout(r, 1));
      expect(ana!.sent.filter((m) => m.t === "key")).toEqual([{ t: "key", hash: claim.hash, mac: await keyMac({ SESSION_SECRET: "test-secret" }, "acme", claim.hash) }]);
      expect(other!.sent.some((m) => m.t === "key")).toBe(false);
      // The same key said again: no new message.
      say(s, ana, here({ key: claim }));
      await new Promise((r) => setTimeout(r, 5));
      expect(ana!.sent.filter((m) => m.t === "key")).toHaveLength(1);
    });

    test("a key opens no CMS route", async () => {
      const s = site();
      const { key, claim } = await makeKey();
      await tabOf(s, "usr_ana", { key: claim });
      const res = await s.object.fetch(new Request("https://cms-site/acme/drafts/d1/rpc", { method: "POST", body: "[]", headers: { [DRAFT_KEY_HEADER]: key } }));
      expect(res.status).toBe(400);
    });

    test(`more than ${BAD_KEYS_PER_MINUTE} wrong keys in a minute: each is key-refused (the card road, never 429), and a valid key still goes through`, async () => {
      const s = site();
      const { key, claim } = await makeKey();
      const ana = await tabOf(s, "usr_ana", { key: claim });
      for (let i = 0; i <= BAD_KEYS_PER_MINUTE + 5; i++) {
        const r = await s.relayWithKey(handoff(), `dk_${"B".repeat(43)}`);
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual(refused);
      }
      const res = s.relayWithKey(handoff(), key);
      answer(s, ana, (await sentTo(ana)).id, { status: "refused", reason: "invalid", detail: "x" });
      expect(await res.then((r) => r.status)).toBe(200);
    });
  });

  test("a tab that leaves its draft is gone for the others", async () => {
    const s = site();
    const [ana, bia] = [await tabOf(s, "usr_ana"), await s.watch("usr_bia")];
    say(s, ana, here({ draft: null }));
    expect(changes(bia.socket).at(-1)).toEqual({ t: "gone", id: "t1" });
  });
});
