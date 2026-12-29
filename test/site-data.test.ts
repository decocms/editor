import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { Hono } from "hono";
import { AppTokenError, verifyAppToken } from "../src/app-token";
import type { Env } from "../src/env";
import { analyticsQuery } from "../src/site-analytics";
import { readSiteData, resetSiteDataCache, SITE_DATA_PATHS } from "../src/site-data";
import { ALL_PERMS, claims, fakeStudio, memoryKv, mint, resetTokenCaches, STUDIO, type Claims } from "./app-token-helpers";

mock.module("../dist-mcp/index.html", () => ({ default: "<html></html>" }));
const { handleMcp } = await import("../src/mcp");
const { api } = await import("../src/api");
const app = new Hono().route("/api", api);

const DB = "https://analytics-db.test";
const WAREHOUSE = "https://warehouse.test";
const LAKE = "https://lake.test";
const ADMIN = "https://analytics-admin.test";
/** What Studio or the customer lake answered. */
const OLDER = { from: "studio", source: "customer-lake" };
const NOW = Date.now();

type Call = { url: URL; user: string | null; key: string | null; sql: string };
type Id = string | null | undefined;

/**
 * Studio (with its `analytics` app), the analytics database, the telemetry warehouse and the customer lake.
 * `ids`: the analytics id Studio proves per site; null refuses it (409), undefined is a Studio without the app (404).
 */
function world(o: { ids?: Record<string, Id>; db?: (c: Call) => Response; override?: Record<string, string>; analyticsToken?: (site: string) => Claims; env?: Partial<Env>; analyticsApp?: () => Response | Promise<Response> | null; resolve?: (slug: string) => Response | Promise<Response>; older?: object } = {}) {
  const sites = Object.fromEntries(["acme", "beta"].map((s) => [s, { projectId: `vir_${s}`, perms: ALL_PERMS }]));
  const calls: Call[] = [];
  const studioCalls: string[] = [];
  const resolves: Array<{ slug: string; token: string; init?: RequestInit }> = [];
  const studio = fakeStudio((raw, init) => {
    const url = new URL(raw);
    const h = new Headers(init?.headers);
    if (url.origin === STUDIO) {
      studioCalls.push(url.pathname);
      if (url.pathname === "/api/_apps/analytics/token") {
        const other = o.analyticsApp?.();
        if (other) return other;
        const { site } = JSON.parse(String(init?.body)) as { site: string };
        const id = o.ids?.[site];
        if (id === null) return Response.json({ error: "not proven", code: "analytics_site_unproven" }, { status: 409 });
        if (id === undefined && !o.analyticsToken) return Response.json({ error: "unknown app", code: "not_found" }, { status: 404 });
        const body = o.analyticsToken?.(site) ?? claims({ aud: "deco:analytics", sites: { [site]: { projectId: `vir_${site}`, perms: ["analytics:settings.read"], analyticsSiteId: id } } });
        return mint(body).then((token) => Response.json({ token, expiresAt: new Date(Date.now() + 300_000).toISOString() }));
      }
      if (url.pathname.endsWith("/mcp/self")) {
        const items = ["acme", "beta"].map((s) => ({ id: `vir_${s}`, organization_id: "org_1", metadata: { siteSlug: s, ...(o.override?.[s] ? { analyticsSiteSlug: o.override[s] } : {}) } }));
        return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { items } } });
      }
      return Response.json(o.older ?? { from: "studio" });
    }
    if (url.origin === ADMIN) {
      const slug = url.pathname.replace(/^\/resolve\//, "");
      resolves.push({ slug, token: h.get("authorization")!.replace("Bearer ", ""), init });
      return o.resolve?.(slug) ?? Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const c = { url, user: h.get("x-clickhouse-user"), key: h.get("x-clickhouse-key"), sql: String(init?.body ?? "") };
    calls.push(c);
    if (url.origin === DB) return o.db?.(c) ?? new Response('{"n":1,"visitors":"7","pageviews":"20","sessions":0}\n');
    return new Response("");
  });
  studio.issue = async ({ site }) => (site in sites ? mint(claims({ sites })) : null);
  // `monitorCall` (the paths that Studio and the warehouse answer) takes no fetch.
  globalThis.fetch = studio.fetch;
  const env = {
    STUDIO_ORIGIN: STUDIO,
    OAUTH_KV: memoryKv(),
    ANALYTICS_ADMIN_ORIGIN: ADMIN,
    SITE_ANALYTICS_DB_ADDRESS: DB,
    SITE_ANALYTICS_DB_PASSWORD: "reader-secret",
    CLICKHOUSE_ANALYTICS_ADDRESS: WAREHOUSE,
    CLICKHOUSE_ANALYTICS_PASSWORD: "warehouse-secret",
    CUSTOMER_LAKE_URL: LAKE,
    CUSTOMER_LAKE_ADMIN_PASSWORD: "lake-secret",
    CUSTOMER_LAKE_TENANT_SECRET: "tenant-secret",
    ...o.env,
  } as unknown as Env;
  const read = (site: string, path: string, query: Record<string, string> = {}, now = NOW, bearer = "oauth-1") =>
    readSiteData(env, { cred: { studioBearer: bearer } }, "acme-org", site, path, query, { fetch: studio.fetch, now });
  const at = (origin: string) => calls.filter((c) => c.url.origin === origin);
  return { env, read, calls, studioCalls, resolves, db: () => at(DB), warehouse: () => at(WAREHOUSE), fetch: studio.fetch };
}
const realFetch = globalThis.fetch;
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as AppTokenError);

