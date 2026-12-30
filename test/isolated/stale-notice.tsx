// The notice over a page that changed elsewhere (web/editor/stale-notice.tsx), against the CMS's real save and publish
// code. The channel is the test's: it says what the site's object would say.
import { useDom, createRoot } from "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import type { Change } from "../../src/cms/watch-messages";
import { ConflictDialog } from "../../web/editor/conflict-dialog";
import { StaleNotice } from "../../web/editor/stale-notice";
import { CmsClient } from "../../web/editor/cms";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import type { Watch, WatchHandlers } from "../../web/editor/watch";
import { realCms } from "../real-cms";

useDom();
setDefaultTimeout(60_000);

type Obj = Record<string, unknown>;
const hero = (title: string) => ({ __resolveType: "site/sections/Hero.tsx", title, sub: "Sub", image: "a.png" });
const shelf = (title: string) => ({ __resolveType: "site/sections/Shelf.tsx", title, size: 4 });
const home = (sections: Obj[]) => ({ __resolveType: "website/pages/Page.tsx", name: "Home", path: "/", sections });
const pause = () => new Promise<void>((r) => setTimeout(r, 1));
/** One turn of the timers, with the renders and effects that it caused. */
const turn = () => act(pause);
/** Waits for a state, never for a time: how long the work takes depends on the machine. */
async function until(what: string, ok: () => boolean, next = turn) {
  for (const end = Date.now() + 20_000; !ok(); await next()) if (Date.now() > end) throw new Error(`never happened: ${what}`);
}
/** The calls of the open tab's client: started, and not answered yet. */
let calls = { started: 0, open: 0 };
/** Everything that was asked is done: no call is open, and none starts in 20 turns (between two calls the store waits
 * for a few timers of 0 ms at most). After this, a notice that is not on screen does not come. */
async function idle(next = turn) {
  let quiet = 0;
  let seen = calls.started;
  await until("the tab has no more calls", () => {
    quiet = calls.open || calls.started !== seen ? 0 : quiet + 1;
    seen = calls.started;
    return quiet > 20;
  }, next);
}

let end: (() => Promise<void>) | null = null;
afterEach(async () => {
  await end?.();
  end = null;
  localStorage.clear();
});

async function open(cms: Awaited<ReturnType<typeof realCms>>) {
  const ref: { ed: EditorState | null } = { ed: null };
  let on: WatchHandlers | null = null;
  const watch: Watch = (h) => ((on = h), { close: () => void (on = null), say: () => {}, reply: () => {} });
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const send = cms.transport("usr_ana");
  const mine = (calls = { started: 0, open: 0 }); // the last test's tab can still have a call open
  const client = new CmsClient(async (tool, args) => {
    mine.started++;
    mine.open++;
    try {
      return await send(tool, args);
    } finally {
      mine.open--;
    }
  });
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" watch={watch}>
        <Grab />
        <StaleNotice name="home" isPage />
        <div data-form-block="home">
          <input id="home-field" />
        </div>
        <ConflictDialog />
      </EditorProvider>,
    ),
  );
  await until("the draft is open", () => !!ref.ed?.index);
  const ed = () => ref.ed!;
  await act(() => ed().load(["home"]));
  await act(async () => on!.onOpen("usr_ana"));
  await idle();
  end = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const hear = (c: Change) => on!.onChange(c);
  const say = async (c: Change) => {
    await act(async () => hear(c));
    await idle();
  };
  return {
    ed,
    client,
    hear,
    say,
    saved: async () => {
      await until("the edit is saved", () => !ed().unsaved);
      await idle();
    },
    refused: () => until("the save failed", () => ed().save.kind === "error"),
    reconnect: async () => {
      await act(async () => on!.onOpen("usr_ana"));
      await idle();
    },
    edit: (f: (b: Obj) => Obj) => act(async () => ed().edit("home", f(structuredClone(ed().blocks.home!.body) as Obj))),
  };
}
const notice = () => document.querySelector('[data-testid="stale-notice"]')?.textContent ?? null;
const press = async (name: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent === name);
  if (!b) throw new Error(`no button ${name}`);
  await act(async () => b.click());
  await idle();
};
const at = 1793800000;
const saved = (version: string | null, by = "usr_bia", draft = "ana-draft001"): Change => ({ t: "saved", draft, blocks: { home: version }, by, at });
const released = (by = "usr_bia"): Change => ({ t: "released", draft: "bia-2", by, at });
/** The version of the page in the draft now. */
const versionOf = async (cms: Awaited<ReturnType<typeof realCms>>) => (await cms.client("usr_bia").blocks("ana-draft001", ["home"])).versions.home!;

