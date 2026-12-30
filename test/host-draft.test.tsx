// The draft that the MCP host names in its context (`project.draft`, a coding session's): the editor opens it at boot
// and when it changes, only on the site the host names, ignores a name it does not accept, and keeps its own pick when
// the host names none. It does not keep the host's draft as the draft used last, goes back to the draft before it when
// the field goes away, and its own pick prefers a draft on the site's address. The newest request to open a draft wins.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { CmsClient } from "../web/editor/cms";
import { EditorProvider, newestDraft, storedDraft, useEditor, type EditorState } from "../web/editor/store";
import { followHostDraft, getHostDraft, hostDraftFor, hostDraftOf } from "../web/host-draft";

useDom();

const row = (name: string, createdBy: string, createdAt: string, previewServerUrl?: string) => ({
  name,
  slug: name,
  createdBy,
  via: "web",
  createdAt,
  previewUrl: null,
  etag: null,
  pointer: null,
  ...(previewServerUrl ? { previewServerUrl } : {}),
});

const SANDBOX = "https://acme-sandbox.example.com";
const ALL = [row("ana-old", "ana", "2026-01-01T00:00:00Z"), row("ana-newdraft", "ana", "2026-02-01T00:00:00Z"), row("ana-codesbox", "ana", "2026-03-01T00:00:00Z", SANDBOX)];

/** What a test changes in the fake CMS while it runs: reads of a draft held until a promise settles, failed saves. */
interface Control {
  hold: Map<string, Promise<void>>;
  saveFails: boolean;
}

/** A CMS with ana's drafts; the newest, `ana-codesbox`, previews on a sandbox. `missing`: drafts that exist but that the
 * list does not show yet. `only`: the drafts that exist (default: all three). */
