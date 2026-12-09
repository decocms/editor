// Create an organization or a site, and the site slug a project with none gets when opened: the slug derivation, the
// API routes and the MCP tools, against a fake Studio (no real Studio is called).
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { memoryKv, STUDIO } from "./app-token-helpers";
import { randomSuffix, slugify, suffixedSlug, validSlug, SITE_SLUG_MAX, ORG_SLUG_MAX } from "../src/slug";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { api } = await import("../src/api");
const { handleMcp } = await import("../src/mcp");
const { hmac } = await import("../src/session");

describe("slugify", () => {
  test("lowercase a-z, 0-9 and single dashes, trimmed", () => {
    expect(slugify("  Acme Store  ", 60)).toBe("acme-store");
    expect(slugify("Café & Pão — São Paulo!", 60)).toBe("cafe-pao-sao-paulo");
    expect(slugify("--Hello__World--", 60)).toBe("hello-world");
    expect(slugify("ÅÉÎ 123", 60)).toBe("aei-123");
  });
  test("nothing usable is empty", () => {
    expect(slugify("!!!", 60)).toBe("");
    expect(slugify("日本", 60)).toBe("");
  });
  test("cut to the max, with no dash at the end", () => {
    expect(slugify(`${"a".repeat(59)} bcd`, SITE_SLUG_MAX)).toBe("a".repeat(59));
    expect(slugify("x".repeat(80), ORG_SLUG_MAX).length).toBe(50);
  });
  test("a collision gets - and 6 random a-z0-9, still within the max", () => {
    expect(randomSuffix()).toMatch(/^[a-z0-9]{6}$/);
    expect(randomSuffix()).not.toBe(randomSuffix());
    expect(suffixedSlug("acme", 60, "x1y2z3")).toBe("acme-x1y2z3");
    expect(suffixedSlug("acme", 60)).toMatch(/^acme-[a-z0-9]{6}$/);
    expect(suffixedSlug("a".repeat(60), 60, "abcdef")).toBe(`${"a".repeat(53)}-abcdef`);
    expect(suffixedSlug(`${"a".repeat(52)}-bbb`, 60, "abcdef")).toBe(`${"a".repeat(52)}-abcdef`);
    expect(suffixedSlug("o".repeat(50), 50, "abcdef").length).toBe(50);
    for (const max of [50, 60]) expect(validSlug(suffixedSlug("z".repeat(80), max), max)).toBe(true);
  });
  test("validSlug is Studio's site slug", () => {
    expect(validSlug("acme-1", 60)).toBe(true);
    expect(validSlug("-acme", 60)).toBe(false);
    expect(validSlug("Acme", 60)).toBe(false);
    expect(validSlug("a".repeat(61), 60)).toBe(false);
  });
});

// The fake Studio: the person's orgs and the projects of `acme`, and every management tool call it got.
type Call = { path: string; auth: string | null; name: string; args: any };
let calls: Call[] = [];
let orgs: Array<{ id: string; slug: string; name: string }> = [];
let projectsOf: any[] = [];
let refuse: (c: Call) => { text: string } | null = () => null;
/** Site slugs other orgs (or deco.cx) have: SITE_SLUG_CHECK says taken, UPDATE refuses them. */
let takenSites = new Set<string>();
const realFetch = globalThis.fetch;
const studioFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const auth = new Headers(init?.headers).get("authorization");
  if (url.origin !== STUDIO) return new Response("unexpected", { status: 599 });
  if (url.pathname === "/api/_me/organizations") return Response.json({ organizations: orgs });
  if (url.pathname.endsWith("/mcp/self")) {
    const { params } = JSON.parse(String(init?.body));
    const call: Call = { path: url.pathname, auth, name: params.name, args: params.arguments };
    calls.push(call);
    const no = refuse(call);
    const ok = (v: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: v, content: [{ type: "text", text: JSON.stringify(v) }] } });
    if (no) return Response.json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: no.text }] } });
    if (call.name === "COLLECTION_VIRTUAL_MCP_LIST") return ok({ items: projectsOf });
    if (call.name === "ORGANIZATION_CREATE") return ok({ id: "org_new", slug: call.args.slug, name: call.args.name, createdAt: "2026-12-09T00:00:00.000Z" });
    if (call.name === "COLLECTION_VIRTUAL_MCP_CREATE") return ok({ item: { id: "vir_new", title: call.args.data.title, metadata: call.args.data.metadata } });
    if (call.name === "SITE_SLUG_CHECK") return ok({ slug: call.args.slug, available: !takenSites.has(call.args.slug) && !projectsOf.some((p) => p.metadata?.siteSlug === call.args.slug) });
    if (call.name === "COLLECTION_VIRTUAL_MCP_UPDATE") {
      const p = projectsOf.find((x) => x.id === call.args.id);
      const slug = call.args.data.metadata?.siteSlug;
      if (takenSites.has(slug)) return Response.json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: `The site slug "${slug}" is taken (other-org): pick another.` }] } });
      p.metadata = { ...p.metadata, ...call.args.data.metadata };
      return ok({ item: p });
    }
  }
  return new Response("unexpected", { status: 599 });
}) as typeof fetch;

