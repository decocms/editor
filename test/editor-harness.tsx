// The real Content view over a fake CMS kept in memory: one page with sections and forms, and a way to save as someone
// else. Import "./dom" before this file.
import { tick } from "./dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { CmsError, type CmsClient } from "../web/editor/cms";
import { ContentView } from "../web/editor/content";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

// Not a static import: React DOM would load before the DOM, and then it ignores `input` events in every test file.
export const { createRoot } = await import("react-dom/client");

type Obj = Record<string, unknown>;

/** A section `site/sections/Long.tsx` with `fields` texts, a rich text, a group and a list. */
export function longMeta(fields: number) {
  const text = (title: string) => ({ type: "string", title });
  const type = (name: string) => ({ __resolveType: { type: "string", enum: [name], default: name } });
  return {
    blocksMajor: 8,
    manifest: {
      blocks: {
        pages: { page: { $ref: "#/definitions/page" } },
        sections: { "site/sections/Long.tsx": { $ref: "#/definitions/Long" } },
      },
    },
    schema: {
      definitions: {
        page: { type: "object", properties: { ...type("page"), name: text("Name"), path: text("Path"), sections: { type: "array", items: { type: "object" } } } },
        Item: { type: "object", properties: { label: text("Label"), href: text("Link") } },
        Long: {
          type: "object",
          properties: {
            ...type("site/sections/Long.tsx"),
            ...Object.fromEntries(Array.from({ length: fields }, (_, i) => [`field${i + 1}`, text(`Field ${i + 1}`)])),
            about: { type: "string", title: "About", format: "rich-text" },
            advanced: { type: "object", title: "Advanced", properties: { color: text("Color"), size: text("Size") } },
            items: { type: "array", title: "Items", items: { $ref: "#/definitions/Item" } },
          },
        },
      },
    },
  };
}

/** The draft's blocks, with a version each. Every read answers in a later task, as the network does. */
export class FakeCms {
  versions: Record<string, string> = {};
  saves: Record<string, unknown>[] = [];
  reads: string[][] = [];
  /** The next saves that fail with HTTP 503 (the server unavailable): nothing is written. */
  unavailable = 0;
  private n = 0;
  /** Versions this browser already read with page variants (CmsClient.hasPageVariants). */
  pageVariantHints = new Set<string>();
  /** Pages whose last body read in this browser had page variants (CmsClient.hasPageVariants, by name). */
  pageVariantNameHints = new Set<string>();
  /** The draft's preview address (`<origin>/?__draft=<pointer>`); null: none. */
  previewUrl: string | null = null;
  /** Set to hold the reads of bodies until it settles; they fail if it rejects. */
  gate: Promise<void> | null = null;
  constructor(
    public blocks: Record<string, Obj>,
    private meta: unknown,
  ) {
    for (const k of Object.keys(blocks)) this.versions[k] = `v${++this.n}`;
  }
  /** Someone else saves a block in the same draft. */
  saveAsOther(name: string, body: Obj) {
    this.blocks = { ...this.blocks, [name]: structuredClone(body) };
    this.versions[name] = `v${++this.n}`;
  }
  private index() {
    const entries = Object.fromEntries(
      Object.entries(this.blocks).map(([k, b]) => [k, { version: this.versions[k]!, meta: { type: b.__resolveType, ...(typeof b.path === "string" ? { path: b.path } : {}) } }]),
    );
    const draft = Object.fromEntries(Object.keys(this.blocks).map((k) => [k, { operation: "set", version: this.versions[k]!, editor: null }]));
    for (const [k, v] of Object.entries(this.versions)) if (v === "tombstone") draft[k] = { operation: "delete", version: "", editor: null };
    return { revision: `r${this.n}`, resolvedRef: null, entries, draft };
  }
  client(): CmsClient {
    const later = () => new Promise<void>((r) => setTimeout(r, 1));
    const draft = { name: "ana-draft001", slug: "ana-draft001", createdBy: "ana", via: "web", createdAt: "2026-01-01T00:00:00Z", previewUrl: this.previewUrl };
    const api = {
      listDrafts: async () => [draft],
      getDraft: async () => draft,
      prefetchBoot: () => {},
      hasPageVariants: (v: string | null | undefined, name?: string | null) => !!v && (this.pageVariantHints.has(v) || (!!name && this.pageVariantNameHints.has(name))),
      boot: async () => (await later(), { schema: this.meta, index: this.index(), changes: { changes: {} } }),
      indexAndChanges: async () => (await later(), [this.index(), { changes: {} }]),
      changes: async () => ({ changes: {} }),
      blocks: async (_: string, names: string[]) => {
        await later();
        this.reads.push(names);
        await this.gate;
        const has = names.filter((n) => this.blocks[n]);
        return { blocks: structuredClone(Object.fromEntries(has.map((n) => [n, this.blocks[n]]))), versions: Object.fromEntries(has.map((n) => [n, this.versions[n]!])) };
      },
      save: async (_: string, { set, ifMatch }: { set: Record<string, Obj>; ifMatch: Record<string, string | null> }) => {
        await later();
        if (this.unavailable > 0) {
          this.unavailable--;
          throw new CmsError("HTTP 503: the service is unavailable", 503, "unavailable");
        }
        const refused = Object.keys(set).filter((k) => (this.versions[k] ?? null) !== ifMatch[k]);
        if (refused.length)
          throw new CmsError("a precondition failed", 200, -32002, {
            entries: Object.fromEntries(refused.map((k) => [k, { expected: ifMatch[k], actual: this.versions[k] ?? null }])),
            draft: Object.fromEntries(refused.map((k) => [k, this.blocks[k] ? { block: structuredClone(this.blocks[k]), version: this.versions[k], editor: null } : null])),
          });
        this.saves.push(structuredClone(set));
        for (const [k, b] of Object.entries(set)) this.saveAsOther(k, b);
        return { revision: `r${this.n}`, versions: Object.fromEntries(Object.keys(set).map((k) => [k, this.versions[k]!])), changes: {}, draft };
      },
    };
    const apply = async (d: string, { set = {}, delete: gone = [], ifMatch = {} }: { set?: Record<string, Obj>; delete?: string[]; ifMatch?: Record<string, string | null> }) => {
      const r = await api.save(d, { set, ifMatch: Object.fromEntries(Object.keys(set).map((k) => [k, ifMatch[k] ?? null])) });
      for (const k of gone) {
        const { [k]: _, ...rest } = this.blocks;
        this.blocks = rest;
        // The draft keeps a mark of the delete.
        this.versions[k] = "tombstone";
        this.n++;
      }
      return r;
    };
    return { ...api, apply } as unknown as CmsClient;
  }
}

export { tick };

export async function mountContent(cms: FakeCms) {
  const ref: { ed: EditorState | null } = { ed: null };
  const Grab = () => ((ref.ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root: Root = createRoot(host);
  const client = cms.client();
  await act(async () =>
    root.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana">
        <Grab />
        <ContentView />
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 5; i++) await tick();
  return {
    host,
    ed: () => ref.ed!,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

export const byId = (id: string) => document.getElementById(id) as HTMLInputElement | null;
export const buttonNamed = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button,[role=button]")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name) ?? null;
export async function click(el: Element | null) {
  if (!el) throw new Error("nothing to click");
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  await tick();
}
export async function type(el: HTMLInputElement | null, text: string) {
  if (!el) throw new Error("no input");
  await act(async () => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
