import { describe, expect, test } from "bun:test";
import { indexRows, pickRows } from "../web/editor/entry-list";

const rows = Array.from({ length: 3000 }, (_, i) => ({ name: `Page ${i}`, path: `/p/${i}`, changed: i % 1000 === 999 }));
const index = indexRows(rows, (r) => `${r.name}\n${r.path}`, (r) => r.changed);

describe("entries column slicing", () => {
  test("no query: changed first, then the first rows, capped", () => {
    const { shown, total } = pickRows(index, "", 50);
    expect(total).toBe(3000);
    expect(shown).toHaveLength(50);
    expect(shown.slice(0, 3).map((r) => r.name)).toEqual(["Page 999", "Page 1999", "Page 2999"]);
    expect(shown[3]!.name).toBe("Page 0");
  });

  test("query: searches every row, case-insensitive, caps what it renders", () => {
    const { shown, total } = pickRows(index, "  PAGE 12 ", 5);
    expect(total).toBe(111); // 12, 120-129, 1200-1299
    expect(shown).toHaveLength(5);
    expect(shown.every((r) => r.name.toLowerCase().includes("page 12"))).toBe(true);
    expect(pickRows(index, "/p/2999", 50).shown.map((r) => r.name)).toEqual(["Page 2999"]);
    expect(pickRows(index, "nope", 50)).toEqual({ shown: [], total: 0 });
  });
});
