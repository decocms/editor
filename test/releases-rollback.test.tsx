// Roll back asks before it changes the live site (web/editor/releases.tsx): a dialog, or the pill's drawer on a phone.
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import type { CmsClient } from "../web/editor/cms";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { Releases, type ReleasesPage } from "../web/editor/releases";
import { EditorProvider } from "../web/editor/store";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const release = (id: string, message: string | null, publishedAt: string) => ({ id, status: "previous", meta: { previous: null, author: "ana", via: "web", message, publishedAt } });

async function show(phone: boolean) {
  const calls: string[] = [];
  const page = { live: "rel3", revisions: [release("rel3", "Winter", "2026-12-29T10:00:00Z"), release("rel2", "Boots", "2026-12-28T10:00:00Z"), release("rel1", null, "2026-12-27T10:00:00Z")], nextCursor: null } as unknown as ReleasesPage;
  const client = {
    ...new FakeCms({}, longMeta(1)).client(),
    rollback: async (id: string) => {
      calls.push(id);
      page.live = id;
      return { result: "published", revision: id };
    },
  } as unknown as CmsClient;
  const load = async () => ({ ...page });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={client} person="ana@example.com" canWrite>
        <FocusProvider on={phone}>
          <FocusFrame sections={SECTIONS} section="releases" onSection={() => {}} site={{ title: "Acme store", org: "Acme" }}>
            <Releases load={load} />
          </FocusFrame>
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await tick();
  return calls;
}
const question = () => [...document.querySelectorAll<HTMLElement>("[role=alertdialog], [role=dialog]:not([inert])")].find((d) => d.textContent!.includes("Roll back the site?")) ?? null;
const answer = (name: string) => [...question()!.querySelectorAll("button")].find((b) => b.textContent === name)!;
const live = () => document.querySelector('[aria-label="Live release"]')!.textContent;

for (const phone of [false, true])
  describe(phone ? "on a phone" : "on a desktop", () => {
    test("the button only asks, and says which release comes back", async () => {
      const calls = await show(phone);
      await click(buttonNamed("Roll back to Boots"));
      await tick();
      expect(question()!.textContent).toContain("“Boots”");
      expect(calls).toEqual([]);
      expect(live()).toContain("Winter");
    });
    test("Cancel and Escape change nothing, and give the focus back", async () => {
      const calls = await show(phone);
      buttonNamed("Roll back to Boots")!.focus();
      await click(buttonNamed("Roll back to Boots"));
      await tick();
      await click(answer("Cancel"));
      await tick();
      expect(question()).toBeNull();
      await click(buttonNamed("Roll back to Boots"));
      await tick();
      await act(async () => void question()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      await tick();
      await tick(20);
      expect(question()).toBeNull();
      expect(document.activeElement).toBe(buttonNamed("Roll back to Boots"));
      expect(calls).toEqual([]);
    });
    test("the answer rolls back once, and the release is live", async () => {
      const calls = await show(phone);
      await click(buttonNamed("Roll back to Boots"));
      await tick();
      const yes = answer("Roll back");
      await click(yes);
      await click(yes);
      for (let i = 0; i < 4; i++) await tick();
      expect(calls).toEqual(["rel2"]);
      expect(question()).toBeNull();
      expect(live()).toContain("Boots");
    });
    test("a release with no message is named by its id", async () => {
      await show(phone);
      await click(buttonNamed("Roll back to No message"));
      await tick();
      expect(question()!.textContent).toContain("“rel1”");
    });
  });
