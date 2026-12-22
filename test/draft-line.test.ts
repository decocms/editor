import { describe, expect, test } from "bun:test";
import { draftLine } from "../web/editor/draft-bar";
import type { DraftRow } from "../web/editor/cms";

const people = new Map([["u_1", { name: "Marina Souza", email: "marina@deco.cx", image: null }]]);
const today = new Date().toISOString();
const draft = (createdBy: string, extra: Partial<DraftRow> = {}) => ({ name: "sites-vqubrrpi", slug: "s", createdBy, via: "editor", createdAt: today, ...extra }) as DraftRow;

describe("drafts menu line", () => {
  test("starts with who made the draft", () => {
    expect(draftLine(draft("u_1"), people)).toBe("Marina Souza · Editor · today");
  });
  test("an unknown or missing author is left out, never shown raw", () => {
    expect(draftLine(draft("u_gone"), people)).toBe("Editor · today");
    expect(draftLine(draft(""), people)).toBe("Editor · today");
    expect(draftLine(draft("u_1"), new Map())).toBe("Editor · today");
  });
  test("the preview host and extras come last", () => {
    expect(draftLine(draft("u_1", { previewServerUrl: "https://pr-12.deco.site" }), people, null, "Saving…")).toBe("Marina Souza · Editor · today · pr-12.deco.site · Saving…");
  });
});
