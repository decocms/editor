// The sections list's "missing required field" warning: a shared block whose body isn't loaded is an index stub, so its
// fields are unknown, not empty. The list loads a body only when its section opens.
import { describe, expect, test } from "bun:test";
import { decofileWithStubs } from "../web/editor/cms";
import { parseSections } from "../web/studio/components/sections-editor/parse-sections";
import { sectionHasMissingRequiredField } from "../web/studio/components/sections-editor/section-required-status";
import type { RawSection } from "../web/studio/components/sections-editor/section-types";

const BANNER = "site/sections/Banner.tsx";
const LAZY = "website/sections/Rendering/Lazy.tsx";

const meta = {
  blocksMajor: 8,
  manifest: { blocks: { sections: { [BANNER]: { $ref: "#/definitions/Banner" }, [LAZY]: { $ref: "#/definitions/Lazy" } } } },
  schema: {
    definitions: {
      Banner: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
      Lazy: { type: "object", required: ["section"], properties: { section: { type: "object" } } },
    },
  },
} as never;

const index = {
  entries: {
    "Shared banner": { version: "1", meta: { type: BANNER } },
    "Shared lazy": { version: "1", meta: { type: LAZY, refs: ["Shared banner"] } },
    "Shared alias": { version: "1", meta: { type: "Shared banner", refs: ["Shared banner"] } },
  },
};

const ref = (name: string): RawSection => ({ __resolveType: name });
const lazy = (section: RawSection): RawSection => ({ __resolveType: LAZY, section });
const hidden = (value: RawSection): RawSection =>
  ({ __resolveType: "multivariate", variants: [{ rule: { __resolveType: "never" }, value: { __resolveType: "lazy", value } }] }) as RawSection;

/** Whether the row of `raw` warns, with only `bodies` loaded. */
function warns(raw: RawSection, bodies: Record<string, unknown> = {}): boolean {
  const blocks = Object.fromEntries(Object.entries(bodies).map(([name, body]) => [name, { body }]));
  const decofile = decofileWithStubs(Object.keys(index.entries), blocks, index);
  return sectionHasMissingRequiredField(raw, parseSections([raw], decofile, true, meta)[0], decofile, meta);
}

const complete = { __resolveType: BANNER, name: "Shared banner", title: "Summer" };
const empty = { __resolveType: BANNER, name: "Shared banner", title: "" };

describe("a shared block that is not loaded", () => {
  test("does not warn", () => {
    expect(warns(ref("Shared banner"))).toBe(false);
  });
  test("does not warn behind a lazy wrapper", () => {
    expect(warns(lazy(ref("Shared banner")))).toBe(false);
  });
  test("does not warn when the block is itself a lazy wrapper", () => {
    expect(warns(ref("Shared lazy"))).toBe(false);
  });
  test("does not warn in a hidden section", () => {
    expect(warns(hidden(ref("Shared banner")))).toBe(false);
  });
  test("does not warn behind another shared block, loaded or not", () => {
    expect(warns(ref("Shared alias"))).toBe(false);
    expect(warns(ref("Shared alias"), { "Shared alias": { __resolveType: "Shared banner" } })).toBe(false);
  });
});

describe("a loaded shared block", () => {
  test("does not warn when its required fields have values", () => {
    expect(warns(ref("Shared banner"), { "Shared banner": complete })).toBe(false);
    expect(warns(lazy(ref("Shared banner")), { "Shared banner": complete })).toBe(false);
  });
  test("warns when a required field is empty", () => {
    expect(warns(ref("Shared banner"), { "Shared banner": empty })).toBe(true);
    expect(warns(lazy(ref("Shared banner")), { "Shared banner": empty })).toBe(true);
    expect(warns(hidden(ref("Shared banner")), { "Shared banner": empty })).toBe(true);
  });
});

describe("an inline section", () => {
  test("warns only when a required field is empty", () => {
    expect(warns({ __resolveType: BANNER })).toBe(true);
    expect(warns(lazy({ __resolveType: BANNER, title: " " }))).toBe(true);
    expect(warns({ __resolveType: BANNER, title: "Summer" } as RawSection)).toBe(false);
  });
});

describe("decofileWithStubs", () => {
  test("gives loaded bodies as they are, and marks the rest", () => {
    const d = decofileWithStubs(["Shared banner", "Shared lazy"], { "Shared banner": { body: complete } }, index);
    expect(d["Shared banner"]).toBe(complete);
    expect(d["Shared lazy"]).toEqual({ __indexStub: true, __resolveType: LAZY, __indexRefs: ["Shared banner"] });
  });
});