beforeEach(() => {
  resetTokenCaches();
  resetSiteDataCache();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("whose data", () => {
  it("reads the database as the id that Studio signed, with SQL_tenant on every query", async () => {
    const w = world({ ids: { acme: "s1" } });
    for (const view of ["summary", "timeline", "pages", "events", "vitals", "vitals-pages", "errors", "heatmap-pages", "heatmap"]) {
      const res = await w.read("acme", "visitors", { view, range: "7d" });
      expect([view, res.status, ((await res.json()) as { available: boolean }).available]).toEqual([view, 200, true]);
    }
    expect(w.db().length).toBeGreaterThan(9);
    for (const c of w.db()) {
      expect(c.url.searchParams.get("SQL_tenant")).toBe("s1");
      expect(c.url.searchParams.get("param_site")).toBe("s1");
      expect(c.sql).toContain("site_id = {site:String}");
      expect([c.user, c.key]).toEqual(["editor_reader", "reader-secret"]);
      expect(c.url.href).not.toContain("reader-secret");
    }
  });
  it("refuses a site that the person's token does not name, before any database", async () => {
    const w = world({ ids: { acme: "s1", other: "s9" } });
    for (const path of SITE_DATA_PATHS) expect((await refusal(w.read("other", path)))?.status).toBe(404);
    expect(w.calls).toHaveLength(0);
  });
  it("takes no id from the request", async () => {
    const w = world({ ids: { acme: "s1" } });
    await w.read("acme", "visitors", { view: "pages", site: "s2", site_id: "s2", SQL_tenant: "s2", analyticsSiteId: "s2", param_site: "s2" });
    expect(w.db()).toHaveLength(1);
    expect(w.db()[0]!.url.href).not.toContain("s2");
  });
  it("is not connected without a proof", async () => {
    const refused = (status: number, code?: string) => ({ ids: { acme: "s1" }, analyticsApp: () => (code ? Response.json({ error: "x", code }, { status }) : new Response("Not found", { status })) });
    const cases = [
      [{ ids: {} }, "unknown_app"],
      [refused(404), "unknown_app"],
      [{ ids: { acme: null } }, "unproven"],
      [refused(404, "site_not_found"), "no_permission"],
      [refused(404, "org_not_found"), "no_permission"],
      [refused(403, "credential_not_supported"), "no_permission"],
    ] as const;
    for (const [o, detail] of cases) {
      resetSiteDataCache();
      resetTokenCaches();
      const w = world(o);
      expect(await (await w.read("acme", "visitors")).json()).toEqual({ available: false, reason: "not_connected", detail, source: "analytics" });
      expect(w.db()).toHaveLength(0);
    }
  });
  it("refuses an id signed for another person, organization, project, site or audience, and a malformed one", async () => {
    const site = { projectId: "vir_acme", perms: ["analytics:settings.read"], analyticsSiteId: "s2" };
    const good = { aud: "deco:analytics", sites: { acme: site } };
    const bad: Claims[] = [
      { ...good, sub: "usr_other" },
      { ...good, org: { id: "org_2", slug: "acme-org" } },
      { ...good, sites: { acme: { ...site, projectId: "vir_other" } } },
      { ...good, sites: { beta: site } },
      { ...good, aud: "deco:editor" },
      { ...good, sites: { acme: { ...site, analyticsSiteId: "s2' OR 1=1" } } },
      { ...good, sites: { acme: { ...site, analyticsSiteId: undefined } } },
    ];
    for (const over of bad) {
      resetSiteDataCache();
      resetTokenCaches();
      const w = world({ analyticsToken: () => claims(over) });
      expect(await (await w.read("acme", "visitors")).json()).toMatchObject({ available: false, reason: "not_connected" });
      expect(w.db()).toHaveLength(0);
    }
  });
  it("an analytics token does not open the editor", async () => {
    const w = world();
    const token = await mint(claims({ aud: "deco:analytics" }));
    expect((await refusal(verifyAppToken(w.env, token, { fetch: w.fetch })))?.status).toBe(401);
  });
  it("takes the claim from the editor's own token, and is not connected inside Studio without it", async () => {
    const w = world();
    const read = async (over: Claims) => {
      const appToken = await mint(claims({ sites: { acme: { projectId: "vir_acme", perms: ALL_PERMS, ...over } } }));
      return (await readSiteData(w.env, { cred: { appToken } }, "acme-org", "acme", "visitors", {}, { fetch: w.fetch, now: NOW })).json();
    };
    expect(await read({})).toMatchObject({ available: false, reason: "not_connected" });
    expect(w.db()).toHaveLength(0);
    expect(await read({ analyticsSiteId: "s1" })).toMatchObject({ available: true });
    expect(w.db().every((c) => c.url.searchParams.get("SQL_tenant") === "s1")).toBe(true);
  });
  it("reads the site that the project names only when the person may open it and its id is proven", async () => {
    const w = world({ ids: { acme: "s1", beta: "s2" }, override: { acme: "beta" } });
    await w.read("acme", "visitors", { view: "pages" });
    expect(w.db()[0]!.url.searchParams.get("SQL_tenant")).toBe("s2");
    resetSiteDataCache();
    const x = world({ ids: { acme: "s1", victim: "s9" }, override: { acme: "victim" } });
    expect(await (await x.read("acme", "visitors")).json()).toMatchObject({ available: false, reason: "not_connected" });
    expect(x.db()).toHaveLength(0);
  });
});

describe("a site that Studio names by its slug", () => {
  const answer = (id: unknown) => (slug: string) => Response.json({ slug, site_id: id });
  const slugs = { acme: "acme", beta: "beta" };
  const tenants = (w: ReturnType<typeof world>) => new Set(w.db().map((c) => c.url.searchParams.get("SQL_tenant")));
  const TRAFFIC = [["audience", { view: "summary" }], ["analytics/status", {}], ["analytics/data", { view: "vitals" }]] as Array<[string, Record<string, string>]>;

  it("reads as the id that Deco Analytics gives for it, on every path, and never shows the id", async () => {
    const w = world({ ids: slugs, resolve: answer("s77") });
    for (const [path, query] of [...TRAFFIC, ...["summary", "events", "vitals", "errors"].map((view) => ["visitors", { view }] as [string, Record<string, string>])]) {
      const res = await w.read("acme", path, query);
      const text = await res.text();
      expect([path, res.status, JSON.parse(text).source]).toEqual([path, 200, "deco-analytics"]);
      expect(text).not.toContain("s77");
    }
    expect(tenants(w)).toEqual(new Set(["s77"]));
    expect(w.db().every((c) => c.url.searchParams.get("param_site") === "s77")).toBe(true);
    expect(w.resolves).toHaveLength(1);
    // Workers refuse "error". The token is the `analytics` app's, for this slug.
    expect(w.resolves[0]!.init!.redirect).toBe("manual");
    expect(w.resolves[0]!.init!.signal).toBeInstanceOf(AbortSignal);
    expect((await verifyAppToken(w.env, w.resolves[0]!.token, { fetch: w.fetch, app: "analytics" })).sites.has("acme")).toBe(true);
  });
  it("a slug that has no older id is its own id, when Deco Analytics says so", async () => {
    const w = world({ ids: slugs, resolve: answer("acme") });
    expect((await w.read("acme", "visitors")).status).toBe(200);
    expect(tenants(w)).toEqual(new Set(["acme"]));
  });
  it("keeps a good answer for 5 minutes, per slug", async () => {
    let id = "s77";
    const w = world({ ids: slugs, resolve: (slug) => Response.json({ slug, site_id: slug === "acme" ? id : "s88" }) });
    const tenant = async (site: string, now: number, bearer?: string) => {
      const from = w.db().length;
      await w.read(site, "visitors", { view: "pages" }, now, bearer);
      return w.db().slice(from).map((c) => c.url.searchParams.get("SQL_tenant"));
    };
    expect(await tenant("acme", NOW)).toEqual(["s77"]);
    expect(await tenant("beta", NOW)).toEqual(["s88"]);
    id = "s78";
    expect(await tenant("acme", NOW + 290_000)).toEqual(["s77"]);
    expect(w.resolves).toHaveLength(2);
    expect(await tenant("acme", NOW + 301_000)).toEqual(["s78"]);
  });
  it("with any other answer it queries nothing, says why, and asks again the next time", async () => {
    const cases: Array<[string, () => Response | Promise<Response>, object]> = [
      ["map not loaded", () => Response.json({ error: "x", code: "slug_map_not_loaded" }, { status: 503 }), { reason: "not_configured", detail: "not_enabled" }],
      ["in doubt", () => Response.json({ error: "x", code: "slug_in_doubt" }, { status: 409 }), { reason: "not_connected", detail: "in_doubt" }],
      ["no permission", () => Response.json({ error: "x" }, { status: 403 }), { reason: "not_connected", detail: "no_permission" }],
      ["KV failed", () => Response.json({ error: "x" }, { status: 503 }), { reason: "not_available" }],
      // Deco Analytics without the route (before decocms/analytics#101), or without Studio's keys.
      ["401", () => Response.json({ error: "unauthorized" }, { status: 401 }), { reason: "not_available" }],
      ["404", () => Response.json({ error: "not found" }, { status: 404 }), { reason: "not_available" }],
      ["405", () => Response.json({ error: "x" }, { status: 405 }), { reason: "not_available" }],
      ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.test" } }), { reason: "not_available" }],
      ["a redirect with a body", () => Response.json({ slug: "acme", site_id: "s9" }, { status: 307 }), { reason: "not_available" }],
      ["a 201", () => Response.json({ slug: "acme", site_id: "s9" }, { status: 201 }), { reason: "not_available" }],
      ["another slug", () => Response.json({ slug: "beta", site_id: "s9" }), { reason: "not_available" }],
      ["no slug", () => Response.json({ site_id: "s9" }), { reason: "not_available" }],
      ["no id", () => Response.json({ slug: "acme" }), { reason: "not_available" }],
      ["a bad id", () => Response.json({ slug: "acme", site_id: "S9' OR 1" }), { reason: "not_available" }],
      ["not JSON", () => new Response("<html>"), { reason: "not_available" }],
      ["null", () => new Response("null"), { reason: "not_available" }],
      ["no answer", () => Promise.reject(new DOMException("x", "TimeoutError")), { reason: "not_available" }],
    ];
    for (const [name, resolve, off] of cases) {
      resetSiteDataCache();
      let broken = true;
      const w = world({ ids: slugs, resolve: (slug) => (broken ? resolve() : Response.json({ slug, site_id: "s77" })) });
      expect([name, await (await w.read("acme", "visitors")).json()]).toEqual([name, { available: false, source: "analytics", ...off }]);
      // The Traffic tab keeps its older source, under its own name.
      for (const [path, query] of TRAFFIC) expect([name, await (await w.read("acme", path, query)).json()]).toEqual([name, OLDER]);
      expect([name, w.db().length, w.resolves.length]).toEqual([name, 0, 4]);
      broken = false;
      expect([name, (await (await w.read("acme", "visitors")).json()).available, [...tenants(w)]]).toEqual([name, true, ["s77"]]);
    }
  });
  it("while Studio has key pairs off, it is not enabled yet and nobody else is asked", async () => {
    const w = world({ ids: slugs, analyticsApp: () => Response.json({ error: "x", code: "key_pairs_disabled" }, { status: 503 }) });
    expect(await (await w.read("acme", "visitors")).json()).toEqual({ available: false, reason: "not_configured", detail: "not_enabled", source: "analytics" });
    for (const [path, query] of TRAFFIC) expect(await (await w.read("acme", path, query)).json()).toEqual(OLDER);
    expect([w.db().length, w.resolves.length]).toEqual([0, 0]);
  });
  it("an older token, whose id is not the slug, is read as it is", async () => {
    const w = world({ ids: { acme: "s1" } });
    expect((await w.read("acme", "visitors")).status).toBe(200);
    expect(tenants(w)).toEqual(new Set(["s1"]));
    expect(w.resolves).toHaveLength(0);
  });
  it("the slug in the editor's own token is never queried: it needs a token of the analytics app", async () => {
    const w = world({ ids: slugs, resolve: answer("s77") });
    const appToken = await mint(claims({ sites: { acme: { projectId: "vir_acme", perms: ALL_PERMS, analyticsSiteId: "acme" } } }));
    const res = await readSiteData(w.env, { cred: { appToken } }, "acme-org", "acme", "visitors", {}, { fetch: w.fetch, now: NOW });
    expect(await res.json()).toEqual({ available: false, reason: "not_connected", detail: "app_token", source: "analytics" });
    expect([w.db().length, w.resolves.length]).toEqual([0, 0]);
  });
  it("a project that reads another site resolves that site's slug, with a token that names it", async () => {
    const w = world({ ids: slugs, override: { acme: "beta" }, resolve: (slug) => Response.json({ slug, site_id: slug === "beta" ? "s88" : "s77" }) });
    expect((await w.read("acme", "visitors")).status).toBe(200);
    expect(tenants(w)).toEqual(new Set(["s88"]));
    expect(w.resolves.map((r) => r.slug)).toEqual(["beta"]);
    const { sites } = await verifyAppToken(w.env, w.resolves[0]!.token, { fetch: w.fetch, app: "analytics" });
    expect([...sites.keys()]).toEqual(["beta"]);
  });
  it("a kept answer is not served to a person whom Studio does not give the slug", async () => {
    const w = world({ ids: slugs, resolve: answer("s77") });
    await w.read("acme", "visitors");
    const appToken = await mint(claims({ sites: { acme: { projectId: "vir_acme", perms: ALL_PERMS } } }));
    const res = await readSiteData(w.env, { cred: { appToken } }, "acme-org", "acme", "visitors", {}, { fetch: w.fetch, now: NOW });
    expect(await res.json()).toMatchObject({ available: false, reason: "not_connected" });
  });
});

describe("a database that cannot be read", () => {
  const down = (status: number, code: string) => () => new Response(`Code: ${code}. DB::Exception: secret detail`, { status, headers: { "x-clickhouse-exception-code": code } });

  it("without the secret or the address, visitor data is not available and nothing else is asked", async () => {
    for (const env of [{ SITE_ANALYTICS_DB_PASSWORD: undefined }, { SITE_ANALYTICS_DB_ADDRESS: undefined }]) {
      const w = world({ ids: { acme: "s1" }, env });
      expect(await (await w.read("acme", "visitors")).json()).toEqual({ available: false, reason: "not_configured", source: "analytics" });
      expect(w.calls).toHaveLength(0);
    }
  });
  it("without a database user that works, visitor data is not available and no other credential is tried", async () => {
    for (const code of ["516", "192", "497", "164"]) {
      resetSiteDataCache();
      const w = world({ ids: { acme: "s1" }, db: down(403, code) });
      expect(await (await w.read("acme", "visitors", { view: "events" })).json()).toEqual({ available: false, reason: "not_available", source: "analytics" });
      expect(w.calls.map((c) => [c.url.origin, c.user])).toEqual([[DB, "editor_reader"]]);
    }
  });
  it("the Traffic tab keeps the source it has until the new one is ready for the site", async () => {
    const cases = [
      world({ ids: { acme: "s1" }, env: { SITE_ANALYTICS_DB_PASSWORD: undefined } }),
      world({ ids: { acme: null } }),
      world({ ids: { acme: "s1" }, db: down(403, "516") }),
      world({ ids: { acme: "s1" }, db: () => new Response("") }),
    ];
    for (const w of cases) {
      resetSiteDataCache();
      for (const [path, query] of [["audience", { view: "summary" }], ["analytics/status", {}], ["analytics/data", { view: "vitals" }]] as const)
        expect(await (await w.read("acme", path, query as Record<string, string>)).json()).toEqual(OLDER);
    }
  });
  it("a failed read is a 502 without the database's text, for the screens too, and is not cached", async () => {
    let broken = true;
    const w = world({ ids: { acme: "s1" }, db: (c) => (broken && !c.sql.startsWith("SELECT 1") ? down(500, "241")() : new Response('{"n":1}\n')) });
    for (const path of ["visitors", "audience"]) {
      const res = await w.read("acme", path, { view: "pages" });
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ code: "analytics_failed", source: "analytics" });
      expect(text).not.toContain("secret detail");
    }
    expect(w.studioCalls.some((p) => p.includes("/monitor/"))).toBe(false);
    broken = false;
    expect((await w.read("acme", "visitors", { view: "pages" })).status).toBe(200);
  });
  it("a failed readiness check leaves the tab on the source it has, and is not repeated for each read", async () => {
    const silent = () => {
      throw new DOMException("x", "TimeoutError");
    };
    for (const db of [down(500, "241"), silent]) {
      resetSiteDataCache();
      const w = world({ ids: { acme: "p-1" }, db });
      for (const [path, query] of [["audience", { view: "summary" }], ["analytics/status", {}], ["analytics/data", { view: "vitals" }]] as const)
        expect(await (await w.read("acme", path, query as Record<string, string>)).json()).toEqual(OLDER);
      expect(w.db()).toHaveLength(1);
      expect(w.db()[0]!.url.searchParams.get("max_execution_time")).toBe("3");
      await w.read("acme", "analytics/status", {}, NOW + 60_000);
      expect(w.db()).toHaveLength(2);
      // The path with no other source still says that it failed.
      expect((await w.read("acme", "visitors")).status).toBe(502);
    }
  });
  it("a site known to be there gets the error for hours, not another source", async () => {
    let broken = false;
    const w = world({ ids: { acme: "s1" }, db: () => (broken ? down(500, "241")() : new Response('{"n":1}\n')) });
    expect((await w.read("acme", "audience", { view: "pages" })).status).toBe(200);
    broken = true;
    expect((await w.read("acme", "audience", { view: "pages" }, NOW + 5 * 3600_000)).status).toBe(502);
  });
  it("a cut answer and a silent database are errors", async () => {
    const bad: Array<() => Response> = [
      () => new Response('{"n":1}\nCode: 159. DB::Exception'),
      () => {
        throw new TypeError("network");
      },
    ];
    for (const db of bad) {
      resetSiteDataCache();
      expect((await world({ ids: { acme: "s1" }, db }).read("acme", "visitors")).status).toBe(502);
    }
  });
  it("never sends a query without a valid site", async () => {
    let sent = 0;
    const f = (async () => (sent++, new Response(""))) as unknown as typeof fetch;
    for (const id of ["", "S1", "s1 OR 1", "../x"]) await expect(analyticsQuery({ SITE_ANALYTICS_DB_ADDRESS: DB, SITE_ANALYTICS_DB_PASSWORD: "x" }, id, "SELECT 1", {}, f)).rejects.toThrow();
    expect(sent).toBe(0);
  });
});

