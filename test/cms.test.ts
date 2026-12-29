import { afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "../web/i18n/locale-store";
import { cmsRouteAllowed } from "../src/studio";
import { blockLabel, cmsClient, CmsError, httpAnswer, pagesOf, serverText, toolAnswer, type CmsTransport, type ContentIndex } from "../web/editor/cms";

describe("cms proxy allowlist", () => {
  test("editing routes pass", () => {
    for (const [m, p] of [
      ["GET", "drafts"],
      ["POST", "drafts"],
      ["GET", "drafts/Draft-1"],
      ["DELETE", "drafts/Draft-1"],
      ["PATCH", "drafts/Draft-1"],
      ["POST", "drafts/Draft-1/rpc"],
      ["POST", "drafts/feat%2Fx/publish"],
      ["GET", "releases"],
      ["POST", "releases/abc/rollback"],
      ["GET", "site-tokens"],
      ["PUT", "schema"],
    ] as const)
      expect(cmsRouteAllowed(m, p)).toBe(true);
  });
  test("issuing a site token and odd paths are refused", () => {
    for (const [m, p] of [
      ["POST", "schema"],
      ["POST", "site-tokens"],
      ["DELETE", "site-tokens"],
      ["GET", "site-tokens/x"],
      ["GET", "drafts/a/b/rpc"],
      ["POST", "drafts/../schema"],
      ["DELETE", "releases"],
    ] as const)
      expect(cmsRouteAllowed(m, p)).toBe(false);
  });
});

describe("toolAnswer", () => {
  const timing = 'do;desc="1 ops 2ms run 3ms";dur=40, cms;dur=45, total;dur=47';
  test("an MCP result's _meta Server-Timing is the answer's timing, on a success and on a refusal", () => {
    expect(toolAnswer({ isError: false, structuredContent: { a: 1 }, _meta: { "deco/server-timing": timing } })).toEqual({ status: 200, body: { a: 1 }, timing });
    expect(toolAnswer({ isError: true, structuredContent: { status: 409, error: "x" }, _meta: { "deco/server-timing": timing } })).toEqual({ status: 409, body: { status: 409, error: "x" }, timing });
  });
  test("no _meta, or one without a string there: no timing", () => {
    expect(toolAnswer({ isError: false, structuredContent: {} }).timing).toBeNull();
    expect(toolAnswer({ isError: false, structuredContent: {}, _meta: { "deco/server-timing": 5 } }).timing).toBeNull();
  });
});

describe("content helpers", () => {
  const index: ContentIndex = {
    revision: "r",
    resolvedRef: null,
    entries: {
      Header: { version: "1", meta: { type: "site-header" } },
      "pages-home": { version: "2", meta: { type: "page", path: "/" } },
      "pages-about-1a2b3c": { version: "3", meta: { type: "page", path: "/about" } },
      "pages-gone": { version: "4", meta: { type: "page", path: "/gone" } },
    },
    draft: { "pages-gone": { operation: "delete", version: "tombstone", editor: null } },
  };
  test("pages are the page types, home first, deleted ones left out", () => {
    const meta = { manifest: { blocks: { pages: { page: {} } } } } as never;
    expect(pagesOf(index, meta).map((p) => p.path)).toEqual(["/", "/about"]);
  });
  test("block labels", () => {
    expect(blockLabel("pages-Category%20Page-69217")).toBe("Category Page");
    expect(blockLabel("pages-home", { name: "Home Page" })).toBe("Home Page");
    expect(blockLabel("Header")).toBe("Header");
  });
});

import { assetStorage, assetTypeAllowed } from "../src/assets";

describe("assets", () => {
  const configs = [
    { id: "c_other", name: "other", bucket: "other", siteSlug: "other" },
    { id: "c_managed", name: "deco-assets-shop", bucket: "new-deco-sites-assets", siteSlug: "shop", publicUrlBase: "https://assets.decocms.com" },
    { id: "c_explicit", name: "explicit", bucket: "x" },
  ];
  const withConfigs = () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: { configs } } }), { headers: { "content-type": "application/json" } })) as never;
  };
  const env = { STUDIO_ORIGIN: "https://studio.test" } as never;
  test("the managed storage is matched by site slug", async () => {
    withConfigs();
    expect((await assetStorage(env, "acme", "shop", { assetStorageConfigId: null }, { bearer: "t" }))?.id).toBe("c_managed");
  });
  test("an explicit config wins, and a missing one gives no storage (no fallback, like Studio)", async () => {
    withConfigs();
    expect((await assetStorage(env, "acme", "shop", { assetStorageConfigId: "c_explicit" }, { bearer: "t" }))?.id).toBe("c_explicit");
    expect(await assetStorage(env, "acme", "shop", { assetStorageConfigId: "gone" }, { bearer: "t" })).toBeNull();
  });
  test("only media types upload", () => {
    expect(assetTypeAllowed("image/webp")).toBe(true);
    expect(assetTypeAllowed("image/svg+xml")).toBe(true);
    expect(assetTypeAllowed("video/mp4")).toBe(true);
    expect(assetTypeAllowed("text/html")).toBe(false);
    expect(assetTypeAllowed("application/javascript")).toBe(false);
  });
});

