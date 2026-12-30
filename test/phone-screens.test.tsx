// The screens of a phone besides the page: a whole title at the top, and the main action in the bar (web/editor/bar-says.tsx,
// web/editor/ui/section.tsx), with the shared question and the shared choice of the drawer.
import { afterEach, describe, expect, test } from "bun:test";
import { act, useState, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { Chips, Pick } from "../web/editor/pill";
import { EditorProvider } from "../web/editor/store";
import { ANSWER_AFTER_MS, Ask } from "../web/editor/ui/ask";
import { SectionHeader, type PhoneHeader } from "../web/editor/ui/section";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function mount(phone = true) {
  const client = new FakeCms({}, longMeta(1)).client();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const went: string[] = [];
  const render = async (screen: ReactNode, section = "releases") => {
    await act(async () =>
      root!.render(
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" canWrite>
          <FocusProvider on={phone}>
            <FocusFrame sections={SECTIONS} section={section} onSection={(s) => went.push(s)} site={{ title: "Acme store", org: "Acme" }}>
              {screen}
            </FocusFrame>
          </FocusProvider>
        </EditorProvider>,
      ),
    );
    for (let i = 0; i < 4; i++) await tick();
  };
  return { render, went };
}
const bar = () => document.querySelector<HTMLElement>('[data-pill] [role=group][aria-label="Editor"]')!;
const buttons = () => [...bar().querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
const header = (phone?: PhoneHeader) => <SectionHeader title="Experiments" description="A long description" actions={<button type="button">Desktop action</button>} phone={phone} />;
const front = () => document.querySelector<HTMLElement>("[data-pill] [data-front]");

describe("the header and the bar", () => {
  test("a phone has the title and no description; the action is in the bar, once", async () => {
    const { render } = await mount();
    let ran = 0;
    await render(header({ bar: { action: { label: "New", name: "New experiment", onClick: () => ran++ } } }));
    expect(document.querySelector("h1")!.textContent).toBe("Experiments");
    expect(document.body.textContent).not.toContain("A long description");
    expect(document.body.textContent).not.toContain("Desktop action");
    expect(buttons()).toEqual(["Menu", "New experiment"]);
    await click(buttonNamed("New experiment"));
    expect(ran).toBe(1);
  });
  test("a wide screen keeps its description and its actions", async () => {
    const { render } = await mount(false);
    await render(header({ bar: { action: { label: "New" } } }));
    expect(document.body.textContent).toContain("A long description");
    expect(document.body.textContent).toContain("Desktop action");
    expect(document.querySelector("[data-pill]")).toBeNull();
  });
  test("the bar runs the action of the last render, not of the first", async () => {
    const { render } = await mount();
    const ran: number[] = [];
    for (const n of [1, 2]) await render(header({ bar: { action: { label: "New", onClick: () => ran.push(n) } } }));
    await click(buttonNamed("New"));
    expect(ran).toEqual([2]);
  });
  test("a screen with no action, and the one after a screen with one, have the way to the page", async () => {
    const { render, went } = await mount();
    await render(header({ bar: { action: { label: "New" }, title: "Posts", line: "Not saved" } }));
    expect(bar().textContent).toContain("PostsNot saved");
    await render(<p>another screen</p>);
    expect(buttons()).toEqual(["Menu", "Page"]);
    expect(bar().textContent).toContain("Releases");
    await click(buttonNamed("Page"));
    expect(went).toEqual(["editor"]);
  });
  test("an action that runs takes no second tap", async () => {
    const { render } = await mount();
    let ran = 0;
    await render(header({ bar: { action: { label: "Save", busy: true, onClick: () => ran++ } } }));
    await click(buttonNamed("Save"));
    expect(ran).toBe(0);
  });
});

describe("the question", () => {
  const Asks = ({ onYes }: { onYes(): void }) => {
    const [on, setOn] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOn(true)}>
          Delete it
        </button>
        <Ask question={on ? { title: "Delete?", text: "It does not come back.", action: "Yes, delete", destructive: true } : null} onClose={() => setOn(false)} onYes={() => (setOn(false), onYes())} />
      </>
    );
  };
  for (const phone of [true, false])
    test(`${phone ? "phone" : "desktop"}: a no does nothing, a double yes is one`, async () => {
      const { render } = await mount(phone);
      let yes = 0;
      await render(<Asks onYes={() => yes++} />);
      await click(buttonNamed("Delete it"));
      await tick();
      await click(buttonNamed("Cancel"));
      await tick(20);
      expect(yes).toBe(0);
      await click(buttonNamed("Delete it"));
      await tick();
      const b = buttonNamed("Yes, delete");
      // The second tap of a double tap on "Delete it".
      await click(b);
      expect(yes).toBe(0);
      await tick(ANSWER_AFTER_MS + 20);
      await click(b);
      await click(b);
      expect(yes).toBe(1);
    });
});

describe("choices", () => {
  test("Pick shows what is chosen, asks in the drawer, and gives the focus back", async () => {
    const { render } = await mount();
    const got: string[] = [];
    const Screen = () => {
      const [v, set] = useState<"1h" | "24h">("24h");
      return <Pick label="Range" value={v} onChange={(x) => (got.push(x), set(x))} options={[{ value: "1h", text: "Last hour", short: "1 h" }, { value: "24h", text: "Last 24 hours", short: "24 h" }]} />;
    };
    await render(<Screen />);
    expect(buttonNamed("Range: Last 24 hours")!.textContent).toBe("24 h");
    await click(buttonNamed("Range: Last 24 hours"));
    await tick();
    await click([...front()!.querySelectorAll("button")].find((b) => b.textContent === "Last hour")!);
    await tick(20);
    expect(got).toEqual(["1h"]);
    expect(front()).toBeNull();
    expect(document.activeElement).toBe(buttonNamed("Range: Last hour"));
  });
  test("Chips say which one is on", async () => {
    const { render } = await mount();
    const got: string[] = [];
    await render(<Chips label="Type" value="all" onChange={(v) => got.push(v)} options={[["all", "All"], ["image", "Images"]] as const} />);
    expect(buttonNamed("All")!.getAttribute("aria-pressed")).toBe("true");
    await click(buttonNamed("Images"));
    expect(got).toEqual(["image"]);
  });
});
