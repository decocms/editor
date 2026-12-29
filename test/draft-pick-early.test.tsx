// The draft used last opens as soon as get_draft answers: the preview does not wait for the drafts list as well (each is
// a ~1 s round trip through Studio's proxy). With no draft used last, or one that is gone, the list still picks.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { CmsClient, DraftRow } from "../web/editor/cms";
import { toast } from "sonner";
import { emptyDraftsText, newDraftOrToast } from "../web/editor/draft-bar";
import { emptyDraftsNote, mergeDraftList, shownDrafts } from "../web/editor/draft-names";
import { EditorProvider, LIST_RETRY_MS, useEditor, type EditorState } from "../web/editor/store";

useDom();

const row = (name: string, createdAt: string, label: string | null = null) => ({ name, slug: name, createdBy: "ana", via: "web", createdAt, label, previewUrl: `https://p.example/?__draft=${name}`, etag: "e", pointer: name });

type Deferred = { promise: Promise<void>; ok(): void; fail(e: Error): void };
function deferred(): Deferred {
  let ok!: () => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => ((ok = res), (fail = rej)));
  promise.catch(() => {});
  return { promise, ok: () => ok(), fail: (e) => fail(e) };
}

/**
 * A client whose drafts list reads answer only when the test says so: `lists[i]` is the i-th read (`release` and
 * `fail` answer the first). `labelGate`, when set, holds update_draft until it is released.
 */
function fakeClient(rows: ReturnType<typeof row>[]) {
  const lists: Deferred[] = [deferred()];
  let reads = 0;
  const log: string[] = [];
  const labelled: { name: string; label?: string; color?: string }[] = [];
  let made = 0;
  const state = { labelGate: null as Deferred | null, labelFail: null as Error | null };
  const client = {
    listDrafts: async () => {
      log.push("list");
      const i = reads++;
      lists[i] ??= deferred();
      await lists[i]!.promise;
      return rows.map((r) => ({ ...r })) as DraftRow[];
    },
    getDraft: async (name: string) => {
      log.push(`get ${name}`);
      const r = rows.find((x) => x.name === name);
      if (!r) throw new Error("draft not found");
      return r;
    },
    createDraft: async () => {
      const r = row(`ana-made${++made}`, "2026-06-01T00:00:00Z");
      log.push(`create ${r.name}`);
      return { ...r, created: true };
    },
    labelDraft: async (name: string, patch: { label?: string; color?: string }) => {
      labelled.push({ name, ...patch });
      if (state.labelGate) await state.labelGate.promise;
      if (state.labelFail) throw state.labelFail;
      const r = rows.find((x) => x.name === name) ?? row(name, "2026-06-01T00:00:00Z");
      return { ...r, label: patch.label ?? r.label, color: patch.color };
    },
    prefetchBoot: () => {},
    hasPageVariants: () => false,
    boot: async () => ({ schema: null, index: { notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, changes: { revision: "r", changes: {} } }),
    indexAndChanges: async () => [{ notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, { revision: "r", changes: {} }],
    blocks: async () => ({ blocks: {}, versions: {} }),
    changes: async () => ({ revision: "r", changes: {} }),
    deleteDraft: async (name: string) => void log.push(`delete ${name}`),
  } as unknown as CmsClient;
  const list = (i: number) => (lists[i] ??= deferred());
  return { client, log, labelled, state, list, release: () => list(0).ok(), fail: (e: Error) => list(0).fail(e) };
}

/** Run with console.warn silenced (the expected list_drafts warnings). */
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await run();
  } finally {
    console.warn = warn;
  }
}

const tick = (ms = 20) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

async function mount(client: CmsClient) {
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com">
        <Grab />
      </EditorProvider>,
    ),
  );
  await tick();
  return () => ref.ed!;
}

