// Where a dragged row goes, and when a list that changed is still the same list (web/studio/lib/grip-sort.tsx).
import { describe, expect, test } from "bun:test";
import { dropIndex, samePlaces } from "../web/studio/lib/grip-sort";

describe("dropIndex", () => {
  const tops = [0, 60, 120, 320];
  const sizes = [60, 60, 200, 60];
  const go = (from: number, at: number) => dropIndex(tops, sizes, from, at);
  test("a row takes the place of each row whose middle it passes", () => {
    expect([go(0, 0), go(0, 29), go(0, 31), go(0, 159), go(0, 161), go(0, 320)]).toEqual([0, 0, 1, 1, 2, 3]);
    expect([go(3, 320), go(3, 221), go(3, 219), go(3, 89), go(3, -8)]).toEqual([3, 3, 2, 1, 0]);
  });
});

describe("samePlaces", () => {
  const [a, b, c] = [{ t: "a" }, { t: "b" }, { t: "c" }];
  test("the content of an item can change", () => {
    expect(samePlaces([a, b, c], [a, { t: "b2" }, c])).toBe(true);
    expect(samePlaces([a, b, c], structuredClone([a, b, c]))).toBe(true);
    // Two items that are equal.
    expect(samePlaces([a, { ...a }, c], structuredClone([a, a, c]))).toBe(true);
  });
  test("an item that is new, gone or in another place is another list", () => {
    expect(samePlaces([a, b, c], [a, b])).toBe(false);
    expect(samePlaces([a, b, c], [b, a, c])).toBe(false);
    expect(samePlaces([a, b, c], [{ t: "new" }, a, b])).toBe(false);
  });
});
