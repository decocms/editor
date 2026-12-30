import { describe, expect, mock, test } from "bun:test";
import {
  deploymentStatus,
  failureText,
  fmtDuration,
  hostError,
  liveDeployment,
  removeVar,
  timeAgo,
  toDeployEvents,
  toDeployments,
  toDomains,
  toEnv,
  deploysNext,
  productionDeployment,
  toSecrets,
  upsertVar,
  varError,
} from "../web/editor/hosting-data";
import { hostingBody, hostingRouteAllowed } from "../src/studio";

describe("hosting data", () => {
  test("domains: canonical first, status kept, DNS falls back to the site template", () => {
    const out = toDomains({
      dnsTemplate: [{ type: "CNAME", name: "www", value: "site.deco.page" }],
      items: [
        { host: "shop.example.com", status: "pending", detail: "zone-not-onboarded" },
        { host: "www.example.com", canonical: true, status: "active", dns: [{ type: "A", name: "@", value: "1.2.3.4" }] },
        { host: "", status: "active" },
        { host: "x.example.com", status: "weird" },
      ],
    });
    expect(out.map((d) => d.host)).toEqual(["www.example.com", "shop.example.com", "x.example.com"]);
    expect(out[0]!.dns).toEqual([{ type: "A", name: "@", value: "1.2.3.4" }]);
    expect(out[1]).toMatchObject({ status: "pending", detail: "zone-not-onboarded", dns: [{ type: "CNAME", name: "www", value: "site.deco.page" }] });
    expect(out[2]!.status).toBe("unknown");
    expect(toDomains(null)).toEqual([]);
  });

  test("deployments: live first, then newest; framework label, short commit, time", () => {
    const out = toDeployments({
      items: [
        { id: "a", commitSha: "aaaaaaaaaa", phase: "ready", createdAt: "2026-11-01T00:00:00Z", framework: "deco-tanstack" },
        { id: "b", commitSha: "bbbbbbbbbb", shortCommit: "bbbb", up: true, production: true, finishedAt: "2026-10-01T00:00:00Z", durationMs: 75_000, servingUrl: "https://x.deco.site" },
        { id: "c", phase: "Failed", startedAt: "2026-11-02T00:00:00Z", env: "Preview" },
      ],
    });
    expect(out.map((d) => d.id)).toEqual(["b", "c", "a"]);
    expect(out[0]).toMatchObject({ shortCommit: "bbbb", production: true, up: true, url: "https://x.deco.site", at: "2026-10-01T00:00:00Z" });
    expect(out[2]).toMatchObject({ framework: "Deco TanStack", shortCommit: "aaaaaaa" });
    expect(out[1]!.env).toBe("preview");
    expect(liveDeployment(out)?.id).toBe("b");
    expect(deploymentStatus(out[0]!)).toEqual({ label: "Live", tone: "success" });
    expect(deploymentStatus(out[1]!).tone).toBe("destructive");
    expect(deploymentStatus(out[2]!).label).toBe("Ready");
    expect(toDeployments([{ id: "z", phase: "building" }]).map(deploymentStatus)[0]!.tone).toBe("warning");
  });

  test("deploy history: the serving commit is live; outcome wins; labels like Studio", () => {
    const out = toDeployEvents(
      {
        items: [
          { id: "1", commitSha: "live", outcome: "success", type: "deploy", actor: "ana" },
          { id: "2", commitSha: "old", outcome: "success", type: "fast-deploy" },
          { id: "3", commitSha: "live", outcome: "failure", type: "build" },
          { id: "4", action: "rollback" },
          { id: "5", outcome: "pending" },
        ],
      },
      "live",
    );
    expect(out.map((e) => [e.label, e.status])).toEqual([
      ["Deploy", "live"],
      ["Fast deploy", "ready"],
      ["Build", "failed"],
      ["Rollback", "unknown"],
      ["Deploy", "pending"],
    ]);
    expect(out[0]!.actor).toBe("ana");
  });

  test("env: vars and code vars with scope; secrets by name only", () => {
    expect(toEnv({ vars: [{ name: "A", value: "1" }, { name: "B", value: "2", scope: "build" }], codeVars: [{ name: "C" }] })).toEqual({
      vars: [
        { name: "A", value: "1", scope: "runtime" },
        { name: "B", value: "2", scope: "build" },
      ],
      codeVars: [{ name: "C", value: "", scope: "runtime" }],
    });
    expect(toSecrets({ secrets: [{ name: "K", workerSync: "missing" }, { name: "W", origin: "worker", scope: "build" }] })).toEqual([
      { name: "K", scope: "runtime", origin: "control-plane", missing: true },
      { name: "W", scope: "build", origin: "worker", missing: false },
    ]);
  });

  test("env: what is not understood would be lost by the next save, so it throws", () => {
    for (const bad of [{}, null, [], { vars: null }, { vars: {} }, { vars: [{ value: "x" }] }, { vars: [{ name: "A" }] }, { vars: [{ name: "A", value: null }] }, { vars: [{ name: "A", value: {} }] }, { vars: [null] }, { vars: [{ name: "A", value: "1", scope: "edge" }] }]) expect(() => toEnv(bad)).toThrow("could not be read");
    expect(toEnv({ vars: [{ name: "A", value: 3 }, { name: "B", value: false }] }).vars.map((v) => v.value)).toEqual(["3", "false"]);
    expect(toEnv({ vars: [{ name: "A", value: "" }] }).vars).toEqual([{ name: "A", value: "", scope: "runtime" }]);
  });

  test("a deploy publishes the newest production code, live or not", () => {
    const ds = toDeployments({ items: [{ id: "p", env: "preview", commitSha: "ppppppp1", up: true }, { id: "l", commitSha: "aaaaaaa1", up: true, production: true, finishedAt: "2026-12-29T10:00:00Z" }] });
    const next = (items: unknown[]) => deploysNext(ds, toDeployEvents({ items }, "aaaaaaa1"));
    expect(next([])).toEqual({ commit: "aaaaaaa", build: null, live: null });
    expect(next([{ id: "1", commitSha: "bbbbbbb1", outcome: "pending", createdAt: "2026-12-30T10:00:00Z" }])).toEqual({ commit: "bbbbbbb", build: "running", live: "aaaaaaa" });
    expect(next([{ id: "1", env: "preview", commitSha: "bbbbbbb1", outcome: "failure", createdAt: "2026-12-30T10:00:00Z" }])).toEqual({ commit: "aaaaaaa", build: null, live: null });
    const fast = { id: "1", type: "fast-deploy", commitSha: "bbbbbbb1", createdAt: "2026-12-30T10:00:00Z" };
    expect(next([{ ...fast, outcome: "success" }])!.live).toBeNull();
    expect(next([{ ...fast, outcome: "failure" }])).toEqual({ commit: "bbbbbbb", build: "failed", live: "aaaaaaa" });
    expect(deploysNext(ds.map((d) => ({ ...d, phase: "Building" })), [])).toEqual({ commit: "aaaaaaa", build: "running", live: null });
    const failed = toDeployments({ items: [{ id: "f", commitSha: "ccccccc1", phase: "Failed", finishedAt: "2026-12-30T10:00:00Z" }] });
    expect(deploysNext([...ds, ...failed], [])).toEqual({ commit: "ccccccc", build: "failed", live: "aaaaaaa" });
    expect([productionDeployment(ds)?.id, productionDeployment(ds.slice(0, 0)), deploysNext(ds.filter((d) => d.env === "preview"), [])]).toEqual(["l", null, null]);
  });

  test("env writes replace the whole list; a name is unique per scope", () => {
    const vars = [
      { name: "A", value: "1", scope: "runtime" as const },
      { name: "A", value: "b", scope: "build" as const },
    ];
    expect(upsertVar(vars, { name: "A", value: "2", scope: "runtime" }, vars[0])).toEqual([{ name: "A", value: "2", scope: "runtime" }, vars[1]!]);
    expect(upsertVar(vars, { name: "B", value: "", scope: "runtime" })).toHaveLength(3);
    expect(removeVar(vars, { name: "A", scope: "build" })).toEqual([vars[0]!]);
    expect(varError(vars, { name: "A", value: "x", scope: "build" })).toContain("already exists");
    expect(varError(vars, { name: "A", value: "x", scope: "build" }, vars[1])).toBeNull();
    expect(varError(vars, { name: "1X", value: "", scope: "runtime" })).not.toBeNull();
  });

  test("host check matches Studio's", () => {
    expect(hostError("www.example.com")).toBeNull();
    expect(hostError("localhost")).toContain("TLD");
    expect(hostError("1.2.3.4")).toContain("number");
    expect(hostError("bad_label.com")).not.toBeNull();
  });

  test("formatting", () => {
    expect(fmtDuration(500)).toBe("500ms");
    expect(fmtDuration(4200)).toBe("4.2s");
    expect(fmtDuration(75_000)).toBe("1m 15s");
    expect(fmtDuration(null)).toBeNull();
    expect(timeAgo("2026-01-01T00:00:00Z", Date.parse("2026-01-01T02:00:00Z"))).toBe("2 hours ago");
    expect(timeAgo(null)).toBe("—");
    expect(failureText(403, {}, true)).toContain("admins");
    expect(failureText(404, { error: "Site not found in organization" })).toBe("Site not found in organization");
    expect(failureText(503, { error: "Hosting integration is not configured" })).toContain("isn't set up");
  });
});

