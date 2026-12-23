import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { draftLine, draftVia, ViaPill } from "../web/editor/draft-bar";
import type { DraftRow } from "../web/editor/cms";

const people = new Map([["u_1", { name: "Marina Souza", email: "marina@deco.cx", image: null }]]);
const today = new Date().toISOString();
const draft = (createdBy: string, extra: Partial<DraftRow> = {}) => ({ name: "sites-vqubrrpi", slug: "s", createdBy, via: "editor", createdAt: today, ...extra }) as DraftRow;

describe("drafts menu line", () => {
  test("the line under the name starts with who made the draft, then when", () => {
    expect(draftLine(draft("u_1"), people)).toBe("Marina Souza · today");
  });
  test("an unknown or missing author is left out, never shown raw", () => {
    expect(draftLine(draft("u_gone"), people)).toBe("today");
    expect(draftLine(draft(""), people)).toBe("today");
    expect(draftLine(draft("u_1"), new Map())).toBe("today");
  });
  test("where it was made goes beside the name, not in the line", () => {
    expect(draftVia(draft("u_1"))).toBe("Editor");
    expect(draftVia(draft("u_1", { via: "cli" }))).toBe("CLI");
    expect(draftVia(draft("u_1", { via: "other" }))).toBe("other");
  });
  test("the origin shows as a small muted pill", () => {
    const html = renderToStaticMarkup(<ViaPill draft={draft("u_1", { via: "cli" })} />);
    expect(html).toContain(">CLI<");
    expect(html).toContain("rounded-full");
    expect(html).toContain("bg-muted");
  });
  test("the preview host and extras come last", () => {
    expect(draftLine(draft("u_1", { previewServerUrl: "https://pr-12.deco.site" }), people, null, "Saving…")).toBe("Marina Souza · today · pr-12.deco.site · Saving…");
  });
});
