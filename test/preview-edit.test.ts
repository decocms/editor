// Editing a section inside the preview: the page edits the selected section with its own `Edit`, and the editor trusts
// only the preview's frames at their origin, checks every message, offers only the sections that the page named, saves
// only props that fit the section's schema, through the panel's own write path, and stops when the selection goes.
import { useDom } from "./dom";
import { describe, expect, test } from "bun:test";
import { StudioChannelHost } from "../web/studio/components/sandbox/preview/studio-channel-host";
import { parseSections } from "../web/studio/components/sections-editor/parse-sections";
import type { SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";
import type { RawSection } from "../web/studio/components/sections-editor/section-types";
import {
  SECTION_INDEX_ATTR,
  tagSections,
} from "../web/studio/studio-modules/wireframe";
import { editFrames } from "../web/editor/content";
import {
  createPreviewEditSession,
  EDIT_CAPABILITIES,
  EDIT_FLUSH_GRACE_MS,
  EDIT_MAX_VALUE_BYTES,
  EDIT_MESSAGE,
  parseEditMessage,
  type EditorToPageEditMessage,
  type EditTarget,
  type PreviewEditOptions,
} from "../web/editor/preview-edit-protocol";
import {
  previewEditOf,
  sectionFormOf,
  withSectionAt,
  type PreviewEditInput,
} from "../web/editor/section-form";
import {
  createWidgetSession,
  WIDGET_MESSAGE,
} from "../web/editor/site-widget-protocol";
import { sectionVariantKey } from "../web/editor/variants";

useDom();

const SITE = "https://shop.deco.site";
const KEY = "site/sections/JournalCards.tsx";
const schema: SchemaProperty = {
  type: "object",
  required: ["title"],
  properties: {
    title: { type: "string" },
    posts: {
      type: "array",
      items: {
        type: "object",
        properties: { title: { type: "string" }, image: { type: "string" } },
      },
    },
  },
};
const props = { title: "Journal", posts: [{ title: "One" }] };

type Posted = { message: EditorToPageEditMessage; origin: string };
const frameOf = (posted: Posted[]) => ({
  postMessage: (message: EditorToPageEditMessage, origin: string) =>
    void posted.push({ message, origin }),
});

function setup(opts: Partial<PreviewEditOptions> = {}) {
  const posted: Posted[] = [];
  const frame = frameOf(posted);
  const applied: unknown[] = [];
  const logs: string[] = [];
  const picks: { accept: string; end(url: string | null): Promise<void> }[] =
    [];
  let frames = [{ window: frame, origin: SITE }];
  const clock = { t: 1000 };
  const s = createPreviewEditSession({
    frames: () => frames,
    now: () => clock.t,
    locale: "pt-BR",
    readOnly: false,
    userActive: () => true,
    log: (m) => void logs.push(m),
    pickAsset: (accept) =>
      new Promise((resolve) => {
        picks.push({
          accept,
          end: async (url) => {
            resolve(url);
            await Promise.resolve();
            await Promise.resolve();
          },
        });
      }),
    ...opts,
  });
  const target = (over: Partial<EditTarget> = {}): EditTarget => ({
    id: "draft\u0000home\u00000\u00002\u00000\u0000home\u0000" + KEY,
    scope: "draft\u0000home",
    sectionIndex: 2,
    manifestKey: KEY,
    props,
    schema,
    apply: (next) => {
      applied.push(next);
      return null;
    },
    ...over,
  });
  const send = (
    data: unknown,
    from: { origin?: string; source?: unknown } = {},
  ) =>
    s.receive({
      origin: from.origin ?? SITE,
      source: "source" in from ? from.source : frame,
      data,
    });
  const ready = (keys = [KEY], from?: { origin?: string; source?: unknown }) =>
    send({ type: EDIT_MESSAGE.ready, version: 1, keys }, from);
  const change = (value: unknown, sectionIndex = 2) =>
    send({ type: EDIT_MESSAGE.change, sectionIndex, value });
  const types = () => posted.map((p) => p.message.type);
  const setFrames = (next: typeof frames) => void (frames = next);
  return {
    clock,
    s,
    frame,
    posted,
    applied,
    logs,
    picks,
    target,
    send,
    ready,
    change,
    types,
    setFrames,
  };
}

describe("the protocol", () => {
  test("messages are read by their type, and a wrong shape is nothing", () => {
    expect(
      parseEditMessage({ type: EDIT_MESSAGE.ready, version: 1, keys: [KEY] }),
    ).toEqual({ type: "deco:edit:ready", version: 1, keys: [KEY] });
    expect(
      parseEditMessage({ type: EDIT_MESSAGE.ready, version: 1, keys: [] }),
    ).toEqual({ type: "deco:edit:ready", version: 1, keys: [] });
    expect(
      parseEditMessage({
        type: EDIT_MESSAGE.change,
        sectionIndex: 0,
        value: { a: 1 },
        extra: 1,
      }),
    ).toEqual({ type: "deco:edit:change", sectionIndex: 0, value: { a: 1 } });
    expect(
      parseEditMessage({
        type: EDIT_MESSAGE.error,
        sectionIndex: 3,
        message: "no Edit",
      }),
    ).toEqual({ type: "deco:edit:error", sectionIndex: 3, message: "no Edit" });
    for (const accept of ["image", "video", "file"])
      expect(
        parseEditMessage({
          type: EDIT_MESSAGE.pickAsset,
          requestId: "r1",
          accept,
        }),
      ).toEqual({ type: "deco:edit:pick-asset", requestId: "r1", accept });
    for (const bad of [
      null,
      "deco:edit:ready",
      [],
      { type: EDIT_MESSAGE.ready, version: 2, keys: [] },
      { type: EDIT_MESSAGE.ready, version: 1 },
      { type: EDIT_MESSAGE.ready, version: 1, keys: "a" },
      { type: EDIT_MESSAGE.ready, version: 1, keys: [1] },
      { type: EDIT_MESSAGE.ready, version: 1, keys: [""] },
      { type: EDIT_MESSAGE.ready, version: 1, keys: ["k".repeat(513)] },
      {
        type: EDIT_MESSAGE.ready,
        version: 1,
        keys: Array.from({ length: 1001 }, (_, i) => `k${i}`),
      },
      { type: EDIT_MESSAGE.change, sectionIndex: -1, value: {} },
      { type: EDIT_MESSAGE.change, sectionIndex: 1.5, value: {} },
      { type: EDIT_MESSAGE.change, sectionIndex: "1", value: {} },
      { type: EDIT_MESSAGE.change, sectionIndex: 1 },
      { type: EDIT_MESSAGE.change, sectionIndex: 1, value: null },
      { type: EDIT_MESSAGE.change, sectionIndex: 1, value: [] },
      { type: EDIT_MESSAGE.change, sectionIndex: 1, value: "x" },
      { type: EDIT_MESSAGE.error, sectionIndex: 1 },
      { type: EDIT_MESSAGE.error, message: "x" },
      { type: EDIT_MESSAGE.pickAsset, requestId: "", accept: "image" },
      {
        type: EDIT_MESSAGE.pickAsset,
        requestId: "r".repeat(65),
        accept: "image",
      },
      { type: EDIT_MESSAGE.pickAsset, requestId: "r1", accept: "audio" },
      { type: EDIT_MESSAGE.start, version: 1 },
      { type: "deco:edit:other" },
      { type: "deco:widget:ready", version: 1, name: "x" },
    ])
      expect(parseEditMessage(bad)).toBeNull();
  });
});

describe("trust", () => {
  test("only the preview's frame at the preview's origin is heard", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready([KEY], { origin: "https://evil.example" });
    e.ready([KEY], { source: window });
    e.ready([KEY], { source: null });
    e.ready([KEY], { origin: "null" });
    expect(e.posted).toEqual([]);
    e.ready();
    expect(e.types()).toEqual(["deco:edit:start"]);
  });
  test("a change from another window or origin is not saved", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.send(
      { type: EDIT_MESSAGE.change, sectionIndex: 2, value: { title: "Evil" } },
      { origin: "https://evil.example" },
    );
    e.send(
      { type: EDIT_MESSAGE.change, sectionIndex: 2, value: { title: "Evil" } },
      { source: {} },
    );
    expect(e.applied).toEqual([]);
  });
  test("a frame that went away is not heard, and an incoming one is", () => {
    const e = setup();
    const posted2: Posted[] = [];
    const incoming = frameOf(posted2);
    e.s.setTarget(e.target());
    e.ready([KEY], { source: incoming });
    expect(posted2).toEqual([]);
    e.setFrames([
      { window: e.frame, origin: SITE },
      { window: incoming, origin: SITE },
    ]);
    e.ready();
    e.ready([KEY], { source: incoming });
    expect(e.types()).toEqual(["deco:edit:start"]);
    expect(posted2.map((p) => p.message.type)).toEqual(["deco:edit:start"]);
    // The shown frame is replaced: its document is forgotten.
    e.setFrames([{ window: incoming, origin: SITE }]);
    e.change({ title: "Late" });
    expect(e.applied).toEqual([]);
  });
  test("a wrong shape from the frame is dropped and logged", () => {
    const e = setup();
    e.send({ type: EDIT_MESSAGE.ready, version: 1, keys: [1] });
    expect(e.logs).toContain("deco:edit:ready dropped: wrong shape");
    e.send({ type: "deco:other" });
    expect(e.logs.length).toBe(1);
  });
});

