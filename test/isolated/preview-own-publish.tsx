// After this tab's own publish, the draft is read again and its preview address gets a new `__draft` pointer (live
// moved). Live over the emptied draft is what the frame already shows, so the preview does not ask the page for an HTML
// swap (one that, on a site whose draft render is cold after a publish, hung until the bar's 15 s timeout and a reload).
// A save's pointer, and a later pointer change, still swap as before.
import "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import { CmsError, type CmsClient } from "../../web/editor/cms";
import { DraftPreview } from "../../web/editor/content";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import { studioModuleUrl } from "../../web/studio/studio-modules/messages";
import { createRoot, FakeCms, longMeta, tick } from "../editor-harness";

setDefaultTimeout(30_000);

const SITE = "https://preview.example";
const at = (token: string) => `${SITE}/?__draft=${encodeURIComponent(`drafts.example/sites/shop/drafts/ana-draft001/index.json@${token}`)}`;
const section = (title: string) => ({ __resolveType: "site/sections/Long.tsx", field1: title });
const page = (title: string) => ({ __resolveType: "page", name: "Home", path: "/", sections: [section(title)] });

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

/** What the next publish answers: live with the whole draft emptied (the default), live with a save left in the draft,
 * nothing new, or refused (`publish_conflict`) / lost (`publish_unknown`, it may have gone live). */
type PublishAnswer = "emptied" | "not-emptied" | "up-to-date" | "publish_conflict" | "publish_unknown";

/** The preview of the home page over a draft whose pointer moves on a publish, a save, or someone else's change. */
async function open() {
  const cms = new FakeCms({ "pages-home": page("Hello") }, longMeta(1));
  cms.previewUrl = at("tok1");
  let pointer = at("tok1");
  const base = cms.client();
  const row = (name: string) => ({ name, slug: name, createdBy: "ana", via: "web", createdAt: "2026-01-01T00:00:00Z", previewUrl: name === "ana-draft001" ? pointer : at("other1") });
  const draft = () => row("ana-draft001");
  let published = 0;
  const knobs = {
    answer: "emptied" as PublishAnswer,
    /** The next reads of the draft fail. */
    failReads: false,
    /** Holds the reads of the publishing draft (not of another one) until it settles. */
    readGate: null as Promise<void> | null,
  };
  const client = Object.assign(Object.create(null), base, {
    listDrafts: async () => [draft(), row("ana-draft002")],
    getDraft: async (name: string) => {
      await new Promise((r) => setTimeout(r, 1));
      if (name === "ana-draft001") await knobs.readGate;
      if (knobs.failReads) throw new CmsError("unavailable", 503);
      return row(name);
    },
    publish: async () => {
      await new Promise((r) => setTimeout(r, 1));
      const answer = knobs.answer;
      if (answer === "publish_conflict") throw new CmsError("refused", 409, "publish_conflict", { conflicts: [] });
      // Nothing new: nothing moves.
      if (answer === "up-to-date") return { result: "up-to-date", revision: null, draftEmptied: true };
      // The publish may have gone live: the pointer moved.
      pointer = at(`pub${++published}`);
      if (answer === "publish_unknown") throw new CmsError("lost", 502, "publish_unknown");
      return { result: "published", revision: `rel${published}`, draftEmptied: answer === "emptied" };
    },
    // A save answers with the draft and its new pointer (`cms.draft`).
    save: async (...args: unknown[]) => {
      const r = await (base as unknown as { save(...a: unknown[]): Promise<Record<string, unknown>> }).save(...args);
      pointer = at(`save${cms.saves.length}`);
      return { ...r, draft: draft() };
    },
  }) as CmsClient;
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" previewFromSettings>
        <Grab />
        <DraftPreview path="/" page="pages-home" />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 20 && !document.querySelector("iframe"); i++) await tick();
  const ed = () => ref.ed!;
  await act(() => ed().load(["pages-home"]));
  await tick();
  // The page's document: it says deco:ready, loads HTML swap, and records what the editor asks of it.
  const asked: Array<{ type: string; url?: string; id?: number }> = [];
  const frames = () => [...document.querySelectorAll("iframe")];
  const frame = frames()[0]!;
  const win = { postMessage: (m: { type: string; url?: string; id?: number }) => void asked.push(m) } as unknown as Window;
  Object.defineProperty(frame, "contentWindow", { value: win, configurable: true });
  const say = (data: unknown) => act(async () => void window.dispatchEvent(new MessageEvent("message", { data, origin: SITE, source: win as never })));
  await act(async () => void frame.dispatchEvent(new Event("load")));
  await say({ type: "deco:ready" });
  await say({ type: "deco:loaded", url: studioModuleUrl(location.origin, "html-swap", process.env.EDITOR_BUILD ?? "") });
  // The first load's bar ends after its grace.
  for (let i = 0; i < 40 && document.querySelector('[role="progressbar"]'); i++) await tick(50);
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const swaps = () => asked.filter((m) => m.type === "html-swap:refresh");
  return {
    cms,
    knobs,
    ed,
    /** This tab publishes; the error of a refused or lost publish is `failed`. */
    publish: async (answer: PublishAnswer = "emptied") => {
      knobs.answer = answer;
      let failed: unknown = null;
      await act(async () => void (await ed().publish("").catch((e: unknown) => void (failed = e))));
      for (let i = 0; i < 5; i++) await tick();
      return failed as CmsError | null;
    },
    frames,
    swaps,
    say,
    busy: () => !!document.querySelector('[role="progressbar"]'),
    /** Someone else changed the draft: the pointer moves, and this tab reads it (as the watch channel makes it). */
    otherChange: async (token: string) => {
      pointer = at(token);
      await act(() => ed().updatePage());
      for (let i = 0; i < 5; i++) await tick();
    },
  };
}