describe("the draft used last opens before the drafts list answers", () => {
  test("get_draft answering is enough: the draft, its preview address and its label are there; the list fills in later", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z"), row("ana-old", "2026-01-01T00:00:00Z", "Summer")]);
    const ed = await mount(f.client);
    expect(ed().draft?.name).toBe("ana-old");
    expect(ed().previewOf("/")).toBe("https://p.example/?__draft=ana-old");
    expect(ed().draftStatus).toBe("ready");
    expect(ed().drafts).toBeNull();
    expect(ed().labels.map((l) => l.name)).toEqual(["Summer"]);
    f.release();
    await tick();
    expect(ed().drafts?.map((d) => d.name)).toEqual(["ana-new", "ana-old"]);
    // Still the draft used last, not the newest.
    expect(ed().draft?.name).toBe("ana-old");
    expect(f.log.filter((l) => l.startsWith("get"))).toEqual(["get ana-old"]);
  });

  test("a draft picked in the meantime stays open when the list lands", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z"), row("ana-old", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    await act(async () => ed().selectDraft("ana-new"));
    await tick();
    expect(ed().draft?.name).toBe("ana-new");
    f.release();
    await tick();
    expect(ed().draft?.name).toBe("ana-new");
  });

  test("a failed list after the draft opened leaves the editor open (no error screen)", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-old", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    const warn = console.warn;
    console.warn = () => {};
    try {
      f.fail(new Error("proxy down"));
      await tick();
    } finally {
      console.warn = warn;
    }
    expect(ed().error).toBeNull();
    expect(ed().draft?.name).toBe("ana-old");
  });

  test("no draft used last: the list picks (the person's newest), as before", async () => {
    const f = fakeClient([row("ana-old", "2026-01-01T00:00:00Z"), row("ana-new", "2026-03-01T00:00:00Z")]);
    const ed = await mount(f.client);
    expect(ed().draft).toBeNull();
    expect(ed().draftStatus).toBe("loading");
    f.release();
    await tick();
    expect(ed().draft?.name).toBe("ana-new");
  });

  test("the draft used last is gone: nothing opens until the list picks another", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-deleted");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z")]);
    const ed = await mount(f.client);
    expect(ed().draft).toBeNull();
    expect(ed().draftStatus).toBe("loading");
    f.release();
    await tick();
    expect(ed().draft?.name).toBe("ana-new");
    expect(ed().error).toBeNull();
  });

  test("the list fails with no draft open: the editor says so, as before", async () => {
    const f = fakeClient([]);
    const ed = await mount(f.client);
    f.fail(new Error("proxy down"));
    await tick();
    expect(ed().error).toBe("proxy down");
  });
});

const pill = (ed: EditorState) => shownDrafts(ed.drafts, ed.draft, ed.labels).get(ed.draft!.name)!.label;