describe("start", () => {
  test("only for a section whose key the page named in ready, with the saved props", () => {
    const e = setup();
    e.ready(["site/sections/Other.tsx"]);
    e.s.setTarget(e.target());
    expect(e.posted).toEqual([]);
    e.ready([KEY, "site/sections/Other.tsx"]);
    expect(e.posted).toEqual([
      {
        origin: SITE,
        message: {
          type: "deco:edit:start",
          version: 1,
          sectionIndex: 2,
          manifestKey: KEY,
          props,
          locale: "pt-BR",
          readOnly: false,
          capabilities: ["pick-asset", "change-ack"],
        },
      },
    ]);
    expect(e.s.editing()).toBe(2);
  });
  test("a ready again (a new mount) starts again", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.ready();
    expect(e.types()).toEqual(["deco:edit:start", "deco:edit:start"]);
  });
  test("another section of the page replaces the edit; another page or draft stops it first", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.s.setTarget(e.target({ id: "other section", sectionIndex: 4 }));
    expect(e.types()).toEqual(["deco:edit:start", "deco:edit:start"]);
    e.s.setTarget(e.target({ id: "other draft", scope: "draft2\u0000home" }));
    expect(e.types()).toEqual([
      "deco:edit:start",
      "deco:edit:start",
      "deco:edit:stop",
      "deco:edit:start",
    ]);
  });
  test("view only and the locale go in a new start", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.s.setReadOnly(true);
    e.s.setLocale("en");
    const starts = e.posted
      .map((p) => p.message)
      .filter((m) => m.type === EDIT_MESSAGE.start);
    expect(starts.map((m) => [m.readOnly, m.locale])).toEqual([
      [false, "pt-BR"],
      [true, "pt-BR"],
      [true, "en"],
    ]);
  });
});

describe("stop", () => {
  test("when the selection goes, and only once", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.s.setTarget(null);
    e.s.setTarget(null);
    expect(e.types()).toEqual(["deco:edit:start", "deco:edit:stop"]);
    expect(e.s.editing()).toBeNull();
  });
  test("when the selected section is one the page cannot edit", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.s.setTarget(
      e.target({ id: "x", manifestKey: "site/sections/Other.tsx" }),
    );
    expect(e.types()).toEqual(["deco:edit:start", "deco:edit:stop"]);
  });
  test("not while the section's block is read again", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.s.setTarget("hold");
    e.change({ title: "Mine" });
    expect(e.types()).toEqual(["deco:edit:start"]);
    expect(e.applied).toEqual([]);
    expect(e.logs).toContain(
      "change dropped: the section's block is being read again",
    );
    e.s.setTarget(e.target({ props: { title: "Theirs" } }));
    expect(e.types()).toEqual(["deco:edit:start", "deco:edit:update"]);
  });
});

