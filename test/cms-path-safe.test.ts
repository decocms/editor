import { describe, expect, test } from "bun:test";
import { cmsPathSafe, cmsRouteAllowed } from "../src/studio";

describe("cmsPathSafe (path traversal into another site's object)", () => {
  test("refuses backslash and dot segments", () => {
    for (const p of [
      "drafts/..\\..\\victim\\drafts\\x/publish",
      "drafts/../../victim/drafts/x/publish",
      "drafts/%2e%2e/rpc",
      "drafts/%2E%2E/rpc",
      "drafts/./rpc",
      "drafts/a%5c..%5cb/rpc",
      "releases/..\\..\\victim\\releases\\r/rollback",
    ]) {
      expect(cmsPathSafe(p)).toBe(false);
    }
    expect(cmsRouteAllowed("POST", "drafts/..\\..\\victim\\drafts\\x/publish")).toBe(false);
    expect(cmsRouteAllowed("PATCH", "drafts/..\\..\\rpc")).toBe(false);
    expect(cmsPathSafe("drafts", "?a=\\")).toBe(false);
  });
  test("accepts normal paths", () => {
    for (const p of ["drafts", "drafts/gimenes-a1b2c3/rpc", "drafts/blog-draft-x.y_z~1/publish", "releases/fe5dbd4a1510-abc/rollback", "drafts/a%2Fb"]) {
      expect(cmsPathSafe(p)).toBe(true);
    }
    expect(cmsRouteAllowed("POST", "drafts/gimenes-a1b2c3/publish")).toBe(true);
  });
});
