// Who may open a site's watch channel (src/cms/watch.ts): the ticket needs the same app token and permission as every
// CMS read; the socket needs a ticket of this Worker for this org and site, still good, from the editor's own origin.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { ALL_PERMS, claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO, type FakeStudio } from "./app-token-helpers";
import { WATCH_PROTOCOL, WATCH_TICKET_PREFIX } from "../src/cms/watch-messages";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { api } = await import("../src/api");
const { handleMcp } = await import("../src/mcp");
const { hmac } = await import("../src/session");
const { changeOf, TICKET_LIFE_S, WATCH_HEADER } = await import("../src/cms/watch");

const ORIGIN = "https://editor.test";
const SECRET = "test-secret";
let opened: Array<{ url: string; headers: Headers }> = [];
const kv = memoryKv();
const base = {
  STUDIO_ORIGIN: STUDIO,
  SESSION_SECRET: SECRET,
  OAUTH_KV: kv,
  CMS_EDITOR_SITES: "*",
  DELIVERY: {},
  CMS_SITE: {
    idFromName: (n: string) => n,
    get: () => ({
      fetch: async (url: string, init: RequestInit) => {
        opened.push({ url, headers: new Headers(init.headers) });
        return new Response("opened");
      },
    }),
  },
};
const app = new Hono().route("/api", api);
const realFetch = globalThis.fetch;
const realNow = Date.now;
let studio: FakeStudio;
let perms: string[];
/** Forgets the app tokens that were exchanged (memory and KV keep one for its life). */
const noTokens = () => {
  resetTokenCaches();
  kv.map.clear();
};
beforeEach(() => {
  opened = [];
  perms = ALL_PERMS;
  noTokens();
  studio = fakeStudio();
  const c = claims();
  studio.issue = () => mint(claims({ sites: { acme: { ...(c.sites as { acme: object }).acme, perms } } }));
  globalThis.fetch = studio.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

async function ask(env: object = base, cookie = true) {
  await kv.put("session:sid", JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth", refreshToken: null, expiresAt: realNow() + 3_600_000 }));
  const res = await app.request(
    `${ORIGIN}/api/acme-org/acme/tools/watch_site`,
    { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie: `sites_session=sid.${await hmac(SECRET, "sid")}` } : {}) }, body: "{}" },
    env as never,
  );
  const b = (await res.json()) as { isError?: boolean; structuredContent?: { ticket?: string; code?: string; status?: number } };
  return { status: res.status, ...b.structuredContent };
}
const open = (ticket: string | null, o: { path?: string; origin?: string | null; upgrade?: boolean; env?: object; cookie?: string } = {}) =>
  app.request(
    `${ORIGIN}/api/${o.path ?? "acme-org/acme"}/watch`,
    {
      headers: {
        ...(o.upgrade === false ? {} : { upgrade: "websocket" }),
        ...(o.origin === null ? {} : { origin: o.origin ?? ORIGIN }),
        ...(o.cookie ? { cookie: o.cookie } : {}),
        ...(ticket === null ? {} : { "sec-websocket-protocol": `${WATCH_PROTOCOL}, ${WATCH_TICKET_PREFIX}${ticket}` }),
      },
    },
    (o.env ?? base) as never,
  );

describe("the ticket", () => {
  test("a person who may read the site gets one; the object learns who they are from the token only", async () => {
    perms = ["editor:site.read"];
    const { ticket } = await ask();
    expect((await open(ticket!)).status).toBe(200);
    expect(opened).toHaveLength(1);
    expect(new URL(opened[0]!.url).pathname).toBe("/acme/watch");
    const ctx = JSON.parse(decodeURIComponent(opened[0]!.headers.get("x-editor-ctx")!));
    expect(ctx).toMatchObject({ userId: "usr_ana", owner: { id: "org_1", slug: "acme-org" }, settingsWriter: false });
    expect(opened[0]!.headers.get(WATCH_HEADER)).toMatch(/^[0-9a-f-]{36}\.\d+\.0$/);
  });

  test("nobody signed in, and a person without access to the site, get none", async () => {
    expect((await ask(base, false)).status).toBe(401);
    studio.issue = () => null;
    noTokens();
    expect(await ask()).not.toHaveProperty("ticket");
    perms = [];
    studio.issue = () => mint(claims({ sites: { acme: { projectId: "vir_1", perms, settings: null } } }));
    noTokens();
    expect(await ask()).not.toHaveProperty("ticket");
  });

  test("a site still on Studio's routes, and a preview with no storage, have no channel", async () => {
    expect(await ask({ ...base, CMS_EDITOR_SITES: "another" })).toMatchObject({ code: "site_not_on_editor" });
    expect(await ask({ ...base, CMS_SITE: undefined })).toMatchObject({ code: "storage_unconfigured" });
  });

  test("an MCP host (the app inside Studio) gets one with its app token", async () => {
    const res = await handleMcp(
      new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "x-deco-app-token": await mint() }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "watch_site", arguments: { org: "acme-org", site: "acme" } } }) }),
      base as never,
      null,
    );
    const { result } = (await res.json()) as { result: { structuredContent: { ticket: string } } };
    expect((await open(result.structuredContent.ticket)).status).toBe(200);
  });
});