describe("cache and limits", () => {
  it("keeps an answer for less than a minute, for both sources", async () => {
    const w = world({ ids: { acme: "s1" } });
    for (const [path, count] of [["visitors", w.db], ["site/pages", w.warehouse]] as const) {
      await w.read("acme", path, { range: "24h" });
      const n = count().length;
      expect(n).toBeGreaterThan(0);
      await w.read("acme", path, { range: "24h" }, NOW + 50_000);
      expect(count()).toHaveLength(n);
      await w.read("acme", path, { range: "24h" }, NOW + 60_000);
      expect(count().length).toBeGreaterThan(n);
    }
  });
  it("fresh=1 reads again and keeps the answer, but not more than once in 10 seconds", async () => {
    const w = world({ ids: { acme: "s1" } });
    const fresh = { view: "pages", fresh: "1" };
    for (const [path, count] of [["visitors", w.db], ["site/pages", w.warehouse]] as const) {
      await w.read("acme", path, { view: "pages" });
      const once = count().length;
      await w.read("acme", path, fresh, NOW + 9_000);
      expect(count()).toHaveLength(once);
      await w.read("acme", path, fresh, NOW + 20_000);
      expect(count()).toHaveLength(2 * once);
      // The new answer took the place of the first one: same key, and it lives from now on.
      await w.read("acme", path, { view: "pages" }, NOW + 60_000);
      expect(count()).toHaveLength(2 * once);
      expect(count().some((c) => c.url.href.includes("fresh"))).toBe(false);
    }
  });
  it("does not mix sites, views or parameters", async () => {
    const w = world({ ids: { acme: "s1", beta: "s2" }, db: (c) => new Response(JSON.stringify({ k: c.url.searchParams.get("SQL_tenant"), n: 1 })) });
    const keys = async (site: string) => ((await (await w.read(site, "visitors", { view: "pages" })).json()) as { data: { rows: Array<{ key: string }> } }).data.rows[0]!.key;
    expect([await keys("acme"), await keys("beta"), await keys("acme")]).toEqual(["s1", "s2", "s1"]);
    expect(w.db()).toHaveLength(2);
    await w.read("acme", "visitors", { view: "heatmap", page: "/a" });
    await w.read("acme", "visitors", { view: "heatmap", page: "/b" });
    expect(new Set(w.db().map((c) => c.url.searchParams.get("param_page")))).toEqual(new Set([null, "/a", "/b"]));
    await w.read("acme", "site/pages");
    await w.read("beta", "site/pages");
    expect(new Set(w.warehouse().map((c) => c.url.searchParams.get("param_slug")))).toEqual(new Set(["acme", "beta"]));
  });
  it("checks access before it serves a cached answer", async () => {
    const w = world({ ids: { acme: "s1" } });
    await w.read("acme", "visitors");
    const stranger = await mint(claims({ sites: { beta: { projectId: "vir_beta", perms: ALL_PERMS } } }));
    const p = readSiteData(w.env, { cred: { appToken: stranger } }, "acme-org", "acme", "visitors", {}, { fetch: w.fetch, now: NOW });
    expect((await refusal(p))?.status).toBe(404);
  });
  it("sends values as parameters, never in the SQL, and refuses what it does not know", async () => {
    const w = world({ ids: { acme: "s1" } });
    const page = "/x' OR site_id != '";
    await w.read("acme", "visitors", { view: "heatmap", page });
    expect(w.db().every((c) => !c.sql.includes("/x'") && c.url.searchParams.get("param_page") === page)).toBe(true);
    const bad: Array<Record<string, string>> = [{ view: "nope" }, { range: "90d" }, { view: "pages", range: "1h" }, { view: "heatmap", page: "x" }, { view: "heatmap", device: "tv" }, { view: "heatmap", page: `/${"a".repeat(600)}` }];
    const before = w.db().length;
    for (const query of bad) expect((await w.read("acme", "visitors", query)).status).toBe(400);
    expect((await w.read("acme", "../hosting")).status).toBe(404);
    expect(w.db()).toHaveLength(before);
  });
});