describe("a page that changed elsewhere", () => {
  test("up to date: nothing on screen, also when the channel opens again", async () => {
    const t = await open(await realCms({ home: home([hero("Hello")]) }));
    await t.reconnect();
    expect(notice()).toBeNull();
  });

  test("someone saved it in this draft: who, what changed, and the update", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const t = await open(cms);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [shelf("Best"), shelf("New")] }));
    await t.say(saved(await versionOf(cms)));
    expect(notice()).toContain("This page changed since you opened it");
    expect(notice()).toContain("Someone saved at"); // no people here: never a raw id
    expect(notice()).not.toContain("usr_bia");
    expect((t.ed().blocks.home!.body as { sections: Obj[] }).sections[0]!.title).toBe("Hello"); // nothing changes by itself
    await press("See what changed");
    expect(notice()).toMatch(/Added.*Shelf.*Removed.*Hero/);
    await press("Update page");
    await act(() => t.ed().load(["home"]));
    expect(notice()).toBeNull();
    expect((t.ed().blocks.home!.body as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Best", "New"]);
  });

  test("a save in another draft is no news here", async () => {
    const t = await open(await realCms({ home: home([hero("Hello")]) }));
    await t.say(saved("v-other", "usr_bia", "bia-2"));
    expect(notice()).toBeNull();
  });

  test("this tab's own saves: no notice, also when the news of an older one comes last", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const t = await open(cms);
    const versions: string[] = [];
    for (const title of ["One", "Two"]) {
      await t.edit((b) => ({ ...b, sections: [hero(title)] }));
      // The news can come before the save's own answer.
      await t.saved();
      versions.push(await versionOf(cms));
    }
    await t.say(saved(versions[1]!, "usr_ana"));
    await t.say(saved(versions[0]!, "usr_ana"));
    expect(notice()).toBeNull();
    // Another tab of the same person (or a chat's change that another frame applied): updated by itself, no notice.
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Other tab")] }));
    await t.say(saved(await versionOf(cms), "usr_ana"));
    expect(notice()).toBeNull();
    await act(() => t.ed().load(["home"])); // the form reads it again, as after "Update page"
    expect((t.ed().blocks.home!.body as { sections: Obj[] }).sections[0]!.title).toBe("Other tab");
  });

  test("the same person elsewhere while a field of the block's form has the focus: the notice stays", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const t = await open(cms);
    // A rich text's link or color box keeps what is typed until the focus leaves: nothing is pending yet.
    (document.getElementById("home-field") as HTMLInputElement).focus();
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Other tab")] }));
    await t.say(saved(await versionOf(cms), "usr_ana"));
    expect(notice()).toContain("another tab");
    expect((t.ed().blocks.home!.body as { sections: Obj[] }).sections[0]!.title).toBe("Hello");
    (document.activeElement as HTMLElement | null)?.blur();
  });

  test("the same person elsewhere, over an edit of this tab that is not saved: the notice stays, and the save asks", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const t = await open(cms);
    cms.hooks.offline = true;
    await t.edit((b) => ({ ...b, sections: [hero("Mine")] }));
    await t.refused();
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Other tab")] }));
    await t.say(saved(await versionOf(cms), "usr_ana"));
    cms.hooks.offline = false;
    await idle();
    expect(notice()).toContain("another tab");
    expect((t.ed().blocks.home!.body as { sections: Obj[] }).sections[0]!.title).toBe("Mine");
    await press("Compare versions");
    expect(t.ed().conflicts).toMatchObject([{ name: "home", mine: home([hero("Mine")]), theirs: home([hero("Other tab")]) }]);
    await act(() => t.ed().resolveConflict("home", "mine"));
    await idle();
    expect(((await cms.body("home")) as { sections: Obj[] }).sections[0]!.title).toBe("Mine");
  });

  test("the news of an own save that comes before its answer waits for it", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const t = await open(cms);
    let answer = () => {};
    let told = false;
    cms.hooks.beforeAnswer = async (sent) => {
      if (!sent.some((c) => c.method === "blocks.apply")) return;
      cms.hooks.beforeAnswer = undefined;
      const answered = new Promise<void>((r) => (answer = r));
      t.hear(saved(await versionOf(cms), "usr_ana"));
      told = true;
      await answered;
    };
    await t.edit((b) => ({ ...b, sections: [hero("Mine")] }));
    await until("the news came", () => told);
    for (let i = 0; i < 20; i++) await turn();
    expect(t.ed().unsaved).toBe(true); // the save has no answer yet
    expect(notice()).toBeNull();
    answer();
    await t.saved();
    expect(notice()).toBeNull();
  });

  test("after a lost connection it compares once, and finds what was not told", async () => {
    const cms = await realCms({ home: home([hero("Hello")]) });
    const t = await open(cms);
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    let reads = 0;
    const read = t.client.indexAndChanges.bind(t.client);
    t.client.indexAndChanges = (d) => (reads++, read(d));
    await t.reconnect();
    expect(reads).toBe(1);
    expect(notice()).toContain("Someone saved at"); // the draft's mark says who and when
  });

  test("another draft was published: a page that this draft did not change", async () => {
    const cms = await realCms({ home: home([hero("Hello")]), other: home([]) });
    const t = await open(cms);
    await cms.publishAsOther("other", (b) => ({ ...b, name: "Other" }));
    const before = calls.started;
    await t.say(released());
    expect(calls.started).toBeGreaterThan(before); // it did compare
    expect(notice()).toBeNull(); // the release did not change this page
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [hero("Theirs")] }));
    await t.say(released());
    expect(notice()).toContain("Someone published at");
    expect(notice()).toContain("Update page");
  });

  test("an edit that is not saved: Compare versions opens the question of the conflict, and Mine is kept", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const t = await open(cms);
    cms.hooks.offline = true;
    await t.edit((b) => ({ ...b, sections: [hero("Mine"), shelf("Best")] }));
    await t.refused();
    await cms.saveAsOther("home", (b) => ({ ...b, sections: [hero("Theirs"), shelf("Best")] }));
    await t.say(saved(await versionOf(cms)));
    cms.hooks.offline = false;
    expect(notice()).not.toContain("Update page");
    await press("Compare versions");
    expect(t.ed().conflicts).toMatchObject([{ name: "home", mine: home([hero("Mine"), shelf("Best")]), theirs: home([hero("Theirs"), shelf("Best")]) }]);
    expect(document.querySelector('[data-testid="conflict-dialog"]')).not.toBeNull();
    expect(notice()).toBeNull(); // the question is open: one thing at a time
    await act(() => t.ed().resolveConflict("home", "mine"));
    await idle();
    expect(((await cms.body("home")) as { sections: Obj[] }).sections[0]!.title).toBe("Mine");
    expect(notice()).toBeNull();
  });

  test("the draft has its own copy and live moved: the question a publish would ask, before it", async () => {
    const cms = await realCms({ home: home([hero("Hello"), shelf("Best")]) });
    const t = await open(cms);
    await t.edit((b) => ({ ...b, sections: [hero("Mine"), shelf("Best")] }));
    await t.saved();
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [hero("Hello"), shelf("Theirs")] }));
    await t.say(released());
    expect(notice()).toContain("Your draft also changed it");
    await press("See what changed");
    expect(notice()).not.toContain("Compared with your draft"); // this tab knows the start
    expect(notice()).not.toContain("Hero");
    await press("Compare versions");
    expect(t.ed().conflicts).toMatchObject([{ name: "home", publish: true, base: home([hero("Hello"), shelf("Best")]) }]);
    expect(notice()).toBeNull(); // the question is open: one thing at a time
    await act(() => t.ed().resolveConflict("home", "mine"));
    await idle();
    expect(notice()).toBeNull();
    // The choice counts: the publish does not ask again.
    await act(async () => void (await t.ed().publish("")));
    expect(((await cms.live("home")) as { sections: Obj[] }).sections.map((s) => s.title)).toEqual(["Mine", "Best"]);
  });

  test("deleted elsewhere", async () => {
    const cms = await realCms({ home: home([hero("Hello")]), other: home([]) });
    const t = await open(cms);
    await cms.deleteAsOther("home");
    await t.say(saved(null));
    expect(notice()).toContain("changed since");
    await press("See what changed");
    expect(notice()).toContain("It was deleted.");
    await press("Update page");
    expect(notice()).toBeNull();
    expect(t.ed().blocks.home).toBeUndefined();
  });
});