describe("the drafts list landing after the draft opened (review fixes)", () => {
  test("a rename before the list lands keeps the new name (the list's older label does not come back)", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z"), row("ana-old", "2026-01-01T00:00:00Z", "Summer")]);
    const ed = await mount(f.client);
    await act(async () => ed().renameDraft("ana-old", "Winter"));
    f.release();
    await tick();
    expect(ed().drafts?.map((d) => d.name)).toEqual(["ana-new", "ana-old"]);
    expect(pill(ed())).toBe("Winter");
  });

  test("a rename still in flight when the list lands keeps the new name too", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-old", "2026-01-01T00:00:00Z", "Summer")]);
    f.state.labelGate = deferred();
    const ed = await mount(f.client);
    let renamed!: Promise<void>;
    await act(async () => void (renamed = ed().renameDraft("ana-old", "Winter")));
    f.release();
    await tick();
    expect(pill(ed())).toBe("Winter");
    f.state.labelGate.ok();
    await act(async () => renamed);
    expect(pill(ed())).toBe("Winter");
  });

  test("New draft before the list lands waits for it, then names the draft against every draft", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-a", "2026-02-01T00:00:00Z", "Draft 1"), row("ana-b", "2026-02-02T00:00:00Z", "Draft 2"), row("ana-old", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    let made!: Promise<void>;
    await act(async () => void (made = ed().newDraft()));
    await tick();
    // Held: nothing created while the list is on its way; the open draft stays open.
    expect(f.log.some((l) => l.startsWith("create"))).toBe(false);
    expect(ed().draft?.name).toBe("ana-old");
    f.release();
    await act(async () => made);
    await tick();
    expect(f.log.filter((l) => l === "list")).toHaveLength(1); // the read in flight, not a second one
    expect(ed().draft?.name).toBe("ana-made1");
    // Draft 1 and Draft 2 are stored; the unlabeled ana-old shows Draft 3: the new one is Draft 4.
    expect(f.labelled).toEqual([{ name: "ana-made1", label: "Draft 4", color: expect.any(String) }]);
    expect(ed().drafts?.map((d) => d.name).sort()).toEqual(["ana-a", "ana-b", "ana-made1", "ana-old"]);
    expect(pill(ed())).toBe("Draft 4");
  });

  test("the list failed (and its retry): New draft reads it again, and makes nothing while it cannot", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-a", "2026-02-01T00:00:00Z", "Draft 1"), row("ana-old", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    await quiet(async () => {
      f.fail(new Error("proxy down"));
      await tick();
      f.list(1).fail(new Error("proxy down"));
      await tick(LIST_RETRY_MS + 100);
    });
    expect(f.log.filter((l) => l === "list")).toHaveLength(2);
    expect(ed().drafts).toBeNull();
    // The third read fails too: no draft is created, so no wrong "Draft 1" is saved.
    f.list(2).fail(new Error("proxy down"));
    let err: unknown = null;
    await act(async () => ed().newDraft().catch((e) => void (err = e)));
    expect(String(err)).toContain("proxy down");
    expect(f.log.some((l) => l.startsWith("create"))).toBe(false);
    expect(f.labelled).toEqual([]);
    expect(ed().draft?.name).toBe("ana-old");
    expect(ed().draftStatus).toBe("ready");
    // The fourth answers: the new draft is named against the whole list.
    f.list(3).ok();
    await act(async () => ed().newDraft());
    expect(f.labelled.map((l) => l.label)).toEqual(["Draft 3"]);
  });

  test("a failed list is read again once after a pause", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z"), row("ana-old", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    f.list(1).ok();
    await quiet(async () => {
      f.fail(new Error("proxy down"));
      await tick();
      expect(ed().drafts).toBeNull();
      await tick(LIST_RETRY_MS + 100);
    });
    expect(f.log.filter((l) => l === "list")).toHaveLength(2);
    expect(ed().drafts?.map((d) => d.name)).toEqual(["ana-new", "ana-old"]);
    expect(ed().error).toBeNull();
  });

  test("both reads failed: opening the draft menu (loadDrafts) reads it again; once loaded it does not", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z"), row("ana-old", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    await quiet(async () => {
      f.fail(new Error("proxy down"));
      f.list(1).fail(new Error("proxy down"));
      await tick(LIST_RETRY_MS + 100);
    });
    expect(ed().drafts).toBeNull();
    f.list(2).ok();
    await act(async () => ed().loadDrafts());
    await tick();
    expect(ed().drafts?.map((d) => d.name)).toEqual(["ana-new", "ana-old"]);
    await act(async () => ed().loadDrafts());
    await tick();
    expect(f.log.filter((l) => l === "list")).toHaveLength(3);
  });

  test("deleting the open draft before the list lands reads the list first: nothing is deleted while it cannot", async () => {
    localStorage.setItem("sites:draft:acme/shop", "bia-theirs1");
    const f = fakeClient([row("ana-a", "2026-02-01T00:00:00Z", "Draft 1"), row("bia-theirs1", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    f.fail(new Error("proxy down"));
    let err: unknown = null;
    await quiet(async () => {
      await act(async () => ed().deleteDraft("bia-theirs1").catch((e) => void (err = e)));
    });
    expect(String(err)).toContain("proxy down");
    expect(f.log.some((l) => l.startsWith("delete"))).toBe(false);
    // The next read answers: the delete goes, and the person's own draft opens (no new "Draft 1").
    f.list(1).ok();
    await act(async () => ed().deleteDraft("bia-theirs1"));
    await tick();
    expect(f.log).toContain("delete bia-theirs1");
    expect(ed().draft?.name).toBe("ana-a");
    expect(f.log.some((l) => l.startsWith("create"))).toBe(false);
    expect(ed().drafts?.map((d) => d.name)).toEqual(["ana-a"]);
  });

  test("the pill: the draft's own label, else a neutral name with no number until the list lands", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-a", "2026-02-01T00:00:00Z", "Draft 1"), row("ana-old", "2026-03-01T00:00:00Z")]);
    const ed = await mount(f.client);
    expect(ed().drafts).toBeNull();
    expect(pill(ed())).toBe("Draft");
    f.release();
    await tick();
    expect(pill(ed())).toBe("Draft 2");
  });
});

