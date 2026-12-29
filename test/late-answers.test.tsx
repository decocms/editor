// A read that goes out again (web/editor/ask-again.ts) can be answered long after the person went on to something else:
// the answer does not change the open draft or the shown files then.
import { createRoot, useDom } from "./dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { FakeCms, longMeta, tick } from "./editor-harness";
import type { DraftResource } from "../web/editor/cms";
import { type AssetPage, type AssetsApi, useAssetList } from "../web/editor/assets";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();

let root: Root | null = null;
const render = async (node: ReactNode) => {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(node));
};
// Another file can leave the draft it used last on the same site.
beforeEach(() => localStorage.clear());
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

const page = (name: string) => ({ __resolveType: "page", name, path: "/", sections: [] });
const row = (name: string, day: number) => ({ name, slug: name, createdBy: "ana", via: "web", createdAt: `2026-01-0${day}T00:00:00Z`, previewUrl: null }) as unknown as DraftResource;

/** The editor with three drafts, `ana-3` open. A read of a draft waits for `answer`. */
async function editor() {
  const cms = new FakeCms({ "pages-home": page("Home") }, longMeta(1));
  const client = cms.client();
  const rows = [row("ana-1", 1), row("ana-2", 2), row("ana-3", 3)];
  const waiting: Array<{ name: string; go: (d: DraftResource) => void }> = [];
  const saves: Array<[string, unknown]> = [];
  const { save, getDraft } = client;
  Object.assign(client, {
    listDrafts: async () => rows,
    getDraft: async (name: string) => rows.find((r) => r.name === name)!,
    deleteDraft: async () => ({ discarded: true }),
    publish: async () => ({ result: "published", revision: "r9" }),
    discard: async () => ({}),
    apply: async () => ({ versions: {} }),
    save: (async (name, change, ...rest) => (saves.push([name, change.set]), { ...(await save(name, change, ...rest)), draft: rows.find((r) => r.name === name) })) as typeof save,
  });
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  /** The host names a draft (null: none). */
  const host = (hostDraft: string | null) =>
    render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" hostDraft={hostDraft}>
        <Grab />
      </EditorProvider>,
    );
  await host(null);
  for (let i = 0; i < 5; i++) await tick();
  expect(ref.ed!.draft?.name).toBe("ana-3");
  client.getDraft = ((name) => new Promise((go) => waiting.push({ name, go }))) as typeof getDraft;
  return {
    ed: () => ref.ed!,
    host,
    saves,
    waits: () => waiting.map((w) => w.name),
    /** The oldest read of `name` that waits is answered now. */
    answer: async (name: string) => {
      const i = waiting.findIndex((w) => w.name === name);
      const [w] = waiting.splice(i, 1);
      await act(async () => w!.go(rows.find((r) => r.name === name)!));
      await tick();
    },
  };
}

test("a pick opens when its answer comes; an older pick does not", async () => {
  const { ed, answer } = await editor();
  await act(async () => ed().selectDraft("ana-1"));
  await act(async () => ed().selectDraft("ana-2"));
  await answer("ana-1");
  expect(ed().draft?.name).toBe("ana-3");
  await answer("ana-2");
  expect(ed().draft?.name).toBe("ana-2");
});

test("a pick does not open over a draft that was opened meanwhile", async () => {
  const { ed, answer } = await editor();
  await act(async () => ed().selectDraft("ana-1"));
  await act(async () => void ed().deleteDraft("ana-3"));
  await tick();
  await answer("ana-2");
  expect(ed().draft?.name).toBe("ana-2");
  await answer("ana-1");
  expect(ed().draft?.name).toBe("ana-2");
});

test.each(["the person", "the host"])("an edit made while the draft that %s asks for is read is saved in its own draft, before the other one opens", async (who) => {
  const { ed, host, answer, saves } = await editor();
  if (who === "the host") await host("ana-1");
  else await act(async () => ed().selectDraft("ana-1"));
  await act(async () => ed().edit("pages-home", page("Home 2")));
  expect(saves).toEqual([]);
  await answer("ana-1");
  await tick();
  expect(saves).toEqual([["ana-3", { "pages-home": page("Home 2") }]]);
  expect(ed().draft?.name).toBe("ana-1");
  await tick(400);
  expect(saves).toHaveLength(1);
});

test("the draft read again after a publish, a new page or a discard does not take the person back", async () => {
  const { ed, answer, waits } = await editor();
  await act(async () => void (await ed().publish("news")));
  await act(async () => ed().create("pages-new", page("New")));
  await act(async () => ed().discardChanges(["pages-home"]));
  expect(waits()).toEqual(["ana-3", "ana-3", "ana-3"]);
  await act(async () => ed().selectDraft("ana-1"));
  await answer("ana-1");
  expect(ed().draft?.name).toBe("ana-1");
  for (let i = 0; i < 3; i++) await answer("ana-3");
  expect(ed().draft?.name).toBe("ana-1");
});

test("the next draft after a delete does not open over one that the person opened meanwhile", async () => {
  const { ed, answer } = await editor();
  await act(async () => void ed().deleteDraft("ana-3"));
  await tick();
  await act(async () => ed().selectDraft("ana-1"));
  await answer("ana-1");
  expect(ed().draft?.name).toBe("ana-1");
  await answer("ana-2");
  expect(ed().draft?.name).toBe("ana-1");
});

test("the files of an older search do not replace those of the search on the screen", async () => {
  const lists: Array<{ search?: string | null; go: (p: AssetPage) => void; fail: (e: Error) => void }> = [];
  const api = { list: ({ search }) => new Promise((go, fail) => lists.push({ search, go, fail })) } as unknown as AssetsApi;
  const files = (key: string) => ({ items: [{ key }], nextCursor: null }) as unknown as AssetPage;
  let shown: ReturnType<typeof useAssetList> | null = null;
  const List = ({ search }: { search: string }) => ((shown = useAssetList(api, search)), null);
  await render(<List search="a" />);
  await tick(320);
  await render(<List search="ab" />);
  await tick(320);
  expect(lists.map((l) => l.search)).toEqual(["a", "ab"]);
  await act(async () => lists[1]!.go(files("ab.png")));
  await act(async () => lists[0]!.go(files("a.png")));
  expect(shown!.page?.items.map((i) => i.key)).toEqual(["ab.png"]);
  await render(<List search="abc" />);
  await tick(320);
  await render(<List search="abcd" />);
  await tick(320);
  await act(async () => lists[2]!.fail(new Error("No answer")));
  expect([shown!.error, shown!.loading]).toEqual([null, true]);
});
