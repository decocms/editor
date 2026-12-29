// The direct ticket (src/cms/direct-ticket.ts): only Studio's proxy gets one, from the person's app token; it runs only
// a save or a publish of its own org and site, with that token's permissions, from the editor's own origin, until the
// token ends; the cookie is never read beside it.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { ALL_PERMS, claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO, type FakeStudio } from "./app-token-helpers";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { api } = await import("../src/api");
const { handleMcp } = await import("../src/mcp");
const { hmac } = await import("../src/session");
const { readDirectTicket, DIRECT_TICKET_MAX_S } = await import("../src/cms/direct-ticket");
const { DIRECT_TICKET_HEADER } = await import("../src/cms/names");

const ORIGIN = "https://editor.test";
const SECRET = "test-secret";
const kv = memoryKv();
let objectCalls: Array<{ url: string; headers: Headers; body: string }> = [];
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
        objectCalls.push({ url, headers: new Headers(init.headers), body: String(init.body ?? "") });
        return Response.json({ results: [{ result: { revision: "r2", versions: {} } }], result: "published", revision: "rev1" });
      },
    }),
  },
};
const app = new Hono().route("/api", api);
const realFetch = globalThis.fetch;
let studio: FakeStudio;
let perms: string[];

const b64u = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** Studio's generic token beside the app token (the Worker reads only its user and org). */
const studioToken = (sub = "usr_ana", org = "acme-org") => `h.${b64u(JSON.stringify({ sub, metadata: { organizationSlug: org } }))}.s`;
const appToken = (over: Record<string, unknown> = {}) => mint(claims({ sites: { acme: { projectId: "vir_1", perms } }, ...over }));

beforeEach(() => {
  resetTokenCaches();
  kv.map.clear();
  objectCalls = [];
  perms = ALL_PERMS;
  studio = fakeStudio();
  studio.issue = () => appToken();
  globalThis.fetch = studio.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** `direct_ticket` through /mcp, as Studio's proxy sends it. */
async function ticketViaMcp(headers: Record<string, string>, env: object = base) {
  const res = await handleMcp(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "direct_ticket", arguments: { org: "acme-org", site: "acme" } } }),
    }),
    env as never,
    null,
  );
  const { result } = (await res.json()) as { result: { isError?: boolean; structuredContent: { ticket?: string; expiresAt?: string; status?: number; code?: string } } };
  return result.structuredContent;
}
const studioTicket = async (token?: string) => (await ticketViaMcp({ "x-deco-app-token": token ?? (await appToken()), "x-studio-token": studioToken() })).ticket!;

