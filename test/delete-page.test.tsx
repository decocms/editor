// Delete a page: what the confirmation says, the draft's delete call, and the edits around it.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { CmsError, type Change, type CmsClient, type ContentIndex } from "../web/editor/cms";
import { DeletePageDialog, deletePageFacts, hasVariants, isLastHome, PageMenu } from "../web/editor/delete-page";
import { publishChanges } from "../web/editor/publish-dialog";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();

type Obj = Record<string, unknown>;
const page = (name: string, path: string): Obj => ({ __resolveType: "page", name, path, sections: [] });

/** One draft over published pages, in memory, with the server's guards (`ifMatch`). */
class FakeCms {
  live: Record<string, Obj> = { "pages-home": page("Home", "/"), "pages-xmas": page("Christmas", "/xmas") };
  draft: Record<string, { body: Obj | null; version: string }> = {};
  log: string[] = [];
  failSave = false;
  private n = 0;
  put(name: string, body: Obj | null) {
    this.draft[name] = { body, version: body ? `v${++this.n}` : "tombstone" };
    return this.draft[name].version;
  }
  index(): ContentIndex & { notModified: false } {
    const all = Object.fromEntries(Object.entries({ ...this.live, ...Object.fromEntries(Object.entries(this.draft).map(([k, d]) => [k, d.body])) }).flatMap(([k, b]) => (b ? [[k, b] as const] : [])));
    return {
      notModified: false,
      revision: `r${this.n}`,
      resolvedRef: null,
      entries: Object.fromEntries(Object.entries(all).map(([k, b]) => [k, { version: this.draft[k]?.version ?? "live", meta: { type: "page", path: b.path as string } }])),
      draft: Object.fromEntries(Object.entries(this.draft).map(([k, d]) => [k, { operation: d.body ? "set" : "delete", version: d.version, editor: null }])),
    };
  }
  changes(): Record<string, Change> {
    return Object.fromEntries(Object.entries(this.draft).map(([k, d]) => [k, { kind: d.body ? "set" : "delete", version: d.version, baseVersion: this.live[k] ? "live" : null }]));
  }
  private guard(ifMatch: Record<string, string | null>) {
    for (const [k, v] of Object.entries(ifMatch)) if ((this.draft[k]?.version ?? null) !== v) throw new CmsError("conflict", 200, -32002);
  }
  client(): CmsClient {
    const row = { name: "ana-draft001", slug: "ana-draft001", createdBy: "ana", via: "web", createdAt: "2026-01-01T00:00:00Z", previewUrl: null, etag: null, pointer: null };
    return {
      listDrafts: async () => [row],
      getDraft: async () => ({ ...row, pointer: `p@${this.n}` }),
      prefetchBoot: () => {},
      hasPageVariants: () => false,
      boot: async () => ({ schema: null, index: this.index(), changes: { revision: "r", changes: this.changes() } }),
      indexAndChanges: async () => [this.index(), { revision: "r", changes: this.changes() }],
      blocks: async () => ({ blocks: {}, versions: {} }),
      save: async (_: string, p: { set: Record<string, Obj>; ifMatch: Record<string, string | null> }) => {
        if (this.failSave) throw new Error("offline");
        this.guard(p.ifMatch);
        this.log.push(`save ${Object.keys(p.set)}`);
        return { revision: "r", versions: Object.fromEntries(Object.entries(p.set).map(([k, b]) => [k, this.put(k, b)])), changes: this.changes(), draft: row };
      },
      apply: async (_: string, p: { delete: string[]; ifMatch: Record<string, string | null> }) => {
        this.guard(p.ifMatch);
        this.log.push(`delete ${p.delete}`);
        return { revision: "r", versions: Object.fromEntries(p.delete.map((k) => [k, this.put(k, null)])) };
      },
    } as unknown as CmsClient;
  }
}

