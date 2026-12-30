// The screens of a phone besides the page: a whole title at the top, and the main action in the bar (web/editor/bar-says.tsx,
// web/editor/ui/section.tsx), with the shared question and the shared choice of the drawer.
import { afterEach, describe, expect, test } from "bun:test";
import { act, useState, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import type { SiteAccess, SiteSettings } from "../src/studio";
import { SectionView, SECTIONS, type Host } from "../web/editor";
import { Empty } from "../web/editor/empty";
import { useBarSays } from "../web/editor/bar-says";
import { HostingView } from "../web/editor/hosting";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { Chips, Pick } from "../web/editor/pill";
import { EditorProvider } from "../web/editor/store";
import { Ask } from "../web/editor/ui/ask";
import { SETTLE_MS } from "../web/editor/ui/settled";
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
        <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" userId="ana" canWrite>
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
const settle = () => tick(SETTLE_MS + 20);
/** A finger: the press, then the click it makes. */
const press = (el: Element | undefined) => act(async () => void el!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
const letGo = (el: Element | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
const tap = async (el: Element | undefined) => (await press(el), await letGo(el));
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
    await settle();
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
    await settle();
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
    await settle();
    await click(buttonNamed("Page"));
    expect(went).toEqual(["editor"]);
  });
  test("the button that takes the place of another waits: a double tap on Save does not leave the screen", async () => {
    const { render, went } = await mount();
    const Screen = () => {
      const [dirty, setDirty] = useState(true);
      return header({ bar: dirty ? { action: { label: "Save", onClick: () => setDirty(false) } } : null });
    };
    await render(<Screen />);
    await settle();
    await tap(buttonNamed("Save"));
    expect(buttons()).toEqual(["Menu", "Page"]);
    await tap(buttonNamed("Page"));
    // Pressed too early, and let go after the wait.
    await press(buttonNamed("Page"));
    await settle();
    await letGo(buttonNamed("Page"));
    expect(went).toEqual([]);
    await tap(buttonNamed("Page"));
    expect(went).toEqual(["editor"]);
  });
  test("the view that opened last speaks, and the one under it speaks again when it leaves", async () => {
    const { render } = await mount();
    const Inner = () => (useBarSays({ title: "Inner", action: { label: "Add" } }), null);
    const Outer = ({ inner, n }: { inner: boolean; n: number }) => (useBarSays({ title: `Outer ${n}`, action: { label: "New" } }), inner ? <Inner /> : null);
    // Both at once: the effects of the inner one run first.
    await render(<Outer inner n={1} />);
    expect(buttons()).toEqual(["Menu", "Add"]);
    await render(<Outer inner n={2} />);
    expect(buttons()).toEqual(["Menu", "Add"]);
    await render(<Outer inner={false} n={2} />);
    expect(buttons()).toEqual(["Menu", "New"]);
    expect(bar().textContent).toContain("Outer 2");
    await render(<Outer inner n={2} />);
    expect(buttons()).toEqual(["Menu", "Add"]);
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
      await tick(SETTLE_MS + 20);
      await click(b);
      await click(b);
      expect(yes).toBe(1);
    });
});

describe("an answer that takes time", () => {
  for (const phone of [true, false])
    test(`${phone ? "phone" : "desktop"}: it runs once, whatever the caller renders while it runs`, async () => {
      const { render } = await mount(phone);
      let yes = 0;
      const Asks = () => {
        const [busy, setBusy] = useState(false);
        const [on, setOn] = useState(true);
        const run = async () => {
          yes++;
          setBusy(true);
          await new Promise((r) => setTimeout(r, 80));
          setBusy(false);
        };
        return <Ask question={on ? { title: "Delete?", text: busy ? "It runs" : "It does not come back.", action: "Yes, delete" } : null} onClose={() => setOn(false)} onYes={() => void run()} />;
      };
      await render(<Asks />);
      await settle();
      const b = buttonNamed("Yes, delete");
      await tap(b);
      await tap(b);
      await tick(30);
      await tap(b);
      expect(yes).toBe(1);
      await tick(100);
      expect(yes).toBe(1);
    });
});