describe("change", () => {
  const started = () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    return e;
  };
  test("props that fit the section's schema are applied", () => {
    const e = started();
    e.change({
      title: "New",
      posts: [{ title: "Two", image: "/assets/a.png" }, { title: "One" }],
    });
    expect(e.applied).toEqual([
      {
        title: "New",
        posts: [{ title: "Two", image: "/assets/a.png" }, { title: "One" }],
      },
    ]);
  });
  test("the same props as saved are not applied", () => {
    const e = started();
    e.change({ posts: [{ title: "One" }], title: "Journal" });
    expect(e.applied).toEqual([]);
  });
  test("dropped: unknown key, __resolveType, wrong type, missing required", () => {
    const e = started();
    e.change({ ...props, evil: 1 });
    e.change({ ...props, __resolveType: "site/loaders/x.ts" });
    e.change({
      ...props,
      posts: [{ title: { __resolveType: "site/loaders/x.ts" } }],
    });
    e.change({ ...props, title: 3 });
    e.change({ posts: [] });
    expect(e.applied).toEqual([]);
    expect(
      e.logs.filter(
        (l) =>
          l === "change dropped: the value does not match the section's schema",
      ).length,
    ).toBe(5);
  });
  test("a key the saved props already have passes", () => {
    const e = setup();
    e.s.setTarget(e.target({ props: { ...props, legacy: "x" } }));
    e.ready();
    e.change({ ...props, legacy: "y" });
    expect(e.applied).toEqual([{ ...props, legacy: "y" }]);
  });
  test("dropped: another section, view only, larger than 1 MiB, before start", () => {
    const e = setup();
    e.ready();
    e.change({ title: "Before" });
    expect(e.logs).toContain("change dropped: no edit started");
    e.s.setTarget(e.target());
    e.change({ title: "Other" }, 3);
    expect(e.logs).toContain(
      "change dropped: section 3 is not the one in edit (2)",
    );
    e.change({ title: "x".repeat(EDIT_MAX_VALUE_BYTES) });
    expect(e.logs).toContain(
      `change dropped: the value is larger than ${EDIT_MAX_VALUE_BYTES} bytes`,
    );
    e.s.setReadOnly(true);
    e.change({ title: "Viewer" });
    expect(e.logs).toContain("change dropped: the editor is view only");
    expect(e.applied).toEqual([]);
  });
  test("a change from the page before a ready is dropped", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.change({ title: "x" });
    expect(e.logs).toContain("deco:edit:change dropped: no ready yet");
  });
  test("an error from the page is logged, and the edit stays", () => {
    const e = started();
    e.send({
      type: EDIT_MESSAGE.error,
      sectionIndex: 2,
      message: "no element for section 2",
    });
    expect(e.logs).toContain("the page cannot edit section 2");
    expect(e.types()).toEqual(["deco:edit:start"]);
  });
});

describe("the page's flush when an edit ends", () => {
  test("after a stop, the last change of the ended edit is still saved, once, in time", () => {
    const e = setup();
    const writes: unknown[] = [];
    e.s.setTarget(e.target({ apply: (v) => (writes.push(v), null) }));
    e.ready();
    e.s.setTarget(null);
    e.clock.t += EDIT_FLUSH_GRACE_MS;
    e.change({ title: "Last keys" });
    e.change({ title: "Again" });
    expect(writes).toEqual([{ title: "Last keys" }]);
    expect(e.logs).toContain("change dropped: no edit started");
  });
  test("too late: dropped", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.s.setTarget(null);
    e.clock.t += EDIT_FLUSH_GRACE_MS + 1;
    e.change({ title: "Late" });
    expect(e.applied).toEqual([]);
  });
  test("after a start of another section, the flush goes to the section that ended", () => {
    const e = setup();
    const old: unknown[] = [];
    e.s.setTarget(e.target({ apply: (v) => (old.push(v), null) }));
    e.ready();
    e.s.setTarget(e.target({ id: "section 4", sectionIndex: 4 }));
    e.change({ title: "Flushed" }, 2);
    expect(old).toEqual([{ title: "Flushed" }]);
    expect(e.applied).toEqual([]);
    // The flush is checked as any change.
    e.s.setTarget(e.target({ id: "section 2 again" }));
    e.s.setTarget(e.target({ id: "section 4 again", sectionIndex: 4 }));
    e.change({ title: "Flushed", evil: 1 }, 2);
    expect(old.length).toBe(1);
  });
  test("after a draft or page change, the flush is dropped (it would go to another place)", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.s.setTarget(e.target({ id: "other draft", scope: "draft2\u0000home" }));
    e.change({ title: "Old draft" });
    // The new edit has the same section index: a change this soon is the old edit's flush, not saved anywhere.
    expect(e.applied).toEqual([]);
    expect(e.logs).toContain("change dropped: it is the last change of an edit in another draft or page");
    e.clock.t += EDIT_FLUSH_GRACE_MS + 1;
    e.change({ title: "New draft" });
    expect(e.applied).toEqual([{ title: "New draft" }]);
    const e2 = setup();
    e2.s.setTarget(e2.target());
    e2.ready();
    e2.s.setTarget(e2.target({ id: "other page", scope: "draft\u0000about", sectionIndex: 5 }));
    e2.change({ title: "Old page" });
    expect(e2.applied).toEqual([]);
  });
});