describe("hosting routes", () => {
  test("only the calls of Studio's Hosting tab, no dot segments", () => {
    for (const [m, p] of [["GET", "deployments"], ["GET", "deployments/history"], ["GET", "deployments/logs"], ["GET", "access"], ["PUT", "domains"], ["DELETE", "domains/www.example.com"], ["PUT", "env"], ["POST", "deploy"]])
      expect(hostingRouteAllowed(m!, p!)).toBe(true);
    for (const [m, p] of [["DELETE", "env"], ["GET", "e2e/runs"], ["PUT", "secrets"], ["DELETE", "domains/.."], ["DELETE", "domains/%2E%2e"], ["GET", "analytics/data"]])
      expect(hostingRouteAllowed(m!, p!)).toBe(false);
  });

  test("write bodies are checked and cleaned", () => {
    expect(hostingBody("PUT", "domains", { host: " WWW.Example.com " })).toEqual({ host: "www.example.com" });
    expect(hostingBody("PUT", "domains", {})).toBeNull();
    expect(hostingBody("POST", "deploy", { mode: "anything" })).toEqual({ mode: "current" });
    expect(hostingBody("PUT", "env", { vars: [{ name: "A", value: "1", scope: "build", extra: 1 }] })).toEqual({ vars: [{ name: "A", value: "1", scope: "build" }] });
    expect(hostingBody("PUT", "env", { vars: [{ name: "A", value: 1 }] })).toBeNull();
    expect(hostingBody("PUT", "env", null)).toBeNull();
  });
});

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));