describe("the preview after this tab's own publish", () => {
  test("the publish's new pointer: no HTML swap, no reload, the bar idle; a later change of someone else swaps", async () => {
    const p = await open();
    expect(p.frames().map((f) => f.src)).toEqual([at("tok1")]);
    expect(p.swaps()).toEqual([]);
    expect(p.busy()).toBe(false);
    await p.publish();
    // The store read the draft again: the address moved to the publish's pointer.
    expect(p.ed().previewOf("/")).toBe(at("pub1"));
    // Nothing asked of the page, and the frame is the same document (no reload, no frame loading behind it).
    expect(p.swaps()).toEqual([]);
    expect(p.frames().map((f) => f.src)).toEqual([at("tok1")]);
    expect(p.busy()).toBe(false);
    // Another person's change, still inside the publish's window: a pointer that is not the publish's, so it swaps.
    await p.otherChange("ana2");
    expect(p.swaps()).toHaveLength(1);
    expect(p.swaps()[0]!.url).toBe(at("ana2"));
    expect(p.busy()).toBe(true);
    await p.say({ type: "html-swap:end", id: p.swaps()[0]!.id });
    await tick(50);
    expect(p.frames()).toHaveLength(1);
  });

  test("a save right after the publish still swaps its pointer in", async () => {
    const p = await open();
    await p.publish();
    expect(p.swaps()).toEqual([]);
    await act(async () => p.ed().edit("pages-home", page("After")));
    for (let i = 0; i < 100 && p.ed().unsaved; i++) await tick();
    for (let i = 0; i < 5; i++) await tick();
    expect(p.cms.saves).toHaveLength(1);
    expect(p.swaps()).toHaveLength(1);
    expect(p.swaps()[0]!.url).toBe(at("save1"));
  });

  test("without a publish of this tab, a new pointer swaps as before", async () => {
    const p = await open();
    await p.otherChange("ana2");
    expect(p.swaps().map((s) => s.url)).toEqual([at("ana2")]);
  });

  test("the own publish's pointer arrives as a save's (a save ended < 3 s before): it swaps as before, and so does the next person's", async () => {
    const p = await open();
    await act(async () => p.ed().edit("pages-home", page("Before")));
    for (let i = 0; i < 100 && p.ed().unsaved; i++) await tick();
    for (let i = 0; i < 5; i++) await tick();
    expect(p.swaps().map((s) => s.url)).toEqual([at("save1")]);
    await p.publish();
    expect(p.swaps().map((s) => s.url)).toEqual([at("save1"), at("pub1")]);
    await p.otherChange("ana2");
    expect(p.swaps().map((s) => s.url)).toEqual([at("save1"), at("pub1"), at("ana2")]);
  });

  test("an up-to-date publish moves nothing and keeps nothing back: the next person's pointer swaps", async () => {
    const p = await open();
    await p.publish("up-to-date");
    expect(p.ed().ownPublishPointer()).toBeNull();
    expect(p.swaps()).toEqual([]);
    await p.otherChange("ana2");
    expect(p.swaps().map((s) => s.url)).toEqual([at("ana2")]);
  });

  test("the read after the publish fails: nothing is kept back, the next pointer swaps", async () => {
    const p = await open();
    p.knobs.failReads = true;
    await p.publish();
    p.knobs.failReads = false;
    expect(p.ed().ownPublishPointer()).toBeNull();
    expect(p.ed().previewOf("/")).toBe(at("tok1"));
    await p.otherChange("ana2");
    expect(p.swaps().map((s) => s.url)).toEqual([at("ana2")]);
  });

  test("a refused publish (publish_conflict) keeps nothing back", async () => {
    const p = await open();
    expect((await p.publish("publish_conflict"))?.code).toBe("publish_conflict");
    expect(p.ed().ownPublishPointer()).toBeNull();
    await p.otherChange("ana2");
    expect(p.swaps().map((s) => s.url)).toEqual([at("ana2")]);
  });

  test("a lost publish (publish_unknown) keeps nothing back: the moved pointer swaps when it is read", async () => {
    const p = await open();
    expect((await p.publish("publish_unknown"))?.code).toBe("publish_unknown");
    expect(p.ed().ownPublishPointer()).toBeNull();
    await p.otherChange("pub1");
    expect(p.swaps().map((s) => s.url)).toEqual([at("pub1")]);
  });

  test("a publish that left a save in the draft (draftEmptied false): its pointer swaps", async () => {
    const p = await open();
    await p.publish("not-emptied");
    expect(p.ed().ownPublishPointer()).toBeNull();
    expect(p.swaps().map((s) => s.url)).toEqual([at("pub1")]);
  });

  test("another draft opened before the read after the publish answered: that read changes nothing", async () => {
    const p = await open();
    let release = () => {};
    p.knobs.readGate = new Promise<void>((r) => (release = r));
    await p.publish();
    await act(async () => p.ed().selectDraft("ana-draft002"));
    for (let i = 0; i < 10 && p.ed().draft?.name !== "ana-draft002"; i++) await tick();
    expect(p.ed().draft?.name).toBe("ana-draft002");
    p.knobs.readGate = null;
    release();
    for (let i = 0; i < 5; i++) await tick();
    expect(p.ed().draft?.name).toBe("ana-draft002");
    expect(p.ed().ownPublishPointer()).toBeNull();
  });
});
