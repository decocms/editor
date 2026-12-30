// A link to a place, opened (web/editor/address.ts, linked-draft.tsx, store.tsx `linkDraft`): the address says what is open,
// Back and Forward move in it, the receiver gets the same place, and another person's draft stays as it is until they
// press "Edit this draft".
import { createRoot, useDom } from "./dom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { TooltipProvider } from "@decocms/ui/components/tooltip.tsx";
import { AddressProvider, browserAddress } from "../web/editor/address";
import { CmsError, type CmsClient } from "../web/editor/cms";
import { ContentBrowser } from "../web/editor/content-browser";
import { ContentView } from "../web/editor/content";
import { LinkedDraftStrip } from "../web/editor/linked-draft";
import { sectionRef, parsePlace } from "../web/editor/place";
import { MonitorProvider } from "../web/editor/monitor";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";
import { LinkSiteProvider } from "../web/editor/content-link";
import { OneToaster } from "../web/editor/toaster";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { toast } from "sonner";

useDom();

const long = (title: string) => ({ __resolveType: "site/sections/Long.tsx", field1: title });
const HOME = { __resolveType: "page", name: "Home", path: "/", sections: [long("one"), { __resolveType: "Header" }, long("three")] };
const SHOES = { __resolveType: "page", name: "Shoes", path: "/shoes/:slug", sections: [long("shoe")] };
const VARIANTS = { __resolveType: "page", name: "Two", path: "/two", sections: { __resolveType: "website/flags/multivariate.ts", variants: [{ rule: { __resolveType: "website/matchers/always.ts" }, value: [long("a")] }, { rule: { __resolveType: "website/matchers/always.ts" }, value: [long("b"), long("c")] }] } };
const BLOCKS = () => structuredClone({ home: HOME, shoes: SHOES, two: VARIANTS, Header: { ...long("the header"), name: "Header" } }) as never as Record<string, Record<string, unknown>>;

const MINE = "ana-aaaaaaaa";
const BIA = "bia-bbbbbbbb";
const KEY = "sites:draft:acme/shop";
const row = (name: string, createdBy: string) => ({ name, slug: `secret-${name}`, createdBy, via: "studio", createdAt: "2026-01-01T00:00:00Z", previewUrl: null, etag: null, pointer: null });

const url = () => location.pathname + location.search;
const go = (to: string) => history.pushState(null, "", to);
const texts = () => document.body.textContent ?? "";
let close: (() => Promise<void>) | null = null;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(async () => {
  await close?.();
  close = null;
  toast.dismiss();
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
});

interface Opts {
  rows?: ReturnType<typeof row>[];
  canWrite?: boolean;
  userId?: string | null;
  cms?: FakeCms;
  host?: boolean;
  tab?: "editor" | "content";
  fail?: () => boolean;
}
async function open(at: string, { rows = [row(MINE, "u-ana"), row(BIA, "u-bia")], canWrite = true, userId = "u-ana", cms = new FakeCms(BLOCKS(), longMeta(3)), host = false, fail, tab = at.includes("/content") ? "content" : "editor" }: Opts = {}) {
  await close?.();
  go(at);
  const calls: string[] = [];
  const base = cms.client() as unknown as Record<string, (...a: never[]) => Promise<unknown>>;
  const write = (what: string, run: (...a: never[]) => unknown) => async (name: string, ...rest: unknown[]) => {
    calls.push(`${what} ${name}`);
    if (fail?.()) throw new CmsError("offline", 503);
    return run(...([name, ...rest] as never[]));
  };
  const client = Object.assign(Object.create(null), base, {
    listDrafts: async () => rows,
    getDraft: async (name: string) => {
      const d = rows.find((r) => r.name === name);
      if (!d) throw new CmsError("no draft", 404);
      return d;
    },
    save: write("save", async (...a: never[]) => ({ ...((await base.save!(...a)) as object), draft: rows.find((r) => r.name === a[0]) })),
    apply: write("apply", async () => ({})),
    discard: write("discard", async () => ({})),
    publish: write("publish", async () => ({})),
    deleteDraft: write("delete", async () => ({})),
    labelDraft: write("label", async () => ({ labels: [] })),
    createDraft: write("create", async (...[name]: never[]) => {
      const d = row(name as string, "u-ana");
      rows.push(d);
      return d;
    }),
  }) as CmsClient;
  let ed!: EditorState;
  const Grab = () => ((ed = useEditor()), null);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const people = async () => ({ status: 200, body: { people: { "u-bia": { name: "Bia Lima", email: null, image: null } } } });
  const address = host ? null : browserAddress(() => location.pathname);
  await act(async () =>
    root.render(
      <TooltipProvider>
        <AddressProvider value={address}>
          <LinkSiteProvider value={{ org: "acme", site: "shop" }}>
            <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId={userId} canWrite={canWrite} linkDraft={host ? null : (parsePlace(location.search).draft ?? null)}>
              <MonitorProvider call={people as never}>
                <Grab />
                <LinkedDraftStrip />
                {tab === "content" ? <ContentBrowser /> : <ContentView mode="editor" />}
              </MonitorProvider>
              <OneToaster />
            </EditorProvider>
          </LinkSiteProvider>
        </AddressProvider>
      </TooltipProvider>,
    ),
  );
  for (let i = 0; i < 8; i++) await tick();
  close = async () => act(async () => root.unmount());
  return { ed: () => ed, calls, cms };
}
const back = async () => {
  history.back();
  for (let i = 0; i < 4; i++) await tick();
};
const forward = async () => {
  history.forward();
  for (let i = 0; i < 4; i++) await tick();
};
const refOf = (page: { sections: unknown }, i: number) => {
  const r = sectionRef(page.sections as unknown[], i)!;
  return `${r.index}-${r.type}.${r.mark}`;
};
const strip = () => document.querySelector("[data-testid=linked-draft]");

