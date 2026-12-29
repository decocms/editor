// The draft that the MCP host names in its context (`project.draft`, a coding session's): the editor opens it at boot
// and when it changes, ignores a name it does not accept, and keeps its own pick when the host names none.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { CmsClient } from "../web/editor/cms";
import { EditorProvider, storedDraft, useEditor, type EditorState } from "../web/editor/store";
import { followHostDraft, getHostDraft, hostDraftOf } from "../web/host-draft";

useDom();

const row = (name: string, createdBy: string, createdAt: string) => ({ name, slug: name, createdBy, via: "web", createdAt, previewUrl: null, etag: null, pointer: null });

/** A CMS with ana's two drafts. `missing`: drafts that exist but that the list does not show yet. */
function fakeClient(log: string[], missing: string[] = []) {
  const rows = [row("ana-old", "ana", "2026-01-01T00:00:00Z"), row("ana-new", "ana", "2026-02-01T00:00:00Z"), row("ana-coding", "ana", "2026-03-01T00:00:00Z")];
  const listed = rows.filter((r) => !missing.includes(r.name));
  return {
    listDrafts: async () => listed,
    getDraft: async (name: string) => {
      log.push(`get ${name}`);
      const r = listed.find((x) => x.name === name);
      if (!r) throw new Error("no such draft");
      return r;
    },
    createDraft: async (name: string) => (log.push(`create ${name}`), { ...row(name, "studio", "2026-04-01T00:00:00Z"), created: false }),
    labelDraft: async () => ({ labels: [] }),
    prefetchBoot: () => {},
    hasPageVariants: () => false,
    boot: async () => ({ schema: null, index: { notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, changes: { revision: "r", changes: {} } }),
    indexAndChanges: async () => [{ notModified: false, revision: "r", resolvedRef: null, entries: {}, draft: {} }, { revision: "r", changes: {} }],
    blocks: async () => ({ blocks: {}, versions: {} }),
    save: async () => ({ revision: "r", versions: {}, changes: {} }),
  } as unknown as CmsClient;
}

const tick = (ms = 20) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

async function mount(hostDraft: string | null, { missing = [] as string[], canWrite = true } = {}) {
  const log: string[] = [];
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const client = fakeClient(log, missing);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = (h: string | null) =>
    act(async () =>
      root!.render(
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" canWrite={canWrite} hostDraft={h}>
          <Grab />
        </EditorProvider>,
      ),
    );
  await render(hostDraft);
  await tick();
  return { log, ed: () => ref.ed!, rerender: async (h: string | null) => (await render(h), await tick()) };
}

describe("hostDraftOf", () => {
  test("reads project.draft; a change without project keeps the draft; a project without draft clears it", () => {
    expect(hostDraftOf({ project: { org: "acme", site: "shop", draft: "ana-coding" } })).toBe("ana-coding");
    expect(hostDraftOf({ theme: "dark" })).toBeUndefined();
    expect(hostDraftOf(undefined)).toBeUndefined();
    expect(hostDraftOf({ project: { org: "acme", site: "shop" } })).toBeNull();
  });

  test("an invalid name is ignored, with a log", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const bad of ["../x", "a//b", "-x", "", 42, "x".repeat(256)]) expect(hostDraftOf({ project: { draft: bad } })).toBeNull();
      expect(warn).toHaveBeenCalledTimes(6);
    } finally {
      warn.mockRestore();
    }
  });

  test("followHostDraft: a change without project keeps the draft, an invalid one counts as none", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      followHostDraft({ project: { org: "acme", site: "shop", draft: "ana-coding" } });
      expect(getHostDraft()).toBe("ana-coding");
      followHostDraft({ locale: "pt-BR" });
      expect(getHostDraft()).toBe("ana-coding");
      followHostDraft({ project: { org: "acme", site: "shop", draft: "../etc" } });
      expect(getHostDraft()).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the editor and the host's draft", () => {
  test("no host draft: the draft used last on the site, as before", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed, log } = await mount(null);
    expect(ed().draft?.name).toBe("ana-old");
    expect(log.some((l) => l.startsWith("create"))).toBe(false);
  });

  test("boot opens the host's draft over the one used last, and remembers it", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed, log } = await mount("ana-coding");
    expect(ed().draft?.name).toBe("ana-coding");
    expect(storedDraft("acme", "shop")).toBe("ana-coding");
    expect(log.some((l) => l.startsWith("create"))).toBe(false);
  });

  test("boot: a host draft that the list does not show yet is created (create_draft returns an existing one) and listed", async () => {
    const { ed, log } = await mount("ana-coding", { missing: ["ana-coding"] });
    expect(log).toContain("create ana-coding");
    expect(ed().draft?.name).toBe("ana-coding");
    expect(ed().drafts?.some((d) => d.name === "ana-coding")).toBe(true);
  });

  test("boot: a host draft that cannot be opened does not fail the boot (a reader cannot create it)", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { ed, log } = await mount("ana-coding", { missing: ["ana-coding"], canWrite: false });
      expect(log.some((l) => l.startsWith("create"))).toBe(false);
      expect(ed().error).toBeNull();
      expect(ed().draft?.name).toBe("ana-new");
    } finally {
      warn.mockRestore();
    }
  });

  test("a new host draft while open switches to it; when the field goes away, the draft stays", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed, rerender } = await mount(null);
    expect(ed().draft?.name).toBe("ana-old");
    await rerender("ana-coding");
    expect(ed().draft?.name).toBe("ana-coding");
    expect(storedDraft("acme", "shop")).toBe("ana-coding");
    await rerender(null);
    expect(ed().draft?.name).toBe("ana-coding");
  });

  test("a new host draft that the list does not show is created, added to the list and opened", async () => {
    const { ed, log, rerender } = await mount(null, { missing: ["ana-coding"] });
    expect(ed().draft?.name).toBe("ana-new");
    await rerender("ana-coding");
    expect(log).toContain("create ana-coding");
    expect(ed().draft?.name).toBe("ana-coding");
    expect(ed().drafts?.filter((d) => d.name === "ana-coding")).toHaveLength(1);
  });
});