describe("change acknowledgement (change-ack)", () => {
  const started = (over: Partial<EditTarget> = {}) => {
    const e = setup();
    e.s.setTarget(e.target(over));
    e.ready();
    e.posted.length = 0;
    return e;
  };
  const acked = (
    e: ReturnType<typeof setup>,
    value: unknown,
    over: Record<string, unknown> = {},
  ) =>
    e.send({
      type: EDIT_MESSAGE.change,
      sectionIndex: 2,
      value,
      changeId: "c1",
      manifestKey: KEY,
      ...over,
    });
  const rejected = (reason: string, p: unknown = props) => ({
    origin: SITE,
    message: { type: "deco:edit:rejected", changeId: "c1", reason, props: p },
  });

  test("the editor lists both capabilities in each start", () => {
    expect([...EDIT_CAPABILITIES]).toEqual(["pick-asset", "change-ack"]);
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    const start = e.posted[0]?.message;
    expect(start?.type === EDIT_MESSAGE.start && start.capabilities).toEqual([
      "pick-asset",
      "change-ack",
    ]);
  });
  test("the protocol reads changeId and manifestKey, and refuses a wrong one", () => {
    expect(
      parseEditMessage({
        type: EDIT_MESSAGE.change,
        sectionIndex: 0,
        value: {},
        changeId: "c".repeat(64),
        manifestKey: KEY,
      }),
    ).toEqual({
      type: "deco:edit:change",
      sectionIndex: 0,
      value: {},
      changeId: "c".repeat(64),
      manifestKey: KEY,
    });
    expect(
      parseEditMessage({
        type: EDIT_MESSAGE.error,
        sectionIndex: 1,
        message: "no node",
        manifestKey: KEY,
      }),
    ).toEqual({
      type: "deco:edit:error",
      sectionIndex: 1,
      message: "no node",
      manifestKey: KEY,
    });
    const change = { type: EDIT_MESSAGE.change, sectionIndex: 0, value: {} };
    for (const bad of [
      { ...change, changeId: "" },
      { ...change, changeId: "c".repeat(65) },
      { ...change, changeId: 1 },
      { ...change, changeId: null },
      { ...change, manifestKey: "" },
      { ...change, manifestKey: "k".repeat(513) },
      { ...change, manifestKey: 1 },
      { type: EDIT_MESSAGE.error, sectionIndex: 0, message: "x", manifestKey: 2 },
    ])
      expect(parseEditMessage(bad)).toBeNull();
  });
  test("saved: the change went to the section's write, answered once to the frame's origin", () => {
    const e = started();
    acked(e, { title: "New" });
    expect(e.applied).toEqual([{ title: "New" }]);
    expect(e.posted).toEqual([
      { origin: SITE, message: { type: "deco:edit:saved", changeId: "c1" } },
    ]);
  });
  test("saved: the same props as the section has (nothing to write)", () => {
    const e = started();
    acked(e, { posts: [{ title: "One" }], title: "Journal" });
    expect(e.applied).toEqual([]);
    expect(e.types()).toEqual(["deco:edit:saved"]);
  });
  test("saved: the page's flush of the edit that just ended goes to that section", () => {
    const e = started();
    const old: unknown[] = [];
    e.s.setTarget(e.target({ apply: (v) => (old.push(v), null) }));
    e.s.setTarget(e.target({ id: "section 4", sectionIndex: 4 }));
    e.posted.length = 0;
    acked(e, { title: "Flushed" });
    expect(old).toEqual([{ title: "Flushed" }]);
    expect(e.types()).toEqual(["deco:edit:saved"]);
  });
  test("rejected: view only", () => {
    const e = started();
    e.s.setReadOnly(true);
    e.posted.length = 0;
    acked(e, { title: "Viewer" });
    expect(e.applied).toEqual([]);
    expect(e.posted).toEqual([rejected("the editor is view only")]);
  });
  test("rejected: no edit in progress", () => {
    const e = setup();
    e.ready();
    acked(e, { title: "Before" });
    expect(e.posted).toEqual([rejected("no edit started", {})]);
    const e2 = started();
    e2.s.setTarget(null);
    e2.clock.t += EDIT_FLUSH_GRACE_MS + 1;
    e2.posted.length = 0;
    acked(e2, { title: "After stop" });
    expect(e2.applied).toEqual([]);
    // The ended edit's props: the page shows them again if it still has that section.
    expect(e2.posted).toEqual([rejected("no edit started")]);
  });
  test("rejected: another section index than the one in edit, outside the flush grace", () => {
    const e = started();
    acked(e, { title: "Other" }, { sectionIndex: 3 });
    expect(e.applied).toEqual([]);
    expect(e.posted).toEqual([
      rejected("section 3 is not the one in edit (2)"),
    ]);
    // After the grace, the ended section's change is rejected with that section's props.
    e.s.setTarget(
      e.target({ id: "section 4", sectionIndex: 4, props: { title: "Four" } }),
    );
    e.clock.t += EDIT_FLUSH_GRACE_MS + 1;
    e.posted.length = 0;
    acked(e, { title: "Late" });
    expect(e.posted).toEqual([rejected("section 2 is not the one in edit (4)")]);
  });
  test("rejected: the change names another module than the section in edit", () => {
    const e = started();
    acked(e, { title: "Hero's" }, { manifestKey: "site/sections/Hero.tsx" });
    expect(e.applied).toEqual([]);
    expect(e.posted).toEqual([
      rejected(
        `wrong section: site/sections/Hero.tsx is not the module of section 2 (${KEY})`,
      ),
    ]);
    // Without a changeId (no answer asked), a wrong module is dropped too, with no answer.
    e.posted.length = 0;
    e.send({
      type: EDIT_MESSAGE.change,
      sectionIndex: 2,
      value: { title: "Hero's" },
      manifestKey: "site/sections/Hero.tsx",
    });
    expect(e.applied).toEqual([]);
    expect(e.posted).toEqual([]);
  });
  test("rejected: larger than 1 MiB, not JSON, the schema", () => {
    const e = started();
    acked(e, { title: "x".repeat(EDIT_MAX_VALUE_BYTES) });
    acked(e, { ...props, evil: 1 });
    acked(e, { ...props, __resolveType: "site/loaders/x.ts" });
    acked(e, { title: 1n });
    expect(e.applied).toEqual([]);
    const reasons = e.posted.map((p) =>
      p.message.type === EDIT_MESSAGE.rejected ? p.message.reason : p.message.type,
    );
    expect(reasons[0]).toBe(
      `the value is larger than ${EDIT_MAX_VALUE_BYTES} bytes`,
    );
    expect(reasons[1]).toStartWith(
      "the value does not match the section's schema (",
    );
    expect(reasons[2]).toStartWith(
      "the value does not match the section's schema (",
    );
    expect(reasons[3]).toBe("the value is not JSON");
    expect(
      e.posted.every(
        (p) =>
          p.origin === SITE &&
          p.message.type === EDIT_MESSAGE.rejected &&
          p.message.changeId === "c1" &&
          p.message.props === props,
      ),
    ).toBe(true);
  });
  test("rejected: while the section's block is read again", () => {
    const e = started();
    e.s.setTarget("hold");
    acked(e, { title: "Mine" });
    expect(e.posted).toEqual([
      rejected("the section's block is being read again"),
    ]);
  });
  test("rejected: the flush of an edit in another draft", () => {
    const e = started();
    e.s.setTarget(
      e.target({ id: "other draft", scope: "d2\u0000home", props: { title: "D2" } }),
    );
    e.posted.length = 0;
    acked(e, { title: "Old draft" });
    expect(e.applied).toEqual([]);
    expect(e.posted).toEqual([
      rejected("it is the last change of an edit in another draft or page", {
        title: "D2",
      }),
    ]);
  });
  test("rejected: the write refused it (the draft changed); the section keeps its props", () => {
    let refuse: string | null = "the draft changed";
    const e = started({ apply: () => refuse });
    acked(e, { title: "New" });
    expect(e.posted).toEqual([rejected("the draft changed")]);
    // The next change is checked against the props the section still has, and an update brings the page back.
    refuse = null;
    e.posted.length = 0;
    acked(e, { ...props }, { changeId: "c2" });
    expect(e.posted).toEqual([
      { origin: SITE, message: { type: "deco:edit:saved", changeId: "c2" } },
    ]);
  });
  test("rejected props are the latest accepted ones, without __resolveType", () => {
    const e = started();
    acked(e, { title: "Accepted" }, { changeId: "c0" });
    acked(e, { title: 3 });
    expect(e.posted.at(-1)?.message).toMatchObject({
      type: "deco:edit:rejected",
      changeId: "c1",
      props: { title: "Accepted" },
    });
  });
  test("a wrong shape or a change before ready that asks for an answer gets rejected", () => {
    const e = setup();
    e.s.setTarget(e.target());
    acked(e, { title: "Early" });
    expect(e.posted).toEqual([rejected("no ready yet", {})]);
    e.ready();
    e.posted.length = 0;
    acked(e, ["not", "an", "object"]);
    expect(e.posted).toEqual([rejected("wrong shape")]);
    expect(e.logs).toContain("deco:edit:change dropped: wrong shape");
  });
  test("each answer goes to the frame that sent the change, at its origin", () => {
    const e = setup();
    const posted2: Posted[] = [];
    const other = frameOf(posted2);
    const ORIGIN2 = "https://preview.deco.site";
    e.setFrames([
      { window: e.frame, origin: SITE },
      { window: other, origin: ORIGIN2 },
    ]);
    e.s.setTarget(e.target());
    e.ready();
    e.ready([KEY], { source: other, origin: ORIGIN2 });
    e.posted.length = 0;
    posted2.length = 0;
    e.send(
      {
        type: EDIT_MESSAGE.change,
        sectionIndex: 2,
        value: { title: "From the other" },
        changeId: "c9",
        manifestKey: KEY,
      },
      { source: other, origin: ORIGIN2 },
    );
    expect(e.posted).toEqual([]);
    expect(posted2).toEqual([
      { origin: ORIGIN2, message: { type: "deco:edit:saved", changeId: "c9" } },
    ]);
  });
  test("old shape (no changeId): saved and dropped changes get no answer, as before", () => {
    const e = started();
    e.change({ title: "New" });
    e.change({ title: 3 });
    e.change({ title: "Other" }, 3);
    e.s.setReadOnly(true);
    e.posted.length = 0;
    e.change({ title: "Viewer" });
    expect(e.applied).toEqual([{ title: "New" }]);
    expect(e.posted).toEqual([]);
    expect(e.logs).toEqual([
      "change dropped: the value does not match the section's schema",
      "change dropped: section 3 is not the one in edit (2)",
      "change dropped: the editor is view only",
    ]);
  });
  test("an error with the section's module is logged, and the edit stays", () => {
    const e = started();
    e.send({
      type: EDIT_MESSAGE.error,
      sectionIndex: 2,
      message: "no element",
      manifestKey: KEY,
    });
    expect(e.logs).toContain("the page cannot edit section 2");
    expect(e.posted).toEqual([]);
  });
});