describe("the address says what is open", () => {
  test("the page and the draft's name, and never its slug", async () => {
    await open("/acme/shop/editor");
    expect(url()).toBe(`/acme/shop/editor?block=home&draft=${MINE}`);
    expect(url()).not.toContain("secret");
  });
  test("in a host the address is never written", async () => {
    const n = history.length;
    await open("/", { host: true });
    expect(url()).toBe("/");
    expect(history.length).toBe(n + 1);
  });
});

describe("a link opens the same place", () => {
  test("the section with its form, and the page under it", async () => {
    await open(`/acme/shop/editor?block=home&section=${refOf(HOME, 2)}&draft=${MINE}`);
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("three");
    expect(url()).toBe(`/acme/shop/editor?block=home&section=${refOf(HOME, 2)}&draft=${MINE}`);
    expect(strip()).toBeNull();
  });
  test("an older link", async () => {
    await open("/acme/shop/editor?block=home&section=2&field=field1");
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("three");
  });
  test("a section that moved is followed; one that is gone, or can be one of two, is said", async () => {
    const was = refOf(HOME, 2);
    const moved = { ...BLOCKS(), home: { ...HOME, sections: [HOME.sections[2], HOME.sections[1], HOME.sections[0]] } } as never;
    await open(`/acme/shop/editor?block=home&section=${was}`, { cms: new FakeCms(moved, longMeta(3)) });
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("three");
    expect(parsePlace(location.search).section?.index).toBe(0);
    const gone = { ...BLOCKS(), home: { ...HOME, sections: [HOME.sections[1]] } } as never;
    await open(`/acme/shop/editor?block=home&section=${was}`, { cms: new FakeCms(gone, longMeta(3)) });
    expect(texts()).toContain("This section is no longer on the page.");
    const either = { ...BLOCKS(), home: { ...HOME, sections: [long("x"), long("y"), HOME.sections[1]] } } as never;
    await open(`/acme/shop/editor?block=home&section=${was}`, { cms: new FakeCms(either, longMeta(3)) });
    expect(texts()).toContain("This section moved.");
  });
  test("the page's variant; one that is not there shows the first", async () => {
    await open("/acme/shop/editor?block=two&variant=1&section=1");
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("c");
    expect(parsePlace(location.search).variant).toBe(1);
    await open("/acme/shop/editor?block=two&variant=7");
    expect(texts()).toContain("This variant is no longer on the page.");
    expect(parsePlace(location.search).variant).toBeUndefined();
  });
  test("the real path of a dynamic page, and mobile", async () => {
    await open("/acme/shop/editor?block=shoes&path=/shoes/red&view=mobile");
    expect(parsePlace(location.search)).toEqual({ block: "shoes", path: "/shoes/red", mobile: true, draft: MINE });
  });
  test("a page that is not in the draft: it says so, opens no other page, and the address stays", async () => {
    const { ed } = await open("/acme/shop/editor?block=nope&draft=" + MINE);
    expect(texts()).toContain("This page isn't in this draft.");
    expect(url()).toBe(`/acme/shop/editor?block=nope&draft=${MINE}`);
    expect(ed().draft?.name).toBe(MINE);
    expect(document.querySelector("iframe")).toBeNull();
  });
  test("values from anyone never stop the page", async () => {
    for (const q of ["?block=%00&draft=../../x", "?block=home&section=9999&variant=999", "?path=//evil.example/x&view=<b>", `?block=${"a".repeat(5000)}`, "?draft=__proto__", "?block=__proto__", "?block=constructor&section=0"]) {
      const { ed } = await open(`/acme/shop/editor${q}`);
      expect(ed().draft?.name).toBe(MINE);
      expect(ed().error).toBeNull();
      expect(url()).not.toContain("evil");
    }
  });
  test("Content: the saved block, a page's section, and one that is not there", async () => {
    await open(`/acme/shop/content?block=Header&draft=${MINE}`);
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("the header");
    expect(url()).toBe(`/acme/shop/content?block=Header&draft=${MINE}`);
    await open(`/acme/shop/content?block=home&section=${refOf(HOME, 2)}`);
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("three");
    await open("/acme/shop/content?block=nope");
    expect(texts()).toContain("This item isn't in this draft.");
  });
});