describe("the Traffic tab on Deco Analytics", () => {
  it("answers in the shapes it reads", async () => {
    const w = world({
      ids: { acme: "s1" },
      db: (c) => new Response(c.sql.includes("fact_sessions") ? '{"sessions":4,"bounce":25,"duration":61.5}' : c.sql.includes("vital_lcp") ? '{"lcp_p75":2000,"cls_p75":0.05,"inp_p75":null,"samples":9}' : '{"n":1,"visitors":"7","pageviews":"20"}'),
    });
    const body = async (path: string, query: Record<string, string>) => (await w.read("acme", path, query)).json();
    const period = { visitors: 7, pageviews: 20, sessions: 4, bounceRate: 25, visitDurationS: 61.5 };
    expect(await body("audience", { view: "summary", range: "7d" })).toMatchObject({ available: true, source: "deco-analytics", data: { summary: period, previous: period } });
    expect(await body("analytics/status", {})).toEqual({ registered: true, source: "deco-analytics" });
    expect(await body("analytics/data", { view: "vitals", range: "1h" })).toMatchObject({ data: { vitals: [{ lcp_p75: 2000, cls_p75: 0.05, inp_p75: null, samples: 9 }] } });
    expect(await body("analytics/data", { view: "overview" })).toEqual(OLDER);
  });
  it("marks the site's own events", async () => {
    const w = world({ ids: { acme: "s1" }, db: () => new Response('{"k":"banner_click","n":"3","people":2}\n{"k":"$scroll","n":9,"people":4}') });
    expect(await (await w.read("acme", "visitors", { view: "events" })).json()).toMatchObject({
      data: { rows: [{ name: "banner_click", count: 3, visitors: 2, custom: true }, { name: "$scroll", count: 9, visitors: 4, custom: false }] },
    });
  });
});