describe("update", () => {
  test("only when the section changed outside the page (loop guard)", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.change({ title: "From the page" });
    // The store's render brings back what the page sent: nothing to send.
    e.s.setTarget(e.target({ props: { title: "From the page" } }));
    expect(e.types()).toEqual(["deco:edit:start"]);
    // The side form changes it.
    e.s.setTarget(e.target({ props: { title: "From the form" } }));
    e.s.setTarget(e.target({ props: { title: "From the form" } }));
    expect(e.posted.at(-1)?.message).toEqual({
      type: "deco:edit:update",
      sectionIndex: 2,
      props: { title: "From the form" },
    });
    expect(e.types()).toEqual(["deco:edit:start", "deco:edit:update"]);
    // Key order is not a change.
    e.s.setTarget(
      e.target({ props: { posts: [{ title: "One" }], title: "Journal" } }),
    );
    e.s.setTarget(
      e.target({ props: { title: "Journal", posts: [{ title: "One" }] } }),
    );
    expect(e.types()).toEqual([
      "deco:edit:start",
      "deco:edit:update",
      "deco:edit:update",
    ]);
  });
});

describe("pick-asset", () => {
  test("before start and in view only: null; else the picker, its URL to the frame's origin", async () => {
    const e = setup();
    e.ready();
    e.send({ type: EDIT_MESSAGE.pickAsset, requestId: "r0", accept: "image" });
    expect(e.posted.at(-1)).toEqual({
      origin: SITE,
      message: { type: "deco:edit:asset", requestId: "r0", url: null },
    });
    e.s.setTarget(e.target());
    e.send({ type: EDIT_MESSAGE.pickAsset, requestId: "r1", accept: "image" });
    expect(e.picks.map((p) => p.accept)).toEqual(["image"]);
    await e.picks[0]!.end("/assets/new.png");
    expect(e.posted.at(-1)).toEqual({
      origin: SITE,
      message: {
        type: "deco:edit:asset",
        requestId: "r1",
        url: "/assets/new.png",
      },
    });
    e.s.setReadOnly(true);
    e.send({ type: EDIT_MESSAGE.pickAsset, requestId: "r2", accept: "image" });
    expect(e.posted.at(-1)).toEqual({
      origin: SITE,
      message: { type: "deco:edit:asset", requestId: "r2", url: null },
    });
    expect(e.picks.length).toBe(1);
  });
  test("one picker per tab, shared with site widgets; a stop answers the open one null", async () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.ready();
    e.send({ type: EDIT_MESSAGE.pickAsset, requestId: "r1", accept: "file" });
    expect(e.picks.length).toBe(1);
    // A widget asks while the page's picker is open.
    const widgetPosted: unknown[] = [];
    const widgetFrame = {};
    const w = createWidgetSession(
      {
        name: "hotspots",
        src: `${SITE}/deco/widgets/hotspots`,
        frame: () => widgetFrame,
        post: (m) => void widgetPosted.push(m),
        schema: { type: "array" },
        locale: "en",
        readOnly: false,
        onChange: () => {},
        onHeight: () => {},
        onReady: () => {},
        onFail: () => {},
        pickAsset: () => new Promise(() => {}),
        userActive: () => true,
        log: () => {},
      },
      [],
    );
    w.receive({
      origin: SITE,
      source: widgetFrame,
      data: { type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" },
    });
    w.receive({
      origin: SITE,
      source: widgetFrame,
      data: {
        type: WIDGET_MESSAGE.pickAsset,
        requestId: "w1",
        accept: "image",
      },
    });
    expect(widgetPosted.at(-1)).toEqual({
      type: "deco:widget:asset",
      requestId: "w1",
      url: null,
    });
    // The selection goes: the page's request ends with null, and the picker is free again.
    e.s.setTarget(null);
    expect(e.posted.map((p) => p.message)).toContainEqual({
      type: "deco:edit:asset",
      requestId: "r1",
      url: null,
    });
    expect(e.types().at(-1)).toBe("deco:edit:stop");
    e.s.setTarget(e.target());
    e.send({ type: EDIT_MESSAGE.pickAsset, requestId: "r2", accept: "file" });
    expect(e.picks.length).toBe(2);
    e.s.close();
    expect(e.posted.at(-1)).toEqual({
      origin: SITE,
      message: { type: "deco:edit:asset", requestId: "r2", url: null },
    });
  });
  test("no user gesture: null", () => {
    const e = setup({ userActive: () => false });
    e.s.setTarget(e.target());
    e.ready();
    e.send({ type: EDIT_MESSAGE.pickAsset, requestId: "r1", accept: "image" });
    expect(e.picks).toEqual([]);
    expect(e.logs).toContain("pick-asset answered null: no user gesture");
  });
});

