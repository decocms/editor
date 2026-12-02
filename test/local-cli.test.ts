import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localApp } from "../src/local";
import { CliError, findSite, listen, parseArgs } from "../src/local-cli";

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "local-cli-"));
  mkdirSync(join(root, "site", ".deco", "blocks"), { recursive: true });
  mkdirSync(join(root, "other"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("arguments", () => {
  test("defaults", () => {
    expect(parseArgs([], {})).toEqual({ site: null, previewUrl: "http://localhost:8000", port: 8799, previewMode: "auto", open: true, help: false, version: false });
  });
  test("the site folder: first argument, --site, then the environment", () => {
    expect(parseArgs(["/a"], { EDITOR_SITE_DIR: "/env" }).site).toBe("/a");
    expect(parseArgs(["--site", "/b"], {}).site).toBe("/b");
    expect(parseArgs(["--site=/c", "--no-open"], {})).toMatchObject({ site: "/c", open: false });
    expect(parseArgs([], { EDITOR_SITE_DIR: "/env" }).site).toBe("/env");
  });
  test("a flag wins over the environment", () => {
    const env = { EDITOR_PORT: "9000", EDITOR_PREVIEW_URL: "http://localhost:9001/x", EDITOR_PREVIEW_MODE: "reload" };
    expect(parseArgs([], env)).toMatchObject({ port: 9000, previewUrl: "http://localhost:9001", previewMode: "reload" });
    expect(parseArgs(["--port", "9100", "--preview=http://127.0.0.1:9101"], env)).toMatchObject({ port: 9100, previewUrl: "http://127.0.0.1:9101" });
  });
  test("bad input is an error with a message", () => {
    for (const argv of [["--nope"], ["/a", "/b"], ["/a", "--site", "/b"], ["--site"], ["--port", "0"], ["--port", "x"], ["--preview", "ftp://x"], ["--preview", "nope"]])
      expect(() => parseArgs(argv, {})).toThrow(CliError);
  });
});

describe("the site folder", () => {
  test("the given folder, or the current one", async () => {
    expect(await findSite(join(root, "site"), root)).toBe(join(root, "site"));
    expect(await findSite("site", root)).toBe(join(root, "site"));
    expect(await findSite(null, join(root, "site"))).toBe(join(root, "site"));
  });
  test("a folder without .deco/blocks is refused", async () => {
    await expect(findSite(null, root)).rejects.toThrow(/current folder is not a deco site/);
    await expect(findSite(join(root, "other"), root)).rejects.toThrow(/has no \.deco\/blocks/);
    await expect(findSite(join(root, "missing"), root)).rejects.toThrow(/does not exist/);
  });
});

describe("the server", () => {
  const config = (port: number) => ({ siteDir: join(root, "site"), previewUrl: "http://localhost:1", port, previewMode: "reload" as const, distDir: join(root, "no-dist") });

  test("a port in use moves to the next one", () => {
    const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("other") });
    const started = listen(config(taken.port!));
    try {
      expect(started.port).toBeGreaterThan(taken.port!);
    } finally {
      started.stop();
      taken.stop(true);
    }
  });

  test("serves the app from the bytes it was given", async () => {
    const assets = new Map([
      ["/index.html", new Blob(["<html><head></head></html>"])],
      ["/app.js", new Blob(["x".repeat(10)]).slice(2, 5)],
    ]);
    const { app } = localApp({ ...config(8799), assets });
    const get = (path: string) => app.request(path, { headers: { host: "localhost:8799" } });
    const js = await get("/app.js");
    expect([js.status, js.headers.get("content-type"), await js.text()]).toEqual([200, "text/javascript; charset=utf-8", "xxx"]);
    expect((await get("/missing.js")).status).toBe(404);
    expect(await (await get("/local/site")).text()).toContain('<meta name="editor-backend" content="local">');
  });
});