import { monitorRouteAllowed } from "../src/studio";
describe("monitor proxy allowlist", () => {
  test("only the read routes", () => {
    for (const p of ["site/data", "site/events", "audience", "analytics/status", "analytics/data"]) expect(monitorRouteAllowed(p)).toBe(true);
    for (const p of ["cdn/data", "deco", "../alerts", "analytics/install", "deployments", "toString", "__proto__"]) expect(monitorRouteAllowed(p)).toBe(false);
  });
});

describe("a publish whose answer is lost", () => {
  // One client is kept for each site.
  let n = 0;
  const publish = (call: () => Promise<Awaited<ReturnType<CmsTransport>>>) =>
    cmsClient(call, `acme/shop-${n++}`).publish("d", "note").then(
      () => "live",
      (e: CmsError) => [e.code ?? null, e.message],
    );
  const lost = ["publish_unknown", expect.stringContaining("Check Releases")];

  test("the network or the host cut the call: it may be live", async () => {
    expect(await publish(() => Promise.reject(new TypeError("Failed to fetch")))).toEqual(lost);
    expect(await publish(() => Promise.reject(new Error("MCP error -32001: Request timed out")))).toEqual(lost);
    expect(await publish(async () => toolAnswer({ isError: true, content: [{ type: "text", text: "Tool timed out" }] }))).toEqual(lost);
    expect(await publish(async () => httpAnswer(524, null))).toEqual(lost);
    expect(await publish(async () => httpAnswer(524, { status: 524, title: "A timeout occurred" }))).toEqual(lost);
    expect(await publish(async () => httpAnswer(200, null))).toEqual(lost);
    expect(await publish(async () => toolAnswer({ content: [] }))).toEqual(lost);
  });
  test("the server says no: it failed, with the server's words", async () => {
    expect(await publish(async () => toolAnswer({ isError: true, structuredContent: { status: 503, error: "Not written." } }))).toEqual([null, "Not written."]);
    expect(await publish(async () => toolAnswer({ isError: true, structuredContent: { status: 409, code: "publish_conflict", error: "x" } }))).toEqual(["publish_conflict", "x"]);
    expect(await publish(async () => httpAnswer(502, { error: "studio", status: 502 }))).toEqual([null, "HTTP 502"]);
    expect(await publish(async () => httpAnswer(413, null))).toEqual([null, "HTTP 413"]);
  });
  test("the server's answer goes through, and another tool keeps its own error", async () => {
    expect(await publish(async () => httpAnswer(200, { isError: false, structuredContent: { result: "published", revision: "r" } }))).toBe("live");
    const drafts = cmsClient(() => Promise.reject(new TypeError("Failed to fetch")), "acme/shop-drafts").listDrafts();
    await expect(drafts).rejects.toThrow("Failed to fetch");
  });
});

describe("the server's errors in the reader's language", () => {
  afterEach(() => setLocale("en"));
  test("English keeps the server's words", () => {
    expect(serverText("The CMS storage is unavailable; try again", 503, "unavailable")).toBe("The CMS storage is unavailable; try again");
  });
  test("pt-BR has a text for the code, one line for any other failure, and keeps a refusal it does not know", () => {
    setLocale("pt-BR");
    expect(serverText("The CMS storage is unavailable; try again", 503, "unavailable")).toBe("O armazenamento está indisponível. Tente de novo em instantes.");
    expect(serverText("No answer", 200, -32603)).toBe("O servidor não conseguiu fazer isso. Tente de novo em instantes.");
    expect(serverText("HTTP 502", 502)).toBe("O servidor não conseguiu fazer isso. Tente de novo em instantes.");
    expect(serverText("A label (1-80 characters).", 400, "invalid_body")).toBe("A label (1-80 characters).");
  });
});
