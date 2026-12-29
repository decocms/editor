// The draft used last opens as soon as get_draft answers: the preview does not wait for the drafts list as well (each is
// a ~1 s round trip through Studio's proxy). With no draft used last, or one that is gone, the list still picks.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { CmsClient, DraftRow } from "../web/editor/cms";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();

const row = (name: string, createdAt: string, label: string | null = null) => ({ name, slug: name, createdBy: "ana", via: "web", createdAt, label, previewUrl: `https://p.example/?__draft=${name}`, etag: "e", pointer: name });

/** A client whose drafts list answers only when `release` is called (or fails with `fail`). */
function fakeClient(rows: ReturnType<typeof row>[]) {
  let release!: () => void;
  let fail!: (e: Error) => void;
  const listGate = new Promise<void>((res, rej) => ((release = res), (fail = rej)));
  listGate.catch(() => {});
  const log: string[] = [];
  const client = {
    listDrafts: async () => (log.push("list"), await listGate, rows as DraftRow[]),
    getDraft: async (name: string) => {
      log.push(`get ${name}`);
      const r = rows.find((x) => x.name === name);
      if (!r) throw new Error("draft not found");
      return r;
    },
    prefetchBoot: () => {},
    hasPageVariants: () => false,
    boot: async () => ({ schema: null, index: { notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, changes: { revision: "r", changes: {} } }),
    indexAndChanges: async () => [{ notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, { revision: "r", changes: {} }],
    blocks: async () => ({ blocks: {}, versions: {} }),
  } as unknown as CmsClient;
  return { client, log, release: () => release(), fail: (e: Error) => fail(e) };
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
