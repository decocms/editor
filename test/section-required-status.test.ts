// The sections list's "missing required field" warning. A shared block whose body isn't loaded is an index stub: its
// fields are unknown, not empty, so it does not warn. The list loads the bodies it needs in the background.
import { describe, expect, test } from "bun:test";
import { CmsClient, decofileWithStubs } from "../web/editor/cms";
import { LIST_BATCH, LIST_BYTES, loadListBlocks, newListLoad } from "../web/editor/list-blocks";
import { parseSections } from "../web/studio/components/sections-editor/parse-sections";
import { sectionHasMissingRequiredField } from "../web/studio/components/sections-editor/section-required-status";
import type { RawSection } from "../web/studio/components/sections-editor/section-types";

const BANNER = "site/sections/Banner.tsx";
const PLAIN = "site/sections/Plain.tsx";
const LAZY = "website/sections/Rendering/Lazy.tsx";

const meta = {
  blocksMajor: 8,
  manifest: { blocks: { sections: { [BANNER]: { $ref: "#/definitions/Banner" }, [PLAIN]: { $ref: "#/definitions/Plain" }, [LAZY]: { $ref: "#/definitions/Lazy" } } } },
  schema: {
    definitions: {
      Banner: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
      Plain: { type: "object", properties: { title: { type: "string" } } },
      Lazy: { type: "object", required: ["section"], properties: { section: { type: "object" } } },
    },
  },
} as never;