describe("the section a page index maps to", () => {
  const meta = {
    manifest: {
      blocks: {
        sections: {
          [KEY]: { $ref: "#/definitions/Props" },
          "site/sections/Hero.tsx": { $ref: "#/definitions/Hero" },
        },
      },
    },
    schema: {
      definitions: {
        Props: {
          type: "object",
          required: ["title"],
          properties: {
            title: { type: "string" },
            posts: {
              type: "array",
              items: {
                type: "object",
                properties: { title: { type: "string" } },
              },
            },
          },
        },
        Hero: { type: "object", properties: { title: { type: "string" } } },
      },
    },
  } as never;
  const cards = { __resolveType: KEY, title: "Journal" };
  const hero = { __resolveType: "site/sections/Hero.tsx", title: "Hi" };
  const LAZY_RENDER = "website/sections/Rendering/Lazy.tsx";
  const input = (raw: unknown[], over: Partial<PreviewEditInput> = {}) => {
    const decofile: Record<string, unknown> = {
      "Journal Global": cards,
      ...over.decofile,
    };
    const writes: [string, unknown][] = [];
    const body = { name: "Home", path: "/", sections: raw };
    const x: PreviewEditInput = {
      draft: "d1",
      page: "pages-home",
      body,
      pv: 0,
      raw: raw as RawSection[],
      parsed: parseSections(raw as RawSection[], decofile, true),
      index: 0,
      variants: {},
      decofile,
      meta,
      blocks: {},
      edit: (name, b) => void writes.push([name, b]),
      ...over,
    };
    return { x, writes };
  };
  const edited = (x: PreviewEditInput) => {
    const t = previewEditOf(x);
    if (!t || "load" in t) throw new Error("no target");
    return t;
  };

  test("a v8 section with a short module key (no slash) is editable; a saved block name is loaded as that block", () => {
    const v8meta = {
      manifest: { blocks: { sections: { "journal-cards": { $ref: "#/definitions/Props" } } } },
      schema: (meta as { schema: unknown }).schema,
    } as never;
    const short = { __resolveType: "journal-cards", title: "Riverbank." };
    const { x, writes } = input([short], { meta: v8meta });
    const t = edited(x);
    expect([t.manifestKey, t.props]).toEqual(["journal-cards", { title: "Riverbank." }]);
    t.apply({ title: "River" });
    expect(writes).toEqual([
      ["pages-home", { name: "Home", path: "/", sections: [{ __resolveType: "journal-cards", title: "River" }] }],
    ]);
    // A name that is a saved block in the decofile is that block, loaded first, not a module.
    const named = { __resolveType: "journal-cards" };
    expect(previewEditOf(input([named], { meta: v8meta, decofile: { "journal-cards": cards } }).x)).toEqual({ load: "journal-cards" });
  });
  test("the check schema drops a required __resolveType (a v8 section lists it)", () => {
    const v8meta = {
      manifest: { blocks: { sections: { "journal-cards": { $ref: "#/definitions/V8" } } } },
      schema: {
        definitions: {
          V8: {
            type: "object",
            required: ["__resolveType", "title"],
            properties: { __resolveType: { type: "string" }, title: { type: "string" } },
          },
        },
      },
    } as never;
    const t = edited(input([{ __resolveType: "journal-cards", title: "A" }], { meta: v8meta }).x);
    expect(t.schema.required).toEqual(["title"]);
    expect(t.schema.properties?.__resolveType).toBeUndefined();
  });
  test("a section: its own props, written in place with its __resolveType", () => {
    const { x, writes } = input([hero, cards]);
    const t = edited({ ...x, index: 1 });
    expect([t.sectionIndex, t.manifestKey, t.props]).toEqual([
      1,
      KEY,
      { title: "Journal" },
    ]);
    expect(t.apply({ title: "New" })).toBeNull();
    expect(writes).toEqual([
      [
        "pages-home",
        {
          name: "Home",
          path: "/",
          sections: [hero, { __resolveType: KEY, title: "New" }],
        },
      ],
    ]);
  });
  test("a change that comes after the draft changed is not written", () => {
    let draft = "d1";
    const { x, writes } = input([cards], { draftNow: () => draft });
    const t = edited(x);
    draft = "d2";
    expect(t.apply({ title: "Old draft" })).toBe("the draft changed");
    expect(writes).toEqual([]);
  });
  test("a lazy block: the section in its value, written back in it", () => {
    const { x, writes } = input([{ __resolveType: "lazy", value: cards }]);
    const t = edited(x);
    expect([t.manifestKey, t.props]).toEqual([KEY, { title: "Journal" }]);
    t.apply({ title: "New" });
    expect(writes[0]![1]).toEqual({
      name: "Home",
      path: "/",
      sections: [
        { __resolveType: "lazy", value: { __resolveType: KEY, title: "New" } },
      ],
    });
  });
  test("a Lazy render wrapper: the section in its `section`, the wrapper kept", () => {
    const { x, writes } = input([
      { __resolveType: LAZY_RENDER, loading: "x", section: cards },
    ]);
    const t = edited(x);
    expect([t.manifestKey, t.props]).toEqual([KEY, { title: "Journal" }]);
    t.apply({ title: "New" });
    expect(writes[0]![1]).toEqual({
      name: "Home",
      path: "/",
      sections: [
        {
          __resolveType: LAZY_RENDER,
          loading: "x",
          section: { __resolveType: KEY, title: "New" },
        },
      ],
    });
  });
  test("a section with variants: the picked variant's section, the others kept", () => {
    const mv = {
      __resolveType: "multivariate",
      variants: [
        {
          rule: { __resolveType: "device", mobile: true },
          value: {
            __resolveType: "lazy",
            value: { ...cards, title: "Mobile" },
          },
        },
        {
          rule: { __resolveType: "always" },
          value: {
            __resolveType: "lazy",
            value: { __resolveType: LAZY_RENDER, section: cards },
          },
        },
      ],
    };
    const first = input([mv]);
    expect(edited(first.x).props).toEqual({ title: "Mobile" });
    const { x, writes } = input([mv], {
      variants: { [sectionVariantKey("pages-home", 0, 0)]: 1 },
    });
    const t = edited(x);
    expect(t.props).toEqual({ title: "Journal" });
    expect(t.id).not.toBe(edited(first.x).id);
    t.apply({ title: "Desktop" });
    const sections = (writes[0]![1] as { sections: (typeof mv)[] }).sections;
    expect(sections[0]!.variants[0]).toBe(mv.variants[0]!);
    expect(sections[0]!.variants[1]!.value).toEqual({
      __resolveType: "lazy",
      value: {
        __resolveType: LAZY_RENDER,
        section: { __resolveType: KEY, title: "Desktop" },
      },
    });
  });
  test("a page variant: the picked variant's sections", () => {
    const pageMv = {
      __resolveType: "multivariate",
      variants: [
        {
          rule: { __resolveType: "always" },
          value: { __resolveType: "lazy", value: [hero] },
        },
        {
          rule: { __resolveType: "always" },
          value: { __resolveType: "lazy", value: [hero, cards] },
        },
      ],
    };
    const raw = [hero, cards];
    const { x, writes } = input(raw, {
      body: { name: "Home", sections: pageMv },
      pv: 1,
      index: 1,
    });
    edited(x).apply({ title: "New" });
    const next = (writes[0]![1] as { sections: typeof pageMv }).sections;
    expect(next.variants[0]).toBe(pageMv.variants[0]!);
    expect(next.variants[1]!.value).toEqual({
      __resolveType: "lazy",
      value: [hero, { __resolveType: KEY, title: "New" }],
    });
  });
  test("a saved (global) section: loaded first, then its block's body, written to the block", () => {
    const ref = { __resolveType: "Journal Global" };
    expect(previewEditOf(input([ref]).x)).toEqual({ load: "Journal Global" });
    const { x, writes } = input([ref], {
      blocks: { "Journal Global": { body: cards } },
    });
    const t = edited(x);
    expect([t.manifestKey, t.props]).toEqual([KEY, { title: "Journal" }]);
    t.apply({ title: "Global" });
    expect(writes).toEqual([
      ["Journal Global", { __resolveType: KEY, title: "Global" }],
    ]);
  });
  test("a saved section in a lazy render wrapper and in a variant", () => {
    const lazyRef = {
      __resolveType: LAZY_RENDER,
      section: { __resolveType: "Journal Global" },
    };
    expect(previewEditOf(input([lazyRef]).x)).toEqual({
      load: "Journal Global",
    });
    const mv = {
      __resolveType: "multivariate",
      variants: [
        {
          rule: { __resolveType: "always" },
          value: {
            __resolveType: "lazy",
            value: { __resolveType: "Journal Global" },
          },
        },
      ],
    };
    expect(previewEditOf(input([mv]).x)).toEqual({ load: "Journal Global" });
  });
  test("nothing to edit: a hidden section, a section with no schema, an index out of range", () => {
    const hidden = {
      __resolveType: "multivariate",
      variants: [
        {
          rule: { __resolveType: "never" },
          value: { __resolveType: "lazy", value: cards },
        },
      ],
    };
    expect(previewEditOf(input([hidden]).x)).toBeNull();
    expect(
      previewEditOf(input([{ __resolveType: "site/sections/Unknown.tsx" }]).x),
    ).toBeNull();
    expect(previewEditOf({ ...input([cards]).x, index: 3 })).toBeNull();
  });
  test("the panel's form writes the same section (sectionFormOf, withSectionAt)", () => {
    const raw = [hero, { __resolveType: "lazy", value: cards }] as RawSection[];
    const parsed = parseSections(raw, {}, true);
    const form = sectionFormOf(raw[1]!, parsed[1]!, 0, {});
    if (form.kind !== "inline") throw new Error("inline expected");
    expect(form.value).toEqual(cards);
    expect(
      withSectionAt(
        { sections: raw },
        0,
        raw,
        1,
        form.toRaw({ ...cards, title: "X" })!,
      ),
    ).toEqual({
      sections: [
        hero,
        { __resolveType: "lazy", value: { ...cards, title: "X" } },
      ],
    });
  });
});