describe("the name of the source", () => {
  it("tells the older sources from Deco Analytics", async () => {
    for (const [said, source] of [["deco-analytics", "customer-lake"], [undefined, "customer-lake"], ["onedollar", "onedollar"]]) {
      const w = world({ older: { available: true, source: said, data: {} }, env: { CUSTOMER_LAKE_URL: undefined } });
      expect(await (await w.read("acme", "audience")).json()).toEqual({ available: true, source, data: {} });
    }
    for (const older of [{ available: false, reason: "no-source" }, { registered: false }]) {
      expect(await (await world({ older }).read("acme", "analytics/status")).json()).toEqual(older);
    }
  });
});

describe("Studio's limit of token requests", () => {
  const busy = () => Response.json({ error: "too many token requests", code: "rate_limited" }, { status: 429, headers: { "retry-after": "42" } });

  it("passes the 429 on with its wait, and does not remember it", async () => {
    let limited = true;
    const w = world({ ids: { acme: "s1" }, analyticsApp: () => (limited ? busy() : null) });
    const e = (await refusal(w.read("acme", "visitors")))!;
    expect([e.status, e.code, e.response().headers.get("retry-after")]).toEqual([429, "rate_limited", "42"]);
    // The Traffic tab has another source meanwhile.
    expect(await (await w.read("acme", "audience")).json()).toEqual(OLDER);
    limited = false;
    expect(await (await w.read("acme", "visitors")).json()).toMatchObject({ available: true });
  });
});

