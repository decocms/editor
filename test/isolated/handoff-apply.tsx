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
  expect(o).toEqual({ status: "saved", draft: "ana-draft001", blocks: ["home"] });
  expect(cms.saves).toEqual([{ home: { ...page, sections: [{ ...LONG, field3: "From the chat" }] } }]);
  expect(byId("field3")?.value).toBe("From the chat");
});

test("someone else changed the block: the editor's conflict flow asks the person", async () => {
  const { cms, view, ed } = await open();
  cms.saveAsOther("home", { ...page, sections: [{ ...LONG, field1: "Theirs" }] });
  const o = await applyHandoff(handoff([{ block: "home", path: "/sections/0/field3", value: "From the chat" }]), ed);
  await tick(50);
  expect(o).toEqual({ status: "conflict", draft: "ana-draft001", blocks: ["home"] });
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

// edit_open_draft through the site's channel (src/cms/relay.ts): the store's channel hands the change to the open
// editor (useHandoffReceiver serves the store's relay desk), which saves it as a form edit and answers on the socket.
test("a change relayed on the channel is saved once, answered on the socket, and the card then does nothing", async () => {
  const { EditorProvider, useEditor } = await import("../../web/editor/store");
  const { ContentView } = await import("../../web/editor/content");
  const { useHandoffReceiver } = await import("../../web/handoff-ui");
  const cms = new FakeCms({ home: structuredClone(page) }, longMeta(4));
  let on: import("../../web/editor/watch").WatchHandlers | null = null;
  const said: unknown[] = [];
  const replies: string[] = [];
  const watch: import("../../web/editor/watch").Watch = (h) => ((on = h), { close: () => void (on = null), say: (m) => void said.push(m), reply: (t) => void replies.push(t) });
  const told: Outcome[] = [];
  const ref: { ed: ReturnType<typeof useEditor> | null } = { ed: null };
  function Receiver() {
    ref.ed = useEditor();
    useHandoffReceiver("acme", "shop", (_h, o) => void told.push(o));
    return null;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(EditorProvider, { org: "acme", site: "shop", client: cms.client(), person: "ana@example.com", userId: "ana", watch, children: [createElement(Receiver, { key: "r" }), createElement(ContentView, { key: "c" })] }),
    ),
  );
  for (let i = 0; i < 10 && !ref.ed?.index; i++) await tick(50);
  end = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  // The channel opens: the tab says where it is, and that it takes changes.
  await act(async () => on!.onOpen("ana"));
  await tick(500);
  expect(said.some((m) => (m as { relay?: boolean }).relay === true)).toBe(true);
  const draft = ref.ed!.draft!.name;
  const h: Handoff = { kind: HANDOFF_KIND, id: "relay-1", issuedAt: Date.now(), org: "acme", site: "shop", draft, summary: "s", changes: [{ block: "home", path: "/sections/0/field3", value: "From a terminal" }] };
  await act(async () => on!.onRelay!({ t: "relay", id: "r1", handoff: h }));
  for (let i = 0; i < 40 && !replies.length; i++) await tick(50);
  expect(JSON.parse(replies[0]!)).toEqual({ t: "relayed", id: "r1", outcome: { status: "saved", draft, blocks: ["home"] } });
  expect(cms.saves).toEqual([{ home: { ...page, sections: [{ ...LONG, field3: "From a terminal" }] } }]);
  expect(told).toEqual([{ status: "saved", draft, blocks: ["home"] }]);
  // The same change again (the channel, then a card of the chat that hands it over anyway): nothing is saved again.
  await act(async () => on!.onRelay!({ t: "relay", id: "r2", handoff: h }));
  for (let i = 0; i < 40 && replies.length < 2; i++) await tick(50);
  expect(JSON.parse(replies[1]!).outcome).toEqual({ status: "saved", draft, blocks: ["home"] });
  const reports: Outcome[] = [];
  const el = document.body.appendChild(document.createElement("div"));
  const card = createRoot(el);
  await act(async () => card.render(createElement(HandoffCard, { handoff: { ...h, relay: { delivered: true, outcome: { status: "saved", draft, blocks: ["home"] } } }, report: (_h: Handoff, o: Outcome) => void reports.push(o) })));
  await tick(1_200);
  expect(reports).toEqual([]);
  expect(cms.saves).toHaveLength(1);
  act(() => card.unmount());
  el.remove();
});
