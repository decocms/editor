// The shared segmented control and the header slot for a section's views (Monitoring and Calendar use both).
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { safeStorage, typingIn } from "../web/editor/ui/segmented";
import { SectionHeader } from "../web/editor/ui/section";
import { Segmented } from "../web/editor/ui/segmented";

describe("SectionHeader views", () => {
  test("the views come before the actions, on the right", () => {
    const html = renderToStaticMarkup(<SectionHeader title="T" description="D" views={<Segmented label="Views" value="a" onChange={() => {}} options={[["a", "A"], ["b", "B"]]} />} actions={<button type="button">New</button>} />);
    expect(html.indexOf('aria-label="Views"')).toBeLessThan(html.indexOf(">New<"));
    expect(html).toContain('aria-pressed="true"');
  });
});

describe("safeStorage", () => {
  test("does not throw when storage throws", () => {
    const orig = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("denied"); } });
    try {
      expect(safeStorage.get("k")).toBeNull();
      expect(() => safeStorage.set("k", "v")).not.toThrow();
    } finally {
      if (orig) Object.defineProperty(globalThis, "localStorage", orig);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});

describe("typingIn", () => {
  test("a non-element target is not a field", () => expect(typingIn(null)).toBe(false));
  test("an input is a field", () => expect(typingIn({ closest: (s: string) => (s.includes("input") ? {} : null) } as unknown as EventTarget)).toBe(true));
});