describe("a saved block that the page uses changed elsewhere", () => {
  const ref = (name: string) => ({ __resolveType: name });
  const menu = (title: string) => ({ __resolveType: "site/sections/Menu.tsx", title });
  /** The page uses Header Night, which uses Main Menu. Only the page is loaded. */
  const site = () => realCms({ home: home([ref("Header%20Night"), hero("Hello")]), "Header%20Night": { ...hero("Night"), menu: ref("Main Menu") }, "Main Menu": menu("Menu"), Unused: shelf("Unused") });
  const versionIn = async (cms: Awaited<ReturnType<typeof realCms>>, name: string) => (await cms.client("usr_bia").blocks("ana-draft001", [name])).versions[name]!;
  const savedOf = (name: string, version: string | null, by = "usr_bia"): Change => ({ t: "saved", draft: "ana-draft001", blocks: { [name]: version }, by, at });

  test("saved in this draft: the page's notice names it, and the update reads it again", async () => {
    const cms = await site();
    const t = await open(cms);
    expect(t.ed().blocks["Header%20Night"]).toBeUndefined();
    await cms.saveAsOther("Header%20Night", (b) => ({ ...b, title: "New night" }));
    await t.say(savedOf("Header%20Night", await versionIn(cms, "Header%20Night")));
    expect(notice()).toContain("This page changed since you opened it");
    expect(notice()).toContain("Someone saved at");
    expect(notice()).toContain("You opened it at");
    await press("See what changed");
    expect(notice()).toContain("ChangedHeader Night");
    await press("Update page");
    expect(notice()).toBeNull();
    await t.reconnect();
    expect(notice()).toBeNull();
    await act(() => t.ed().load(["Header%20Night"]));
    expect((t.ed().blocks["Header%20Night"]!.body as Obj).title).toBe("New night");
  });

  test("published from another draft, nested, with the page's own change: one notice with both", async () => {
    const cms = await site();
    const t = await open(cms);
    await cms.publishAsOther("Main Menu", () => menu("New menu"));
    await t.say(released());
    expect(notice()).toContain("Someone published at");
    await cms.publishAsOther("home", (b) => ({ ...b, sections: [ref("Header%20Night"), hero("Theirs")] }));
    await t.say(released());
    expect(document.querySelectorAll('[data-testid="stale-notice"]')).toHaveLength(1);
    await press("See what changed");
    expect(notice()).toMatch(/Changed.*Hero.*ChangedMain Menu/);
    await press("Update page");
    expect(notice()).toBeNull();
  });

  test("a block that the page does not use is no news", async () => {
    const cms = await site();
    const t = await open(cms);
    await cms.publishAsOther("Unused", (b) => ({ ...b, title: "Other" }));
    const before = calls.started;
    await t.say(released());
    expect(calls.started).toBeGreaterThan(before); // it did compare
    expect(notice()).toBeNull();
  });

  test("deleted elsewhere, then found by the comparison after a lost connection", async () => {
    const cms = await site();
    const t = await open(cms);
    await cms.deleteAsOther("Main Menu");
    await t.reconnect();
    await press("See what changed");
    expect(notice()).toContain("RemovedMain Menu");
    await press("Update page");
    expect(notice()).toBeNull();
  });

  test("this tab's own save and discard of it: no notice", async () => {
    const cms = await site();
    const t = await open(cms);
    await act(() => t.ed().load(["Header%20Night"]));
    await act(async () => t.ed().edit("Header%20Night", { ...hero("Mine"), menu: ref("Main Menu") }));
    await t.saved();
    await t.say(savedOf("Header%20Night", await versionIn(cms, "Header%20Night"), "usr_ana"));
    expect(notice()).toBeNull();
    // Every notice that enters the page, also one that leaves at once.
    const shown: string[] = [];
    const note = (all: MutationRecord[]) => {
      for (const n of all.flatMap((m) => [...m.addedNodes])) if ((n as Element).matches?.('[data-testid="stale-notice"]')) shown.push(n.textContent ?? "");
    };
    const watching = new MutationObserver(note);
    watching.observe(document.body, { childList: true, subtree: true });
    const done = t.ed().discardChanges(["Header%20Night"]);
    // In one act: the page renders late, when the news was already compared.
    await act(async () => {
      t.hear(savedOf("Header%20Night", null, "usr_ana"));
      await done;
      await idle(pause);
    });
    await idle();
    note(watching.takeRecords());
    watching.disconnect();
    expect(shown).toEqual([]);
  });

  test("an edit of it that is not saved: Compare versions, about that block", async () => {
    const cms = await site();
    const t = await open(cms);
    await act(() => t.ed().load(["Header%20Night"]));
    cms.hooks.offline = true;
    await act(async () => t.ed().edit("Header%20Night", { ...hero("Mine"), menu: ref("Main Menu") }));
    await t.refused();
    await cms.saveAsOther("Header%20Night", (b) => ({ ...b, title: "Theirs" }));
    await t.say(savedOf("Header%20Night", await versionIn(cms, "Header%20Night")));
    cms.hooks.offline = false;
    expect(notice()).toContain("You have an edit that is not saved yet");
    expect(notice()).not.toContain("Update page");
    await press("Compare versions");
    expect(t.ed().conflicts).toMatchObject([{ name: "Header%20Night", mine: { title: "Mine" }, theirs: { title: "Theirs" } }]);
    expect(notice()).toBeNull();
    await act(() => t.ed().resolveConflict("Header%20Night", "mine"));
    await idle();
    expect(((await cms.body("Header%20Night")) as Obj).title).toBe("Mine");
    expect(notice()).toBeNull();
  });

  test("the draft has its own copy of it and live moved: the question a publish would ask", async () => {
    const cms = await site();
    await cms.saveAsOther("Header%20Night", (b) => ({ ...b, title: "Draft" }));
    const t = await open(cms); // the draft's copy is there, and not loaded in this tab
    await cms.publishAsOther("Header%20Night", (b) => ({ ...b, title: "Live" }));
    await t.say(released());
    expect(notice()).toContain("Your draft also changed it");
    await press("Compare versions");
    expect(t.ed().conflicts).toMatchObject([{ name: "Header%20Night", publish: true, mine: { title: "Draft" }, theirs: { title: "Live" } }]);
    await act(() => t.ed().resolveConflict("Header%20Night", "mine"));
    await idle();
    expect(notice()).toBeNull();
  });
});
