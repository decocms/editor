// The file of upload_asset is decoded over the request body (src/upload-body.ts): a 20 MB file must not cost more
// memory than the Worker has (128 MB), and the bytes must come out the same.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { claims, fakeStudio, memoryKv, mint, resetTokenCaches } from "./app-token-helpers";
import { ASSET_MAX_BYTES, MCP_ASSET_MAX_BYTES } from "../src/asset-limits";
import { parseRpcBody } from "../src/upload-body";
import { decodeCursor } from "../src/assets";
import { checkSize } from "../web/editor/asset-utils";

mock.module("../dist-mcp/index.html", () => ({ default: "<html><head></head><body>app</body></html>" }));
const { handleMcp } = await import("../src/mcp");

const MB = 1024 * 1024;
const bytesOf = (n: number) => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 255;
  return b;
};
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const raw = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const call = (args: Record<string, unknown>, name = "upload_asset") => ({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });

describe("parseRpcBody", () => {
  test("decodes every padding and leaves the other arguments", () => {
    for (const n of [1, 2, 3, 4, 255, 1000]) {
      const file = bytesOf(n);
      const out = parseRpcBody(raw(JSON.stringify(call({ site: "docs", filename: 'a "data": "x".png', data: b64(file), replace: "k" }))));
      expect(out.file).toEqual(file);
      expect(out.body?.params?.arguments).toEqual({ site: "docs", filename: 'a "data": "x".png', replace: "k" });
      expect(out.body?.id).toBe(7);
    }
  });

  test("takes what atob took: spaces, line breaks, escaped slashes, no padding", () => {
    const file = new Uint8Array([255, 255, 254, 1]);
    for (const data of ["///+AQ==", "///+AQ", "///+\\nAQ==", "\\/\\/\\/+AQ==", "/// +AQ =="]) {
      expect(parseRpcBody(raw(`{ "method": "tools/call", "params": { "arguments" : { "data" : "${data}" }, "name": "upload_asset" } }`)).file).toEqual(file);
    }
  });

  test("gives no file for what is not base64", () => {
    for (const data of ["a", "ab=c", "a-_b", "abc\\u0041", "abcd=", 'ab\\"cd']) {
      expect(parseRpcBody(raw(`{"method":"tools/call","params":{"name":"upload_asset","arguments":{"data":"${data}"}}}`)).file).toBeNull();
    }
    expect(parseRpcBody(raw(JSON.stringify(call({ site: "docs" })))).file).toBeNull();
    expect(parseRpcBody(raw("{nope")).body).toBeNull();
  });

  test("leaves every other call as it is, also one that names the tool and has data", () => {
    const body = call({ block: { name: "upload_asset", data: "AAAA" } }, "content_rpc");
    expect(parseRpcBody(raw(JSON.stringify(body)))).toEqual({ body, file: null });
  });

  test("finds the argument after another data", () => {
    const out = parseRpcBody(raw(JSON.stringify({ meta: { data: "zzz" }, ...call({ data: "AAAA" }) })));
    expect(out.file).toEqual(new Uint8Array(3));
    expect((out.body as unknown as { meta: unknown }).meta).toEqual({ data: "zzz" });
  });
});

