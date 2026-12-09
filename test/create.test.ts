// Create an organization or a site, and link a project as a site: the slug derivation, the API routes and the MCP
// tools, against a fake Studio (no real Studio is called).
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { memoryKv, STUDIO } from "./app-token-helpers";
import { slugify, uniqueSlug, validSlug, SITE_SLUG_MAX, ORG_SLUG_MAX } from "../src/slug";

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
  test("a collision gets -2, -3…, still within the max", () => {
    expect(uniqueSlug("acme", [], 60)).toBe("acme");
    expect(uniqueSlug("acme", ["acme"], 60)).toBe("acme-2");
    expect(uniqueSlug("acme", ["acme", "acme-2"], 60)).toBe("acme-3");
    const long = "a".repeat(60);
    const next = uniqueSlug(long, [long], 60);
    expect(next).toBe(`${"a".repeat(58)}-2`);
    expect(validSlug(next, 60)).toBe(true);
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
    if (call.name === "COLLECTION_VIRTUAL_MCP_UPDATE") {
      const p = projectsOf.find((x) => x.id === call.args.id);
      return ok({ item: { ...p, metadata: { ...p.metadata, ...call.args.data.metadata } } });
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
  test("a slug one of the person's orgs has gets -2; one Studio says is taken, the next", async () => {
    orgs.push({ id: "org_2", slug: "nova", name: "Nova" });
    refuse = (c) => (c.name === "ORGANIZATION_CREATE" && c.args.slug === "nova-2" ? { text: "Organization slug already exists" } : null);
    const r = await post("/orgs", { name: "Nova" });
    expect(r.body.organization.slug).toBe("nova-3");
  });
  test("refused through one org, tried through the next; Studio's refusal is the answer when all refuse", async () => {
    orgs.push({ id: "org_2", slug: "beta", name: "Beta" });
    refuse = (c) => (c.name === "ORGANIZATION_CREATE" && c.path === "/api/acme/mcp/self" ? { text: "Access denied to: ORGANIZATION_CREATE" } : null);
    expect((await post("/orgs", { name: "Gamma" })).body.organization.slug).toBe("gamma");
    refuse = (c) => (c.name === "ORGANIZATION_CREATE" ? { text: "Access denied to: ORGANIZATION_CREATE" } : null);
    const r = await post("/orgs", { name: "Delta" });
    expect(r.status).toBe(403);
    expect(r.body.message).toContain("Access denied");
  });
  test("a person in no org goes through the org-less /mcp/self", async () => {
    orgs = [];
    await post("/orgs", { name: "First" });
    expect(calls.find((x) => x.name === "ORGANIZATION_CREATE")!.path).toBe("/mcp/self");
  });
  test("validation, session and Origin come first", async () => {
    for (const body of [{}, { name: "   " }, { name: "x".repeat(256) }, "nope", [1]]) expect((await post("/orgs", body)).status).toBe(400);
    expect((await post("/orgs", { name: "!!!" })).status).toBe(400);
    expect((await post("/orgs", { name: "Ok", slug: "Bad Slug" })).status).toBe(400);
    expect((await post("/orgs", { name: "Ok" }, { session: false })).status).toBe(401);
    expect((await post("/orgs", { name: "Ok" }, { origin: "https://evil.test" })).status).toBe(403);
    expect(calls.filter((c) => c.name === "ORGANIZATION_CREATE")).toEqual([]);
  });
});

describe("POST /api/:org/sites", () => {
  test("creates a project with metadata.siteSlug derived from the name", async () => {
    const r = await post("/acme/sites", { name: "Summer Sale" });
    expect(r.status).toBe(201);
    expect(r.body.site).toMatchObject({ id: "vir_new", title: "Summer Sale", site: "summer-sale" });
    const c = calls.find((x) => x.name === "COLLECTION_VIRTUAL_MCP_CREATE")!;
    expect(c.path).toBe("/api/acme/mcp/self");
    expect(c.args).toEqual({ data: { title: "Summer Sale", connections: [], metadata: { siteSlug: "summer-sale" } } });
  });
  test("collides with a site and with an older project's title", async () => {
    expect((await post("/acme/sites", { name: "Store" })).body.site.site).toBe("store-2");
    expect((await post("/acme/sites", { name: "blog" })).body.site.site).toBe("blog-2");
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

describe("linking a project as a site", () => {
  test("listing shows unlinked projects with their suggested slug and writes nothing", async () => {
    await kv.put("session:sid", JSON.stringify({ email: "a", name: null, accessToken: "oauth-ui", refreshToken: null, expiresAt: Date.now() + 3_600_000 }));
    const res = await app.request("https://editor.test/api/acme/sites", { headers: { cookie: `sites_session=sid.${await hmac(SECRET, "sid")}` } }, env);
    const body = (await res.json()) as any;
    expect(body.sites.map((s: any) => s.site)).toEqual(["store"]);
    expect(body.unlinked).toEqual([
      { id: "vir_2", title: "My Agent", icon: null, suggested: "my-agent" },
      { id: "vir_3", title: "Blog", icon: null, suggested: "blog" },
    ]);
    expect(calls.map((c) => c.name)).toEqual(["COLLECTION_VIRTUAL_MCP_LIST"]);
  });
  test("POST /api/:org/sites/link saves the derived slug", async () => {
    const r = await post("/acme/sites/link", { project: "vir_3" });
    expect(r.status).toBe(200);
    expect(r.body.site).toMatchObject({ id: "vir_3", site: "blog" });
    expect(calls.find((c) => c.name === "COLLECTION_VIRTUAL_MCP_UPDATE")!.args).toEqual({ id: "vir_3", data: { metadata: { siteSlug: "blog" } } });
  });
  test("an already linked project is not written; an unknown one is 404", async () => {
    expect((await post("/acme/sites/link", { project: "vir_1" })).body.site.site).toBe("store");
    expect((await post("/acme/sites/link", { project: "vir_9" })).status).toBe(404);
    expect((await post("/acme/sites/link", { project: "../x" })).status).toBe(400);
    expect(calls.some((c) => c.name === "COLLECTION_VIRTUAL_MCP_UPDATE")).toBe(false);
  });
  test("Studio refusing the slug (it is immutable unless it is the title) is a 400 with its message", async () => {
    refuse = (c) => (c.name === "COLLECTION_VIRTUAL_MCP_UPDATE" ? { text: "The site id cannot be changed" } : null);
    const r = await post("/acme/sites/link", { project: "vir_2" });
    expect(r.status).toBe(400);
    expect(r.body.message).toContain("cannot be changed");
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
  test("are listed", async () => {
    const res = await handleMcp(new Request("https://editor.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, null);
    const names = ((await res.json()) as any).result.tools.map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(["create_org", "create_site", "link_site"]));
  });
  test("create_org and create_site act as the connected person", async () => {
    const o = await tool("create_org", { name: "Nova" });
    expect(o.isError).toBe(false);
    expect(o.structuredContent.organization.slug).toBe("nova");
    const s = await tool("create_site", { org: "acme", name: "Store" });
    expect(s.structuredContent.site.site).toBe("store-2");
    expect(calls.every((c) => c.auth === "Bearer oauth-agent")).toBe(true);
  });
  test("link_site, and list_sites names the unlinked projects", async () => {
    expect((await tool("list_sites", { org: "acme" })).structuredContent.unlinked.map((p: any) => p.id)).toEqual(["vir_2", "vir_3"]);
    expect((await tool("link_site", { org: "acme", project: "vir_3" })).structuredContent.site.site).toBe("blog");
  });
  test("bad input and Studio refusals are tool errors with the reason", async () => {
    expect((await tool("create_site", { name: "X" })).isError).toBe(true);
    refuse = () => ({ text: "Access denied to: ORGANIZATION_CREATE" });
    const r = await tool("create_org", { name: "Nova" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Access denied");
  });
});
