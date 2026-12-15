import { describe, expect, test } from "bun:test";
import { initialView, isStudioHost, showsSelector } from "../web/studio-host";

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

describe("showsSelector", () => {
  test("hidden in Studio, which gives the org and the project", () => expect(showsSelector(isStudioHost({ name: "Studio" }))).toBe(false));
  test("shown in deco.chat and other hosts", () => {
    expect(showsSelector(isStudioHost({ name: "deco.chat" }))).toBe(true);
    expect(showsSelector(isStudioHost(undefined))).toBe(true);
  });
});
