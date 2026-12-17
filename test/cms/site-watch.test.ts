// The open tabs that a site's object tells (src/cms/site-object.ts, `watch` and `announce`), over the real routes.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Sql } from "../../src/cms/drafts-table";
import { CmsSite, CTX_HEADER, type EditorContext } from "../../src/cms/site-object";
import { WATCH_HEADER } from "../../src/cms/watch";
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
  const object = new CmsSite(state as never, { DELIVERY: fakeR2().bucket, CF_PURGE_API_TOKEN: "t", CF_DELIVERY_ZONE_ID: "z" } as never);
  const send = (path: string, init: RequestInit, who: string, more: Record<string, string> = {}) => object.fetch(new Request(`https://cms-site/acme/${path}`, { ...init, headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx(who))), ...more } }));
  const post = async (path: string, body: unknown, who: string) => (await send(path, { method: "POST", body: JSON.stringify(body) }, who, { "content-type": "application/json" })).json() as Promise<any>;
  let n = 0;
  const watch = async (who: string, until = Date.now() / 1000 + 300, ticket = `t${++n}`) => {
    const res = await send("watch", {}, who, { [WATCH_HEADER]: `${ticket}.${Math.floor(until)}` });
    return { res, socket: res.ok ? sockets.at(-1)! : null };
  };
  const save = (who: string, body: object, ifMatch: string | null = null) => post("drafts/d1/rpc", [{ jsonrpc: "2.0", id: 1, method: "blocks.apply", params: { set: { home: body }, ifMatch: { home: ifMatch } } }], who);
  return { post, watch, save, sockets };
}
const changes = (s: Socket | null) => s!.sent.filter((m) => m.t !== "hello");

describe("a site's open tabs", () => {
  test("the first message says who the token says this is", async () => {
    const { res, socket } = await site().watch("usr_ana");
    expect(res.headers.get("sec-websocket-protocol")).toBe(WATCH_PROTOCOL);
    expect(socket!.sent).toEqual([{ t: "hello", you: "usr_ana" }]);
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
