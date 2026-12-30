// A chat's change applied by the open editor (web/handoff.ts, web/handoff-ui.tsx) over the real store and Content
// view: saved as a form edit, shown in the form, and a conflict goes to the editor's own conflict flow.
import { createRoot } from "../dom";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { act, createElement } from "react";
import { HANDOFF_KIND, HANDOFF_TTL_MS, type Handoff } from "../../src/handoff";
import { applyHandoff, type Outcome } from "../../web/handoff";
import { HandoffCard, storeHandoffEditor } from "../../web/handoff-ui";
import { byId, click, FakeCms, longMeta, mountContent, tick, type } from "../editor-harness";

setDefaultTimeout(30_000);

const LONG = { __resolveType: "site/sections/Long.tsx", field1: "One", field3: "Three" };
const page = { __resolveType: "page", name: "Home", path: "/", sections: [LONG] };
const handoff = (changes: Handoff["changes"]): Handoff => ({ kind: HANDOFF_KIND, id: "h1", issuedAt: Date.now(), org: "acme", site: "shop", draft: "ana-draft001", summary: "s", changes });

let end: () => Promise<void> = async () => {};
// A conflict keeps its edit in this browser's journal (store.tsx): each test starts with none.
afterEach(async () => {
  await end();
  localStorage.clear();
});

async function open() {
  const cms = new FakeCms({ home: structuredClone(page) }, longMeta(4));
  const view = await mountContent(cms);
  end = view.unmount;
  await click([...document.querySelectorAll("[data-slot=scroll-area-viewport] *")].findLast((e) => e.textContent!.trim() === "Long")!);
  return { cms, view, ed: storeHandoffEditor(view.ed) };
}

test("saved as the person's edit, and the open form shows it", async () => {
  const { cms, ed } = await open();
  const o = await applyHandoff(handoff([{ block: "home", path: "/sections/0/field3", value: "From the chat" }]), ed);
  await tick(50);
  // The version of the tab's own save, for the tool's answer (the site's object keeps it only if it saw that save).
  expect(o).toEqual({ status: "saved", draft: "ana-draft001", blocks: ["home"], versions: { home: expect.any(String) } });
  expect(cms.saves).toEqual([{ home: { ...page, sections: [{ ...LONG, field3: "From the chat" }] } }]);
  expect(byId("field3")?.value).toBe("From the chat");
});

test("someone else changed the block: the editor's conflict flow asks the person", async () => {
  const { cms, view, ed } = await open();
  cms.saveAsOther("home", { ...page, sections: [{ ...LONG, field1: "Theirs" }] });
  const o = await applyHandoff(handoff([{ block: "home", path: "/sections/0/field3", value: "From the chat" }]), ed);
  await tick(50);
  expect(o).toEqual({ status: "conflict", draft: "ana-draft001", blocks: ["home"], saved: [] });
  expect(view.ed().conflicts.map((c) => c.name)).toEqual(["home"]);
  expect(cms.saves).toEqual([]);
});

test("a save that fails (HTTP 503): pending in the tab, never saved; the edit stays to be saved again", async () => {
  const { cms, view, ed } = await open();
  cms.unavailable = 100;
  const o = await applyHandoff(handoff([{ block: "home", path: "/sections/0/field3", value: "From the chat" }]), ed);
  expect(o).toMatchObject({ status: "pending", draft: "ana-draft001", blocks: ["home"], saved: [] });
  expect((o as { detail?: string }).detail).toContain("503");
  expect(cms.saves).toEqual([]);
  expect(view.ed().editsWaiting("home")).toBe(true);
  // The form shows the change (it waits there to be saved again).
  for (let i = 0; i < 20 && byId("field3")?.value !== "From the chat"; i++) await tick(50);
  expect(byId("field3")?.value).toBe("From the chat");
  cms.unavailable = 0;
});

test("the person's unsaved typing in the block wins: nothing is written", async () => {
  const { cms, ed } = await open();
  await type(byId("field1"), "Typing");
  const o = await applyHandoff(handoff([{ block: "home", path: "/sections/0/field3", value: "From the chat" }]), ed);
  expect(o).toEqual({ status: "refused", reason: "unsaved-edits", detail: "home" });
  for (let i = 0; i < 20 && !cms.saves.length; i++) await tick(100);
  expect(cms.saves).toEqual([{ home: { ...page, sections: [{ ...LONG, field1: "Typing" }] } }]);
});

test("the card in the chat shows nothing, in every outcome, and tells the model once", async () => {
  const reports: Outcome[] = [];
  const mount = async (h: Handoff) => {
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(createElement(HandoffCard, { handoff: h, report: (_h: Handoff, o: Outcome) => void reports.push(o) })));
    return { el, root };
  };
  // No open editor answers: refused, and the model hears it.
  const a = await mount({ ...handoff([{ block: "home", path: "/sections/0/field3", value: "x" }]), id: "card-1" });
  for (let i = 0; i < 30 && !reports.length; i++) await tick(100);
  expect(reports).toEqual([{ status: "refused", reason: "no-editor" }]);
  expect(a.el.innerHTML).toBe("");
  expect(a.el.querySelector("button, a, input, [tabindex]")).toBeNull();
  // An old card (a chat read again): nothing applied, nothing told.
  const b = await mount({ ...handoff([{ block: "home", path: "/sections/0/field3", value: "x" }]), id: "card-2", issuedAt: Date.now() - HANDOFF_TTL_MS - 1 });
  await tick(300);
  expect(reports).toHaveLength(1);
  expect(b.el.innerHTML).toBe("");
  act(() => {
    a.root.unmount();
    b.root.unmount();
  });
});
