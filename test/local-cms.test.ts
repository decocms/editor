import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobHash, blockNameFromFile, CONFLICT, fileNameOfBlock, LocalBlocks, RpcError, serializeBlock, TOMBSTONE } from "../src/local-cms";
import { localApp, siteSlug } from "../src/local";

const PAGE = { name: "Home", path: "/", sections: [{ __resolveType: "Header" }], __resolveType: "website/pages/Page.tsx" };
const pretty = (v: unknown) => JSON.stringify(v, null, 2);

let root: string;
const dir = () => join(root, ".deco", "blocks");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString();
const read = (file: string) => readFileSync(join(dir(), file), "utf8");

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "local-cms-"));
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), "pages-home.json"), pretty(PAGE));
  writeFileSync(join(dir(), "Header.json"), '{"__resolveType":"site/sections/Header.tsx","title":"Hi"}');
  writeFileSync(join(dir(), "pages-Category%2520Page-1.json"), pretty({ ...PAGE, path: "/c" }) + "\n");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("block files", () => {
  test("names decode once and encode back", () => {
    expect(blockNameFromFile("pages-Category%2520Page-1.json")).toBe("pages-Category%20Page-1");
    expect(fileNameOfBlock("pages-Category%20Page-1")).toBe("pages-Category%2520Page-1.json");
    expect(fileNameOfBlock("Preview /sections/Footer.tsx")).toBe("Preview%20%2Fsections%2FFooter.tsx.json");
    expect(blockNameFromFile("notes.txt")).toBeNull();
  });
  test("a name can never leave the folder", () => {
    for (const bad of ["", ".", "..", ".hidden", "a\0b"]) expect(fileNameOfBlock(bad)).toBeNull();
    expect(fileNameOfBlock("a/../../etc/passwd")).toBe("a%2F..%2F..%2Fetc%2Fpasswd.json");
  });
  test("a file keeps its style", () => {
    expect(serializeBlock({ a: 1 }, null)).toBe('{\n  "a": 1\n}');
    expect(serializeBlock({ a: 2 }, '{\n  "a": 1\n}\n')).toBe('{\n  "a": 2\n}\n');
    expect(serializeBlock({ a: 2 }, '{"a":1}')).toBe('{"a":2}');
    expect(serializeBlock({ a: 2 }, '{\n\t"a": 1\n}')).toBe('{\n\t"a": 2\n}');
  });
  test("versions are git blob hashes", () => {
    expect(blobHash(readFileSync(join(dir(), "Header.json")))).toBe(git("hash-object", ".deco/blocks/Header.json").trim());
  });
});

