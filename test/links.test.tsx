// A link to a place, opened (web/editor/address.ts, linked-draft.tsx, store.tsx `linkDraft`): the address says what is open,
// Back and Forward move in it, the receiver gets the same place, and another person's draft stays as it is until they
// press "Edit this draft".
import { HANDOFF_KIND, relayAnswer, type Handoff } from "../src/handoff";
import { answerOffer, applyHandoff, outcomeLine } from "../web/handoff";
import { storeHandoffEditor, useHandoffReceiver } from "../web/handoff-ui";
import { createRoot, useDom } from "./dom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { TooltipProvider } from "@decocms/ui/components/tooltip.tsx";
import { AddressProvider, browserAddress } from "../web/editor/address";
import { CmsError, type CmsClient } from "../web/editor/cms";
import { AssetsProvider, AssetsView } from "../web/editor/assets";
import { CmsSettings } from "../web/editor/cms-settings-page";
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
const CARLA = "carla-cccccccc";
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
  /** Another screen in place of them. */
  screen?: ReactNode;
  fail?: () => boolean;
  /** The site has a preview address. */
  preview?: boolean;
  /** Runs before a draft is read or created: the time the network takes. */
  wait?: (what: string) => Promise<void> | void;
  /** The site's watch channel (a fake), and more children inside the provider. */
  watch?: import("../web/editor/watch").Watch;
  extra?: ReactNode;
}
async function open(at: string, { rows = [row(MINE, "u-ana"), row(BIA, "u-bia")], canWrite = true, userId = "u-ana", cms = new FakeCms(BLOCKS(), longMeta(3)), host = false, preview = false, fail, wait, screen, watch, extra, tab = at.includes("/content") ? "content" : "editor" }: Opts = {}) {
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
      await wait?.(`get ${name}`);
      const d = rows.find((r) => r.name === name);
      if (!d) throw new CmsError("no draft", 404);
      return d;
    },
    save: write("save", async (...a: never[]) => ({ ...((await base.save!(...a)) as object), draft: rows.find((r) => r.name === a[0]) })),
    apply: write("apply", async () => ({})),
    discard: write("discard", async () => ({})),
    publish: write("publish", async () => ({})),
    deleteDraft: write("delete", async (...[name]: never[]) => {
      await wait?.(`delete ${name}`);
      return {};
    }),
    labelDraft: write("label", async () => ({ labels: [] })),
    createDraft: write("create", async (...[name]: never[]) => {
      await wait?.("create");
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
            <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId={userId} canWrite={canWrite} previewFromSettings={preview} linkDraft={host ? null : (parsePlace(location.search).draft ?? null)} watch={watch}>
              <MonitorProvider call={people as never}>
                <Grab />
                {extra}
                <LinkedDraftStrip />
                {screen ? screen : tab === "content" ? <ContentBrowser /> : <ContentView mode="editor" />}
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
  test("a save gives the address the new mark of the open section, and is no step", async () => {
    const t = await open(`/acme/shop/editor?block=home&section=${refOf(HOME, 0)}`);
    const at = url();
    const n = history.length;
    await act(async () => t.ed().edit("home", { ...HOME, sections: [long("one, changed"), ...HOME.sections.slice(1)] }));
    await tick(500);
    expect(t.calls).toEqual([`save ${MINE}`]);
    const now = { ...HOME, sections: [long("one, changed"), ...HOME.sections.slice(1)] };
    expect(url()).not.toBe(at);
    expect(new URLSearchParams(location.search).get("section")).toBe(refOf(now, 0));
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
    expect(strip()?.textContent).toContain("What you edit changes Bia Lima's draft.");
    expect(localStorage.getItem(KEY)).toBe(MINE);
    const again = await open(LINK);
    expect(again.ed().canWrite).toBe(true);
    sessionStorage.clear();
    localStorage.setItem(KEY, MINE);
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
  test("one's own draft: no strip; another person's that was the last one used: not locked, and the strip says whose it is", async () => {
    expect((await open(LINK.replace(BIA, MINE))).ed().linked).toBeNull();
    localStorage.setItem(KEY, BIA);
    const t = await open(LINK);
    expect(t.ed().linked?.editing).toBe(true);
    expect(t.ed().canWrite).toBe(true);
    expect(strip()?.textContent).toContain("What you edit changes Bia Lima's draft.");
    expect((await open(LINK, { canWrite: false })).ed().canWrite).toBe(false);
  });
  test("Open in my draft never opens a third person's draft that was the last one used", async () => {
    localStorage.setItem(KEY, CARLA);
    const three = [row(MINE, "u-ana"), row(BIA, "u-bia"), row(CARLA, "u-carla")];
    const t = await open(LINK, { rows: three });
    await click(buttonNamed("Open in my draft"));
    for (let i = 0; i < 6; i++) await tick();
    expect(t.ed().draft?.name).toBe(MINE);
    localStorage.setItem(KEY, CARLA);
    const none = await open(LINK, { rows: three.slice(1) });
    await click(buttonNamed("Open in my draft"));
    for (let i = 0; i < 6; i++) await tick();
    expect(none.ed().draft?.name).toMatch(/^ana-[a-z0-9]{8}$/);
  });
  test("a draft that was picked or unlocked, and left, is locked for the next link", async () => {
    const lockedAgain = async () => {
      localStorage.setItem(KEY, MINE);
      const t = await open(LINK);
      expect(t.ed().canWrite).toBe(false);
      expect(t.ed().linked?.editing).toBe(false);
      await act(async () => t.ed().edit("home", { ...HOME, name: "x" }));
      await tick(400);
      expect(t.calls).toEqual([]);
      expect(localStorage.getItem(KEY)).toBe(MINE);
    };
    const picked = async () => {
      sessionStorage.clear();
      const t = await open("/acme/shop/editor");
      await act(async () => t.ed().selectDraft(BIA));
      for (let i = 0; i < 4; i++) await tick();
      expect(t.ed().draft?.name).toBe(BIA);
      return t;
    };
    let t = await picked();
    await act(() => t.ed().newDraft());
    await lockedAgain();
    t = await open(LINK);
    await click(buttonNamed("Edit this draft"));
    await act(() => t.ed().newDraft());
    await lockedAgain();
    const rows = [row(MINE, "u-ana"), row(BIA, "u-bia")];
    t = await open("/acme/shop/editor", { rows });
    await act(async () => t.ed().selectDraft(BIA));
    for (let i = 0; i < 4; i++) await tick();
    await act(() => t.ed().deleteDraft(BIA));
    expect(t.ed().draft?.name).toBe(MINE);
    expect(sessionStorage.getItem("sites:tab-draft:acme/shop")).toBeNull();
  });
});

describe("the tab remembers its draft only while that draft is the one open", () => {
  const EDITOR = "/acme/shop/editor";
  const LINK = `${EDITOR}?block=home&draft=${BIA}`;
  const locked = async () => {
    const t = await open(LINK);
    expect(strip()).not.toBeNull();
    expect(t.ed().linked?.editing).toBe(false);
    expect(t.ed().canWrite).toBe(false);
    await act(async () => t.ed().edit("home", { ...HOME, name: "x" }));
    await tick(400);
    expect(t.calls).toEqual([]);
  };
  test("after Edit this draft, the plain address opens one's own: the next link is locked", async () => {
    localStorage.setItem(KEY, MINE);
    await open(LINK);
    await click(buttonNamed("Edit this draft"));
    expect((await open(EDITOR)).ed().draft?.name).toBe(MINE);
    await locked();
  });
  test("after a pick, and another tab that changed the draft used last: the next link is locked", async () => {
    const t = await open(EDITOR);
    await act(async () => t.ed().selectDraft(BIA));
    for (let i = 0; i < 4; i++) await tick();
    expect((await open(EDITOR)).ed().draft?.name).toBe(BIA);
    expect(sessionStorage.getItem("sites:tab-draft:acme/shop")).toContain(BIA);
    localStorage.setItem(KEY, MINE);
    expect((await open(EDITOR)).ed().draft?.name).toBe(MINE);
    await locked();
  });
});

describe("what is typed while another draft is on its way", () => {
  const typed = { ...HOME, name: "typed meanwhile" };
  /** Holds the read or the creation of the other draft, types in the open one, and lets it go. */
  const during = async (at: string, start: (ed: EditorState) => unknown, o: Opts = {}, offline = false) => {
    let go = () => {};
    let on = false;
    let down = false;
    const t = await open(at, { ...o, fail: () => down, wait: () => (on ? new Promise<void>((r) => (go = r)) : undefined) });
    on = true;
    await act(async () => void Promise.resolve(start(t.ed())).catch(() => {}));
    await tick();
    await act(async () => t.ed().edit("home", typed));
    down = offline;
    on = false;
    await act(async () => go());
    for (let i = 0; i < 8; i++) await tick();
    await tick(500);
    return t;
  };
  const saves = (calls: string[]) => calls.filter((c) => c.startsWith("save"));

  const EDITOR = "/acme/shop/editor";
  const LINK = `${EDITOR}?block=home&draft=${BIA}`;
  test("is saved in the draft it was typed in: another draft, a new one, one's own", async () => {
    let t = await during(EDITOR, (ed) => ed.selectDraft(BIA));
    expect(t.ed().draft?.name).toBe(BIA);
    expect(saves(t.calls)).toEqual([`save ${MINE}`]);
    localStorage.clear();
    t = await during(EDITOR, (ed) => ed.newDraft());
    expect(t.ed().draft?.name).not.toBe(MINE);
    expect(saves(t.calls)).toEqual([`save ${MINE}`]);
    localStorage.clear();
    sessionStorage.setItem("sites:tab-draft:acme/shop", JSON.stringify({ name: BIA, by: "edit" }));
    t = await during(LINK, (ed) => ed.leaveLinked());
    expect(t.ed().draft?.name).toBe(MINE);
    expect(saves(t.calls)).toEqual([`save ${BIA}`]);
  });
  test("when it cannot be saved, the draft it was typed in stays open, with it", async () => {
    for (const start of [(ed: EditorState) => ed.selectDraft(BIA), (ed: EditorState) => ed.newDraft()]) {
      localStorage.clear();
      const t = await during(EDITOR, start, {}, true);
      expect(t.ed().draft?.name).toBe(MINE);
      expect((t.ed().blocks.home!.body as { name: string }).name).toBe("typed meanwhile");
      expect(t.ed().unsaved).toBe(true);
      expect(saves(t.calls).every((c) => c === `save ${MINE}`)).toBe(true);
    }
  });
  test("an old form that says its text late says it to nobody", async () => {
    const t = await open(EDITOR);
    const old = t.ed();
    await act(async () => old.selectDraft(BIA));
    for (let i = 0; i < 4; i++) await tick();
    await act(async () => old.edit("home", typed));
    await tick(500);
    expect(t.calls).toEqual([]);
  });
  test("a deleted draft: its edits go once it is deleted, and never into the next one; a delete that fails keeps them", async () => {
    let t = await during(EDITOR, (ed) => ed.deleteDraft(MINE), { rows: [row(MINE, "u-ana"), row("ana-dddddddd", "u-ana")] });
    expect(t.ed().draft?.name).toBe("ana-dddddddd");
    expect(saves(t.calls)).toEqual([]);
    let down = true;
    t = await open(EDITOR, { fail: () => down });
    await act(async () => t.ed().edit("home", typed));
    await act(() => t.ed().deleteDraft(MINE).catch(() => {}));
    expect(t.ed().unsaved).toBe(true);
    down = false;
    await act(async () => void dispatchEvent(new Event("online")));
    await tick(400);
    expect(saves(t.calls).length).toBeGreaterThan(0);
    expect(t.ed().unsaved).toBe(false);
  });
});

describe("a section that changed", () => {
  const LINK = `/acme/shop/editor?block=home&section=${refOf(HOME, 2)}`;
  const inputs = () => [...document.querySelectorAll("input")].map((i) => i.value);
  test("with others of its type, the one in its place opens, and it says to check", async () => {
    const cms = new FakeCms({ ...BLOCKS(), home: { ...HOME, sections: [HOME.sections[0], HOME.sections[1], long("edited")] } } as never, longMeta(3));
    await open(LINK, { cms });
    expect(texts()).toContain("This section changed after the link.");
    expect(inputs()).toContain("edited");
  });
  test("one's own edit, and a reload: the same section", async () => {
    const t = await open(LINK);
    await act(async () => t.ed().edit("home", { ...HOME, sections: [HOME.sections[0], HOME.sections[1], long("edited")] }));
    await tick(500);
    const again = await open(location.pathname + location.search, { cms: t.cms });
    expect(inputs()).toContain("edited");
    expect(again.ed().draft?.name).toBe(MINE);
  });
  test("a reader's open section is followed when the owner adds one above it", async () => {
    const t = await open(`${LINK}&draft=${BIA}`);
    expect(inputs()).toContain("three");
    t.cms.saveAsOther("home", { ...HOME, sections: [long("new"), ...HOME.sections] } as never);
    await act(() => t.ed().refresh());
    for (let i = 0; i < 4; i++) await tick();
    expect(inputs()).toContain("three");
    expect(parsePlace(location.search).section?.index).toBe(3);
  });
});

describe("what the screen shows meanwhile", () => {
  const LINK = `/acme/shop/editor?block=shoes&draft=${BIA}`;
  test("the first page that loads is the link's", async () => {
    const seen: string[] = [];
    const see = () => document.querySelectorAll("iframe").forEach((f) => f.src && !seen.includes(f.src) && seen.push(f.src));
    const watch = new MutationObserver(see);
    watch.observe(document.body, { subtree: true, childList: true, attributes: true });
    await open("/acme/shop/editor?block=two", { rows: [{ ...row(MINE, "u-ana"), previewUrl: "https://shop.example.com/?__draft=p" } as never], preview: true });
    see();
    watch.disconnect();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.map((u) => new URL(u).pathname)).toEqual(seen.map(() => "/two"));
  });
  test("a page that only the other draft has: the way back to that draft, locked again", async () => {
    const t = await open(LINK.replace("shoes", "nope"));
    await click(buttonNamed("Open in my draft"));
    for (let i = 0; i < 6; i++) await tick();
    expect(t.ed().draft?.name).toBe(MINE);
    expect(texts()).toContain("isn't in this draft");
    await click(buttonNamed("Back to Bia Lima's draft"));
    for (let i = 0; i < 6; i++) await tick();
    expect(t.ed().draft?.name).toBe(BIA);
    expect(t.ed().canWrite).toBe(false);
    expect(t.ed().leftFrom).toBeNull();
    expect(localStorage.getItem(KEY)).toBe(MINE);
    expect(parsePlace(location.search)).toMatchObject({ block: "nope", draft: BIA });
    expect(t.calls).toEqual([]);
  });
  test("no new variant in a draft that is read only", async () => {
    await open(LINK);
    expect((buttonNamed("variant") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a change that does not come from the form (a chat's card, a live channel)", () => {
  const LINK = `/acme/shop/editor?block=home&draft=${BIA}`;
  const change = (block: string, path: string, value: unknown): Handoff => ({ kind: HANDOFF_KIND, id: crypto.randomUUID(), org: "acme", site: "shop", draft: BIA, summary: "A new name", changes: [{ block, path, value }], issuedAt: Date.now() }) as never;
  test("is refused in a locked draft, says why, and leaves nothing to save; it is taken after Edit this draft", async () => {
    const t = await open(LINK);
    const where = () => ({ org: "acme", site: "shop", draft: t.ed().draft!.name, canWrite: t.ed().canWrite });
    const edit = change("home", "/name", "From the chat");
    expect(answerOffer(where(), edit)).toEqual({ ok: false, reason: "read-only" });
    expect(outcomeLine(edit, { status: "refused", reason: "read-only" })).toContain("Edit this draft");
    // Also past that check: the store itself refuses, for a block that is there and for a new one.
    const asked = async (h: Handoff) => {
      let end: unknown;
      await act(async () => void (end = await applyHandoff(h, storeHandoffEditor(() => t.ed())).catch((e: unknown) => e)));
      await tick(500);
      return end;
    };
    expect(await asked(edit)).toBeInstanceOf(Error);
    expect(await asked(change("New", "", { __resolveType: "page", name: "New", path: "/new", sections: [] }))).toBeInstanceOf(Error);
    expect(t.calls).toEqual([]);
    expect(t.ed().unsaved).toBe(false);
    expect((t.ed().blocks.home!.body as { name: string }).name).toBe("Home");
    await click(buttonNamed("Edit this draft"));
    expect(answerOffer(where(), edit)).toEqual({ ok: true });
    expect(await asked(edit)).toMatchObject({ status: "saved", draft: BIA });
    expect(t.calls).toEqual([`save ${BIA}`]);
  });
});

describe("an agent's change relayed on the live channel (edit_open_draft, src/cms/relay.ts), in a link's locked draft", () => {
  const LINK = `/acme/shop/editor?block=home&draft=${BIA}`;
  test("is refused as read-only and nothing is saved; after Edit this draft it is saved", async () => {
    let on: import("../web/editor/watch").WatchHandlers | null = null;
    const replies: string[] = [];
    const said: Array<{ relay?: boolean }> = [];
    const watch: import("../web/editor/watch").Watch = (h) => ((on = h), { close: () => void (on = null), say: (m) => void said.push(m), reply: (r) => void replies.push(r) });
    const Receiver = () => (useHandoffReceiver("acme", "shop", () => {}), null);
    const t = await open(LINK, { watch, extra: <Receiver /> });
    await act(async () => on!.onOpen("u-ana"));
    await tick(500);
    // The tab takes relayed changes (its token may write), so the site's object can send one to it.
    expect(said.some((m) => m.relay === true)).toBe(true);
    expect(t.ed().draft!.name).toBe(BIA);
    expect(t.ed().canWrite).toBe(false);
    const relay = async (id: string, h: Handoff) => {
      const n = replies.length;
      await act(async () => on!.onRelay!({ t: "relay", id, handoff: h }));
      for (let i = 0; i < 40 && replies.length === n; i++) await tick(50);
      return JSON.parse(replies.at(-1)!);
    };
    const h = (): Handoff => ({ kind: HANDOFF_KIND, id: crypto.randomUUID(), org: "acme", site: "shop", draft: BIA, summary: "A new name", changes: [{ block: "home", path: "/name", value: "From a terminal" }], issuedAt: Date.now() });
    expect(await relay("r1", h())).toEqual({ t: "relayed", id: "r1", outcome: { status: "refused", reason: "read-only" } });
    expect(relayAnswer(h(), { delivered: true, outcome: { status: "refused", reason: "read-only" } }).text).toContain("Edit this draft");
    expect(t.calls).toEqual([]);
    expect(t.ed().unsaved).toBe(false);
    expect((t.ed().blocks.home!.body as { name: string }).name).toBe("Home");
    await click(buttonNamed("Edit this draft"));
    expect((await relay("r2", h())).outcome).toMatchObject({ status: "saved", draft: BIA });
    expect(t.calls).toEqual([`save ${BIA}`]);
  });
});

describe("what is not the draft's, while a link's draft is read only", () => {
  const LINK = `/acme/shop/assets?draft=${BIA}`;
  const files = { list: async () => ({ storage: { id: "s", name: "shop", publicUrlBase: null }, items: [], next: null }) } as never;
  test("files are uploaded as usual, but not by a person who may only read", async () => {
    const screen = <AssetsProvider api={files}><AssetsView /></AssetsProvider>;
    const t = await open(LINK, { screen });
    expect(t.ed().canWrite).toBe(false);
    // "Upload" is over the list, in a box that is hidden for who may not.
    const upload = () => [...document.querySelectorAll("button")].some((b) => b.textContent === "Upload" && !b.closest(".hidden"));
    expect(upload()).toBe(true);
    await open(LINK, { screen, canWrite: false });
    expect(upload()).toBe(false);
  });
  test("the settings that are the draft's cannot be changed until Edit this draft, and say so", async () => {
    const cms = new FakeCms({ ...BLOCKS(), CMS: { __resolveType: "cms-settings" } } as never, longMeta(3));
    const t = await open(LINK, { screen: <CmsSettings />, cms });
    const off = () => [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].map((s) => s.disabled);
    expect(off().length).toBeGreaterThan(0);
    expect(off()).not.toContain(false);
    expect(texts()).toContain("These are the settings of the open draft");
    await click(buttonNamed("Edit this draft"));
    expect(off()[0]).toBe(false);
    expect(texts()).not.toContain("These are the settings of the open draft");
    expect(t.calls).toEqual([]);
  });
});
