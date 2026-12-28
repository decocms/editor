// A chat's change applied by the open editor (web/handoff.ts, web/handoff-ui.tsx) over the real store and Content
// view: saved as a form edit, shown in the form, and a conflict goes to the editor's own conflict flow.
import "../dom";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { HANDOFF_KIND, type Handoff } from "../../src/handoff";
import { applyHandoff } from "../../web/handoff";
import { storeHandoffEditor } from "../../web/handoff-ui";
import { byId, click, FakeCms, longMeta, mountContent, tick, type } from "../editor-harness";

setDefaultTimeout(30_000);

const LONG = { __resolveType: "site/sections/Long.tsx", field1: "One", field3: "Three" };
const page = { __resolveType: "page", name: "Home", path: "/", sections: [LONG] };
const handoff = (changes: Handoff["changes"]): Handoff => ({ kind: HANDOFF_KIND, id: "h1", issuedAt: Date.now(), org: "acme", site: "shop", draft: "ana-1", summary: "s", changes });

let end: () => Promise<void>;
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
  expect(o).toEqual({ status: "saved", draft: "ana-1", blocks: ["home"] });
  expect(cms.saves).toEqual([{ home: { ...page, sections: [{ ...LONG, field3: "From the chat" }] } }]);
  expect(byId("field3")?.value).toBe("From the chat");
});

test("someone else changed the block: the editor's conflict flow asks the person", async () => {
  const { cms, view, ed } = await open();
  cms.saveAsOther("home", { ...page, sections: [{ ...LONG, field1: "Theirs" }] });
  const o = await applyHandoff(handoff([{ block: "home", path: "/sections/0/field3", value: "From the chat" }]), ed);
  await tick(50);
  expect(o).toEqual({ status: "conflict", draft: "ana-1", blocks: ["home"] });
  expect(view.ed().conflicts.map((c) => c.name)).toEqual(["home"]);
  expect(cms.saves).toEqual([]);
});

test("the person's unsaved typing in the block wins: nothing is written", async () => {
  const { cms, ed } = await open();
  await type(byId("field1"), "Typing");
  const o = await applyHandoff(handoff([{ block: "home", path: "/sections/0/field3", value: "From the chat" }]), ed);
  expect(o).toEqual({ status: "refused", reason: "unsaved-edits", detail: "home" });
  for (let i = 0; i < 20 && !cms.saves.length; i++) await tick(100);
  expect(cms.saves).toEqual([{ home: { ...page, sections: [{ ...LONG, field1: "Typing" }] } }]);
});
