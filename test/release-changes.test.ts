// What a release changed (src/cms/release-changes.ts): its index against the one before it, the sections of a changed
// page, the caps, the cache; and the words the Releases table makes of it (web/editor/release-summary.ts).
import { beforeEach, describe, expect, test } from "bun:test";
import { memoryDeliveryStore } from "./cms/hosted-test-helpers";
import { seedRelease } from "./cms/cms-test-helpers";
import { cachedReleaseChanges, flatSections, forgetReleaseChanges, indexDiff, MAX_BODIES, MAX_CHANGES, releaseChanges, sectionDiff, type ReleaseChanges } from "../src/cms/release-changes";
import { clearRevisionCache } from "../src/cms/studio/cms-release";
import { newRevisionId } from "../src/cms/studio/revision-id";
import { releaseChangesCall } from "../src/cms/direct";
import { changeItems, changeSummary, MAX_ITEMS } from "../web/editor/release-summary";

const SITE = "acme";
let t = Date.parse("2026-12-01T10:00:00Z");
const nextId = () => newRevisionId((t += 60_000));

const hero = (title: string) => ({ __resolveType: "site/sections/HeroBanner.tsx", title });
const shelf = { __resolveType: "site/sections/ProductShelf.tsx", count: 8 };
const home = (sections: unknown[], seo = "Acme") => ({ __resolveType: "website/pages/Page.tsx", name: "Home", path: "/", seo: { title: seo }, sections });
const footer = (links: string[]) => ({ __resolveType: "site/sections/Footer.tsx", links });

beforeEach(() => {
  clearRevisionCache();
  forgetReleaseChanges();
});

describe("the sections of a page", () => {
  test("variants and lazy wrappers open into one list", () => {
    const sections = {
      __resolveType: "multivariate",
      variants: [
        { rule: { __resolveType: "always" }, value: { __resolveType: "lazy", value: [hero("A"), { __resolveType: "website/sections/Rendering/Lazy.tsx", section: shelf }] } },
        { rule: { __resolveType: "never" }, value: [footer([])] },
      ],
    };
    expect(flatSections(sections)).toEqual([hero("A"), shelf, footer([])]);
    expect(flatSections(null)).toEqual([]);
  });

  test("matched by content, then by type: changed, added, removed; a reorder only moves", () => {
    expect(sectionDiff([hero("A"), shelf], [hero("B"), shelf, footer([])])).toEqual({ changed: ["site/sections/HeroBanner.tsx"], added: ["site/sections/Footer.tsx"], removed: [], moved: false });
    expect(sectionDiff([hero("A"), shelf], [shelf])).toEqual({ changed: [], added: [], removed: ["site/sections/HeroBanner.tsx"], moved: false });
    expect(sectionDiff([hero("A"), shelf], [shelf, hero("A")])).toEqual({ changed: [], added: [], removed: [], moved: true });
    // Key order is not a change.
    expect(sectionDiff([{ a: 1, __resolveType: "x" }], [{ __resolveType: "x", a: 1 }])).toEqual({ changed: [], added: [], removed: [], moved: false });
  });

  test("index entries: same version is no change; pages first, home first", () => {
    const e = (version: string, path?: string) => ({ version, ...(path ? { meta: { type: "page", path } } : {}) });
    const out = indexDiff({ Footer: e("a"), "pages-home": e("b", "/"), Old: e("c") }, { Footer: e("a2"), "pages-home": e("b2", "/"), "pages-sale": e("d", "/sale"), New: e("f") });
    expect(out.map((c) => [c.name, c.status, c.kind])).toEqual([
      ["pages-home", "edited", "page"],
      ["pages-sale", "new", "page"],
      ["Footer", "edited", "block"],
      ["New", "new", "block"],
      ["Old", "removed", "block"],
    ]);
  });
});