describe("the working tree as the draft", () => {
  test("a clean checkout has no changes", async () => {
    const blocks = new LocalBlocks(root);
    const index = await blocks.index();
    expect(Object.keys(index.entries).sort()).toEqual(["Header", "pages-Category%20Page-1", "pages-home"]);
    expect(index.entries["pages-home"]!.meta).toEqual({ type: "website/pages/Page.tsx", path: "/", refs: ["Header"] });
    expect(index.draft).toEqual({});
    expect(index.resolvedRef).toBe(git("rev-parse", "HEAD").trim());
    expect(await blocks.decofile()).toHaveProperty("pages-Category%20Page-1");
  });

  test("a save writes only the edit, guards with ifMatch, and discard restores HEAD", async () => {
    const blocks = new LocalBlocks(root);
    const before = await blocks.revision();
    const saved = await blocks.apply({ set: { Header: { __resolveType: "site/sections/Header.tsx", title: "Hello" } }, ifMatch: { Header: null } });
    expect(read("Header.json")).toBe('{"__resolveType":"site/sections/Header.tsx","title":"Hello"}');
    expect(saved.revision).not.toBe(before);
    expect(git("status", "--porcelain").trim()).toBe("M .deco/blocks/Header.json");
    const { changes } = await blocks.changes();
    expect(changes.Header).toMatchObject({ kind: "set", version: saved.versions.Header });
    expect(changes.Header!.baseVersion).toBeString();

    // A stale guard is a conflict; the draft's version passes.
    const stale = await blocks.apply({ set: { Header: { title: "x" } }, ifMatch: { Header: null } }).catch((e) => e);
    expect(stale).toBeInstanceOf(RpcError);
    expect((stale as RpcError).code).toBe(CONFLICT);
    // The editor asks the person from this (web/editor/store.tsx `ConflictData`).
    const theirs = { block: { __resolveType: "site/sections/Header.tsx", title: "Hello" }, version: saved.versions.Header!, editor: null };
    expect((stale as RpcError).data).toEqual({ entries: { Header: { expected: null, actual: saved.versions.Header! } }, draft: { Header: theirs } });
    await blocks.apply({ set: { Header: { __resolveType: "site/sections/Header.tsx", title: "Hello 2" } }, ifMatch: { Header: saved.versions.Header! } });

    // A discard names the version the person saw: a file that changed since stays.
    const refused = await blocks.discard(["Header"], { Header: saved.versions.Header! }).catch((e) => e);
    expect((refused as RpcError).code).toBe(CONFLICT);
    expect(read("Header.json")).toContain("Hello 2");

    await blocks.discard(["Header"], { Header: (await blocks.changes()).changes.Header!.version });
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(readdirSync(join(root, ".deco"))).toEqual(["blocks"]); // no temporary file left
  });

  test("a save over a block that a new commit changed is a conflict (ifLive)", async () => {
    const blocks = new LocalBlocks(root);
    const start = git("rev-parse", "HEAD").trim();
    const live = (await blocks.index()).entries.Header!.version;
    const mine = { __resolveType: "site/sections/Header.tsx", title: "Mine" };
    writeFileSync(join(dir(), "Header.json"), '{"__resolveType":"site/sections/Header.tsx","title":"Pulled"}');
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "pulled");
    const refused = await blocks.apply({ set: { Header: mine }, ifMatch: { Header: null }, ifLive: { Header: live } }).catch((e) => e);
    expect((refused as RpcError).code).toBe(CONFLICT);
    expect((refused as RpcError).data).toEqual({ entries: { Header: { expected: null, actual: null } }, draft: { Header: null } });
    expect(read("Header.json")).toContain("Pulled");
    const now = (await blocks.index()).entries.Header!.version;
    await blocks.apply({ set: { Header: mine }, ifMatch: { Header: null }, ifLive: { Header: now } });
    expect(read("Header.json")).toContain("Mine");
    git("reset", "-q", "--hard", start);
  });

  test("a new page is a new file; deleting and discarding it and a committed block", async () => {
    const blocks = new LocalBlocks(root);
    const r = await blocks.apply({ set: { "pages-New%20Page-9": { ...PAGE, path: "/new" } }, ifMatch: { "pages-New%20Page-9": null } });
    expect(read("pages-New%2520Page-9.json")).toBe(pretty({ ...PAGE, path: "/new" }));
    expect((await blocks.changes()).changes["pages-New%20Page-9"]).toEqual({ kind: "set", version: r.versions["pages-New%20Page-9"]!, baseVersion: null });
    await blocks.discard(["pages-New%20Page-9"]);
    expect(existsSync(join(dir(), "pages-New%2520Page-9.json"))).toBe(false);

    const del = await blocks.apply({ delete: ["pages-home"], ifMatch: { "pages-home": null } });
    expect(del.versions["pages-home"]).toBe(TOMBSTONE);
    const index = await blocks.index();
    expect(index.entries["pages-home"]).toBeUndefined();
    expect(index.draft["pages-home"]).toEqual({ operation: "delete", version: TOMBSTONE, editor: null });
    await blocks.discard(["pages-home"]);
    expect(read("pages-home.json")).toBe(pretty(PAGE));
    expect(git("status", "--porcelain").trim()).toBe("");
  });
});