const index = {
  entries: {
    "Shared banner": { version: "1", meta: { type: BANNER } },
    "Shared lazy": { version: "1", meta: { type: LAZY, refs: ["Shared banner"] } },
    "Shared alias": { version: "1", meta: { type: "Shared banner", refs: ["Shared banner"] } },
    "Shared plain": { version: "1", meta: { type: PLAIN } },
    "Shared test": { version: "1", meta: { type: "multivariate", refs: ["Shared banner"] } },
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
const alias = { __resolveType: "Shared banner" };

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
    expect(warns(ref("Shared alias"), { "Shared alias": alias })).toBe(false);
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
  test("is followed through another shared block and a lazy wrapper inside one", () => {
    expect(warns(ref("Shared alias"), { "Shared alias": alias, "Shared banner": empty })).toBe(true);
    expect(warns(ref("Shared alias"), { "Shared alias": alias, "Shared banner": complete })).toBe(false);
    expect(warns(ref("Shared lazy"), { "Shared lazy": lazy(ref("Shared banner")), "Shared banner": empty })).toBe(true);
  });
  test("a value set on the reference fills the field, as in the runtime", () => {
    expect(warns({ ...ref("Shared banner"), title: "Here" } as RawSection, { "Shared banner": empty })).toBe(false);
  });
  test("blocks that point to each other do not warn and end", () => {
    expect(warns(ref("Shared alias"), { "Shared alias": alias, "Shared banner": ref("Shared alias") })).toBe(false);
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

/** The list of `rows`, open on a draft whose CMS answers `bodies`: a pass after each answer, as `useListBlocks` does.
 * `requests` has the names of each request to the backend. */
function openList(rows: RawSection[], bodies: Record<string, unknown>, { fail = false, entries = index.entries as Record<string, { version: string; meta: { type: string } }> } = {}) {
  let idx = { entries };
  const names = Object.keys(entries);
  const requests: string[][] = [];
  const client = new CmsClient(async (_tool, args) => {
    const calls = args.calls as Array<{ params: { names: string[] } }>;
    requests.push(calls.flatMap((c) => c.params.names));
    if (fail) return { status: 503, body: { error: "down" } };
    const found = (c: (typeof calls)[number]) => c.params.names.filter((n) => bodies[n]);
    return { status: 200, body: { results: calls.map((c) => ({ result: { blocks: Object.fromEntries(found(c).map((n) => [n, bodies[n]])), versions: {} } })) } };
  });
  const state = newListLoad();
  let blocks: Record<string, { body: unknown }> = {};
  const decofile = () => decofileWithStubs(names, blocks, idx);
  const load = async (ask: string[]) => {
    const r = await client.blocks("draft", ask);
    blocks = { ...blocks, ...Object.fromEntries(Object.entries(r.blocks).map(([n, body]) => [n, { body }])) };
  };
  const pass = () => void loadListBlocks(rows, decofile(), meta, idx.entries, state, load)?.then(pass);
  const list = {
    requests,
    warnings: () => rows.map((r) => sectionHasMissingRequiredField(r, parseSections([r], decofile(), true, meta)[0], decofile(), meta)),
    /** Someone else saved `name`: the store drops the body, and the index has the new version. */
    moved(name: string, body: unknown) {
      const { [name]: _, ...rest } = blocks;
      blocks = rest;
      idx = { entries: { ...idx.entries, [name]: { ...idx.entries[name]!, version: `${idx.entries[name]!.version}+` } } };
      bodies[name] = body;
      pass();
    },
    pass,
    settle: () => new Promise((r) => setTimeout(r, 5)),
  };
  pass();
  return list;
}

/** `count` shared banners, each with an empty required field and a body of about `size` characters. */
function banners(count: number, size: number) {
  const names = Array.from({ length: count }, (_, i) => `Banner ${i + 1}`);
  return {
    names,
    rows: names.map(ref),
    bodies: Object.fromEntries(names.map((n) => [n, { __resolveType: BANNER, text: "x".repeat(size) }])) as Record<string, unknown>,
    entries: Object.fromEntries(names.map((n) => [n, { version: "1", meta: { type: BANNER } }])),
  };
}

describe("the list loads what it needs in the background", () => {
  test("a shared block with an empty required field warns without being opened", async () => {
    const list = openList([ref("Shared banner")], { "Shared banner": empty });
    expect(list.warnings()).toEqual([false]);
    await list.settle();
    expect(list.warnings()).toEqual([true]);
  });
  test("a complete shared block never warns", async () => {
    const list = openList([ref("Shared banner"), lazy(ref("Shared banner"))], { "Shared banner": complete });
    expect(list.warnings()).toEqual([false, false]);
    await list.settle();
    expect(list.warnings()).toEqual([false, false]);
  });
  test("one request per level, each name once", async () => {
    const rows = [ref("Shared alias"), ref("Shared lazy"), hidden(ref("Shared lazy")), { __resolveType: BANNER }];
    const list = openList(rows, { "Shared alias": alias, "Shared lazy": lazy(ref("Shared banner")), "Shared banner": empty });
    await list.settle();
    expect(list.requests).toEqual([["Shared alias", "Shared lazy"], ["Shared banner"]]);
    expect(list.warnings()).toEqual([true, true, true, true]);
    list.pass();
    await list.settle();
    expect(list.requests).toHaveLength(2);
  });
  test("nothing to load, no request", async () => {
    const list = openList([{ __resolveType: BANNER }, ref("Not in the site")], {});
    await list.settle();
    expect(list.requests).toEqual([]);
  });
  test("a failed load does not warn and is not tried again", async () => {
    const list = openList([ref("Shared banner")], { "Shared banner": empty }, { fail: true });
    await list.settle();
    list.pass();
    await list.settle();
    expect(list.requests).toHaveLength(1);
    expect(list.warnings()).toEqual([false]);
  });
  test("a block that the CMS does not find is not asked for again", async () => {
    const list = openList([ref("Shared banner"), ref("Shared lazy")], { "Shared lazy": lazy({ __resolveType: BANNER }) });
    await list.settle();
    list.pass();
    await list.settle();
    expect(list.requests).toEqual([["Shared banner", "Shared lazy"]]);
    expect(list.warnings()).toEqual([false, true]);
  });
  test("a block that someone else saved is loaded again", async () => {
    const list = openList([ref("Shared banner")], { "Shared banner": empty });
    await list.settle();
    list.moved("Shared banner", complete);
    await list.settle();
    expect(list.requests).toEqual([["Shared banner"], ["Shared banner"]]);
    expect(list.warnings()).toEqual([false]);
  });
  test("no load for rows that can't warn: variants, or a type with no required field", async () => {
    const variants = { __resolveType: "multivariate", variants: [{ rule: { __resolveType: "always" }, value: { __resolveType: "lazy", value: ref("Shared banner") } }] } as unknown as RawSection;
    const list = openList([variants, ref("Shared test"), ref("Shared plain"), lazy(ref("Shared plain"))], { "Shared banner": empty });
    await list.settle();
    expect(list.requests).toEqual([]);
    expect(list.warnings()).toEqual([false, false, false, false]);
  });
  test("small blocks: every row gets its warning, in batches", async () => {
    const b = banners(LIST_BATCH * 2 + 3, 100);
    const list = openList(b.rows, b.bodies, b);
    await list.settle();
    expect(list.requests.map((r) => r.length)).toEqual([LIST_BATCH, LIST_BATCH, 3]);
    expect(list.warnings().every(Boolean)).toBe(true);
  });
  test("the list stops at LIST_BYTES, and the rows that are left do not warn", async () => {
    const b = banners(LIST_BATCH * 4, Math.ceil(LIST_BYTES / LIST_BATCH / 2));
    const list = openList(b.rows, b.bodies, b);
    await list.settle();
    list.pass();
    await list.settle();
    expect(list.requests.flat()).toEqual(b.names.slice(0, LIST_BATCH * 2));
    expect(list.warnings()).toEqual(b.names.map((_, i) => i < LIST_BATCH * 2));
  });
  test("one very large block stops the list after its own batch", async () => {
    const b = banners(LIST_BATCH * 2, 100);
    b.bodies["Banner 1"] = { __resolveType: BANNER, text: "x".repeat(LIST_BYTES) };
    const list = openList(b.rows, b.bodies, b);
    await list.settle();
    expect(list.requests).toEqual([b.names.slice(0, LIST_BATCH)]);
  });
});