describe("releaseChanges", () => {
  test("a release against the one before it: pages with their sections and fields, blocks by name", async () => {
    const { store } = memoryDeliveryStore();
    const r1 = nextId();
    await seedRelease(store, SITE, r1, { "pages-home": home([hero("Summer"), shelf]), Footer: footer(["a"]), Header: { __resolveType: "site/sections/Header.tsx" } });
    const r2 = nextId();
    await seedRelease(store, SITE, r2, {
      "pages-home": home([hero("Winter"), shelf], "Acme · Winter"),
      Footer: footer(["a", "b"]),
      "pages-chuva-1a2b3c": { name: "Chuva", path: "/chuva", sections: [hero("Rain"), shelf] },
    });
    const c = await releaseChanges(store, SITE, r2);
    expect(c.previous).toBe(r1);
    expect(c.more).toBe(0);
    expect(c.changes).toEqual([
      { name: "pages-home", status: "edited", kind: "page", path: "/", type: "website/pages/Page.tsx", title: "Home", sections: { changed: ["site/sections/HeroBanner.tsx"], added: [], removed: [], moved: false }, fields: ["seo"] },
      { name: "pages-chuva-1a2b3c", status: "new", kind: "page", path: "/chuva", title: "Chuva", sectionCount: 2 },
      { name: "Footer", status: "edited", kind: "block", type: "site/sections/Footer.tsx", fields: ["links"] },
      { name: "Header", status: "removed", kind: "block", type: "site/sections/Header.tsx" },
    ] as never);
  });

  test("the first release has no previous one, and nothing more is read", async () => {
    const mem = memoryDeliveryStore();
    const r1 = nextId();
    await seedRelease(mem.store, SITE, r1, { "pages-home": home([hero("A")]) });
    const before = mem.reads.length;
    const c = await releaseChanges(mem.store, SITE, r1);
    expect(c.previous).toBeNull();
    expect(mem.reads.slice(before).some((r) => r.includes("/blocks/"))).toBe(false);
  });

  test("caps: at most MAX_CHANGES changes (the rest counted), at most MAX_BODIES entries' bodies read", async () => {
    const mem = memoryDeliveryStore();
    const many = (v: string) => Object.fromEntries(Array.from({ length: MAX_CHANGES + 10 }, (_, i) => [`block-${String(i).padStart(2, "0")}`, { __resolveType: "x", v }]));
    await seedRelease(mem.store, SITE, nextId(), many("1"));
    const r2 = nextId();
    await seedRelease(mem.store, SITE, r2, many("2"));
    clearRevisionCache();
    const before = mem.reads.length;
    const c = await releaseChanges(mem.store, SITE, r2);
    expect(c.changes).toHaveLength(MAX_CHANGES);
    expect(c.more).toBe(10);
    expect(mem.reads.slice(before).filter((r) => r.includes("/blocks/")).length).toBe(2 * MAX_BODIES);
  });

  test("an answer is kept: the same release is not read again", async () => {
    const mem = memoryDeliveryStore();
    await seedRelease(mem.store, SITE, nextId(), { Footer: footer(["a"]) });
    const r2 = nextId();
    await seedRelease(mem.store, SITE, r2, { Footer: footer(["b"]) });
    const first = await cachedReleaseChanges(mem.store, SITE, r2);
    const before = mem.reads.length;
    expect(await cachedReleaseChanges(mem.store, SITE, r2)).toBe(first);
    expect(mem.reads.length).toBe(before);
  });

  test("an answer built while a body read failed is shown but not kept, so the next call reads again", async () => {
    const mem = memoryDeliveryStore();
    await seedRelease(mem.store, SITE, nextId(), { Footer: footer(["a"]) });
    const r2 = nextId();
    await seedRelease(mem.store, SITE, r2, { Footer: footer(["b"]) });
    clearRevisionCache();
    let fail = true;
    mem.hooks.beforeGet = (key) => {
      if (fail && key.includes("/blocks/")) throw new Error("R2 hiccup");
    };
    const first = await cachedReleaseChanges(mem.store, SITE, r2);
    expect(first.changes[0]?.fields).toBeUndefined();
    fail = false;
    const second = await cachedReleaseChanges(mem.store, SITE, r2);
    expect(second).not.toBe(first);
    expect(second.changes[0]?.fields).toEqual(["links"]);
  });

  test("the same release id under two sites is kept apart", async () => {
    const mem = memoryDeliveryStore();
    const OTHER = `${SITE}-other`;
    await seedRelease(mem.store, SITE, nextId(), { Footer: footer(["a"]) });
    await seedRelease(mem.store, OTHER, nextId(), { Header: { __resolveType: "site/sections/Header.tsx" } });
    const r2 = nextId();
    await seedRelease(mem.store, SITE, r2, { Footer: footer(["b"]) });
    await seedRelease(mem.store, OTHER, r2, { Header: { __resolveType: "site/sections/Header.tsx", v: 2 } });
    const mine = await cachedReleaseChanges(mem.store, SITE, r2);
    const theirs = await cachedReleaseChanges(mem.store, OTHER, r2);
    expect(mine.changes.map((c) => c.name)).toEqual(["Footer"]);
    expect(theirs.changes.map((c) => c.name)).toEqual(["Header"]);
  });

  test("the route refuses what is not a release id, and needs the bucket", async () => {
    expect((await releaseChangesCall({ DELIVERY: {} } as never, SITE, "../x")).status).toBe(404);
    expect((await releaseChangesCall({} as never, SITE, newRevisionId())).status).toBe(503);
  });
});

