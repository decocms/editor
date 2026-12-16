// A hidden list item in the block form: the Editor edits v8 sites only, so the form reads the v8 wrapper that the eye
// writes (`multivariate` + `lazy` + `never`) as hidden, and the eye unwraps it instead of wrapping it again.
import "../dom";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { hideArrayItem } from "../../web/studio/components/sections-editor/array-item-hidden";
import type { LiveMeta } from "../../web/studio/components/sections-editor/resolve-schema";
import { buttonNamed, click, FakeCms, longMeta, mountContent, tick } from "../editor-harness";

// Each test draws the whole Content view: on a busy machine the first one passes the default 5 s.
setDefaultTimeout(30_000);

const base = longMeta(1);
const meta = {
  ...base,
  manifest: { blocks: { ...base.manifest.blocks, flags: { multivariate: {} }, matchers: { never: {}, always: {} } } },
};
const second = { label: "Second", href: "/2" };
const LONG = { __resolveType: "site/sections/Long.tsx", field1: "one", items: [{ label: "First", href: "/1" }, hideArrayItem(second, meta as unknown as LiveMeta)] };
const page = (section: object) => ({ __resolveType: "page", name: "Home", path: "/", sections: [section] });

let view: Awaited<ReturnType<typeof mountContent>>;
afterEach(() => view.unmount());

test("a hidden list item shows as hidden, and the eye shows it again", async () => {
  expect(LONG.items[1]).toMatchObject({ __resolveType: "multivariate", variants: [{ rule: { __resolveType: "never" } }] });
  const cms = new FakeCms({ home: page(LONG) }, meta);
  view = await mountContent(cms);
  const section = [...document.querySelectorAll("[data-slot=scroll-area-viewport] *")].findLast((e) => e.textContent!.trim() === "Long")!;
  await click(section);
  const row = [...document.querySelectorAll<HTMLElement>("[role=button][title]")].find((e) => e.title === "Second");
  expect(row?.querySelector(".line-through")?.textContent).toBe("Second");
  expect(buttonNamed("Hide item")?.getAttribute("aria-pressed")).toBe("false");
  const eye = buttonNamed("Show item");
  expect(eye?.getAttribute("aria-pressed")).toBe("true");
  await click(eye);
  await tick(400);
  expect(cms.blocks.home).toMatchObject({ sections: [{ items: [{ label: "First" }, second] }] });
});