describe("mergeDraftList and shownDrafts", () => {
  const none = { rows: new Set<string>(), labels: new Set<string>(), gone: new Set<string>() };
  test("nothing changed here: the list as it is", () => {
    const list = [row("a", "1", "A"), row("b", "2")];
    expect(mergeDraftList(list, null, [], none)).toEqual({ rows: list, labels: [{ branch: "a", name: "A", color: "" }] });
  });

  test("a row created here stays, with its label; a deleted one stays gone; a renamed label wins", () => {
    const list = [row("a", "1", "A"), row("b", "2", "B"), row("gone", "3")];
    const made = row("new", "4");
    const merged = mergeDraftList(list, [made], [{ branch: "new", name: "Draft 2", color: "teal" }, { branch: "a", name: "Renamed", color: "blue" }, { branch: "b", name: "Local old", color: "" }], {
      rows: new Set(["new"]),
      labels: new Set(["new", "a"]),
      gone: new Set(["gone"]),
    });
    expect(merged.rows.map((r) => r.name)).toEqual(["a", "b", "new"]);
    expect(merged.labels).toEqual([
      { branch: "b", name: "B", color: "" },
      { branch: "new", name: "Draft 2", color: "teal" },
      { branch: "a", name: "Renamed", color: "blue" },
    ]);
  });

  test("a row created here that the list already has: this tab's copy", () => {
    const mine = { ...row("new", "4"), previewUrl: "https://mine.example/" };
    const merged = mergeDraftList([row("new", "4")], [mine], [], { ...none, rows: new Set(["new"]) });
    expect(merged.rows).toEqual([mine]);
  });

  test("shownDrafts: before the list, stored labels or the neutral name; after, Draft N with the open draft included", () => {
    const open = row("o", "5");
    expect(shownDrafts(null, open, []).get("o")?.label).toBe("Draft");
    expect(shownDrafts(null, open, []).get("o")?.stored).toBe(false);
    expect(shownDrafts(null, open, [{ branch: "o", name: "Promo", color: "" }]).get("o")?.label).toBe("Promo");
    expect(shownDrafts([row("x", "1")], open, []).get("o")?.label).toBe("Draft 2");
  });
});

describe("review follow-ups: the draft menu while the list loads, New draft's failure, a failed rename", () => {
  test("the menu's empty row: loading while the list is on its way, a retry once it failed, None yet only once read", () => {
    expect(emptyDraftsNote("", null, false)).toBe("loading");
    expect(emptyDraftsNote("sum", null, false)).toBe("loading");
    expect(emptyDraftsNote("", null, true)).toBe("failed");
    expect(emptyDraftsNote("", [], false)).toBe("noneYet");
    expect(emptyDraftsNote("sum", [], true)).toBe("noneMatch");
    expect(emptyDraftsText("loading")).toBe("Loading drafts…");
    expect(emptyDraftsText("failed")).toBe("Could not load the drafts. Try again");
    expect(emptyDraftsText("noneYet")).toBe("None yet");
  });

  test("draftsFailed: false while the list loads, true once it and its retry failed, false again when loadDrafts reads it", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z"), row("ana-old", "2026-01-01T00:00:00Z")]);
    const ed = await mount(f.client);
    expect(ed().drafts).toBeNull();
    expect(ed().draftsFailed).toBe(false);
    await quiet(async () => {
      f.fail(new Error("proxy down"));
      f.list(1).fail(new Error("proxy down"));
      await tick(LIST_RETRY_MS + 100);
    });
    expect(ed().drafts).toBeNull();
    expect(ed().draftsFailed).toBe(true);
    await act(async () => ed().loadDrafts());
    expect(ed().draftsFailed).toBe(false); // reading again: the row says loading
    f.list(2).ok();
    await tick();
    expect(ed().drafts?.map((d) => d.name)).toEqual(["ana-new", "ana-old"]);
    expect(ed().draftsFailed).toBe(false);
  });

  test("New draft from the menu: a list that cannot be read is a toast, not a silent failure", async () => {
    const error = spyOn(toast, "error").mockImplementation(() => "t");
    try {
      await newDraftOrToast({ newDraft: () => Promise.reject(new Error("proxy down")) });
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]![0]).toBe("Could not create the draft");
      expect(error.mock.calls[0]![1]).toEqual({ description: "proxy down" });
      await newDraftOrToast({ newDraft: () => Promise.resolve() });
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });

  test("a failed rename puts back only that draft's label: labels the list brought meanwhile stay", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const f = fakeClient([row("ana-new", "2026-03-01T00:00:00Z", "Promo"), row("ana-old", "2026-01-01T00:00:00Z", "Summer")]);
    f.state.labelGate = deferred();
    f.state.labelFail = new Error("no");
    const ed = await mount(f.client);
    let renamed!: Promise<void>;
    await act(async () => void (renamed = ed().renameDraft("ana-old", "Winter")));
    f.release();
    await tick();
    expect(pill(ed())).toBe("Winter");
    f.state.labelGate.ok();
    let err: unknown = null;
    await act(async () => renamed.catch((e) => void (err = e)));
    expect(String(err)).toContain("no");
    const shown = shownDrafts(ed().drafts, ed().draft, ed().labels);
    expect(shown.get("ana-old")?.label).toBe("Summer");
    expect(shown.get("ana-new")?.label).toBe("Promo");
  });
});