test("hosting_call goes to Studio's hosting route as the person, after the app token's site.read", async () => {
  const { handleMcp } = await import("../src/mcp");
  const { claims, fakeStudio, memoryKv, mint, resetTokenCaches } = await import("./app-token-helpers");
  resetTokenCaches();
  const env = { STUDIO_ORIGIN: "https://studio.test", OAUTH_KV: memoryKv(), SESSION_SECRET: "x", ASSETS: {} } as never;
  const calls: Array<{ url: string; method: string; body: string | null; auth: string | null }> = [];
  const real = globalThis.fetch;
  const studio = fakeStudio(async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", body: (init?.body as string) ?? null, auth: new Headers(init?.headers).get("authorization") });
    if (url.includes("/hosting/")) return Response.json({ ok: true }, { status: 202 });
    return new Response("unexpected", { status: 599 });
  });
  let perms = ["editor:site.read", "editor:draft.write"];
  studio.issue = () => mint(claims({ org: { id: "org_1", slug: "acme" }, sites: { hdocs: { projectId: "vir_1", perms } } }));
  globalThis.fetch = studio.fetch;
  try {
    const req = (args: unknown) =>
      handleMcp(
        new Request("https://sites.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hosting_call", arguments: args } }) }),
        env,
        { bearer: "grant-token" },
      ).then((r) => r.json() as Promise<any>);
    const out = await req({ org: "acme", site: "hdocs", method: "POST", path: "deploy", body: { mode: "x" } });
    expect(out.result.structuredContent).toEqual({ status: 202, body: { ok: true } });
    expect(calls.find((c) => c.url.endsWith("/hosting/hdocs/deploy"))).toEqual({ url: "https://studio.test/api/acme/hosting/hdocs/deploy", method: "POST", body: '{"mode":"current"}', auth: "Bearer grant-token" });
    expect(studio.calls.indexOf("/api/_apps/editor/token")).toBeLessThan(studio.calls.indexOf("/api/acme/hosting/hdocs/deploy"));
    const q = await req({ org: "acme", site: "hdocs", method: "GET", path: "deployments/history", query: { limit: "50", evil: "1" } });
    expect(q.result.isError).toBe(false);
    expect(calls.at(-1)!.url).toBe("https://studio.test/api/acme/hosting/hdocs/deployments/history?limit=50");
    const denied = await req({ org: "acme", site: "hdocs", method: "GET", path: "e2e/runs" });
    expect(denied.result.structuredContent.status).toBe(404);
    // A site the token does not name never reaches Studio's hosting.
    const before = calls.length;
    const other = await req({ org: "acme", site: "other", method: "GET", path: "domains" });
    expect(other.result.isError).toBe(true);
    expect(calls.length).toBe(before);
    // A read-only token reads hosting but never writes it (deploy, domains, env need editor:draft.write).
    perms = ["editor:site.read"];
    resetTokenCaches();
    (env as unknown as { OAUTH_KV: ReturnType<typeof memoryKv> }).OAUTH_KV.map.clear();
    const n = calls.length;
    const ro = await req({ org: "acme", site: "hdocs", method: "POST", path: "deploy", body: {} });
    expect(ro.result.isError).toBe(true);
    expect(calls.length).toBe(n);
    expect((await req({ org: "acme", site: "hdocs", method: "GET", path: "domains" })).result.structuredContent.status).toBe(202);
  } finally {
    globalThis.fetch = real;
  }
});
