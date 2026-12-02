import { describe, expect, test } from "bun:test";
import { cmsRouteAllowed } from "../src/studio";
import { tokenError } from "../web/editor/site-tokens";

describe("site tokens", () => {
  test("only the list passes; issuing is refused", () => {
    expect(cmsRouteAllowed("GET", "site-tokens")).toBe(true);
    expect(cmsRouteAllowed("POST", "site-tokens")).toBe(false);
  });
  test("errors from Studio", () => {
    expect(tokenError(403, { error: "forbidden" })).toContain("can't see");
    expect(tokenError(503, null)).toContain("not set up");
    expect(tokenError(404, { error: "site not found" })).toBe("site not found");
    expect(tokenError(500, null)).toBe("deco Studio answered 500.");
  });
});
