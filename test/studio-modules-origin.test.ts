import { describe, expect, test } from "bun:test";
import { studioModulesOrigin } from "../web/studio-modules-origin";

const doc = (content: string | null) => ({ querySelector: () => (content === null ? null : { getAttribute: () => content }) }) as never;

describe("studioModulesOrigin", () => {
  test("the standalone SPA uses its own origin", () => {
    expect(studioModulesOrigin(doc(null), "https://editor.decocms.com")).toBe("https://editor.decocms.com");
  });
  test("inside Studio's sandboxed iframe (origin \"null\") it uses the origin the Worker wrote into the page", () => {
    expect(studioModulesOrigin(doc("https://editor.decocms.com"), "null")).toBe("https://editor.decocms.com");
  });
  test("with no usable origin it is null instead of throwing", () => {
    expect(studioModulesOrigin(doc(null), "null")).toBeNull();
    expect(studioModulesOrigin(doc("javascript:alert(1)"), "null")).toBeNull();
  });
});