describe("the wireframe's section index", () => {
  test("each aligned section gets its index; stale tags go", () => {
    document.body.innerHTML = `<section id="a" data-manifest-key="x"></section><section id="b" data-manifest-key="y"></section><div id="c" ${SECTION_INDEX_ATTR}="7"></div>`;
    const [a, b] = [
      document.getElementById("a")!,
      document.getElementById("b")!,
    ];
    tagSections(document, [null, a, b]);
    expect(a.getAttribute(SECTION_INDEX_ATTR)).toBe("1");
    expect(b.getAttribute(SECTION_INDEX_ATTR)).toBe("2");
    expect(document.getElementById("c")!.hasAttribute(SECTION_INDEX_ATTR)).toBe(
      false,
    );
    // Re-aligned: b is gone from the page's sections.
    tagSections(document, [a]);
    expect(a.getAttribute(SECTION_INDEX_ATTR)).toBe("0");
    expect(b.hasAttribute(SECTION_INDEX_ATTR)).toBe(false);
    // Deactivated: nothing tagged.
    tagSections(document, []);
    expect(document.querySelectorAll(`[${SECTION_INDEX_ATTR}]`).length).toBe(0);
  });
  test("an element aligned twice keeps its first index", () => {
    document.body.innerHTML = `<section id="a" data-manifest-key="x"></section>`;
    const a = document.getElementById("a")!;
    tagSections(document, [a, a]);
    expect(a.getAttribute(SECTION_INDEX_ATTR)).toBe("0");
  });
});