describe("the words of the table", () => {
  const base = (changes: ReleaseChanges["changes"], more = 0): ReleaseChanges => ({ revision: "r2", previous: "r1", reapplyOf: null, changes, more });
  const homeEdit = { name: "pages-home", status: "edited", kind: "page", path: "/", title: "Home", sections: { changed: ["site/sections/HeroBanner.tsx"], added: [], removed: [], moved: false }, fields: ["seo"] } as const;

  test("a page by its title and what changed in it, a new page by its path, blocks by name", () => {
    expect(changeSummary(base([homeEdit as never]))).toBe("Home: Hero Banner and SEO");
    // The same section in two variants is one change.
    expect(changeSummary(base([{ ...homeEdit, sections: { ...homeEdit.sections, changed: ["hero-scene", "hero-scene"] } } as never]))).toBe("Home: Hero Scene and SEO");
    expect(changeSummary(base([{ name: "pages-chuva-1a2b3c", status: "new", kind: "page", path: "/chuva" }]))).toBe("1 new page: /chuva");
    expect(changeSummary(base([{ name: "pages-home", status: "edited", kind: "page", path: "/", fields: ["seo"] }]))).toBe("Home: SEO");
    const mixed = base([
      { name: "pages-home", status: "edited", kind: "page", path: "/", sections: { changed: ["a", "b"], added: ["c"], removed: [], moved: false } },
      { name: "pages-a", status: "new", kind: "page", path: "/a" },
      { name: "pages-b", status: "new", kind: "page", path: "/b" },
      { name: "Footer", status: "edited", kind: "block" },
    ]);
    expect(changeSummary(mixed)).toBe("Home: 3 sections · 2 new pages · Footer");
  });

  test("caps: three parts, then how many more (the server's `more` too)", () => {
    const blocks = ["A", "B", "C", "D", "E"].map((n) => ({ name: n, status: "edited" as const, kind: "block" as const }));
    expect(changeSummary(base(blocks, 4))).toBe("A · B · C · and 6 more");
    const items = changeItems(base(Array.from({ length: MAX_ITEMS + 2 }, (_, i) => ({ name: `B${i}`, status: "edited" as const, kind: "block" as const })), 5));
    expect(items.items).toHaveLength(MAX_ITEMS);
    expect(items.more).toBe(7);
  });

  test("unknown is null (the row shows its note); the first release; a release with no content change", () => {
    expect(changeSummary(null)).toBeNull();
    expect(changeSummary({ ...base([]), previous: null })).toBe("First version of the site");
    expect(changeSummary(base([]))).toBe("No change to the content");
  });

  test("an open row lists each change with its sections by name", () => {
    const { items } = changeItems(base([homeEdit as never, { name: "CMS", status: "edited", kind: "block" }, { name: "pages-x", status: "removed", kind: "page", path: "/x" }]));
    expect(items).toEqual([
      { key: "pages-home", kind: "page", label: "Home", path: null, lines: ["Changed: Hero Banner", "SEO"] },
      { key: "CMS", kind: "block", label: "Site settings", path: null, lines: [] },
      { key: "pages-x", kind: "page", label: "X", path: "/x", lines: ["Page removed"] },
    ]);
  });
});
