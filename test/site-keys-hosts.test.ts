// Site data on the Worker (src/site-keys-hosts.ts): the two keys and the allowed hosts, against a mocked deco Studio and a
// mocked Deco Analytics admin API. What each refusal becomes, and where the private key and the permission never go.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO } from "./app-token-helpers";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");
const { api } = await import("../src/api");
const { hmac } = await import("../src/session");
const { analyticsAdminOrigin } = await import("../src/site-keys-hosts");
const { dataHostOf, hostListed, isSharedDomain } = await import("../src/data-hosts");

const ADMIN = "https://analytics-admin.test";
const jwt = (payload: unknown) => ["{}", JSON.stringify(payload), "signature"].map((p) => btoa(p).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")).join(".");
const PRIVATE = jwt({ site: "acme", kid: "k1", iat: 1 });
const PUBLIC = jwt({ use: "analytics", site_id: "s123", site_slug: "acme", kid: "k1", iat: 1 });
const permissionOf = (perms: string[], site: Record<string, unknown> = { analyticsSiteId: "s123" }) => jwt({ aud: "deco:analytics", sites: { acme: { projectId: "vir_1", perms, ...site } } });
const READ = ["analytics:settings.read"];
const WRITE = [...READ, "analytics:settings.write"];

const kv = memoryKv();
const env = { STUDIO_ORIGIN: STUDIO, ANALYTICS_ADMIN_ORIGIN: ADMIN, SESSION_SECRET: "s", OAUTH_KV: kv, ASSETS: {} } as never;
const app = new Hono().route("/api", api);

type Call = { method: string; url: string; auth: string | null; body: unknown };
let calls: Call[] = [];
/** What each address answers; a test changes the ones it is about. */
let answers: Record<string, () => Response | Promise<Response>>;
let policy: Record<string, unknown>;
const real = globalThis.fetch;
const logs: string[] = [];
const spies: Array<{ mockRestore(): void }> = [];

beforeEach(async () => {
  resetTokenCaches();
  kv.map.clear();
  calls = [];
  logs.length = 0;
  policy = { site_id: "s123", source: "saved", hosts: ["acme.com"], enforce: true, updated_at: "2026-01-02T00:00:00.000Z" };
  answers = {
    [`POST ${STUDIO}/api/cms/acme/key-pairs`]: () => Response.json({ privateKey: PRIVATE, publicKey: PUBLIC, record: { kid: "k1", iat: 1 } }),
    [`POST ${STUDIO}/api/_apps/analytics/token`]: () => Response.json({ token: permissionOf(WRITE), tokenType: "at+jwt", expiresAt: "2026-01-01T00:05:00Z" }),
    [`GET ${ADMIN}/origins/s123`]: () => Response.json(policy),
    [`GET ${ADMIN}/origins/s123/refused`]: () => Response.json({ days: 7, events: 3, hosts: [{ host: "new.example.com", events: 3, requests: 1, last_hour: "2026-01-01T00:00:00.000Z" }] }),
    [`PUT ${ADMIN}/origins/s123`]: () => Response.json({ ...policy, ...(calls.at(-1)!.body as object), updated_at: "2026-01-03T00:00:00.000Z" }),
  };
  const studio = fakeStudio((url, init) => {
    const method = init?.method ?? "GET";
    // As the Workers runtime does; Bun accepts it.
    if (init?.redirect === "error") throw new TypeError('Invalid redirect value. Use "follow" or "manual".');
    calls.push({ method, url, auth: new Headers(init?.headers).get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
    return answers[`${method} ${url}`]?.() ?? new Response("unexpected", { status: 599 });
  });
  studio.issue = ({ site }) => (site === "acme" ? mint(claims({ org: { id: "org_1", slug: "acme-org" } })) : null);
  globalThis.fetch = studio.fetch;
  await kv.put("session:sid", JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth-ana", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) spies.push(spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" "))));
});
afterEach(() => {
  globalThis.fetch = real;
  for (const s of spies.splice(0)) s.mockRestore();
});

async function ui(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, site = "acme") {
  const cookie = `sites_session=sid.${await hmac("s", "sid")}`;
  const res = await app.request(`https://editor.test/api/acme-org/${site}/site-data/${path}`, { method, headers: { cookie, origin: "https://editor.test", "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: JSON.parse(text) as Record<string, any> };
}
const failing = (key: string, status: number, body: unknown) => (answers[key] = () => (body === null ? new Response("no", { status }) : Response.json(body, { status })));

test("a redirect is never followed: it counts as no answer", async () => {
  const away = () => new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } });
  answers[`POST ${STUDIO}/api/cms/acme/key-pairs`] = away;
  answers[`POST ${STUDIO}/api/_apps/analytics/token`] = away;
  expect((await ui("POST", "keys")).body.code).toBe("keys_unknown");
  expect((await ui("GET", "hosts")).body.code).toBe("studio_unreachable");
  answers[`POST ${STUDIO}/api/_apps/analytics/token`] = () => Response.json({ token: permissionOf(WRITE) });
  answers[`GET ${ADMIN}/origins/s123`] = away;
  expect((await ui("GET", "hosts")).body.code).toBe("analytics_unreachable");
  expect(calls.some((c) => c.url.includes("elsewhere"))).toBe(false);
});

describe("creating the keys", () => {
  const KEYS = `POST ${STUDIO}/api/cms/acme/key-pairs`;

  test("answers the two keys once, as the person, never cached", async () => {
    const r = await ui("POST", "keys");
    expect([r.status, r.body]).toEqual([200, { privateKey: PRIVATE, publicKey: PUBLIC }]);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([{ method: "POST", url: `${STUDIO}/api/cms/acme/key-pairs`, auth: "Bearer oauth-ana", body: null }]);
  });

  test("the private key is in no log and in no storage", async () => {
    await ui("POST", "keys");
    expect(logs.join("\n") + JSON.stringify([...kv.map])).not.toContain(PRIVATE);
  });

  test("only this app's page, signed in, for a site of the org", async () => {
    expect((await ui("POST", "keys", undefined, { origin: "https://evil.test" })).status).toBe(403);
    expect((await ui("POST", "keys", undefined, { cookie: "", authorization: "Bearer oauth-ana" })).status).toBe(401);
    expect((await ui("POST", "keys", undefined, {}, "other")).status).toBe(404);
    expect(calls).toEqual([]);
  });

  test.each([
    [403, { code: "forbidden" }, 403, "forbidden"],
    [404, { code: "site_not_found" }, 404, "site_not_found"],
    [409, { code: "analytics_site_unproven" }, 409, "analytics_site_unproven"],
    [503, { code: "key_pairs_disabled" }, 503, "key_pairs_disabled"],
    [503, { code: "analytics_site_unavailable" }, 503, "analytics_site_unavailable"],
    [503, { code: "hosted_delivery_unconfigured" }, 503, "hosted_delivery_unconfigured"],
    // A Studio without the route yet.
    [404, null, 503, "key_pairs_disabled"],
    [401, { error: "Unauthorized" }, 401, "unauthenticated"],
    [500, null, 502, "studio_failed"],
  ])("Studio's %p %p is %p %p", async (status, body, outStatus, code) => {
    failing(KEYS, status, body);
    const r = await ui("POST", "keys");
    expect([r.status, r.body.code]).toEqual([outStatus, code]);
  });

  test("an answer that is not one private and one public key is refused, and shows neither", async () => {
    for (const b of [{ privateKey: PUBLIC, publicKey: PRIVATE }, { privateKey: PRIVATE, publicKey: PRIVATE }, { privateKey: PRIVATE }, []]) {
      failing(KEYS, 200, b);
      const r = await ui("POST", "keys");
      expect([r.status, r.body.code]).toEqual([502, "keys_unknown"]);
      expect(r.text).not.toContain(PRIVATE);
    }
  });

  test("no answer from Studio: the keys may exist", async () => {
    answers[KEYS] = () => Promise.reject(new Error("net"));
    expect((await ui("POST", "keys")).body.code).toBe("keys_unknown");
  });

  test("is not an MCP tool, and not a CMS tool", async () => {
    const list = await mcp("tools/list", {});
    const names = (list.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain("get_data_hosts");
    expect(names.filter((n) => /key/i.test(n))).toEqual([]);
    for (const name of ["create_keys", "create_key_pair", "site-data/keys"]) expect((await mcpRaw("tools/call", { name, arguments: { org: "acme-org", site: "acme" } })).error).toBeDefined();
    expect(calls).toEqual([]);
  });
});

const mcpRaw = async (method: string, params: unknown, headers: Record<string, string> = {}, grant: { bearer: string } | null = { bearer: "oauth-agent" }) =>
  (await (await handleMcp(new Request("https://editor.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), env, grant)).json()) as any;
const mcp = async (...a: Parameters<typeof mcpRaw>) => (await mcpRaw(...a)).result;

describe("the allowed hosts", () => {
  const TOKEN = `POST ${STUDIO}/api/_apps/analytics/token`;
  const change = { hosts: ["acme.com", "new.example.com"], enforce: true, seen: "2026-01-02T00:00:00.000Z" };

  test("reads the list and the refused hosts with one permission, which stays on the Worker", async () => {
    const r = await ui("GET", "hosts");
    expect(r.body).toEqual({
      canWrite: true, source: "saved", hosts: ["acme.com"], enforce: true, updatedAt: "2026-01-02T00:00:00.000Z",
      refused: { state: "ok", days: 7, hosts: [{ host: "new.example.com", events: 3, lastHour: "2026-01-01T00:00:00.000Z" }] },
    });
    expect(calls.map((c) => [c.method, c.url, c.auth])).toEqual([
      ["POST", `${STUDIO}/api/_apps/analytics/token`, "Bearer oauth-ana"],
      ["GET", `${ADMIN}/origins/s123`, `Bearer ${permissionOf(WRITE)}`],
      ["GET", `${ADMIN}/origins/s123/refused`, `Bearer ${permissionOf(WRITE)}`],
    ]);
    expect(calls[0]!.body).toEqual({ org: "acme-org", site: "acme" });
    expect(r.text + JSON.stringify([...kv.map]) + logs.join()).not.toContain(permissionOf(WRITE));
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  test("a new permission for each action", async () => {
    await ui("GET", "hosts");
    await ui("GET", "hosts");
    expect(calls.filter((c) => c.url.endsWith("/analytics/token"))).toHaveLength(2);
  });

  test("the refused hosts fail alone: the table that does not exist yet, or any failure", async () => {
    const R = `GET ${ADMIN}/origins/s123/refused`;
    failing(R, 503, { error: "refusals are not recorded yet" });
    expect((await ui("GET", "hosts")).body).toMatchObject({ hosts: ["acme.com"], refused: { state: "unavailable" } });
    failing(R, 502, null);
    expect((await ui("GET", "hosts")).body).toMatchObject({ hosts: ["acme.com"], refused: { state: "error" } });
  });

  test("saves the whole list", async () => {
    const r = await ui("PUT", "hosts", change);
    expect([r.status, r.body.hosts, r.body.updatedAt]).toEqual([200, change.hosts, "2026-01-03T00:00:00.000Z"]);
    expect(calls.at(-1)).toMatchObject({ method: "PUT", url: `${ADMIN}/origins/s123`, body: { hosts: change.hosts, enforce: true } });
  });

  test("a list changed since it was read is not overwritten; a slow copy of the storage is not a change", async () => {
    for (const seen of [null, "2026-01-01T00:00:00.000Z"]) expect((await ui("PUT", "hosts", { ...change, seen })).body.code).toBe("hosts_changed");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    expect((await ui("PUT", "hosts", { ...change, seen: "2026-01-05T00:00:00.000Z" })).status).toBe(200);
  });

  test("a new host that is shared by many sites, or no host, is refused for the page and for agents; an older entry can stay", async () => {
    for (const bad of ["workers.dev", "COM.BR", "*.vercel.app", "10.0.0.1", ""]) {
      const wrong = { ...change, hosts: ["acme.com", bad] };
      const r = await ui("PUT", "hosts", wrong);
      expect([bad, r.status, r.body.code]).toEqual([bad, 400, "bad_hosts"]);
      expect((await mcp("tools/call", { name: "set_data_hosts", arguments: { org: "acme-org", site: "acme", ...wrong } })).structuredContent).toMatchObject({ status: 400, body: { code: "bad_hosts" } });
    }
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    policy.hosts = ["acme.com", "workers.dev"];
    expect((await ui("PUT", "hosts", { ...change, hosts: ["workers.dev", "new.acme.workers.dev"] })).status).toBe(200);
  });

  test("a member reads and does not write", async () => {
    failing(TOKEN, 200, { token: permissionOf(READ) });
    expect((await ui("GET", "hosts")).body.canWrite).toBe(false);
    const r = await ui("PUT", "hosts", change);
    expect([r.status, r.body.code]).toEqual([403, "forbidden"]);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("a permission that names no analytics site for this site is not used", async () => {
    for (const token of [permissionOf(WRITE, {}), permissionOf(WRITE, { analyticsSiteId: "../sites" }), jwt({ sites: { other: { analyticsSiteId: "s9", perms: WRITE } } }), "x"]) {
      calls = [];
      failing(TOKEN, 200, { token });
      expect((await ui("GET", "hosts")).body.code).toBe("studio_failed");
      expect(calls).toHaveLength(1);
    }
  });

  test.each([
    [403, { code: "credential_not_supported" }, 403, "credential_not_supported"],
    [404, { code: "not_found", error: "unknown app" }, 503, "key_pairs_disabled"],
    [404, { code: "org_not_found" }, 404, "org_not_found"],
    [409, { code: "analytics_site_unproven" }, 409, "analytics_site_unproven"],
    [422, { code: "site_required" }, 422, "site_required"],
    [429, { code: "rate_limited" }, 429, "rate_limited"],
    [503, { code: "analytics_site_unavailable" }, 503, "analytics_site_unavailable"],
    [503, { code: "app_tokens_unconfigured" }, 503, "app_tokens_unconfigured"],
  ])("Studio's %p %p is %p %p", async (status, body, outStatus, code) => {
    failing(TOKEN, status, body);
    const r = await ui("GET", "hosts");
    expect([r.status, r.body.code]).toEqual([outStatus, code]);
  });

  test.each([
    [400, 400, "bad_hosts"],
    [401, 502, "analytics_refused"],
    [403, 502, "analytics_refused"],
    [503, 503, "not_saved"],
    [500, 502, "analytics_failed"],
  ])("Deco Analytics' %p on a save is %p %p", async (status, outStatus, code) => {
    failing(`PUT ${ADMIN}/origins/s123`, status, { error: "x" });
    const r = await ui("PUT", "hosts", change);
    expect([r.status, r.body.code]).toEqual([outStatus, code]);
  });

  test.each([
    [503, "slug_map_not_loaded", 503, "key_pairs_disabled"],
    [409, "slug_in_doubt", 409, "analytics_site_unproven"],
    [503, undefined, 503, "analytics_unreachable"],
  ])("Deco Analytics' %p %p on a read is %p %p, and nothing is saved", async (status, said, outStatus, code) => {
    failing(`GET ${ADMIN}/origins/s123`, status, { error: "an operator must look at s123", code: said });
    const r = await ui("GET", "hosts");
    expect([r.status, r.body.code]).toEqual([outStatus, code]);
    expect(r.text).not.toContain("s123");
    const saved = await ui("PUT", "hosts", change);
    expect([saved.status, saved.body.code]).toEqual([outStatus, said ? code : "not_saved"]);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("a wrong body reaches nobody", async () => {
    for (const b of [{}, { ...change, enforce: "true" }, { ...change, hosts: [1] }, { ...change, seen: undefined }, []]) expect((await ui("PUT", "hosts", b)).status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("the MCP tools give the same answers, and inside Studio its refusal", async () => {
    const args = { org: "acme-org", site: "acme" };
    expect((await mcp("tools/call", { name: "get_data_hosts", arguments: args })).structuredContent).toMatchObject({ status: 200, body: { hosts: ["acme.com"] } });
    expect((await mcp("tools/call", { name: "set_data_hosts", arguments: { ...args, ...change } })).structuredContent).toMatchObject({ status: 200, body: { hosts: change.hosts } });
    failing(TOKEN, 403, { code: "credential_not_supported" });
    const studioToken = `h.${btoa(JSON.stringify({ sub: "usr_ana", metadata: { organizationSlug: "acme-org" } })).replace(/=+$/, "")}.s`;
    const inside = await mcp("tools/call", { name: "get_data_hosts", arguments: args }, { "x-studio-token": studioToken, "x-deco-app-token": await mint(claims({ org: { id: "org_1", slug: "acme-org" } })) }, null);
    expect(inside.structuredContent).toMatchObject({ status: 403, body: { code: "credential_not_supported" } });
  });
});

describe("a host as a person writes it", () => {
  test("an address, a wildcard or a name", () => {
    expect(["www.acme.com", " HTTPS://Shop.Acme.com:8443/a?b ", "*.acme.com", "localhost:3000"].map(dataHostOf)).toEqual(["www.acme.com", "shop.acme.com", "acme.com", "localhost"]);
    expect(dataHostOf("ação.com")).toStartWith("xn--");
    expect(["", "acme", "10.0.0.1", "[::1]", "a b.com", "http://", "-a.com"].map(dataHostOf)).toEqual([null, null, null, null, null, null, null]);
  });
  test("a listed host includes its subdomains only", () => {
    expect([hostListed("a.acme.com", ["acme.com"]), hostListed("acme.com", ["acme.com"]), hostListed("notacme.com", ["acme.com"])]).toEqual([true, true, false]);
  });
  test("a domain that many sites share", () => {
    expect(["com.br", "workers.dev", "acme.com.br", "acme.workers.dev", "acme.com"].map(isSharedDomain)).toEqual([true, true, false, false, false]);
  });
  test("the admin API's address: the variable, else its public one", () => {
    expect(analyticsAdminOrigin({ ANALYTICS_ADMIN_ORIGIN: `${ADMIN}/` })).toBe(ADMIN);
    expect(analyticsAdminOrigin({})).toBe("https://deco-analytics-admin.deco-cx.workers.dev");
  });
});
