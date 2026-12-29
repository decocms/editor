// The org and the site as one button on a phone, and the switcher it opens as a drawer (web/selector.tsx).
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { OrgSiteBar, SiteSwitcher, SwitcherPopover, type SelectorApi } from "../web/selector";

useDom();

const went: string[] = [];
const api: SelectorApi = {
  orgs: [{ slug: "acme", name: "Acme" }, { slug: "acme-labs", name: "Acme Labs" }],
  loadSites: async () => [{ id: "1", title: "Acme store", site: "store" }, { id: "2", title: "Acme outlet", site: "outlet" }],
  recent: () => [{ org: "acme-labs", site: "lab", title: "Lab site", at: 1 }],
  goHome: () => went.push("home"),
  openOrg: (o) => went.push(o),
  openSite: (o, s) => went.push(`${o}/${s.site}`),
};
let root: Root | null = null;
const realMedia = globalThis.matchMedia;
const media = (matches: (q: string) => boolean) => {
  globalThis.matchMedia = ((q: string) => ({ matches: matches(q), addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia;
};
const mount = async (ui: React.ReactNode) => {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => root!.render(ui));
  return el;
};
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  went.length = 0;
  globalThis.matchMedia = realMedia;
});

describe("SiteSwitcher", () => {
  const button = (el: HTMLElement) => el.querySelector("button")!;
  const props = { api, open: false, onOpenChange: () => {} };
  test("the site and its org are one button, named with both", async () => {
    const el = await mount(<SiteSwitcher {...props} org="acme" site="store" siteTitle="Acme store" />);
    expect(el.querySelectorAll("button")).toHaveLength(1);
    expect(button(el).getAttribute("aria-label")).toContain("Acme / Acme store");
    expect(button(el).textContent).toContain("Acme store");
  });
  test("with no site it shows the org, and with no org a name for the list", async () => {
    expect(button(await mount(<SiteSwitcher {...props} org="acme" site={null} />)).textContent).toContain("Acme");
    expect(button(await mount(<SiteSwitcher {...props} org={null} site={null} />)).textContent).toContain("Organizations and sites");
  });
  test("a tap asks to open", async () => {
    const asked: boolean[] = [];
    const el = await mount(<SiteSwitcher {...props} org="acme" site="store" onOpenChange={(v) => asked.push(v)} />);
    await act(async () => button(el).click());
    expect(asked).toEqual([true]);
  });
});

describe("OrgSiteBar", () => {
  const bar = <OrgSiteBar api={api} org="acme" site="store" siteTitle="Acme store" compact />;
  test("on a phone: one button", async () => {
    media(() => true);
    expect((await mount(bar)).querySelectorAll("header button")).toHaveLength(1);
  });
  test("wider: the org and the site, a button each", async () => {
    media(() => false);
    expect((await mount(bar)).querySelectorAll("header button")).toHaveLength(2);
  });
});

describe("the switcher in a drawer", () => {
  const list = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[role=option]")];
  const drawer = (close: () => void) => <SwitcherPopover api={api} org="acme" site="store" scope="site" close={close} sheet />;
  test("recent sites, the org's sites and the orgs; a tap closes it and opens the site", async () => {
    let closed = 0;
    const el = await mount(drawer(() => closed++));
    expect(list(el).map((o) => o.querySelector(".flex-1")!.textContent)).toEqual(["Lab site", "Acme store", "Acme outlet", "Acme", "Acme Labs"]);
    await act(async () => list(el)[2]!.click());
    expect(went).toEqual(["acme/outlet"]);
    expect(closed).toBe(1);
  });
  test("the search has the focus with a mouse, not where it opens a keyboard over the list", async () => {
    media((q) => q.includes("coarse"));
    expect(document.activeElement).not.toBe((await mount(drawer(() => {}))).querySelector("input"));
    media(() => false);
    const el = await mount(drawer(() => {}));
    expect(document.activeElement).toBe(el.querySelector("input"));
  });
});