describe("the MCP tool", () => {
  it("monitor_call says what to do for each detail, not deco support for all", async () => {
    const res = await handleMcp(new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), world().env, { bearer: "oauth-1" });
    const { tools } = ((await res.json()) as { result: { tools: Array<{ name: string; description: string }> } }).result;
    const advice = tools.find((t) => t.name === "monitor_call")!.description.split(";").map((s) => s.trim());
    const of = (detail: string) => advice.filter((s) => s.includes(detail));
    for (const detail of ["in_doubt", "unproven"]) expect(of(detail)).toEqual([expect.stringContaining("deco support")]);
    for (const detail of ["no_permission", "app_token", "unknown_app"]) expect(of(detail)).toEqual([expect.not.stringContaining("deco support")]);
  });
  it("monitor_call reads the same layer, with the same refusal", async () => {
    const w = world({ ids: { acme: "s1" } });
    const call = async (site: string) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "monitor_call", arguments: { org: "acme-org", site, path: "visitors", query: { view: "pages" } } } });
      const res = await handleMcp(new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body }), w.env, { bearer: "oauth-1" });
      return res.text();
    };
    const text = await call("acme");
    expect(text).toContain("deco-analytics");
    expect(w.db()).toHaveLength(1);
    expect(w.db()[0]!.url.searchParams.get("SQL_tenant")).toBe("s1");
    expect(await call("other")).not.toContain("deco-analytics");
    expect(w.db()).toHaveLength(1);
  });
});

