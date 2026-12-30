// The back arrow of a form's trail goes up one level: from a list item inside a list item to the outer item, then to the
// form's top. In the Content view (Form | JSON) the trail is the form's own (InlineBreadcrumb); in the Editor it is the
// pane header's.
import "../dom";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { act } from "react";
import { BlockForm } from "../../web/editor/schema-form";
import { EditorProvider } from "../../web/editor/store";
import { buttonNamed, byId, click, createRoot, FakeCms, mountContent } from "../editor-harness";

// Each test draws the whole view: on a busy machine the first one passes the default 5 s.
setDefaultTimeout(30_000);

const text = (title: string) => ({ type: "string", title });
const meta = {
  blocksMajor: 8,
  manifest: {
    blocks: {
      pages: { page: { $ref: "#/definitions/page" } },
      sections: { "site/sections/Menu.tsx": { $ref: "#/definitions/Menu" } },
    },
  },
  schema: {
    definitions: {
      page: { type: "object", properties: { __resolveType: { type: "string", enum: ["page"], default: "page" }, name: text("Name"), path: text("Path"), sections: { type: "array", items: { type: "object" } } } },
      Link: { type: "object", properties: { label: text("Label"), href: text("Link") } },
      Group: { type: "object", properties: { label: text("Label"), links: { type: "array", title: "Links", items: { $ref: "#/definitions/Link" } } } },
      Menu: {
        type: "object",
        properties: {
          __resolveType: { type: "string", enum: ["site/sections/Menu.tsx"], default: "site/sections/Menu.tsx" },
          title: text("Title"),
          groups: { type: "array", title: "Groups", items: { $ref: "#/definitions/Group" } },
        },
      },
    },
  },
};
const MENU = {
  __resolveType: "site/sections/Menu.tsx",
  title: "Main",
  groups: [
    { label: "Shop", links: [{ label: "Shirts", href: "/shirts" }, { label: "Pants", href: "/pants" }] },
    { label: "Help", links: [{ label: "FAQ", href: "/faq" }] },
  ],
};
const home = { home: { __resolveType: "page", name: "Home", path: "/", sections: [MENU] } };

const visible = (label: string) => [...document.querySelectorAll("span, button")].findLast((e) => e.textContent!.trim() === label) ?? null;
const href = () => document.querySelector<HTMLInputElement>("[id$='href']")?.value;

let unmount = async () => {};
afterEach(async () => {
  await unmount();
  localStorage.clear();
});

describe("the form's own trail (Content view)", () => {
  test("back goes up one level at a time", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const cms = new FakeCms(home, meta);
    let value: Record<string, unknown> = MENU;
    const Form = () => <BlockForm value={value} onChange={(v) => (value = v)} meta={meta as never} assetBase={null} savedBlocks={[]} />;
    await act(async () =>
      root.render(
        <EditorProvider org="acme" site="shop" client={cms.client()} person="ana@example.com" userId="ana">
          <Form />
        </EditorProvider>,
      ),
    );
    unmount = async () => {
      await act(async () => root.unmount());
      host.remove();
    };
    const up = () => document.querySelector<HTMLElement>("nav[aria-label='Form breadcrumb'] button[title='Up one level']");
    await click(visible("Shop"));
    await click(visible("Pants"));
    expect(href()).toBe("/pants");
    await click(up());
    // The outer item, not the top: its list of links shows, and the section's own fields do not.
    expect(byId("title")).toBeNull();
    expect(visible("Pants")).not.toBeNull();
    expect(href()).toBeUndefined();
    await click(up());
    expect(byId("title")!.value).toBe("Main");
    // At the top the trail is gone.
    expect(up()).toBeNull();
  });
});

describe("the pane header (Editor)", () => {
  test("back goes up one level, then to the section list", async () => {
    const view = await mountContent(new FakeCms(home, meta));
    unmount = view.unmount;
    await click([...document.querySelectorAll("[data-slot=scroll-area-viewport] *")].findLast((e) => e.textContent!.trim() === "Menu")!);
    expect(byId("title")!.value).toBe("Main");
    await click(visible("Shop"));
    await click(visible("Pants"));
    expect(href()).toBe("/pants");
    await click(buttonNamed("Back"));
    expect(byId("title")).toBeNull();
    expect(visible("Pants")).not.toBeNull();
    await click(buttonNamed("Back"));
    expect(byId("title")!.value).toBe("Main");
    await click(buttonNamed("Back"));
    expect(byId("title")).toBeNull();
    expect(visible("Menu")).not.toBeNull();
  });
});