describe("the local server", () => {
  const make = () => localApp({ siteDir: root, previewUrl: "http://localhost:1", port: 8799, previewMode: "reload", distDir: join(root, "no-dist") });
  const ok = { host: "localhost:8799" };

  test("slug of the checkout folder", () => expect(siteSlug("/x/My Site_1/")).toBe("my-site-1"));

  /** A CMS tool, as web/standalone.tsx calls it. */
  const tool = (app: ReturnType<typeof make>["app"], site: string, name: string, args: unknown, origin: string | null = "http://localhost:8799") =>
    app.request(`/api/local/${site}/tools/${name}`, {
      method: "POST",
      headers: { ...ok, "content-type": "application/json", ...(origin ? { origin } : {}) },
      body: JSON.stringify(args),
    });
  type Result = { isError: boolean; structuredContent: Record<string, unknown> };

  test("refuses another Host and a write from another origin", async () => {
    const { app, site } = make();
    expect((await app.request("/api/me", { headers: { host: "evil.example:8799" } })).status).toBe(403);
    expect((await app.request("/decofile", { headers: { host: "evil.example" } })).status).toBe(403);
    const index = (origin: string | null) => tool(app, site, "content_rpc", { draft: "local-worktree", calls: [{ method: "cms.index" }] }, origin);
    expect((await index("http://evil.example")).status).toBe(403);
    expect((await index(null)).status).toBe(403);
    const good = await index("http://localhost:8799");
    expect(good.status).toBe(200);
    const out = (await good.json()) as Result;
    expect(out.isError).toBe(false);
    expect((out.structuredContent.results as Array<{ result: { entries: object } }>)[0]!.result.entries).toHaveProperty("Header");
  });

  test("one site, one draft, no publish", async () => {
    const { app, site } = make();
    const get = (path: string) => app.request(path, { headers: ok });
    expect(await (await get("/api/local/sites")).json()).toEqual({ sites: [{ id: site, title: expect.any(String), icon: null, site }] });
    expect((await get("/api/local/other/access")).status).toBe(404);
    const drafts = (await (await tool(app, site, "list_drafts", {})).json()) as Result;
    expect((drafts.structuredContent.drafts as Array<{ name: string }>).map((d) => d.name)).toEqual(["local-worktree"]);
    const draft = (await (await tool(app, site, "get_draft", { draft: "local-worktree" })).json()) as Result;
    expect(draft.structuredContent.pointer).toBeNull();
    expect(draft.structuredContent.previewUrl).toMatch(/^http:\/\/localhost:1\/\?__rev=[0-9a-f]+$/);
    expect((await tool(app, site, "get_draft", { draft: "someone-else" })).status).toBe(404);
    const created = (await (await tool(app, site, "create_draft", { draft: "local-abc123" })).json()) as Result;
    expect(created.structuredContent).toMatchObject({ name: "local-worktree", created: false });
    for (const [name, args, code] of [
      ["publish", { draft: "local-worktree" }, "local_no_publish"],
      ["list_releases", {}, "local_no_releases"],
      ["delete_draft", { draft: "local-worktree" }, "local_one_draft"],
      ["update_site_settings", { productionUrl: null }, "local_settings"],
      ["watch_site", {}, "local_no_watch"],
    ] as const) {
      const r = await tool(app, site, name, args);
      expect(r.status).toBe(409);
      expect(((await r.json()) as Result).structuredContent).toMatchObject({ status: 409, code });
    }
    expect((await tool(app, site, "no_such_tool", {})).status).toBe(404);
    expect((await tool(app, site, "get_draft", {})).status).toBe(400);
    expect(Object.keys((await (await get("/decofile")).json()) as object).sort()).toEqual(["Header", "pages-Category%20Page-1", "pages-home"]);
  });

  test("a blog post saves as a block file, and the review shows both sides", async () => {
    const { app, site } = make();
    const name = "collections/blog/posts/abc123";
    const body = { name, __resolveType: "blog/loaders/Blogpost.ts", post: { title: "Hello", slug: "hello", content: "" } };
    const rpc = async (calls: unknown[]) => ((await (await tool(app, site, "content_rpc", { draft: "local-worktree", calls })).json()) as Result).structuredContent.results as Array<{ result?: Record<string, unknown>; error?: { code: number } }>;
    const [applied, changes, resource] = await rpc([{ method: "blocks.apply", params: { set: { [name]: body }, ifMatch: { [name]: null } } }, { method: "changes.list" }, { method: "cms.draft" }]);
    expect(applied!.error).toBeUndefined();
    expect(read("collections%2Fblog%2Fposts%2Fabc123.json")).toBe(pretty(body));
    expect((changes!.result!.changes as Record<string, unknown>)[name]).toMatchObject({ kind: "set", baseVersion: null });
    expect(resource!.result!.name).toBe("local-worktree");
    const [index] = await rpc([{ method: "cms.index" }]);
    expect((index!.result!.entries as Record<string, { meta?: { type?: string } }>)[name]!.meta?.type).toBe("blog/loaders/Blogpost.ts");
    const [sides] = await rpc([{ method: "changes.get", params: { names: [name] } }]);
    expect((sides!.result!.entries as Record<string, unknown>)[name]).toMatchObject({ kind: "set", before: null, after: body, baseVersion: null });
    const [unknown] = await rpc([{ method: "blocks.rename", params: {} }]);
    expect(unknown!.error!.code).toBe(-32601);
    await rpc([{ method: "changes.discard", params: { names: [name] } }]);
    expect(existsSync(join(dir(), "collections%2Fblog%2Fposts%2Fabc123.json"))).toBe(false);
    expect(git("status", "--porcelain").trim()).toBe("");
  });
});