describe("the CLI's route", () => {
  const PATH = "https://editor.test/api/cli/v1/acme-org";
  const get = (env: Env, path: string, headers: Record<string, string> = { authorization: "Bearer oauth-1" }, method = "GET") => app.request(`${PATH}/${path}`, { method, headers }, env);

  it("reads the same layer as the person: visitors with the proven id, and the server telemetry", async () => {
    const w = world({ ids: { acme: "s1" } });
    const visitors = await get(w.env, "acme/data/visitors?view=pages&range=7d&site_id=s2");
    expect(visitors.status).toBe(200);
    expect(visitors.headers.get("cache-control")).toBe("no-store");
    expect(visitors.headers.get("access-control-allow-origin")).toBeNull();
    expect(await visitors.json()).toMatchObject({ available: true, range: "7d", data: { view: "pages" } });
    expect(w.db().map((c) => [c.url.searchParams.get("SQL_tenant"), c.url.searchParams.get("param_site")])).toEqual([["s1", "s1"]]);
    expect(await (await get(w.env, "acme/data/site/data?view=routes&range=1h")).json()).toMatchObject({ available: true, view: "routes", range: "1h", data: null, reason: "no_telemetry" });
    expect(w.warehouse().every((c) => c.url.searchParams.get("param_slug") === "acme")).toBe(true);
  });

  it("takes only a Bearer: no cookie, no MCP token of this Worker, no write", async () => {
    const w = world({ ids: { acme: "s1" } });
    const cookie = { cookie: "sites_session=x.y", origin: "https://editor.test" };
    for (const headers of [{}, cookie, { authorization: "Basic x" }, { authorization: "Bearer user:grant:secret" }] as Record<string, string>[]) {
      const res = await get(w.env, "acme/data/visitors", headers);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "unauthenticated" });
    }
    expect((await get(w.env, "acme/data/visitors", undefined, "POST")).status).toBe(404);
    expect(w.calls).toHaveLength(0);
    expect(w.studioCalls).toHaveLength(0);
  });

  it("refuses another site, a bad slug, an unknown path and a bad query, before any database", async () => {
    const w = world({ ids: { acme: "s1", other: "s9" } });
    const answer = async (path: string) => {
      const res = await get(w.env, path);
      return [res.status, ((await res.json()) as { code: string }).code];
    };
    expect(await answer("other/data/visitors")).toEqual([404, "site_not_found"]);
    expect(await answer("Acme/data/visitors")).toEqual([400, "bad_request"]);
    expect(await answer("acme/data/site%2Fdata")).toEqual([404, "route_not_allowed"]);
    expect(await answer("acme/data/people")).toEqual([404, "route_not_allowed"]);
    expect(await answer("acme/data/visitors?view=nope")).toEqual([400, "bad_query"]);
    expect(w.calls).toHaveLength(0);
  });

  it("an app token opens its own site only, and has no proof of an analytics id", async () => {
    const w = world({ ids: { acme: "s1" } });
    const authorization = `Bearer ${await mint(claims({ sites: { acme: { projectId: "vir_acme", perms: ALL_PERMS } } }))}`;
    expect(await (await get(w.env, "acme/data/visitors", { authorization })).json()).toEqual({ available: false, reason: "not_connected", detail: "app_token", source: "analytics" });
    expect((await get(w.env, "beta/data/visitors", { authorization })).status).toBe(404);
    expect(w.db()).toHaveLength(0);
  });
});
