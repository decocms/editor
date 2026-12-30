// The open draft follows its own schema and preview address (`push_schema` / `update_draft` with `draft`), told by the
// watch channel: no reload. News about another draft changes nothing, and a read that ends after a draft switch is dropped.
import { useDom, createRoot } from "../dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Change } from "../../src/cms/watch-messages";
import type { CmsClient } from "../../web/editor/cms";
import { EditorProvider, useEditor, type EditorState } from "../../web/editor/store";
import type { Watch, WatchHandlers } from "../../web/editor/watch";

useDom();

const tick = (ms = 10) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const at = 1793800000;
const meta = (v: string) => ({ blocksMajor: 8, v, manifest: { blocks: {} }, schema: { definitions: {} } });

/** Two drafts (ana-draft001 opens first, bia-2), each with its schema and preview server. */
function fakeCms() {
  const schemas: Record<string, string> = { "ana-draft001": "main", "bia-2": "main" };
  const servers: Record<string, string> = { "ana-draft001": "https://preview.acme.example.com", "bia-2": "https://preview.acme.example.com" };
  const row = (name: string) => ({ name, slug: name, createdBy: "ana", via: "editor", createdAt: "2026-01-01T00:00:00Z", previewUrl: `${servers[name]}/?__draft=${name}` });
  const index = { revision: "r1", resolvedRef: null, entries: {}, draft: {} };
  /** Set by a test: holds the next schema read until it resolves. */
  const hold: { schema: Promise<void> | null } = { schema: null };
  const reads: string[] = [];
  const later = () => new Promise<void>((r) => setTimeout(r, 1));
  const client = {
    writes: 0,
    wrote: new Set<string>(),
    settled: async () => {},
    listDrafts: async () => [row("ana-draft001"), row("bia-2")],
    getDraft: async (name: string) => (await later(), reads.push(`draft ${name}`), row(name)),
    prefetchBoot: () => {},
    boot: async (name: string) => (await later(), { schema: meta(schemas[name]!), index, changes: { changes: {} } }),
    indexAndChanges: async () => (await later(), [index, { changes: {} }]),
    schema: async (name: string) => {
      const held = hold.schema;
      hold.schema = null;
      // The answer is what the draft has when the read starts.
      const answer = meta(schemas[name]!);
      reads.push(`schema ${name}`);
      await later();
      await held;
      return answer;
    },
  };
  return { schemas, servers, hold, reads, client: client as unknown as CmsClient };
}

let end: (() => Promise<void>) | null = null;
afterEach(async () => {
  await end?.();
  end = null;
  localStorage.clear();
});

async function open(cms: ReturnType<typeof fakeCms>) {
  const ref: { ed: EditorState | null } = { ed: null };
  let on: WatchHandlers | null = null;
  const watch: Watch = (h) => ((on = h), { close: () => void (on = null), say: () => {}, reply: () => {} });
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={cms.client} person="ana@example.com" userId="ana" watch={watch}>
        <Grab />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 50 && !ref.ed?.meta; i++) await tick();
  end = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const ed = () => ref.ed!;
  return {
    ed,
    say: async (c: Change) => {
      await act(async () => on!.onChange(c));
      await tick(20);
    },
    /** Tells without waiting for what it starts. */
    tell: (c: Change) => void on!.onChange(c),
    schemaV: () => (ed().meta as unknown as { v: string } | null)?.v,
  };
}

describe("the open draft's own schema and preview address", () => {
  test("a schema push to the open draft shows its fields without a reload", async () => {
    const cms = fakeCms();
    const t = await open(cms);
    expect(t.ed().draft?.name).toBe("ana-draft001");
    expect(t.schemaV()).toBe("main");
    cms.schemas["ana-draft001"] = "pr";
    await t.say({ t: "schema", draft: "ana-draft001", by: "usr_bia", at });
    expect(t.schemaV()).toBe("pr");
  });

  test("a schema push to another draft is no news here: nothing is read", async () => {
    const cms = fakeCms();
    const t = await open(cms);
    cms.schemas["bia-2"] = "pr";
    cms.reads.length = 0;
    await t.say({ t: "schema", draft: "bia-2", by: "usr_bia", at });
    await t.say({ t: "preview", draft: "bia-2", previewServerUrl: "https://pr-1.acme.example.com", by: "usr_bia", at });
    expect(cms.reads).toEqual([]);
    expect(t.schemaV()).toBe("main");
    expect(t.ed().draft?.previewUrl).toStartWith("https://preview.acme.example.com/");
  });

  test("a schema read that ends after the person opened another draft is dropped", async () => {
    const cms = fakeCms();
    const t = await open(cms);
    let release = () => {};
    cms.hold.schema = new Promise<void>((r) => (release = r));
    cms.schemas["ana-draft001"] = "pr";
    t.tell({ t: "schema", draft: "ana-draft001", by: "usr_bia", at });
    await tick(5);
    expect(cms.reads).toContain("schema ana-draft001");
    await act(async () => t.ed().selectDraft("bia-2"));
    for (let i = 0; i < 50 && t.ed().draft?.name !== "bia-2"; i++) await tick();
    await tick(20);
    expect(t.schemaV()).toBe("main");
    await act(async () => release());
    await tick(20);
    expect(t.ed().draft?.name).toBe("bia-2");
    expect(t.schemaV()).toBe("main");
  });

  test("a new preview address for the open draft moves its preview", async () => {
    const cms = fakeCms();
    const t = await open(cms);
    expect(t.ed().previewOf("/shoes")).toBe("https://preview.acme.example.com/shoes?__draft=ana-draft001");
    cms.servers["ana-draft001"] = "https://pr-1.acme.example.com";
    await t.say({ t: "preview", draft: "ana-draft001", previewServerUrl: "https://pr-1.acme.example.com", by: "usr_bia", at });
    expect(t.ed().previewOf("/shoes")).toBe("https://pr-1.acme.example.com/shoes?__draft=ana-draft001");
    // The schema does not move with it.
    expect(t.schemaV()).toBe("main");
  });
});
