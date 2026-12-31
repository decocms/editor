// Releases is reachable where the page draws no section navigation (the editor inside Studio): an item of the draft
// bar's menu opens it, and Releases then has Back to the section the person came from (web/editor.tsx, SectionView).
import { afterEach, describe, expect, test } from "bun:test";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { TooltipProvider } from "@decocms/ui/components/tooltip.tsx";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SectionView, type Host, type Section, type SiteAccess } from "../web/editor";
import type { CmsClient } from "../web/editor/cms";
import { DraftBar } from "../web/editor/draft-bar";
import { ReleasesLinkProvider } from "../web/editor/settings-link";
import { EditorProvider } from "../web/editor/store";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

const client = () => ({ ...new FakeCms({}, longMeta(1)).client(), releases: async () => ({ live: null, revisions: [], nextCursor: null }) }) as unknown as CmsClient;

async function render(ui: React.ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client()} person="ana@example.com" userId="ana" canWrite>
        <TooltipProvider>{ui}</TooltipProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await tick();
}

/** Opens the drafts menu (the ▾ of the draft bar), as a keyboard does. */
async function openMenu() {
  const trigger = [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Drafts"))!;
  await act(async () => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await tick();
}
const item = (text: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent!.trim() === text) ?? null;

describe("the draft bar's menu", () => {
  test("has Releases, which opens the Releases section", async () => {
    const opened: string[] = [];
    await render(
      <ReleasesLinkProvider value={{ open: () => opened.push("releases"), back: null }}>
        <DraftBar />
      </ReleasesLinkProvider>,
    );
    await openMenu();
    expect(item("New draft")).not.toBeNull();
    await click(item("Releases"));
    expect(opened).toEqual(["releases"]);
  });
  test("has no Releases outside a section that can open it", async () => {
    await render(<DraftBar />);
    await openMenu();
    expect(item("New draft")).not.toBeNull();
    expect(item("Releases")).toBeNull();
  });
});

describe("Releases from a section", () => {
  const access = { org: { slug: "acme" }, site: "shop", canWrite: true, perms: ["editor:release.rollback"], settings: { previewServerUrl: "https://a.example.com", productionUrl: null, fastPreviewInPlace: false } } as unknown as SiteAccess;
  const host = {
    kind: "mcp",
    saveSettings: () => new Promise(() => {}),
    siteData: () => ({ hosts: () => new Promise(() => {}) }),
    cms: () => () => new Promise(() => {}),
    openLink: () => {},
  } as unknown as Host;
  async function screen(navHidden: boolean, start: Section = "releases") {
    const went: Section[] = [];
    const Screen = () => {
      const [section, setSection] = useState<Section>(start);
      return <SectionView access={access} host={host} section={section} onSection={(s) => (went.push(s), setSection(s))} onAccess={() => {}} navHidden={navHidden} />;
    };
    await render(<Screen />);
    return went;
  }
  test("without a section navigation, Releases has Back, which goes to the editor", async () => {
    const went = await screen(true);
    expect(document.querySelector("h1")!.textContent).toBe("Releases");
    await click(buttonNamed("Back"));
    expect(went).toEqual(["editor"]);
  });
  test("with a section navigation (the standalone app, the MCP app outside Studio), no Back", async () => {
    await screen(false);
    expect(document.querySelector("h1")!.textContent).toBe("Releases");
    expect(buttonNamed("Back")).toBeNull();
  });
  test("the menu's Releases opens the section, and Back returns to the section it was opened from", async () => {
    const went = await screen(true, "settings");
    await openMenu();
    await click(item("Releases"));
    for (let i = 0; i < 4; i++) await tick();
    expect(document.querySelector("h1")!.textContent).toBe("Releases");
    await click(buttonNamed("Back"));
    expect(went).toEqual(["releases", "settings"]);
  });
});
