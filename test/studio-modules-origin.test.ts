import { describe, expect, test } from "bun:test";
import { editorOrigin, studioModulesOrigin } from "../web/studio-modules-origin";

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

describe("editorOrigin", () => {
  test("a link goes to the editor's own address, from a page of its own or from a host's frame", () => {
    for (const own of ["https://editor.decocms.com", "https://x-editor.example.workers.dev", "http://127.0.0.1:8798"]) {
      expect(editorOrigin(doc(null), own)).toBe(own);
      expect(editorOrigin(doc(own), "null")).toBe(own);
      expect(editorOrigin(doc(own), "https://label.apps.example.com")).toBe(own);
    }
    expect(editorOrigin(doc(null), "null")).toBe("https://editor.decocms.com");
  });
});
