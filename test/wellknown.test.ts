import { describe, expect, mock, test } from "bun:test";

mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { default: worker } = await import("../src/index");

const kv = () => {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k), list: async () => ({ keys: [], list_complete: true }) };
};
const env = {
  STUDIO_ORIGIN: "https://studio.test",
  OAUTH_KV: kv(),
  SESSION_SECRET: "x",
  ASSETS: { fetch: async () => new Response("<!doctype html>spa", { headers: { "content-type": "text/html" } }) },
} as never;
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
const get = (path: string) => worker.fetch(new Request(`https://editor.test${path}`), env, ctx);

describe("protected resource metadata", () => {
  const expected = { resource: "https://editor.test/mcp", authorization_servers: ["https://editor.test"] };

  test("is served at /.well-known/oauth-protected-resource/mcp", async () => {
    const res = await get("/.well-known/oauth-protected-resource/mcp");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject(expected);
  });

  test("is served at /mcp/.well-known/oauth-protected-resource (path-suffixed form)", async () => {
    const res = await get("/mcp/.well-known/oauth-protected-resource");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toMatchObject(expected);
  });

  test("other /mcp/* paths are a JSON 404, not the SPA", async () => {
    const res = await get("/mcp/whatever");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("/mcp with only an x-studio-token (deco Studio's built-in Editor connection)", () => {
  const rpc = (headers: Record<string, string>, body: unknown) =>
    worker.fetch(new Request("https://editor.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), env, ctx);
  const jwt = "aaa.bbb.ccc";

  test("is served without an OAuth grant", async () => {
    const res = await rpc({ "x-studio-token": jwt }, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe("deco-editor");
  });

  test("still needs OAuth with no token, a non-JWT token, or an Authorization header", async () => {
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
    expect((await rpc({}, init)).status).toBe(401);
    expect((await rpc({ "x-studio-token": "not a jwt" }, init)).status).toBe(401);
    expect((await rpc({ "x-studio-token": jwt, authorization: "Bearer expired" }, init)).status).toBe(401);
  });
});