describe("Back and Forward", () => {
  test("a section, another page; Back changes neither the draft nor an edit that is not saved", async () => {
    let offline = false;
    const t = await open("/acme/shop/content", { fail: () => offline });
    const content = async (place: string) => {
      go(place);
      await act(async () => void dispatchEvent(new Event("popstate")));
      for (let i = 0; i < 4; i++) await tick();
    };
    await content("/acme/shop/content?block=home");
    await content(`/acme/shop/content?block=home&section=${refOf(HOME, 0)}`);
    offline = true;
    await act(async () => t.ed().edit("home", { ...HOME, name: "Changed" }));
    await tick(400);
    await back();
    expect(parsePlace(location.search)).toEqual({ block: "home", draft: MINE });
    expect(t.ed().unsaved).toBe(true);
    expect((t.ed().blocks.home!.body as { name: string }).name).toBe("Changed");
    expect(t.ed().draft?.name).toBe(MINE);
    await forward();
    expect(parsePlace(location.search).section?.index).toBe(0);
  });
  test("a save does not write the address", async () => {
    const t = await open(`/acme/shop/editor?block=home&section=${refOf(HOME, 0)}`);
    const at = url();
    const n = history.length;
    await act(async () => t.ed().edit("home", { ...HOME, sections: [long("one, changed"), ...HOME.sections.slice(1)] }));
    await tick(500);
    expect(t.calls).toEqual([`save ${MINE}`]);
    expect(url()).toBe(at);
    expect(history.length).toBe(n);
  });
});