function fakeClient(log: string[], ctl: Control, missing: string[] = [], only?: string[]) {
  const rows = only ? ALL.filter((r) => only.includes(r.name)) : ALL;
  const listed = rows.filter((r) => !missing.includes(r.name));
  return {
    listDrafts: async () => listed,
    getDraft: async (name: string) => {
      log.push(`get ${name}`);
      await ctl.hold.get(name);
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
    save: async (_: string, { set }: { set: Record<string, unknown> }) => {
      if (ctl.saveFails) throw new Error("offline");
      return { revision: "r", versions: Object.fromEntries(Object.keys(set).map((k) => [k, "v1"])), changes: {} };
    },
    deleteDraft: async (name: string) => (log.push(`delete ${name}`), { discarded: true }),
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

async function mount(hostDraft: string | null, { missing = [] as string[], canWrite = true, only = undefined as string[] | undefined } = {}) {
  const log: string[] = [];
  const ctl: Control = { hold: new Map(), saveFails: false };
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const client = fakeClient(log, ctl, missing, only);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  let props = { hostDraft, canWrite };
  const render = () =>
    act(async () =>
      root!.render(
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" canWrite={props.canWrite} hostDraft={props.hostDraft}>
          <Grab />
        </EditorProvider>,
      ),
    );
  await render();
  await tick();
  const rerender = async (h: string | null, change: { canWrite?: boolean } = {}) => {
    props = { ...props, hostDraft: h, ...change };
    await render();
    await tick();
  };
  return { log, ctl, ed: () => ref.ed!, rerender };
}

/** A read of `name` that waits until `release` is called. */
function holdRead(ctl: Control, name: string) {
  let release = () => {};
  ctl.hold.set(name, new Promise<void>((r) => (release = r)));
  return () => {
    ctl.hold.delete(name);
    release();
  };
}

describe("hostDraftOf", () => {
  test("reads project.draft with its org and site; a change without project keeps the draft; a project without draft clears it", () => {
    expect(hostDraftOf({ project: { org: "acme", site: "shop", draft: "ana-codesbox" } })).toEqual({ org: "acme", site: "shop", draft: "ana-codesbox" });
    expect(hostDraftOf({ theme: "dark" })).toBeUndefined();
    expect(hostDraftOf(undefined)).toBeUndefined();
    expect(hostDraftOf({ project: { org: "acme", site: "shop" } })).toBeNull();
  });

  test("an invalid name is ignored, with a log", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const bad of ["../x", "a//b", "-x", "", 42, "x".repeat(256)]) expect(hostDraftOf({ project: { org: "acme", site: "shop", draft: bad } })).toBeNull();
      // A draft without the site it belongs to.
      expect(hostDraftOf({ project: { draft: "ana-codesbox" } })).toBeNull();
      expect(warn).toHaveBeenCalledTimes(7);
    } finally {
      warn.mockRestore();
    }
  });

  test("followHostDraft: a change without project keeps the draft, an invalid one counts as none", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      followHostDraft({ project: { org: "acme", site: "shop", draft: "ana-codesbox" } });
      expect(getHostDraft()?.draft).toBe("ana-codesbox");
      followHostDraft({ locale: "pt-BR" });
      expect(getHostDraft()?.draft).toBe("ana-codesbox");
      followHostDraft({ project: { org: "acme", site: "shop", draft: "../etc" } });
      expect(getHostDraft()).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("hostDraftFor", () => {
  test("the host's draft only on the site that the host names", () => {
    const host = { org: "acme", site: "shop", draft: "ana-codesbox" };
    expect(hostDraftFor(host, "acme", "shop")).toBe("ana-codesbox");
    expect(hostDraftFor(host, "acme", "other")).toBeNull();
    expect(hostDraftFor(host, "other", "shop")).toBeNull();
    expect(hostDraftFor(null, "acme", "shop")).toBeNull();
  });
});

describe("the editor and the host's draft", () => {
  test("no host draft: the draft used last on the site, as before", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed, log } = await mount(null);
    expect(ed().draft?.name).toBe("ana-old");
    expect(log.some((l) => l.startsWith("create"))).toBe(false);
  });

  test("boot opens the host's draft over the one used last, and does not keep it as the draft used last", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed, log } = await mount("ana-codesbox");
    expect(ed().draft?.name).toBe("ana-codesbox");
    expect(storedDraft("acme", "shop")).toBe("ana-old");
    expect(log.some((l) => l.startsWith("create"))).toBe(false);
  });

  test("a pick of the host's draft in the selector keeps it as the draft used last", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed } = await mount("ana-codesbox");
    await act(async () => ed().selectDraft("ana-codesbox"));
    await tick();
    expect(ed().draft?.name).toBe("ana-codesbox");
    expect(storedDraft("acme", "shop")).toBe("ana-codesbox");
  });

  test("boot without a draft used last: the newest draft on the site's address, not the newer one on its own address", async () => {
    const { ed } = await mount(null);
    expect(ed().draft?.name).toBe("ana-newdraft");
  });

  test("boot: a draft on its own address is still picked when it is the person's only draft", async () => {
    const { ed } = await mount(null, { only: ["ana-codesbox"] });
    expect(ed().draft?.name).toBe("ana-codesbox");
  });

  test("boot: a draft used last that has its own address is still opened", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-codesbox");
    const { ed } = await mount(null);
    expect(ed().draft?.name).toBe("ana-codesbox");
  });

  test("boot: a host draft that the list does not show yet is created (create_draft returns an existing one) and listed", async () => {
    const { ed, log } = await mount("ana-codesbox", { missing: ["ana-codesbox"] });
    expect(log).toContain("create ana-codesbox");
    expect(ed().draft?.name).toBe("ana-codesbox");
    expect(ed().drafts?.some((d) => d.name === "ana-codesbox")).toBe(true);
  });

  test("boot: a host draft that cannot be opened does not fail the boot (a reader cannot create it)", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { ed, log } = await mount("ana-codesbox", { missing: ["ana-codesbox"], canWrite: false });
      expect(log.some((l) => l.startsWith("create"))).toBe(false);
      expect(ed().error).toBeNull();
      expect(ed().draft?.name).toBe("ana-newdraft");
    } finally {
      warn.mockRestore();
    }
  });

  test("a new host draft while open switches to it; when the field goes away, the draft before it opens again", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed, rerender } = await mount(null);
    expect(ed().draft?.name).toBe("ana-old");
    await rerender("ana-codesbox");
    expect(ed().draft?.name).toBe("ana-codesbox");
    expect(storedDraft("acme", "shop")).toBe("ana-old");
    await rerender(null);
    expect(ed().draft?.name).toBe("ana-old");
  });

  test("the field goes away after a boot on the host's draft: the usual draft opens", async () => {
    const { ed, rerender } = await mount("ana-codesbox");
    expect(ed().draft?.name).toBe("ana-codesbox");
    await rerender(null);
    expect(ed().draft?.name).toBe("ana-newdraft");
  });

  test("the field goes away after the person picked the host's draft in the selector: it stays", async () => {
    const { ed, rerender } = await mount(null);
    await rerender("ana-codesbox");
    await act(async () => ed().selectDraft("ana-codesbox"));
    await tick();
    await rerender(null);
    expect(ed().draft?.name).toBe("ana-codesbox");
  });

  test("the field goes away after the person moved to another draft: that draft stays", async () => {
    localStorage.setItem("sites:draft:acme/shop", "ana-old");
    const { ed, rerender } = await mount("ana-codesbox");
    await act(async () => ed().selectDraft("ana-newdraft"));
    await tick();
    await rerender(null);
    expect(ed().draft?.name).toBe("ana-newdraft");
  });

  test("a switch that unsaved edits stop runs again once they are saved", async () => {
    const { ed, ctl, rerender } = await mount(null);
    expect(ed().draft?.name).toBe("ana-newdraft");
    ctl.saveFails = true;
    await act(async () => ed().edit("pages-home", { __resolveType: "page", name: "x" }));
    await rerender("ana-codesbox");
    await tick(400);
    expect(ed().draft?.name).toBe("ana-newdraft");
    expect(ed().unsaved).toBe(true);
    ctl.saveFails = false;
    await act(async () => ed().retrySave());
    await tick(50);
    expect(ed().unsaved).toBe(false);
    expect(ed().draft?.name).toBe("ana-codesbox");
  });

  test("a pick in the selector after a host switch started wins over it", async () => {
    const { ed, ctl, rerender } = await mount(null);
    const release = holdRead(ctl, "ana-codesbox");
    await rerender("ana-codesbox");
    await act(async () => ed().selectDraft("ana-old"));
    await tick();
    expect(ed().draft?.name).toBe("ana-old");
    release();
    await tick();
    expect(ed().draft?.name).toBe("ana-old");
  });

  test("a host switch after a pick in the selector started wins over it", async () => {
    const { ed, ctl, rerender } = await mount(null);
    const release = holdRead(ctl, "ana-old");
    await act(async () => ed().selectDraft("ana-old"));
    await rerender("ana-codesbox");
    expect(ed().draft?.name).toBe("ana-codesbox");
    release();
    await tick();
    expect(ed().draft?.name).toBe("ana-codesbox");
  });

  test("a boot again on the same site (canWrite changes) keeps a pick of the person over the host's draft", async () => {
    const { ed, rerender } = await mount("ana-codesbox");
    await act(async () => ed().selectDraft("ana-old"));
    await tick();
    expect(ed().draft?.name).toBe("ana-old");
    await rerender("ana-codesbox", { canWrite: false });
    expect(ed().draft?.name).toBe("ana-old");
    await rerender("ana-codesbox", { canWrite: true });
    expect(ed().draft?.name).toBe("ana-old");
  });

  test("a new host draft that the list does not show is created, added to the list and opened", async () => {
    const { ed, log, rerender } = await mount(null, { missing: ["ana-codesbox"] });
    expect(ed().draft?.name).toBe("ana-newdraft");
    await rerender("ana-codesbox");
    expect(log).toContain("create ana-codesbox");
    expect(ed().draft?.name).toBe("ana-codesbox");
    expect(ed().drafts?.filter((d) => d.name === "ana-codesbox")).toHaveLength(1);
  });
});

describe("newestDraft", () => {
  test("the newest on the site's address, else the newest of all", () => {
    expect(newestDraft(ALL)?.name).toBe("ana-newdraft");
    expect(newestDraft(ALL.filter((r) => r.name === "ana-codesbox"))?.name).toBe("ana-codesbox");
    expect(newestDraft([])).toBeUndefined();
  });
});
