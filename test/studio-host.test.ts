import { describe, expect, test } from "bun:test";
import { initialView, isStudioHost } from "../web/studio-host";

describe("isStudioHost", () => {
  test("Studio host name", () => {
    expect(isStudioHost({ name: "Studio" })).toBe(true);
    expect(isStudioHost({ name: "deco Studio" })).toBe(true);
  });
  test("hostContext.project", () => expect(isStudioHost(undefined, { project: { id: "p" } })).toBe(true));
  test("other hosts", () => {
    expect(isStudioHost({ name: "Claude" }, {})).toBe(false);
    expect(isStudioHost(undefined, undefined)).toBe(false);
    expect(isStudioHost({ name: "Studio Code" })).toBe(false);
  });
});

describe("initialView", () => {
  const s = ["editor", "content"] as const;
  test("first valid hint wins", () => expect(initialView(s, undefined, "nope", "content")).toBe("content"));
  test("none", () => expect(initialView(s, 1, null)).toBeUndefined());
});