const SAVE = { draft: "d1", calls: [{ method: "blocks.apply", params: { set: { Home: {} }, ifMatch: { Home: null } } }] };
const direct = (tool: string, ticket: string | null, o: { path?: string; origin?: string | null; body?: unknown; headers?: Record<string, string>; env?: object } = {}) =>
  app.request(
    `${ORIGIN}/api/${o.path ?? "acme-org/acme"}/tools/${tool}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(o.origin === null ? {} : { origin: o.origin ?? ORIGIN }),
        ...(ticket === null ? {} : { [DIRECT_TICKET_HEADER]: ticket }),
        ...o.headers,
      },
      body: JSON.stringify(o.body ?? SAVE),
    },
    (o.env ?? base) as never,
  );
const codeOf = async (res: Response) => ((await res.json()) as { structuredContent?: { code?: string } }).structuredContent?.code;

describe("who gets a ticket", () => {
  test("Studio's proxy (its app token and its own token): a ticket that ends with the app token", async () => {
    const exp = Math.floor(Date.now() / 1000) + 120;
    const out = await ticketViaMcp({ "x-deco-app-token": await appToken({ exp }), "x-studio-token": studioToken() });
    expect(out.ticket).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(Date.parse(out.expiresAt!) / 1000).toBe(exp);
    // No token in it: only who, where and what they may do.
    const payload = JSON.parse(atob(out.ticket!.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/")));
    expect(payload).toMatchObject({ org: "acme-org", site: "acme", sub: "usr_ana", perms: [...ALL_PERMS].sort() });
    expect(JSON.stringify(payload)).not.toContain("eyJ");
  });

  test("never longer than 5 minutes", async () => {
    const access = await readDirectTicket(base, await studioTicket(), "acme-org", "acme");
    expect(access!.claims.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(DIRECT_TICKET_MAX_S);
  });

  test("an app token without Studio's own token beside it (not Studio's proxy) gets none", async () => {
    expect(await ticketViaMcp({ "x-deco-app-token": await appToken() })).toMatchObject({ status: 403, code: "direct_ticket_studio_only" });
  });

  test("the standalone page (cookie) and the CLI (Bearer) get none", async () => {
    await kv.put("session:sid", JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
    const viaCookie = await app.request(
      `${ORIGIN}/api/acme-org/acme/tools/direct_ticket`,
      { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie: `sites_session=sid.${await hmac(SECRET, "sid")}` }, body: "{}" },
      base as never,
    );
    expect(await codeOf(viaCookie)).toBe("direct_ticket_studio_only");
    const viaCli = await app.request(
      `${ORIGIN}/api/cli/v1/acme-org/acme/tools/direct_ticket`,
      { method: "POST", headers: { authorization: `Bearer ${await appToken()}`, "content-type": "application/json" }, body: "{}" },
      base as never,
    );
    expect(await codeOf(viaCli)).toBe("direct_ticket_studio_only");
  });

  test("a ticket never makes another", async () => {
    expect(await codeOf(await direct("direct_ticket", await studioTicket(), { body: {} }))).toBe("direct_tool_not_allowed");
  });

  test("a site still on Studio's routes has none", async () => {
    const out = await ticketViaMcp({ "x-deco-app-token": await appToken(), "x-studio-token": studioToken() }, { ...base, CMS_EDITOR_SITES: "another" });
    expect(out).toMatchObject({ code: "site_not_on_editor" });
  });
});

describe("a direct call", () => {
  test("a save reaches the site's object as the person of the token, with Server-Timing", async () => {
    const res = await direct("content_rpc", await studioTicket());
    expect(res.status).toBe(200);
    expect(objectCalls).toHaveLength(1);
    expect(new URL(objectCalls[0]!.url).pathname).toBe("/acme/drafts/d1/rpc");
    const ctx = JSON.parse(decodeURIComponent(objectCalls[0]!.headers.get("x-editor-ctx")!));
    expect(ctx).toMatchObject({ userId: "usr_ana", owner: { id: "org_1", slug: "acme-org" }, seed: null });
    expect(res.headers.get("server-timing")).toContain("total;dur=");
  });

  test("the same `via` as the same call through Studio's proxy", async () => {
    const token = await appToken({ cred: "session" });
    await direct("content_rpc", await studioTicket(token));
    const viaTicket = JSON.parse(decodeURIComponent(objectCalls[0]!.headers.get("x-editor-ctx")!)).via;
    await handleMcp(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-deco-app-token": token, "x-studio-token": studioToken() },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "content_rpc", arguments: { org: "acme-org", site: "acme", ...SAVE } } }),
      }),
      base as never,
      null,
    );
    expect(objectCalls).toHaveLength(2);
    expect(JSON.parse(decodeURIComponent(objectCalls[1]!.headers.get("x-editor-ctx")!)).via).toBe(viaTicket);
  });

  test("a publish needs editor:site.publish in the token, as through the proxy", async () => {
    perms = ["editor:site.read", "editor:draft.write"];
    const res = await direct("publish", await studioTicket(), { body: { draft: "d1", message: "m" } });
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("forbidden");
    expect(objectCalls).toHaveLength(0);
  });

  test("a read-only person's save is refused", async () => {
    perms = ["editor:site.read"];
    const res = await direct("content_rpc", await studioTicket());
    expect(res.status).toBe(403);
    expect(objectCalls).toHaveLength(0);
  });
});

describe("refused before any work", () => {
  const refused = async (res: Response, status: number, code?: string) => {
    expect(res.status).toBe(status);
    if (code) expect(await codeOf(res)).toBe(code);
    expect(objectCalls).toHaveLength(0);
  };

  test("a ticket changed by the client, or signed as something else", async () => {
    const ticket = await studioTicket();
    const [payload, sig] = ticket.split(".") as [string, string];
    const other = b64u(atob(payload.replace(/-/g, "+").replace(/_/g, "/")).replace("usr_ana", "usr_bia"));
    await refused(await direct("content_rpc", `${other}.${sig}`), 401, "ticket_invalid");
    await refused(await direct("content_rpc", payload), 401, "ticket_invalid");
    await refused(await direct("content_rpc", `${payload}.${await hmac(SECRET, payload)}`), 401, "ticket_invalid");
    await refused(await direct("content_rpc", ""), 401, "ticket_invalid");
    await refused(await direct("content_rpc", "x".repeat(5000)), 401, "ticket_invalid");
  });

  test("another site or org of the same person", async () => {
    const ticket = await studioTicket();
    await refused(await direct("content_rpc", ticket, { path: "acme-org/other" }), 401, "ticket_invalid");
    await refused(await direct("content_rpc", ticket, { path: "other-org/acme" }), 401, "ticket_invalid");
  });

  test("an ended ticket", async () => {
    const ticket = await studioTicket(await appToken({ iat: Math.floor(Date.now() / 1000) - 60, exp: Math.floor(Date.now() / 1000) + 2 }));
    const realNow = Date.now;
    Date.now = () => realNow() + 3_000;
    try {
      await refused(await direct("content_rpc", ticket), 401, "ticket_invalid");
    } finally {
      Date.now = realNow;
    }
  });

  test("another Worker's secret", async () => {
    await refused(await direct("content_rpc", await studioTicket(), { env: { ...base, SESSION_SECRET: "other" } }), 401, "ticket_invalid");
  });

  test("a tool that is not a save or a publish", async () => {
    const ticket = await studioTicket();
    for (const tool of ["list_drafts", "rollback", "push_schema", "update_site_settings", "watch_site", "list_site_tokens"]) {
      await refused(await direct(tool, ticket, { body: {} }), 403, "direct_tool_not_allowed");
    }
  });

  test("from another origin, or with no Origin", async () => {
    const ticket = await studioTicket();
    await refused(await direct("content_rpc", ticket, { origin: "https://evil.example" }), 403);
    await refused(await direct("content_rpc", ticket, { origin: null }), 403);
  });

  test("with a Bearer beside it", async () => {
    await refused(await direct("content_rpc", await studioTicket(), { headers: { authorization: `Bearer ${await appToken()}` } }), 401, "mixed_credentials");
  });

  test("the cookie is never read beside a ticket", async () => {
    await kv.put("session:sid", JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
    const cookie = `sites_session=sid.${await hmac(SECRET, "sid")}`;
    await refused(await direct("content_rpc", "bad", { headers: { cookie } }), 401, "ticket_invalid");
    expect(studio.calls).toHaveLength(0);
  });

  test("not on the CMS paths of the CLI", async () => {
    const res = await app.request(
      `${ORIGIN}/api/acme-org/acme/cms/drafts`,
      { headers: { origin: ORIGIN, [DIRECT_TICKET_HEADER]: await studioTicket() } },
      base as never,
    );
    expect(res.status).toBe(401);
    expect(objectCalls).toHaveLength(0);
  });
});
