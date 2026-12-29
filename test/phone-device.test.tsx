import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { FakeCms, longMeta } from "./editor-harness";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { EditorProvider } from "../web/editor/store";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
});

test("the preview starts in desktop, a choice stays, and the device tab says the same in its text and in its label, also when it is dimmed", async () => {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  const client = new FakeCms({}, longMeta(1)).client();
  const show = (section: string) =>
    act(async () =>
      root!.render(
        <EditorProvider org="acme-org" site="acme" client={client} canWrite>
          <FocusProvider on>
            <FocusFrame sections={[]} section={section} onSection={() => {}}>
              {null}
            </FocusFrame>
          </FocusProvider>
        </EditorProvider>,
      ),
    );
  const tab = () => [...el.querySelectorAll<HTMLButtonElement>('nav[aria-label="Editor"] button')].at(-1)!;
  const says = () => [tab().textContent, /Desktop|Mobile/.exec(tab().getAttribute("aria-label")!)![0], tab().disabled];
  await show("editor");
  expect(says()).toEqual(["Desktop", "Desktop", false]);
  await act(async () => tab().click());
  expect(says()).toEqual(["Mobile", "Mobile", false]);
  await show("monitoring");
  expect(says()).toEqual(["Desktop", "Desktop", true]);
  await show("editor");
  expect(says()).toEqual(["Mobile", "Mobile", false]);
});