describe("the preview's other channels", () => {
  test("the Studio channel host does not take deco:edit messages", () => {
    const frame = { postMessage: () => {} };
    const seen: unknown[] = [];
    const host = new StudioChannelHost({
      studioOrigin: "https://editor.decocms.com",
      build: "",
      frame: () => frame as never,
      onWireframe: (m) => void seen.push(m),
      onModulesChange: () => void seen.push("modules"),
    });
    expect(
      host.handle({
        origin: SITE,
        source: frame as never,
        data: { type: "deco:ready" },
      }),
    ).toBe(true);
    for (const data of [
      { type: EDIT_MESSAGE.ready, version: 1, keys: [KEY] },
      { type: EDIT_MESSAGE.change, sectionIndex: 0, value: {} },
      { type: EDIT_MESSAGE.error, sectionIndex: 0, message: "x" },
      { type: EDIT_MESSAGE.pickAsset, requestId: "r1", accept: "image" },
    ])
      expect(host.handle({ origin: SITE, source: frame as never, data })).toBe(
        false,
      );
    expect(seen).toEqual([]);
  });
  test("the edit session ignores the channel's and the wireframe's messages", () => {
    const e = setup();
    e.s.setTarget(e.target());
    e.send({ type: "deco:ready" });
    e.send({
      type: "wireframe:select",
      sectionIndex: 2,
      manifestKey: KEY,
      clickSeq: 1,
    });
    expect(e.posted).toEqual([]);
    expect(e.logs).toEqual([]);
  });
  test("the frames: each window at the origin of its address", () => {
    const win = { postMessage: () => {} };
    const el = { contentWindow: win } as unknown as HTMLIFrameElement;
    const frames = editFrames([
      [el, { url: `${SITE}/p?__draft=abc`, key: "1" }],
      [null, { url: `${SITE}/`, key: "2" }],
      [el, null],
      [{ contentWindow: null } as unknown as HTMLIFrameElement, { url: `${SITE}/`, key: "3" }],
      [el, { url: "not a url", key: "4" }],
    ]);
    expect(frames).toEqual([{ window: win as never, origin: SITE }]);
  });
});
