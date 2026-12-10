import { describe, expect, it } from "bun:test";
import { analyticsSiteOf, audienceDirect, audienceWindow, previousWindow, siteAudience, tenantCredentials, toAudienceData, toOneDollarHostname } from "../src/monitor-audience";
import { audienceOff } from "../web/editor/monitor";
import { toProject } from "../src/studio";

const LAKE = { CUSTOMER_LAKE_URL: "https://lake.example", CUSTOMER_LAKE_ADMIN_PASSWORD: "a", CUSTOMER_LAKE_TENANT_SECRET: "t" };
const CP = { CONTROLPLANE_REST_URL: "https://cp.example/", CONTROLPLANE_SERVICE_TOKEN: "c" };
const CH = { CLICKHOUSE_ANALYTICS_ADDRESS: "https://ch.example", CLICKHOUSE_ANALYTICS_PASSWORD: "x" };
const ALL = { ...LAKE, ...CP, ...CH, ONEDOLLAR_BACKEND_API_KEY: "od" };
const NOW = Date.parse("2026-12-10T12:00:00Z");

type Call = { url: string; user: string | null; body: string };
function fake(answer: (c: Call) => Response) {
  const calls: Call[] = [];
  const f = (async (u: URL | string, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    const c = { url: String(u), user: h.get("x-clickhouse-user"), body: String(init?.body ?? "") };
    calls.push(c);
    return answer(c);
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("audience site", () => {
  it("follows Studio's resolveAnalyticsSiteSlug", () => {
    expect(analyticsSiteOf({ site: "faststore-fila", analyticsSite: "Fila" }, "faststore-fila")).toBe("fila");
    expect(analyticsSiteOf({ site: "faststore-fila", analyticsSite: "bad slug!" }, "faststore-fila")).toBe("faststore-fila");
    expect(analyticsSiteOf(null, "Acme")).toBe("acme");
  });
  it("reads the override and the stored registration from the project", () => {
    const p = toProject({ id: "p", metadata: { siteSlug: "faststore-fila", analyticsSiteSlug: "fila", decoAnalytics: { id: "s9", key: "dq_x" } } })!;
    expect([p.analyticsSite, p.decoAnalyticsId]).toEqual(["fila", "s9"]);
    expect(toProject({ id: "p", metadata: { decoAnalytics: { id: "s9" } } })!.decoAnalyticsId).toBeNull();
  });
});

describe("audience windows and shapes", () => {
  it("uses inclusive UTC days and the window before", () => {
    expect(audienceWindow("7d", NOW)).toEqual({ since: "2026-12-04", until: "2026-12-10", granularity: "daily", days: 7 });
    expect(audienceWindow("24h", NOW)!.since).toBe("2026-12-10");
    expect(audienceWindow("1h", NOW)).toBeNull();
    expect(previousWindow("2026-12-04", 7)).toEqual({ since: "2026-11-27", until: "2026-12-03" });
  });
  it("maps rows like Studio's toAudienceData", () => {
    expect(toAudienceData("summary", [{ dimensions: [], metrics: [5, 0, 9, 0, 0] }], null, "deco-analytics").summary).toEqual({ visitors: 5, pageviews: 9, sessions: null, bounceRate: null, visitDurationS: null });
    expect(toAudienceData("sources", [{ dimensions: ["google.com"], metrics: [3] }], null, "onedollar")).toEqual({ view: "sources", rows: [{ key: "google.com", count: 3 }] });
    expect(toOneDollarHostname("shop.com")).toBe("www.shop.com");
  });
  it("derives the lake tenant like Studio (HMAC-SHA256 hex)", async () => {
    const { username, password } = await tenantCredentials("org1", "secret");
    expect(username).toBe("org_org1");
    expect(password).toMatch(/^Lk1![0-9a-f]{64}$/);
    await expect(tenantCredentials("bad id", "s")).rejects.toThrow();
  });
});

describe("siteAudience", () => {
  it("goes direct only with every source the request may need", () => {
    expect(audienceDirect({}, null)).toBe(false);
    expect(audienceDirect({ ...LAKE, ...CP }, null)).toBe(false);
    expect(audienceDirect({ ...LAKE, ...CP }, "deco-analytics")).toBe(true);
    expect(audienceDirect({ ...CH, ONEDOLLAR_BACKEND_API_KEY: "k" }, "onedollar")).toBe(true);
    expect(audienceDirect(ALL, null)).toBe(true);
  });
  it("reads the customer lake as the org's user for a registered site", async () => {
    const { f, calls } = fake((c) =>
      c.url.startsWith("https://cp.example") ? Response.json({ registered: true, config: { id: "s42" } }) : new Response(c.user === "org_org1" ? '{"visitors":"7","pageviews":"20"}\n' : ""),
    );
    const res = await siteAudience(ALL, { organizationId: "org1", traffic: "fila", storedRegistration: null }, "?view=summary&range=7d", { fetch: f, now: NOW });
    const body = (await res.json()) as { available: boolean; source: string; data: { summary: { visitors: number } } };
    expect(body.available).toBe(true);
    expect(body.source).toBe("deco-analytics");
    expect(body.data.summary.visitors).toBe(7);
    expect(calls[0]!.url).toBe("https://cp.example/sites/fila/analytics/status");
    expect(calls.some((c) => c.user === "org_org1" && new URL(c.url).searchParams.get("param_site") === "s42")).toBe(true);
  });
  it("falls back to OneDollarStats, then answers no-source", async () => {
    const od = fake((c) =>
      c.url.startsWith("https://cp.example") ? Response.json({ registered: false }) : c.url.startsWith("https://ch.example") ? new Response('{"host":"shop.com"}\n') : Response.json({ results: [{ dimensions: ["br"], metrics: [4] }] }),
    );
    const res = await siteAudience(ALL, { organizationId: "org1", traffic: "fila", storedRegistration: null }, "?view=countries&range=30d", { fetch: od.f, now: NOW });
    expect(((await res.json()) as { source: string }).source).toBe("onedollar");
    expect(JSON.parse(od.calls.at(-1)!.body).site_id).toBe("www.shop.com");

    const none = fake((c) => (c.url.startsWith("https://cp.example") ? Response.json({ registered: false }) : new Response("")));
    const off = await siteAudience(ALL, { organizationId: "org1", traffic: "fila", storedRegistration: null }, "?view=summary", { fetch: none.f, now: NOW });
    expect(await off.json()).toMatchObject({ available: false, reason: "no-source" });
  });
  it("tags failures with their source and rejects bad queries", async () => {
    const down = fake(() => new Response("no", { status: 500 }));
    const res = await siteAudience(ALL, { organizationId: "org1", traffic: "fila", storedRegistration: null }, "?view=summary", { fetch: down.f, now: NOW });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { source: string }).source).toBe("control-plane");
    const bad = await siteAudience(ALL, { organizationId: "org1", traffic: "fila", storedRegistration: "s1" }, "?view=nope", { now: NOW });
    expect(bad.status).toBe(400);
  });
});

describe("audience card", () => {
  it("says why it is empty instead of hiding", () => {
    expect(audienceOff({ kind: "off", why: "No traffic source for this site yet.", setup: true })).toEqual({ why: "No traffic source for this site yet.", setup: true });
    expect(audienceOff({ kind: "ok", data: {} }).why).toBe("No visits recorded in this range.");
  });
});