const SECRET = "test-secret";
const kv = memoryKv();
const env = { STUDIO_ORIGIN: STUDIO, SESSION_SECRET: SECRET, OAUTH_KV: kv } as never;
const app = new Hono().route("/api", api);

beforeEach(() => {
  calls = [];
  orgs = [{ id: "org_1", slug: "acme", name: "Acme" }];
  projectsOf = [
    { id: "vir_1", title: "Store", metadata: { siteSlug: "store" } },
    { id: "vir_2", title: "My Agent", metadata: {} },
    { id: "vir_3", title: "Blog", metadata: null },
  ];
  refuse = () => null;
  takenSites = new Set();
  kv.map.clear();
  globalThis.fetch = studioFetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function post(path: string, body: unknown, { session = true, origin = "https://editor.test" } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (origin) headers.origin = origin;
  if (session) {
    await kv.put("session:sid", JSON.stringify({ email: "ana@acme.com", name: null, accessToken: "oauth-ui", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
    headers.cookie = `sites_session=sid.${await hmac(SECRET, "sid")}`;
  }
  const res = await app.request(`https://editor.test/api${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }, env);
  return { status: res.status, body: (await res.json()) as any };
}

const SUFFIXED = (base: string) => new RegExp(`^${base}-[a-z0-9]{6}$`);

async function list(path = "/acme/sites") {
  await kv.put("session:sid", JSON.stringify({ email: "a", name: null, accessToken: "oauth-ui", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
  const res = await app.request(`https://editor.test/api${path}`, { headers: { cookie: `sites_session=sid.${await hmac(SECRET, "sid")}` } }, env);
  return { status: res.status, body: (await res.json()) as any };
}

describe("POST /api/orgs", () => {
  test("creates the org as the person, through an org they are in, with the derived slug", async () => {
    const r = await post("/orgs", { name: "  Nova Loja  " });
    expect(r.status).toBe(201);
    expect(r.body.organization).toEqual({ id: "org_new", slug: "nova-loja", name: "Nova Loja", logo: null });
    const c = calls.find((x) => x.name === "ORGANIZATION_CREATE")!;
    expect(c.path).toBe("/api/acme/mcp/self");
    expect(c.auth).toBe("Bearer oauth-ui");
    expect(c.args).toEqual({ name: "Nova Loja", slug: "nova-loja" });
  });
  test("a slug that is taken gets a random suffix (the person's orgs skipped, Studio's refusal retried)", async () => {
    orgs.push({ id: "org_2", slug: "nova", name: "Nova" });
    let refused = 0;
    refuse = (c) => (c.name === "ORGANIZATION_CREATE" && refused++ === 0 ? { text: "Organization slug already exists" } : null);
    const r = await post("/orgs", { name: "Nova" });
    expect(r.body.organization.slug).toMatch(SUFFIXED("nova"));
    const tried = calls.filter((x) => x.name === "ORGANIZATION_CREATE").map((x) => x.args.slug);
    expect(tried).toHaveLength(2);
    expect(tried).not.toContain("nova");
  });
  test("gives up after 3 suffixed tries with Studio's refusal", async () => {
    refuse = (c) => (c.name === "ORGANIZATION_CREATE" ? { text: "Organization slug already exists" } : null);
    const r = await post("/orgs", { name: "Nova" });
    expect(r.status).toBe(400);
    expect(calls.filter((x) => x.name === "ORGANIZATION_CREATE")).toHaveLength(4);
  });
  test("a refusal that isn't about the slug is the answer", async () => {
    refuse = (c) => (c.name === "ORGANIZATION_CREATE" ? { text: "Access denied to: ORGANIZATION_CREATE" } : null);
    const r = await post("/orgs", { name: "Delta" });
    expect(r.status).toBe(403);
    expect(r.body.message).toContain("Access denied");
    expect(calls.filter((x) => x.name === "ORGANIZATION_CREATE")).toHaveLength(1);
  });
  test("a person in no org goes through the org-less /mcp/self", async () => {
    orgs = [];
    await post("/orgs", { name: "First" });
    expect(calls.find((x) => x.name === "ORGANIZATION_CREATE")!.path).toBe("/mcp/self");
  });
  test("a name with no a-z or 0-9 gets a random slug; a slug asked for is ignored", async () => {
    expect((await post("/orgs", { name: "!!!" })).body.organization.slug).toMatch(SUFFIXED("org"));
    expect((await post("/orgs", { name: "Ok", slug: "Bad Slug" })).body.organization.slug).toBe("ok");
  });
  test("validation, session and Origin come first", async () => {
    for (const body of [{}, { name: "   " }, { name: "x".repeat(256) }, "nope", [1]]) expect((await post("/orgs", body)).status).toBe(400);
    expect((await post("/orgs", { name: "Ok" }, { session: false })).status).toBe(401);
    expect((await post("/orgs", { name: "Ok" }, { origin: "https://evil.test" })).status).toBe(403);
    expect(calls.filter((c) => c.name === "ORGANIZATION_CREATE")).toEqual([]);
  });
});

describe("POST /api/:org/sites", () => {
  test("creates a project with metadata.siteSlug derived from the name, checked free first", async () => {
    const r = await post("/acme/sites", { name: "Summer Sale" });
    expect(r.status).toBe(201);
    expect(r.body.site).toMatchObject({ id: "vir_new", title: "Summer Sale", site: "summer-sale" });
    expect(calls.find((x) => x.name === "SITE_SLUG_CHECK")!.args).toEqual({ slug: "summer-sale" });
    const c = calls.find((x) => x.name === "COLLECTION_VIRTUAL_MCP_CREATE")!;
    expect(c.path).toBe("/api/acme/mcp/self");
    expect(c.args).toEqual({ data: { title: "Summer Sale", connections: [], metadata: { siteSlug: "summer-sale" } } });
  });
  test("a slug of the org's or another org's gets a random suffix", async () => {
    expect((await post("/acme/sites", { name: "Store" })).body.site.site).toMatch(SUFFIXED("store"));
    takenSites.add("shop");
    expect((await post("/acme/sites", { name: "Shop" })).body.site.site).toMatch(SUFFIXED("shop"));
  });
  test("an older Studio with no SITE_SLUG_CHECK: the derived slug is used", async () => {
    refuse = (c) => (c.name === "SITE_SLUG_CHECK" ? { text: "Unknown tool: SITE_SLUG_CHECK" } : null);
    expect((await post("/acme/sites", { name: "Summer" })).body.site.site).toBe("summer");
  });
  test("Studio's refusal keeps its message", async () => {
    refuse = (c) => (c.name === "COLLECTION_VIRTUAL_MCP_CREATE" ? { text: "Access denied to: COLLECTION_VIRTUAL_MCP_CREATE" } : null);
    const r = await post("/acme/sites", { name: "X" });
    expect(r.status).toBe(403);
    expect(r.body.message).toContain("Access denied");
  });
  test("validation and session", async () => {
    expect((await post("/Bad_Org/sites", { name: "X" })).status).toBe(400);
    expect((await post("/acme/sites", { name: "" })).status).toBe(400);
    expect((await post("/acme/sites", { name: "X" }, { session: false })).status).toBe(401);
    expect(calls).toEqual([]);
  });
});

describe("projects with no site slug: listed as they are, a slug when opened", () => {
  const open = (id: string) => post(`/acme/projects/${id}/site`, {});
  test("the listing returns every project, those with no slug as site null, and writes nothing", async () => {
    const r = await list();
    expect(r.status).toBe(200);
    expect(r.body.sites.map((s: any) => [s.id, s.site])).toEqual([["vir_1", "store"], ["vir_2", null], ["vir_3", null]]);
    expect(calls.map((c) => c.name)).toEqual(["COLLECTION_VIRTUAL_MCP_LIST"]);
  });
  test("opening one saves its slug from the title (checked first); opening it again writes nothing", async () => {
    const r = await open("vir_2");
    expect(r.status).toBe(200);
    expect(r.body.site).toMatchObject({ id: "vir_2", site: "my-agent" });
    expect(calls.map((c) => c.name)).toEqual(["COLLECTION_VIRTUAL_MCP_LIST", "SITE_SLUG_CHECK", "COLLECTION_VIRTUAL_MCP_UPDATE"]);
    expect(calls.at(-1)!.args).toEqual({ id: "vir_2", data: { metadata: { siteSlug: "my-agent" } } });
    calls = [];
    expect((await open("vir_2")).body.site.site).toBe("my-agent");
    expect((await open("vir_1")).body.site.site).toBe("store");
    expect(calls.map((c) => c.name)).toEqual(["COLLECTION_VIRTUAL_MCP_LIST", "COLLECTION_VIRTUAL_MCP_LIST"]);
  });
  test("a slug that is taken gets a suffix; Studio refusing it at write gets another, 3 times at most", async () => {
    takenSites.add("blog");
    expect((await open("vir_3")).body.site.site).toMatch(SUFFIXED("blog"));
    // Taken between the check and the write: the next suffix.
    projectsOf.push({ id: "vir_4", title: "Race", metadata: {} });
    let n = 0;
    refuse = (c) => (c.name === "COLLECTION_VIRTUAL_MCP_UPDATE" && n++ === 0 ? { text: 'The site slug "race" is taken (other-org): pick another.' } : null);
    expect((await open("vir_4")).body.site.site).toMatch(SUFFIXED("race"));
    // Always refused: gives up after the plain slug and 3 suffixed ones.
    projectsOf.push({ id: "vir_5", title: "Never", metadata: {} });
    refuse = (c) => (c.name === "COLLECTION_VIRTUAL_MCP_UPDATE" ? { text: "The site slug is taken: pick another." } : null);
    calls = [];
    expect((await open("vir_5")).status).toBeGreaterThanOrEqual(400);
    expect(calls.filter((c) => c.name === "COLLECTION_VIRTUAL_MCP_UPDATE")).toHaveLength(4);
  });
  test("a refusal (no permission to update) keeps Studio's message; the project stays listed", async () => {
    refuse = (c) => (c.name === "COLLECTION_VIRTUAL_MCP_UPDATE" ? { text: "Access denied to: COLLECTION_VIRTUAL_MCP_UPDATE" } : null);
    const r = await open("vir_2");
    expect(r.status).toBe(403);
    expect(r.body.message).toContain("Access denied");
    expect((await list()).body.sites.map((s: any) => s.id)).toEqual(["vir_1", "vir_2", "vir_3"]);
  });
  test("an unknown project is not found; no session is 401", async () => {
    expect((await open("vir_x")).status).toBe(404);
    expect((await post("/acme/projects/vir_2/site", {}, { session: false })).status).toBe(401);
  });
  test("a title with no a-z or 0-9 gets a random slug", async () => {
    projectsOf = [{ id: "vir_9", title: "日本", metadata: {} }];
    expect((await open("vir_9")).body.site.site).toMatch(SUFFIXED("site"));
  });
});

describe("MCP tools", () => {
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = await handleMcp(
      new Request("https://editor.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }),
      env,
      { bearer: "oauth-agent" },
    );
    const out = (await res.json()) as any;
    return out.result ?? { isError: true, error: out.error };
  };
  test("are listed, with no link_site", async () => {
    const res = await handleMcp(new Request("https://editor.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null);
    const names = ((await res.json()) as any).result.tools.map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(["create_org", "create_site"]));
    expect(names).not.toContain("link_site");
  });
  test("create_org and create_site act as the connected person", async () => {
    const o = await tool("create_org", { name: "Nova" });
    expect(o.isError).toBe(false);
    expect(o.structuredContent.organization.slug).toBe("nova");
    const s = await tool("create_site", { org: "acme", name: "Store" });
    expect(s.structuredContent.site.site).toMatch(SUFFIXED("store"));
    expect(calls.every((c) => c.auth === "Bearer oauth-agent")).toBe(true);
  });
  test("list_sites lists projects with no slug as site null and writes nothing", async () => {
    const out = (await tool("list_sites", { org: "acme" })).structuredContent;
    expect(out.sites.map((p: any) => p.site)).toEqual(["store", null, null]);
    expect(calls.some((c) => c.name === "COLLECTION_VIRTUAL_MCP_UPDATE")).toBe(false);
  });
  test("open_site_editor with project gives it a slug first; a refusal is a tool error", async () => {
    refuse = (c) => (c.name === "COLLECTION_VIRTUAL_MCP_UPDATE" ? { text: "Access denied to: COLLECTION_VIRTUAL_MCP_UPDATE" } : null);
    expect((await tool("open_site_editor", { org: "acme", project: "vir_2" })).isError).toBe(true);
    refuse = () => null;
    // The slug is saved before the editor access is read (which this fake Studio does not serve).
    await tool("open_site_editor", { org: "acme", project: "vir_2" });
    expect(projectsOf.find((p) => p.id === "vir_2").metadata.siteSlug).toBe("my-agent");
  });
  test("bad input and Studio refusals are tool errors with the reason", async () => {
    expect((await tool("create_site", { name: "X" })).isError).toBe(true);
    refuse = () => ({ text: "Access denied to: ORGANIZATION_CREATE" });
    const r = await tool("create_org", { name: "Nova" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Access denied");
  });
});