describe("a link to another person's draft", () => {
  const LINK = `/acme/shop/editor?block=home&section=${refOf(HOME, 0)}&draft=${BIA}`;
  test("opens for reading: whose it is stays on the screen, no write goes out, and it is not the draft used last", async () => {
    localStorage.setItem(KEY, MINE);
    const t = await open(LINK);
    expect(t.ed().draft?.name).toBe(BIA);
    expect(strip()?.textContent).toContain("You're in Bia Lima's draft.");
    expect(t.ed().canWrite).toBe(false);
    await act(async () => t.ed().edit("home", { ...HOME, name: "x" }));
    const { client } = t.ed();
    const refusals = await Promise.all([
      t.ed().put("home", HOME),
      client.save(BIA, { set: {}, ifMatch: {} }),
      client.apply(BIA, { set: {}, ifMatch: {} }),
      client.discard(BIA, ["home"]),
      client.publish(BIA, "m"),
      client.deleteDraft(BIA),
      client.labelDraft(BIA, { label: "x" }),
    ].map((p) => Promise.resolve(p).then(() => "done", () => "refused")));
    expect(refusals).toEqual(Array(7).fill("refused"));
    await tick(1700);
    expect(t.calls).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe(MINE);
  });
  test("edits that a closed tab left for that draft wait too", async () => {
    localStorage.setItem(`editor:unsaved:acme/shop/${BIA}`, JSON.stringify([{ name: "home", base: HOME, guard: "v1", body: { ...HOME, name: "kept" } }]));
    const t = await open(LINK);
    await tick(500);
    expect(t.calls).toEqual([]);
    await click(buttonNamed("Edit this draft"));
    await tick(500);
    expect(t.calls).toEqual([`save ${BIA}`]);
  });
  test("Edit this draft: edits save in it, the strip stays, a reload does not ask again, and it is not the one used last", async () => {
    localStorage.setItem(KEY, MINE);
    const t = await open(LINK);
    await click(buttonNamed("Edit this draft"));
    expect(t.ed().canWrite).toBe(true);
    await act(async () => t.ed().edit("home", { ...HOME, name: "x" }));
    await tick(500);
    expect(t.calls).toEqual([`save ${BIA}`]);
    expect(strip()?.textContent).toContain("Your edits change it too.");
    expect(localStorage.getItem(KEY)).toBe(MINE);
    const again = await open(LINK);
    expect(again.ed().canWrite).toBe(true);
    sessionStorage.clear();
    expect((await open(LINK)).ed().canWrite).toBe(false);
  });
  test("Open in my draft: the same place in it", async () => {
    const t = await open(LINK);
    await click(buttonNamed("Open in my draft"));
    for (let i = 0; i < 6; i++) await tick();
    expect(t.ed().draft?.name).toBe(MINE);
    expect(strip()).toBeNull();
    expect(url()).toBe(LINK.replace(BIA, MINE));
    expect(t.ed().canWrite).toBe(true);
  });
  test("after they go back to their own, the next link to that draft asks again", async () => {
    await open(LINK);
    await click(buttonNamed("Edit this draft"));
    await click(buttonNamed("Open in my draft"));
    for (let i = 0; i < 6; i++) await tick();
    expect((await open(LINK)).ed().canWrite).toBe(false);
  });
  test("a person with no draft gets one only from that button", async () => {
    const t = await open(LINK, { rows: [row(BIA, "u-bia")] });
    expect(t.calls).toEqual([]);
    await click(buttonNamed("Open in my draft"));
    for (let i = 0; i < 6; i++) await tick();
    expect(t.calls[0]).toMatch(/^create ana-[a-z0-9]{8}$/);
    expect(t.ed().draft?.name).toMatch(/^ana-/);
  });
  test("edits that cannot be saved keep the draft open, and it says so", async () => {
    let offline = false;
    const t = await open(LINK, { fail: () => offline });
    await click(buttonNamed("Edit this draft"));
    offline = true;
    await act(async () => t.ed().edit("home", { ...HOME, name: "x" }));
    await click(buttonNamed("Open in my draft"));
    await tick(300);
    expect(t.ed().draft?.name).toBe(BIA);
    expect(texts()).toContain("Your changes aren't saved yet");
  });
  test("picked by hand it is a draft like any other, also after a reload", async () => {
    const t = await open("/acme/shop/editor");
    await act(async () => void (await t.ed().selectDraft(BIA)));
    for (let i = 0; i < 6; i++) await tick();
    expect(strip()).toBeNull();
    expect(t.ed().canWrite).toBe(true);
    expect(parsePlace(location.search).draft).toBe(BIA);
    localStorage.setItem(KEY, MINE); // another tab went on in one's own
    const again = await open(url());
    expect(again.ed().draft?.name).toBe(BIA);
    expect(strip()).toBeNull();
    expect(again.ed().canWrite).toBe(true);
  });
  test("a person who may only read has the strip with no button", async () => {
    const t = await open(LINK, { canWrite: false });
    expect(t.ed().draft?.name).toBe(BIA);
    expect(strip()).not.toBeNull();
    expect(buttonNamed("Edit this draft")).toBeNull();
    act(() => t.ed().editLinked());
    expect(t.ed().canWrite).toBe(false);
  });
  test("who made the draft or who the person is is not known: reading only", async () => {
    expect((await open(LINK, { rows: [row(MINE, "u-ana"), row(BIA, "")] })).ed().canWrite).toBe(false);
    expect((await open(LINK, { userId: null })).ed().canWrite).toBe(false);
  });
  test("a deleted draft: the person's own opens, it says so, and nothing is created", async () => {
    const t = await open(LINK, { rows: [row(MINE, "u-ana")] });
    expect(t.ed().draft?.name).toBe(MINE);
    expect(texts()).toContain("The draft of this link was deleted. You're seeing yours.");
    expect(t.calls).toEqual([]);
    expect(url()).toBe(LINK.replace(BIA, MINE));
  });
  test("one's own draft, or the one that is open here anyway: no strip", async () => {
    expect((await open(LINK.replace(BIA, MINE))).ed().linked).toBeNull();
    localStorage.setItem(KEY, BIA);
    const t = await open(LINK);
    expect(t.ed().linked).toBeNull();
    expect(t.ed().canWrite).toBe(true);
  });
});
