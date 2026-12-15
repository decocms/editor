import { describe, expect, test } from "bun:test";
import { eachLimited, greeting, readOnboarding, readRecent, rememberRecent, RECENT_MAX, searchHits, SEARCH_MAX, withRecent, wizardStep, writeOnboarding } from "../web/landing/logic";
import * as logic from "../web/landing/logic";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe("wizardStep", () => {
  test("no org → 1", () => expect(wizardStep({ orgs: 0, sites: null, site: null, schema: "unknown" })).toBe(1));
  test("org without sites → 2", () => expect(wizardStep({ orgs: 1, sites: 0, site: null, schema: "unknown" })).toBe(2));
  test("sites still loading, no stored site → 2", () => expect(wizardStep({ orgs: 1, sites: null, site: null, schema: "unknown" })).toBe(2));
  test("site without schema → 3", () => {
    expect(wizardStep({ orgs: 1, sites: 1, site: "s", schema: "missing" })).toBe(3);
    expect(wizardStep({ orgs: 1, sites: 1, site: "s", schema: "unknown" })).toBe(3);
  });
  test("stored site wins while sites load", () => expect(wizardStep({ orgs: 1, sites: null, site: "s", schema: "unknown" })).toBe(3));
  test("schema present → 4", () => expect(wizardStep({ orgs: 1, sites: 1, site: "s", schema: "present" })).toBe(4));
});

describe("searchHits", () => {
  const orgs = [
    { slug: "farm", name: "Farm Rio" },
    { slug: "granado", name: "Granado" },
  ];
  const sites = new Map([
    ["farm", [{ id: "1", title: "Farm Storefront", site: "farm-store", url: "https://farmrio.com" }, { id: "2", title: "Outlet", site: "farm-outlet" }]],
    ["granado", [{ id: "3", title: "Granado BR", site: "granado-br" }]],
  ]);
  test("empty query lists everything, orgs first", () => {
    const h = searchHits("  ", orgs, sites);
    expect(h.map((x) => x.kind)).toEqual(["org", "org", "site", "site", "site"]);
  });
  test("matches site title, slug and url, case-insensitive", () => {
    expect(searchHits("STOREFRONT", orgs, sites).map((h) => (h.kind === "site" ? h.site.id : h.org.slug))).toEqual(["1"]);
    expect(searchHits("granado-br", orgs, sites).map((h) => (h.kind === "site" ? h.site.id : h.org.slug))).toEqual(["3"]);
    expect(searchHits("farmrio.com", orgs, sites).map((h) => (h.kind === "site" ? h.site.id : h.org.slug))).toEqual(["1"]);
  });
  test("an org's name match lists the org and its sites", () => {
    expect(searchHits("rio", orgs, sites).map((h) => (h.kind === "site" ? h.site.id : h.org.slug))).toEqual(["farm", "1", "2"]);
  });
  test("orgs whose sites are not loaded still match by name", () => {
    expect(searchHits("gran", orgs, new Map()).map((h) => h.kind)).toEqual(["org"]);
  });
  test("no match → []", () => expect(searchHits("zzz", orgs, sites)).toEqual([]));
  test("capped", () => {
    const many = new Map([["farm", Array.from({ length: 80 }, (_, i) => ({ id: `${i}`, title: `s${i}`, site: `s${i}` }))]]);
    expect(searchHits("", orgs, many)).toHaveLength(SEARCH_MAX);
  });
});

test("eachLimited caps concurrency", async () => {
  let running = 0;
  let peak = 0;
  const seen: number[] = [];
  await eachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    seen.push(n);
    running--;
    if (n === 2) throw new Error("ignored");
  });
  expect(peak).toBe(3);
  expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
});

test("recent sites: newest first, no repeats, capped", () => {
  const s = mem();
  for (let i = 0; i < RECENT_MAX + 3; i++) rememberRecent({ org: "o", site: `s${i}`, title: `S${i}`, at: i }, s);
  rememberRecent({ org: "o", site: "s5", title: "S5", at: 99 }, s);
  const r = readRecent(s);
  expect(r).toHaveLength(RECENT_MAX);
  expect(r[0]!.site).toBe("s5");
  expect(r.filter((x) => x.site === "s5")).toHaveLength(1);
  expect(withRecent([], { org: "a", site: "b", title: "B", at: 1 })).toHaveLength(1);
  s.setItem("editor.recent", "not json");
  expect(readRecent(s)).toEqual([]);
});

test("onboarding round trip", () => {
  const s = mem();
  expect(readOnboarding(s)).toBeNull();
  writeOnboarding({ org: "acme", site: null }, s);
  expect(readOnboarding(s)).toEqual({ org: "acme", site: null });
  writeOnboarding(null, s);
  expect(readOnboarding(s)).toBeNull();
});

test("greeting", () => {
  expect(greeting("Lucas Silva", 9)).toBe("Good morning, Lucas");
  expect(greeting(null, 20)).toBe("Good evening");
});

describe("the org / site selector", () => {
  const { splitSites, switcherOptions } = logic;
  const site = (id: string, slug: string | null, title = id) => ({ id, title, site: slug });
  test("splitSites: sites with a slug first, in order; projects with no slug apart", () => {
    const out = splitSites([site("a", null), site("b", "b"), site("c", null), site("d", "d")]);
    expect(out.sites.map((s) => s.id)).toEqual(["b", "d"]);
    expect(out.more.map((s) => s.id)).toEqual(["a", "c"]);
  });
  test("switcherOptions: recents (known orgs, no query), then the org's sites (only with a slug unless searching), then orgs", () => {
    const orgs = [{ slug: "acme", name: "Acme" }, { slug: "farm", name: "Farm Rio" }];
    const recent = [
      { org: "acme", site: "loja", title: "Loja", at: 2 },
      { org: "gone", site: "x", title: "X", at: 1 },
    ];
    const all = switcherOptions("", { orgs, org: "acme", sites: [site("p", null, "Projeto"), site("l", "loja", "Loja")], recent });
    expect(all.map((x) => x.key)).toEqual(["r:acme/loja", "s:acme/l", "o:acme", "o:farm"]);
    const q = switcherOptions("farm", { orgs, org: "acme", sites: [site("l", "loja", "Loja")], recent });
    expect(q.map((x) => x.key)).toEqual(["o:farm"]);
    expect(switcherOptions("loj", { orgs, org: "acme", sites: [site("l", "loja", "Loja")], recent }).map((x) => x.key)).toEqual(["s:acme/l"]);
    // A query also finds the projects with no site slug.
    expect(switcherOptions("proj", { orgs, org: "acme", sites: [site("p", null, "Projeto"), site("l", "loja", "Loja")], recent }).map((x) => x.key)).toEqual(["s:acme/p"]);
  });
});