describe("the upgrade is refused before the site's object", () => {
  const refused = async (res: Response | Promise<Response>, status: number) => {
    expect((await res).status).toBe(status);
    expect(opened).toHaveLength(0);
  };
  test("without a ticket: a session cookie alone opens nothing", async () => {
    await refused(open(null), 401);
    await refused(open(null, { cookie: `sites_session=sid.${await hmac(SECRET, "sid")}` }), 401);
  });
  test("a ticket changed by the client, or signed as something else", async () => {
    const { ticket } = await ask();
    const [payload, sig] = ticket!.split(".") as [string, string];
    const other = btoa(atob(payload.replace(/-/g, "+").replace(/_/g, "/")).replace("usr_ana", "usr_bia")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(other).not.toBe(payload);
    await refused(open(`${other}.${sig}`), 401);
    await refused(open(payload), 401);
    await refused(open(`${payload}.${await hmac(SECRET, payload)}`), 401);
  });
  test("for another site or org", async () => {
    const { ticket } = await ask();
    await refused(open(ticket!, { path: "acme-org/victim" }), 401);
    await refused(open(ticket!, { path: "other-org/acme" }), 401);
  });
  test("an old one", async () => {
    const { ticket } = await ask();
    Date.now = () => realNow() + (TICKET_LIFE_S + 2) * 1000;
    await refused(open(ticket!), 401);
  });
  test("from another origin, or with none", async () => {
    const { ticket } = await ask();
    await refused(open(ticket!, { origin: "https://evil.test" }), 403);
    await refused(open(ticket!, { origin: "null" }), 403);
    await refused(open(ticket!, { origin: null }), 403);
  });
  test("not a WebSocket", async () => {
    const { ticket } = await ask();
    await refused(open(ticket!, { upgrade: false }), 426);
  });
});

describe("what a call changed", () => {
  const rpc = (calls: object[], answers: object[]) => changeOf("POST", "/acme/drafts/ana-1/rpc", JSON.stringify(calls), answers, "usr_ana");
  test("a save: names and versions, no content", () => {
    const c = rpc([{ id: 1, method: "blocks.apply", params: { set: { home: { secret: 1 } }, delete: ["old"] } }, { id: 2, method: "changes.list" }], [{ id: 1, result: { versions: { home: "v2", old: "tombstone" } } }, { id: 2, result: {} }]);
    expect(c).toMatchObject({ t: "saved", draft: "ana-1", by: "usr_ana", blocks: { home: "v2", old: null } });
    expect(JSON.stringify(c)).not.toContain("secret");
  });
  test("a refused save and a read: nothing; a save that stopped part way: what landed", () => {
    expect(rpc([{ id: 1, method: "blocks.apply", params: { set: { home: {} } } }], [{ id: 1, error: { code: -32002, data: {} } }])).toBeNull();
    expect(rpc([{ id: 1, method: "cms.index" }], [{ id: 1, result: {} }])).toBeNull();
    expect(rpc([{ id: 1, method: "blocks.apply", params: { set: { a: {}, b: {} } } }], [{ id: 1, error: { code: -32008, data: { landed: ["a"] } } }])).toMatchObject({ blocks: { a: null } });
  });
  test("a publish and a rollback that released; not one that did nothing", () => {
    expect(changeOf("POST", "/acme/drafts/ana-1/publish", "{}", { result: "published" }, "u")).toMatchObject({ t: "released", draft: "ana-1" });
    expect(changeOf("POST", "/acme/releases/r1/rollback", "{}", { result: "published" }, "u")).toMatchObject({ t: "released", draft: null });
    expect(changeOf("POST", "/acme/drafts/ana-1/publish", "{}", { result: "up-to-date" }, "u")).toBeNull();
  });
});
