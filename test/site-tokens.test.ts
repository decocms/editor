import { describe, expect, test } from "bun:test";
import { cmsRouteAllowed } from "../src/studio";

describe("site tokens", () => {
  test("only the list passes; issuing is refused", () => {
    expect(cmsRouteAllowed("GET", "site-tokens")).toBe(true);
    expect(cmsRouteAllowed("POST", "site-tokens")).toBe(false);
  });
});
