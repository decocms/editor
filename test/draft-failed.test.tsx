// The person's draft cannot be created: some tries with a pause, then the reason and a button. Never a loop.
import { createRoot, useDom } from "./dom";
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { TooltipProvider } from "@decocms/ui/components/tooltip.tsx";
import { CmsError, type CmsClient } from "../web/editor/cms";
import { ContentBrowser } from "../web/editor/content-browser";
import { FakeCms, tick } from "./editor-harness";
import { EditorProvider, useEditor, type EditorState } from "../web/editor/store";

useDom();
afterEach(() => localStorage.clear());

const mount = async (create: (name: string, n: number) => Promise<unknown>) => {
  const names: string[] = [];
  const at: number[] = [];
  const client = Object.assign(Object.create(null), new FakeCms({}, null).client(), {
    listDrafts: async () => [],
    createDraft: (name: string) => (names.push(name), at.push(performance.now()), create(name, names.length)),
    labelDraft: async () => ({ labels: [] }),
  }) as CmsClient;
  let ed!: EditorState;
  const Grab = () => ((ed = useEditor()), null);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <TooltipProvider>
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="u-ana">
          <Grab />
          <ContentBrowser />
        </EditorProvider>
      </TooltipProvider>,
    ),
  );
  const again = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Try again");
  let open = true;
  const close = async () => {
    if (open) await act(async () => root.unmount());
    open = false;
    host.remove();
  };
  return { names, at, ed: () => ed, host, again, close };
};
const row = (name: string) => ({ name, slug: name, createdBy: "u-ana", via: "editor", createdAt: "2026-01-01T00:00:00Z", previewUrl: null, etag: null, pointer: null });

test("three tries of the same draft, with longer pauses; then the reason, and no more until the person asks", async () => {
  let ok = false;
  const m = await mount(async (name) => {
    if (!ok) throw new CmsError("The server is busy", 503);
    return row(name);
  });
  await tick(1000);
  expect(m.names.length).toBe(2);
  expect(m.ed().draftStatus).toBe("creating");
  await tick(2200);
  expect(m.names.length).toBe(3);
  expect(new Set(m.names).size).toBe(1);
  expect(m.at[2]! - m.at[1]!).toBeGreaterThan(m.at[1]! - m.at[0]!);
  expect(m.host.textContent).toContain("We couldn't create your draft");
  expect(m.host.textContent).toContain("The server is busy");
  await tick(1200);
  expect(m.names.length).toBe(3);
  ok = true;
  await act(async () => m.again()!.click());
  await tick(50);
  expect(m.names.length).toBe(4);
  expect(m.names[3]).toBe(m.names[0]!); // a try whose answer was lost made this draft, not another
  expect(m.ed().draft?.name).toBe(m.names[3]!);
  expect(m.again()).toBeUndefined();
  await m.close();
}, 15_000);

test("a refusal is not tried again", async () => {
  const m = await mount(async () => {
    throw new CmsError("Your role cannot do this", 403);
  });
  await tick(900);
  expect(m.names.length).toBe(1);
  expect(m.host.textContent).toContain("Your role cannot do this");
  await m.close();
});

test("one failure is not shown: the next try opens the draft", async () => {
  const m = await mount(async (name, n) => {
    if (n === 1) throw new Error("network");
    return row(name);
  });
  await tick(900);
  expect(m.names.length).toBe(2);
  expect(m.ed().draft?.name).toBe(m.names[0]!);
  await m.close();
});

test("the tries stop when the editor closes", async () => {
  const m = await mount(async () => {
    throw new Error("network");
  });
  await tick(50);
  await m.close();
  await new Promise((r) => setTimeout(r, 800));
  expect(m.names.length).toBe(1);
});

test("edits that are not saved stay in this browser when the editor closes (another site)", async () => {
  const cms = new FakeCms({ home: { __resolveType: "page", name: "Home", path: "/", sections: [] } }, null);
  const client = Object.assign(Object.create(null), cms.client(), {
    save: async () => {
      throw new Error("offline");
    },
  }) as CmsClient;
  let ed!: EditorState;
  const Grab = () => ((ed = useEditor()), null);
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana"><Grab /></EditorProvider>));
  await tick(50);
  await act(async () => ed.edit("home", { __resolveType: "page", name: "Changed" }));
  await act(async () => root.unmount());
  await new Promise((r) => setTimeout(r, 20));
  expect(localStorage.getItem("editor:unsaved:acme/shop/ana-draft001")).toContain("Changed");
  // The save that waits runs before the next file takes the window away.
  await new Promise((r) => setTimeout(r, 400));
});
