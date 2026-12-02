import { describe, expect, test } from "bun:test";
import { tokenError } from "../web/editor/site-tokens";

describe("site token errors", () => {
  test("a refusal from Studio says who can issue", () => {
    expect(tokenError(403, { error: "forbidden" })).toContain("owner or admin");
  });
  test("an unconfigured Studio is named", () => {
    expect(tokenError(503, { error: "site tokens not configured" })).toContain("not set up");
  });
  test("other answers keep Studio's text, else the status", () => {
    expect(tokenError(404, { error: "site not found" })).toBe("site not found");
    expect(tokenError(500, null)).toBe("deco Studio answered 500.");
  });
});