describe("who may only read", () => {
  test("Hosting: no Add for them, and none to press before it is known", async () => {
    for (const canWrite of [true, false]) {
      const { render } = await mount();
      let go = () => {};
      const gate = new Promise<void>((r) => (go = r));
      await render(<HostingView call={async (_m, path) => (await gate, { status: 200, body: path === "access" ? { canWrite } : path === "domains" ? { domains: [{ host: "www.example.com", status: "active" }] } : {} })} />, "hosting");
      expect((buttonNamed("Add domain") as HTMLButtonElement).disabled).toBe(true);
      await act(async () => go());
      for (let i = 0; i < 6; i++) await tick();
      expect(buttons()).toEqual(["Menu", canWrite ? "Add domain" : "Page"]);
      await act(async () => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });
});

describe("settings", () => {
  type Answer = { ok(s: SiteSettings): void; fail(e: Error): void };
  const start: SiteSettings = { previewServerUrl: "https://a.example.com", productionUrl: null, fastPreviewInPlace: false };
  async function settings() {
    const { render } = await mount();
    const saves: Array<Partial<SiteSettings> & Answer> = [];
    const host = {
      kind: "mcp",
      saveSettings: (_o: string, _s: string, patch: Partial<SiteSettings>) => new Promise<SiteSettings>((ok, fail) => saves.push({ ...patch, ok, fail })),
      siteData: () => ({ hosts: () => new Promise(() => {}) }),
      cms: () => () => new Promise(() => {}),
      openLink: () => {},
    } as unknown as Host;
    const Screen = () => {
      const [access, onAccess] = useState({ org: { slug: "acme" }, site: "shop", canWrite: true, settings: start } as unknown as SiteAccess);
      return <SectionView access={access} host={host} section="settings" onSection={() => {}} onAccess={onAccess} />;
    };
    await render(<Screen />, "settings");
    await settle();
    return saves;
  }
  const field = () => document.querySelector<HTMLInputElement>("#production-url")!;
  const type = (v: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), v);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  test("a save that failed says so at the top, in sight from every field, and once", async () => {
    const saves = await settings();
    await type("https://b.example.com");
    await settle();
    await tap(buttonNamed("Save"));
    await act(async () => saves[0]!.fail(new Error("No permission")));
    expect(document.querySelector("header [role=status]")!.textContent).toBe("Could not save: No permission");
    expect(document.body.textContent!.split("No permission")).toHaveLength(2);
    expect(buttons()).toEqual(["Menu", "Save"]);
  });
  test("what is typed while it saves stays, as not saved", async () => {
    const saves = await settings();
    await type("https://b.example.com");
    await settle();
    await tap(buttonNamed("Save"));
    await type("https://b.example.com/shop");
    await act(async () => saves[0]!.ok({ ...start, productionUrl: "https://b.example.com" }));
    expect(field().value).toBe("https://b.example.com/shop");
    expect(bar().textContent).toContain("Not saved");
  });
  test("the other view keeps what is not saved, and still offers to save it", async () => {
    await settings();
    await type("https://b.example.com");
    await click([...document.querySelectorAll("header button")].find((b) => b.textContent === "Site data")!);
    expect(field()).toBeNull();
    expect(buttons()).toEqual(["Menu", "Save"]);
    await click([...document.querySelectorAll("header button")].find((b) => b.textContent === "General")!);
    expect(field().value).toBe("https://b.example.com");
  });
});

describe("an empty screen", () => {
  test("its buttons have 44 px on a phone, and their own height on a wide screen", async () => {
    for (const phone of [true, false]) {
      const { render } = await mount(phone);
      await render(<Empty kind="none" title="Nothing" actions={[{ label: "Start", onClick: () => {} }, { label: "Read", href: "https://example.com" }]} />);
      const made = [...document.querySelectorAll("button, a")].filter((b) => b.textContent === "Start" || b.textContent === "Read");
      expect(made.map((b) => b.classList.contains("h-11"))).toEqual([phone, phone]);
      await act(async () => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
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
