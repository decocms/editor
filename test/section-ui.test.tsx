// The section frame of the editor: one order for every section body (error → loading → empty → content), a draft
// that is being created never reads as "no draft", and the Releases timeline groups by day with the live one apart.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SectionBody, sectionPhase } from "../web/editor/ui/section";
import { draftStatusOf } from "../web/editor/store";
import { releaseTimeline } from "../web/editor/releases";
import type { Release } from "../src/studio";

const render = (props: Parameters<typeof SectionBody>[0]) => renderToStaticMarkup(<SectionBody {...props} />);
const EMPTY = <p>EMPTY</p>;

describe("SectionBody", () => {
  test("error comes before loading, empty and content", () => {
    const html = render({ error: "boom", loading: true, empty: EMPTY, skeleton: <p>SKELETON</p>, children: <p>LIST</p> });
    expect(html).toContain('data-phase="error"');
    expect(html).toContain("boom");
    expect(html).not.toContain("SKELETON");
    expect(html).not.toContain("EMPTY");
    expect(html).not.toContain("LIST");
  });
  test("loading shows the skeleton, never the empty state", () => {
    const html = render({ loading: true, empty: EMPTY, skeleton: <p>SKELETON</p>, children: <p>LIST</p> });
    expect(html).toContain("SKELETON");
    expect(html).not.toContain("EMPTY");
    expect(html).not.toContain("LIST");
  });
  test("loading without a skeleton shows a list skeleton", () => {
    expect(render({ loading: true, empty: EMPTY })).toContain('aria-busy="true"');
  });
  test("empty only after loading, and only when there is nothing", () => {
    expect(render({ loading: false, empty: EMPTY, children: <p>LIST</p> })).toContain("EMPTY");
    const html = render({ loading: false, empty: false, children: <p>LIST</p> });
    expect(html).toContain("LIST");
    expect(html).not.toContain("EMPTY");
  });
  test("sectionPhase", () => {
    expect(sectionPhase({ error: "x", loading: true, empty: true })).toBe("error");
    expect(sectionPhase({ loading: true, empty: true })).toBe("loading");
    expect(sectionPhase({ empty: true })).toBe("empty");
    expect(sectionPhase({ empty: false })).toBe("content");
  });
});

describe("draftStatus", () => {
  test("loading until the first draft choice ends", () => {
    expect(draftStatusOf({ picked: false, creating: false, draft: null })).toBe("loading");
  });
  test("creating is never none, so no section shows an empty state while a draft is made", () => {
    const status = draftStatusOf({ picked: true, creating: true, draft: null });
    expect(status).toBe("creating");
    // What the sections do with it: a skeleton, not the empty state.
    const html = render({ loading: status === "creating" || status === "loading", empty: EMPTY });
    expect(html).not.toContain("EMPTY");
  });
  test("none only when nothing is being created", () => {
    expect(draftStatusOf({ picked: true, creating: false, draft: null })).toBe("none");
  });
  test("ready with a draft", () => {
    expect(draftStatusOf({ picked: true, creating: false, draft: { name: "a" } })).toBe("ready");
    expect(draftStatusOf({ picked: true, creating: true, draft: { name: "a" } })).toBe("ready");
  });
});

describe("releaseTimeline", () => {
  const rel = (id: string, at?: string): Release => ({ id, status: "listed", ...(at ? { meta: { previous: null, author: "a", via: "studio", message: id, publishedAt: at } } : {}) });
  test("live apart, others by day in order, undated last", () => {
    const rows = [rel("c", "2026-12-01T15:00:00"), rel("b", "2026-12-01T10:00:00"), rel("a", "2026-11-30T09:00:00"), rel("x")];
    const t = releaseTimeline(rows, "b");
    expect(t.live?.id).toBe("b");
    expect(t.days.map((d) => [d.day, d.items.map((r) => r.id)])).toEqual([
      ["2026-12-01", ["c"]],
      ["2026-11-30", ["a"]],
      [null, ["x"]],
    ]);
  });
  test("no live release in the page", () => {
    expect(releaseTimeline([rel("a", "2026-12-01T10:00:00")], "zzz").live).toBeNull();
  });
});

describe("no schema", () => {
  test("schemaStatusOf: unknown until read, then present or missing", async () => {
    const { schemaStatusOf } = await import("../web/editor/store");
    expect(schemaStatusOf({ read: false, meta: null })).toBe("unknown");
    expect(schemaStatusOf({ read: true, meta: null })).toBe("missing");
    expect(schemaStatusOf({ read: true, meta: {} })).toBe("present");
  });
  test("NoSchema says so, names the command and links the docs", async () => {
    const { NoSchema, SCHEMA_DOCS_URL } = await import("../web/editor/empty");
    const html = renderToStaticMarkup(<NoSchema />);
    expect(html).toContain("no schema yet");
    expect(html).toContain("deco schema push");
    expect(html).toContain(SCHEMA_DOCS_URL);
  });
  test("every schema-dependent section is gated", async () => {
    const { SCHEMA_SECTIONS } = await import("../web/editor");
    for (const s of ["editor", "content", "experiments", "calendar", "blog"] as const) expect(SCHEMA_SECTIONS.has(s)).toBe(true);
    for (const s of ["releases", "assets", "monitoring", "hosting", "settings"] as const) expect(SCHEMA_SECTIONS.has(s)).toBe(false);
  });
});
