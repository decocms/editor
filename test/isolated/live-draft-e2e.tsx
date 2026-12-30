// From end to end in one process: the site's real object (src/cms/site-object.ts) answers the editor's CmsClient and
// holds the tab's watch socket; what the socket gets goes to the editor's store. A schema push and a new preview address
// for the open draft (as `push_schema` / `update_draft` with `draft` send them) change the open editor, with no reload.
import { useDom, createRoot } from "../dom";
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import type { Sql } from "../../src/cms/drafts-table";
import { CmsSite, CTX_HEADER, type EditorContext } from "../../src/cms/site-object";
import { clearRevisionCache } from "../../src/cms/studio/cms-release";
import { WATCH_HEADER } from "../../src/cms/watch";
import type { Change, WatchMessage } from "../../src/cms/watch-messages";
import { CmsClient, type CmsTransport } from "../../web/editor/cms";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import type { Watch, WatchHandlers } from "../../web/editor/watch";
import { fakeR2 } from "../cms/fake-r2";

useDom();

const tick = (ms = 10) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const real = { fetch: globalThis.fetch, Response: globalThis.Response };
beforeEach(() => {
  clearRevisionCache();
  globalThis.fetch = (async (u: RequestInfo | URL) => (String(u).startsWith("https://api.cloudflare.com/") ? Response.json({ success: true }) : new Response("", { status: 404 }))) as unknown as typeof fetch;
});
afterEach(() => {
  Object.assign(globalThis, real);
  Reflect.deleteProperty(globalThis, "WebSocketPair");
  localStorage.clear();
});

/** The site's object, with one tab's socket whose messages go to `hear`. */
function siteObject(hear: (m: WatchMessage) => void) {
  const sockets: object[] = [];
  let kept = "null";
  Object.assign(globalThis, {
    WebSocketPair: class {
      0 = {};
      1 = { serializeAttachment: (v: unknown) => void (kept = JSON.stringify(v)), deserializeAttachment: () => JSON.parse(kept), send: (m: string) => hear(JSON.parse(m)), close: () => {} };
    },
    // Only workerd makes a response that upgrades.
    Response: class extends real.Response {
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        super(body, init?.status === 101 ? { ...init, status: 200 } : init);
      }
    },
  });
  const db = new Database(":memory:");
  const sql: Sql = { exec: (q, ...b) => ({ toArray: () => db.query(q).all(...(b as never[])) as never[] }) };
  const state = { storage: { sql }, acceptWebSocket: (ws: object) => void sockets.push(ws), getWebSockets: () => sockets };
  const r2 = fakeR2();
  const object = new CmsSite(state as never, { DELIVERY: r2.bucket, CF_PURGE_API_TOKEN: "t", CF_DELIVERY_ZONE_ID: "z" } as never);
  const ctx = (userId: string): EditorContext => ({ userId, via: "editor", owner: { id: "org_1", slug: "acme-org" }, projectId: null, seed: null, settingsWriter: false });
  const call = async (method: string, path: string, body: unknown, who = "usr_bia", more: Record<string, string> = {}) => {
    const res = await object.fetch(
      new Request(`https://cms-site/acme/${path}`, { method, headers: { [CTX_HEADER]: encodeURIComponent(JSON.stringify(ctx(who))), "content-type": "application/json", ...more }, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    return { status: res.status, body: (await res.json().catch(() => null)) as unknown };
  };
  // The tools the editor's client calls, as the Worker maps them to the object (src/cms/tools.ts).
  const transport: CmsTransport = async (tool, args) => {
    const a = args as { draft?: string; calls?: Array<{ method: string; params?: unknown }> };
    if (tool === "list_drafts") return call("GET", "drafts", undefined, "usr_ana");
    if (tool === "get_draft") return call("GET", `drafts/${encodeURIComponent(a.draft!)}`, undefined, "usr_ana");
    if (tool === "content_rpc") {
      const r = await call("POST", `drafts/${encodeURIComponent(a.draft!)}/rpc`, a.calls!.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params ?? {} })), "usr_ana");
      return { status: r.status, body: { results: r.body } };
    }
    return { status: 404, body: { error: `no ${tool}` } };
  };
  return { call, r2, transport, openSocket: () => call("GET", "watch", undefined, "usr_ana", { [WATCH_HEADER]: `t1.${Math.floor(Date.now() / 1000) + 300}.1` }) };
}

test("the open draft gets its pushed schema and its new preview address over the watch channel; the other draft does not", async () => {
  let on: WatchHandlers | null = null;
  const told: string[] = [];
  const s = siteObject((m) => {
    told.push(m.t);
    if (m.t !== "hello" && m.t !== "here" && m.t !== "gone") void on?.onChange(m as Change);
  });
  await s.r2.bucket.put("sites/acme/schema.json", JSON.stringify({ blocksMajor: 8, v: "main", manifest: { blocks: {} }, schema: { definitions: {} } }));
  await s.call("POST", "drafts", { name: "ana-draft001" }, "usr_ana");
  await s.call("POST", "drafts", { name: "bia-2" });
  localStorage.setItem("sites:draft:acme/shop", "ana-draft001");
  expect((await s.openSocket()).status).toBe(200);

  const ref: { ed: EditorState | null } = { ed: null };
  const watch: Watch = (h) => ((on = h), { close: () => void (on = null), say: () => {}, reply: () => {} });
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={new CmsClient(s.transport)} person="ana@example.com" userId="usr_ana" watch={watch}>
        <Grab />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 100 && !ref.ed?.meta; i++) await tick();
  const ed = () => ref.ed!;
  const v = () => (ed().meta as unknown as { v: string } | null)?.v;
  const settle = async () => {
    for (let i = 0; i < 10; i++) await tick();
  };
  try {
    expect(ed().draft?.name).toBe("ana-draft001");
    expect(v()).toBe("main");
    expect(ed().previewOf("/")).toBeNull();

    // Another draft's push: told, and ignored here.
    expect((await s.call("PUT", "drafts/bia-2/schema", { blocksMajor: 8, v: "bia", manifest: { blocks: {} }, schema: { definitions: {} } })).status).toBe(200);
    await settle();
    expect(told).toContain("schema");
    expect(v()).toBe("main");

    // The open draft's push: its form follows. The site's schema does not change.
    expect((await s.call("PUT", "drafts/ana-draft001/schema", { blocksMajor: 8, v: "pr", manifest: { blocks: {} }, schema: { definitions: {} } })).status).toBe(200);
    await settle();
    expect(v()).toBe("pr");
    expect(JSON.parse(s.r2.objects.get("sites/acme/schema.json")!.text).v).toBe("main");

    // The open draft's new preview address: the preview follows.
    expect((await s.call("PATCH", "drafts/ana-draft001", { previewServerUrl: "https://pr-1.acme.example.com" })).status).toBe(200);
    await settle();
    expect(ed().previewOf("/shoes")).toStartWith("https://pr-1.acme.example.com/shoes?__draft=");
    expect(told.filter((t) => t !== "hello")).toEqual(["schema", "schema", "preview"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