describe("upload_asset", () => {
  const realFetch = globalThis.fetch;
  let uploads: Array<{ url: string; type: string | null; length: string | null; body: Uint8Array }> = [];
  let toolCalls: string[] = [];
  let toolArgs: Array<{ name: string; args: Record<string, unknown> }> = [];
  const TOOL_ERROR = Symbol("tool error");
  const env = { STUDIO_ORIGIN: "https://studio.test", OAUTH_KV: memoryKv(), SESSION_SECRET: "x", ASSETS: {}, CMS_EDITOR_SITES: "*" } as never;
  const selfTools: Record<string, unknown> = {
    COLLECTION_VIRTUAL_MCP_LIST: { items: [{ id: "vir_1", title: "Docs", icon: null, metadata: { siteSlug: "docs", blocksV8: true, vtexMediaUpload: true } }] },
    FILE_CONFIG_LIST: { configs: [{ id: "cfg_1", name: "Docs", siteSlug: "docs", publicUrlBase: "https://assets.test/docs" }] },
  };
  beforeEach(() => {
    resetTokenCaches();
    uploads = [];
    toolCalls = [];
    toolArgs = [];
    delete selfTools.FILE_OBJECTS_LIST;
    delete selfTools.FILE_VTEX_MEDIA_LIST;
    const studio = fakeStudio(async (url, init) => {
      if (url.includes("/file-configs/cfg_1/upload")) {
        const h = new Headers(init?.headers);
        const body = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
        uploads.push({ url, type: h.get("content-type"), length: h.get("content-length"), body });
        return Response.json({ key: "docs/big.mp4", publicUrl: "https://assets.test/docs/big.mp4", contentType: "video/mp4", size: body.length });
      }
      const params = (JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string; arguments?: Record<string, unknown> } }).params;
      const name = params?.name ?? "";
      toolCalls.push(name);
      toolArgs.push({ name, args: params?.arguments ?? {} });
      const out = selfTools[name] ?? {};
      if (out === TOOL_ERROR) return Response.json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "Unknown tool" }] } });
      return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out } });
    });
    studio.issue = () => mint(claims({ org: { id: "org_1", slug: "acme" }, sites: { docs: { projectId: "vir_1", perms: ["editor:site.read", "editor:draft.write"], settings: { previewServerUrl: null, productionUrl: null, fastPreviewInPlace: false } } } }));
    globalThis.fetch = studio.fetch;
  });
  afterEach(() => void (globalThis.fetch = realFetch));

  const send = (body: string) => handleMcp(new Request("https://editor.test/mcp", { method: "POST", headers: { "content-length": String(body.length) }, body }), env, { bearer: "grant-token" });
  const upload = async (file: Uint8Array) => (await (await send(JSON.stringify(call({ org: "acme", site: "docs", filename: "big.mp4", contentType: "video/mp4", data: b64(file) })))).json()) as any;

  test("sends a file of exactly 20 MB to Studio, byte for byte", async () => {
    const file = bytesOf(MCP_ASSET_MAX_BYTES);
    const out = await upload(file);
    expect(out.result?.structuredContent).toEqual({ key: "docs/big.mp4", publicUrl: "https://assets.test/docs/big.mp4", contentType: "video/mp4", size: 20 * MB });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.length).toBe(String(20 * MB));
    expect(Buffer.compare(uploads[0]!.body, file)).toBe(0);
  });

  test("refuses one byte more, and a larger body before reading it, with the limit in the message", async () => {
    expect((await upload(bytesOf(MCP_ASSET_MAX_BYTES + 1))).error.message).toContain("At most 20 MB");
    const res = await send("x".repeat(29 * MB));
    expect(res.status).toBe(413);
    expect(((await res.json()) as any).error.message).toContain("At most 20 MB");
    expect(uploads).toHaveLength(0);
  });

  test("names the project, so Studio may send the file to the project's VTEX store", async () => {
    await upload(bytesOf(10));
    expect(new URL(uploads[0]!.url).searchParams.get("project")).toBe("vir_1");
  });

  const list = async (args: Record<string, unknown> = {}) => (await (await send(JSON.stringify(call({ org: "acme", site: "docs", ...args }, "list_assets")))).json()) as any;
  const bucketFile = { key: "docs/a.png", size: 1, lastModified: "2026-12-01T00:00:00Z", publicUrl: "https://assets.test/docs/a.png" };
  const vtexFile = { key: "assets/vtex.file-manager-graphql/videos/v.mp4", size: 2, lastModified: "2026-12-02T00:00:00Z", publicUrl: "https://store.vtexassets.com/assets/vtex.file-manager-graphql/videos/v.mp4" };

  test("lists the project's VTEX gallery with the first page, newest first and read-only", async () => {
    selfTools.FILE_OBJECTS_LIST = { items: [bucketFile], nextCursor: "next" };
    selfTools.FILE_VTEX_MEDIA_LIST = { items: [vtexFile, bucketFile], nextCursor: null };
    const page = (await list()).result?.structuredContent;
    expect(page.items).toEqual([{ ...vtexFile, source: "vtex" }, bucketFile]);
    expect(decodeCursor(page.next)).toEqual({ b: "next", v: null });
  });

  test("pages the gallery to its end, also after the storage ended", async () => {
    selfTools.FILE_OBJECTS_LIST = { items: [bucketFile], nextCursor: null };
    selfTools.FILE_VTEX_MEDIA_LIST = { items: [vtexFile], nextCursor: "v2" };
    const first = (await list()).result?.structuredContent;
    expect(decodeCursor(first.next)).toEqual({ b: null, v: "v2" });
    toolArgs = [];
    const older = { ...vtexFile, key: "assets/vtex.file-manager-graphql/images/o.png", lastModified: "2026-11-01T00:00:00Z" };
    selfTools.FILE_VTEX_MEDIA_LIST = { items: [older], nextCursor: null };
    const second = (await list({ cursor: first.next })).result?.structuredContent;
    expect(second.items).toEqual([{ ...older, source: "vtex" }]);
    expect(second.next).toBeNull();
    expect(toolArgs.map((c) => c.name)).not.toContain("FILE_OBJECTS_LIST");
    expect(toolArgs.find((c) => c.name === "FILE_VTEX_MEDIA_LIST")?.args).toEqual({ projectId: "vir_1", cursor: "v2" });
  });

  test("leaves VTEX out when the project's VTEX media uploads are off", async () => {
    const projects = selfTools.COLLECTION_VIRTUAL_MCP_LIST;
    selfTools.COLLECTION_VIRTUAL_MCP_LIST = { items: [{ id: "vir_1", title: "Docs", icon: null, metadata: { siteSlug: "docs", blocksV8: true } }] };
    try {
      selfTools.FILE_OBJECTS_LIST = { items: [bucketFile], nextCursor: "next" };
      selfTools.FILE_VTEX_MEDIA_LIST = { items: [vtexFile], nextCursor: null };
      const page = (await list()).result?.structuredContent;
      expect(page).toMatchObject({ items: [bucketFile], next: "next" });
      expect(toolCalls).not.toContain("FILE_VTEX_MEDIA_LIST");
      await upload(bytesOf(10));
      expect(new URL(uploads[0]!.url).searchParams.has("project")).toBe(false);
    } finally {
      selfTools.COLLECTION_VIRTUAL_MCP_LIST = projects;
    }
  });

  test("refuses a cursor it did not make", async () => {
    expect((await list({ cursor: "m.not-json" })).error?.message ?? JSON.stringify((await list({ cursor: "m.not-json" })).result)).toContain("Invalid cursor");
    expect(() => decodeCursor(`m.${btoa(JSON.stringify({ b: 1, v: null }))}`)).toThrow("Invalid cursor");
  });

  test("lists the bucket alone on a later page, and when the gallery fails", async () => {
    selfTools.FILE_OBJECTS_LIST = { items: [bucketFile], nextCursor: null };
    selfTools.FILE_VTEX_MEDIA_LIST = { items: [vtexFile], nextCursor: null };
    expect((await list({ cursor: "next" })).result?.structuredContent.items).toEqual([bucketFile]);
    expect(toolCalls).not.toContain("FILE_VTEX_MEDIA_LIST");
    selfTools.FILE_VTEX_MEDIA_LIST = TOOL_ERROR;
    expect((await list()).result?.structuredContent.items).toEqual([bucketFile]);
  });

  test("refuses what is not base64", async () => {
    const out = (await (await send(JSON.stringify(call({ org: "acme", site: "docs", contentType: "image/png", data: "not base64!" })))).json()) as any;
    expect(out.error.message).toContain("base64");
  });
});

test("the app says the size and the limit before it sends", () => {
  expect(() => checkSize({ size: 20 * MB }, MCP_ASSET_MAX_BYTES)).not.toThrow();
  expect(() => checkSize({ size: 25 * MB }, MCP_ASSET_MAX_BYTES, "Upload larger files in editor.decocms.com.")).toThrow("It is 25.0 MB; the limit here is 20 MB. Upload larger files in editor.decocms.com.");
  expect(() => checkSize({ size: 60 * MB }, ASSET_MAX_BYTES)).not.toThrow();
});