const tick = (ms = 5) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
let root: Root | null = null;
async function mount(cms: FakeCms, ui: (ed: EditorState) => React.ReactNode = () => null, canWrite = true) {
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => <>{ui((ref.ed = useEditor()))}</>;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = cms.client();
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" canWrite={canWrite}>
        <Grab />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 4; i++) await tick();
  return () => ref.ed!;
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name) ?? null;
const click = async (name: string) => {
  const b = button(name);
  if (!b) throw new Error(`no button "${name}"`);
  await act(async () => void b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  await tick();
};

describe("the draft's delete", () => {
  test("the page leaves the draft only, and reads as a removed change", async () => {
    const cms = new FakeCms();
    const ed = await mount(cms);
    await act(() => ed().remove("pages-xmas"));
    expect(cms.live["pages-xmas"]).toBeDefined();
    expect(ed().index!.draft["pages-xmas"]?.operation).toBe("delete");
    expect(ed().changes!["pages-xmas"]?.kind).toBe("delete");
  });

  test("an edit still waiting is saved before the delete and never after it", async () => {
    const cms = new FakeCms();
    const ed = await mount(cms);
    await act(async () => ed().edit("pages-xmas", page("Christmas sale", "/xmas")));
    await act(() => ed().remove("pages-xmas"));
    await tick(1200); // past the autosave pause
    expect(cms.log).toEqual(["save pages-xmas", "delete pages-xmas"]);
    expect(cms.draft["pages-xmas"]?.body).toBeNull();
    expect(ed().blocks["pages-xmas"]).toBeUndefined();
    expect(ed().save.kind).not.toBe("error");
  });

  test("Retry of a failed save does not bring the page back", async () => {
    const cms = new FakeCms();
    const ed = await mount(cms);
    cms.failSave = true;
    await act(async () => ed().edit("pages-xmas", page("Christmas sale", "/xmas")));
    await act(() => ed().remove("pages-xmas"));
    cms.failSave = false;
    await act(() => ed().retrySave());
    expect(cms.draft["pages-xmas"]?.body).toBeNull();
    expect(ed().save.kind).toBe("idle");
  });

  test("the preview follows the draft's new token", async () => {
    const cms = new FakeCms();
    const ed = await mount(cms);
    cms.put("other", page("Other", "/other"));
    await act(() => ed().remove("pages-xmas"));
    await tick();
    expect(ed().draft?.pointer).toBe("p@1");
  });
});

describe("the confirmation", () => {
  const target = { name: "pages-xmas", label: "Christmas", path: "/xmas" };
  test("names the page and its path, then deletes", async () => {
    const cms = new FakeCms();
    const gone: string[] = [];
    await mount(cms, () => <DeletePageDialog page={target} onClose={() => {}} onDeleted={(n) => gone.push(n)} />);
    expect(document.body.textContent).toContain('"Christmas" (/xmas) will be removed from your draft.');
    expect(document.body.textContent).toContain("discarding this change in Publish");
    expect(cms.log).toEqual([]);
    await click("Delete");
    expect(cms.log).toEqual(["delete pages-xmas"]);
    expect(gone).toEqual(["pages-xmas"]);
  });

  test("someone else changed the page: nothing is deleted until the person confirms again", async () => {
    const cms = new FakeCms();
    const gone: string[] = [];
    await mount(cms, () => <DeletePageDialog page={target} onClose={() => {}} onDeleted={(n) => gone.push(n)} />);
    cms.put("pages-xmas", page("Christmas 2", "/xmas"));
    await click("Delete");
    expect(cms.log).toEqual([]);
    expect(gone).toEqual([]);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Someone else changed this page");
    await click("Delete anyway");
    expect(cms.log).toEqual(["delete pages-xmas"]);
    expect(gone).toEqual(["pages-xmas"]);
  });
});

describe("who and what", () => {
  const target = { name: "pages-xmas", label: "Christmas", path: "/xmas" };
  test("no menu for a person who can only read", async () => {
    await mount(new FakeCms(), () => <PageMenu page={target} onDelete={() => {}} />, false);
    expect(button("More for Christmas")).toBeNull();
  });
  test("a person who can write has the menu", async () => {
    await mount(new FakeCms(), () => <PageMenu page={target} onDelete={() => {}} />);
    expect(button("More for Christmas")).not.toBeNull();
  });
  test("the only page at / is the home page; with a second one, either can go", () => {
    const home = { name: "a", path: "/" };
    expect(isLastHome([home, { name: "b", path: "/b" }], "a")).toBe(true);
    expect(isLastHome([home, { name: "b", path: "/b" }], "b")).toBe(false);
    expect(isLastHome([home, { name: "c", path: "/" }], "a")).toBe(false);
  });
  test("facts: never published, unpublished edits, variants and who uses the page", () => {
    const index = {
      entries: { p: { version: "1", meta: {} }, u: { version: "1", meta: { refs: ["p"] } }, gone: { version: "1", meta: { refs: ["p"] } } },
      draft: { gone: { operation: "delete" as const, version: "tombstone", editor: null } },
    };
    const varied = { sections: { __resolveType: "website/flags/multivariate.ts", variants: [] } };
    expect(deletePageFacts("p", index, undefined, varied)).toEqual({ neverPublished: false, unpublishedEdits: false, hasVariants: true, usedBy: ["u"] });
    expect(deletePageFacts("p", index, { kind: "set", version: "1", baseVersion: null }, undefined).neverPublished).toBe(true);
    expect(deletePageFacts("u", index, { kind: "set", version: "2", baseVersion: "1" }, page("U", "/u"))).toEqual({ neverPublished: false, unpublishedEdits: true, hasVariants: false, usedBy: [] });
    expect(hasVariants({ sections: [{ section: { __resolveType: "multivariate", variants: [{}] } }] })).toBe(true);
  });
  test("Publish names a deleted page from its live body: the draft's index has no entry for it", () => {
    const changes = { promo: { kind: "delete" as const, version: "tombstone", baseVersion: "1" } };
    const index = { revision: "r", resolvedRef: null, entries: {}, draft: {} };
    const sides = { promo: { kind: "delete" as const, before: page("Promo", "/promo"), after: null, version: null, baseVersion: "1" } };
    expect(publishChanges(changes, index, null, sides).pages).toEqual([{ name: "promo", label: "Promo", kind: "page", status: "removed", pagePath: "/promo" }]);
  });
});
