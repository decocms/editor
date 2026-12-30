// Files sent from the picker dialog of an image or file field, or dropped on the field: one is applied, of several the
// person selects one, and closing during an upload asks first.
import { createRoot, useDom } from "./dom";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, test } from "bun:test";
import { act, StrictMode, useState } from "react";
import type { Root } from "react-dom/client";
import { AssetsProvider, type Asset, type AssetsApi } from "../web/editor/assets";
import { watchFileDrags } from "../web/editor/ui/file-drop";
import { FileField } from "../web/studio/components/sections-editor/fields/file-field";
import { ImageField } from "../web/studio/components/sections-editor/fields/image-field";

useDom();

const url = (name: string) => `https://assets.example.com/loja/${name}`;
const URL_NEW = url("new.png");
const png = (name = "new.png") => new File(["x"], name, { type: "image/png" });

// A mutation tells React at once, not in a later timer that `act` would miss.
notifyManager.setScheduler(queueMicrotask);

/** `act`, and a moment for Radix's timers: it starts to listen for an outside click in one. */
const step = (run: () => void) =>
  act(async () => {
    run();
    await new Promise((r) => setTimeout(r, 20));
  });

let root: Root;
afterEach(async () => {
  await step(() => root.unmount());
  document.body.innerHTML = "";
});

/** A form with a media field and a title, over a storage whose uploads end when the test says. */
async function mount(format: "image-uri" | "video-uri" | "file-uri" = "image-uri") {
  const uploads: { name: string; signal: AbortSignal; done(): Promise<void>; fail(message: string): Promise<void> }[] = [];
  const items: Asset[] = [{ key: "old.png", size: 1, lastModified: null, publicUrl: url("old.png") }];
  const searches: string[] = [];
  const api: AssetsApi = {
    list: async ({ search }) => {
      searches.push(search ?? "");
      return { storage: { id: "site", name: "Site", publicUrlBase: null }, items: items.filter((a) => a.key.includes(search ?? "")), next: null };
    },
    // Like fetch, it rejects when the signal aborts.
    upload: (file, _replace, signal) =>
      new Promise((resolve, reject) => {
        uploads.push({
          name: file.name,
          signal: signal!,
          done: () =>
            step(() => {
              const asset = { key: file.name, size: 1, lastModified: null, publicUrl: url(file.name) };
              items.unshift(asset);
              resolve(asset);
            }),
          fail: (message) => step(() => reject(new Error(message))),
        });
        signal!.addEventListener("abort", () => reject(signal!.reason));
      }),
    remove: async () => {},
  };
  const applied: unknown[] = [];
  const form = { value: { media: "", title: "old" }, setTitle: (_: string) => {}, leave: () => {} };
  const Field = format === "image-uri" ? ImageField : FileField;
  function Form() {
    const [value, setValue] = useState(form.value);
    const [shown, setShown] = useState(true);
    form.value = value;
    form.setTitle = (title) => setValue({ ...value, title });
    form.leave = () => setShown(false);
    const onChange = (media: unknown) => {
      applied.push(media);
      setValue({ ...value, media: String(media) });
    };
    return shown && <Field schema={{ type: "string", format }} value={value.media} onChange={onChange} path="media" label="Media" />;
  }
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await step(() =>
    root.render(
      <StrictMode>
        <QueryClientProvider client={new QueryClient()}>
          <AssetsProvider api={api}>
            <Form />
          </AssetsProvider>
        </QueryClientProvider>
      </StrictMode>,
    ),
  );
  const drop = async (...files: File[]) => {
    const e = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { files, types: ["Files"] } });
    await step(() => void document.getElementById("media")!.dispatchEvent(e));
  };
  return { uploads, applied, searches, form, drop };
}

const dialog = () => document.querySelector('[role="dialog"]');
const alert = () => document.querySelector('[role="alertdialog"]');
const error = () => dialog()!.querySelector('[role="alert"]');
const button = (name: string, within = dialog()) => [...within!.querySelectorAll("button")].find((b) => b.textContent!.trim() === name)!;
const listed = () => [...dialog()!.querySelectorAll("li p[title]")].map((p) => p.getAttribute("title"));
const isDisabled = (el: Element) => el.matches(":disabled") || !!el.closest("fieldset:disabled");
const typeIn = (el: HTMLInputElement, value: string) =>
  step(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** Files chosen with the dialog's file input. */
const choose = (...files: File[]) =>
  step(() => {
    const input = dialog()!.querySelector('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
const click = (el: Element) => step(() => (el as HTMLElement).click());
const escape = () => step(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
const clickOutside = () =>
  step(() => {
    const overlay = document.querySelector('[data-slot="dialog-overlay"]')!;
    overlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });

describe("one file", () => {
  test("dropped on the field: the dialog opens, uploads once, applies the URL once and closes", async () => {
    const { uploads, applied, drop } = await mount();
    expect(dialog()).toBeNull();
    await drop(png());
    expect(dialog()!.textContent).toContain("Uploading…");
    expect(uploads.map((u) => u.name)).toEqual(["new.png"]);
    await uploads[0]!.done();
    expect(applied).toEqual([URL_NEW]);
    expect(dialog()).toBeNull();
  });

  test("chosen in the dialog: applied, and the dialog closes", async () => {
    const { uploads, applied } = await mount();
    await click(document.getElementById("media")!);
    await choose(png());
    await uploads[0]!.done();
    expect(applied).toEqual([URL_NEW]);
    expect(dialog()).toBeNull();
  });

  test("an edit of another field during the upload is kept", async () => {
    const { uploads, form, drop } = await mount();
    await drop(png());
    await step(() => form.setTitle("edited"));
    await uploads[0]!.done();
    expect(form.value).toEqual({ media: URL_NEW, title: "edited" });
  });

  test("a failure shows in the dialog, which can be retried", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png());
    await uploads[0]!.fail("Too big");
    expect(error()!.textContent).toContain("new.png: Too big");
    expect(applied).toEqual([]);
    await click(button("Try again"));
    expect(error()).toBeNull();
    await uploads[1]!.done();
    expect(applied).toEqual([URL_NEW]);
    expect(dialog()).toBeNull();
  });

  test("after a failure the dialog closes without a question, and opens again without the error", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png());
    await uploads[0]!.fail("Too big");
    await escape();
    expect(dialog()).toBeNull();
    expect(alert()).toBeNull();
    await click(document.getElementById("media")!);
    expect(error()).toBeNull();
    expect(applied).toEqual([]);
  });

  test("an upload that ends after the form is gone changes nothing", async () => {
    const { uploads, applied, form, drop } = await mount();
    await drop(png());
    await step(() => form.leave());
    await uploads[0]!.done();
    expect(applied).toEqual([]);
  });
});

describe("several files", () => {
  test("dropped on the field: the dialog stays open with the new files first, and the chosen one is applied", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png("a.png"), png("b.png"));
    expect(dialog()!.textContent).toContain("Uploading 1 of 2…");
    expect(uploads.map((u) => u.name)).toEqual(["a.png"]);
    await uploads[0]!.done();
    expect(dialog()!.textContent).toContain("Uploading 2 of 2…");
    expect(isDisabled(dialog()!.querySelector("li button")!)).toBe(true);
    expect(isDisabled(button("Use URL"))).toBe(true);
    await uploads[1]!.done();
    expect(applied).toEqual([]);
    expect(listed()).toEqual(["b.png", "a.png", "old.png"]);
    expect(dialog()!.querySelectorAll("li")[1]!.textContent).toContain("New");
    expect(dialog()!.querySelectorAll("li")[2]!.textContent).not.toContain("New");
    await click(dialog()!.querySelectorAll("li button")[1]!);
    expect(applied).toEqual([url("a.png")]);
    expect(dialog()).toBeNull();
  });

  test("a search that would hide them is cleared", async () => {
    const { uploads, searches } = await mount();
    await click(document.getElementById("media")!);
    const search = dialog()!.querySelector<HTMLInputElement>('input[placeholder="Search files"]')!;
    await typeIn(search, "old");
    await act(async () => void (await new Promise((r) => setTimeout(r, 350)))); // The search waits 300 ms.
    expect(searches.at(-1)).toBe("old");
    await choose(png("a.png"), png("b.png"));
    await uploads[0]!.done();
    await uploads[1]!.done();
    expect(search.value).toBe("");
    await step(() => {}); // The list loads again.
    expect(listed()).toEqual(["b.png", "a.png", "old.png"]);
  });

  test("a partial failure names the file, and only it is sent again; the person still selects", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png("a.png"), png("b.png"));
    await uploads[0]!.fail("Too big");
    await uploads[1]!.done();
    expect(error()!.textContent).toContain("a.png: Too big");
    expect(error()!.textContent).not.toContain("b.png");
    expect(applied).toEqual([]);
    await click(button("Try again"));
    expect(uploads.map((u) => u.name)).toEqual(["a.png", "b.png", "a.png"]);
    await uploads[2]!.done();
    expect(error()).toBeNull();
    expect(applied).toEqual([]);
    expect(listed()).toEqual(["a.png", "b.png", "old.png"]);
  });
});

describe("closing during an upload", () => {
  test("asks first, by Escape, outside click, X and Cancel; Wait keeps the upload", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png());
    for (const dismiss of [escape, clickOutside, () => click(button("Close")), () => click(button("Cancel"))]) {
      expect(alert()).toBeNull();
      await dismiss();
      expect(alert()).not.toBeNull();
      await click(button("Wait", alert()));
      expect(dialog()).not.toBeNull();
    }
    expect(uploads[0]!.signal.aborted).toBe(false);
    await uploads[0]!.done();
    expect(applied).toEqual([URL_NEW]);
  });

  test("Cancel upload aborts the request, sends no other file and leaves the field", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png("a.png"), png("b.png"), png("c.png"));
    await uploads[0]!.done();
    await escape();
    await click(button("Cancel upload", alert()));
    expect(uploads[1]!.signal.aborted).toBe(true);
    expect(uploads.map((u) => u.name)).toEqual(["a.png", "b.png"]);
    expect(dialog()).toBeNull();
    expect(alert()).toBeNull();
    expect(applied).toEqual([]);
    expect(document.body.style.pointerEvents).not.toBe("none");
    await click(document.getElementById("media")!);
    expect(error()).toBeNull();
    expect(listed()).toEqual(["a.png", "old.png"]);
  });

  test("one file that ends while the question is open is applied, and both close", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png());
    await escape();
    await uploads[0]!.done();
    expect(applied).toEqual([URL_NEW]);
    expect(alert()).toBeNull();
    expect(dialog()).toBeNull();
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  test("several that end while the question is open: only the question closes", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png("a.png"), png("b.png"));
    await escape();
    await uploads[0]!.done();
    expect(alert()).not.toBeNull();
    await uploads[1]!.done();
    expect(alert()).toBeNull();
    expect(listed()).toEqual(["b.png", "a.png", "old.png"]);
    expect(applied).toEqual([]);
  });
});

describe("what a field takes from a drop", () => {
  test("a wrong type opens nothing", async () => {
    for (const format of ["image-uri", "video-uri"] as const) {
      const { uploads, drop } = await mount(format);
      await drop(new File(["x"], "a.pdf", { type: "application/pdf" }));
      expect(dialog()).toBeNull();
      expect(uploads).toEqual([]);
      if (format === "image-uri") await step(() => root.unmount());
    }
  });

  test("a picture dragged from the page is not uploaded again", async () => {
    const unwatch = watchFileDrags();
    const { uploads, drop } = await mount();
    document.body.dispatchEvent(new Event("dragstart", { bubbles: true }));
    await drop(png());
    expect([dialog(), uploads]).toEqual([null, []]);
    document.body.dispatchEvent(new Event("dragend", { bubbles: true }));
    await drop(png());
    expect(uploads.length).toBe(1);
    unwatch();
  });

  test("a file field takes any file, and the window does not see the drop", async () => {
    const { uploads, applied, drop } = await mount("file-uri");
    let seen = 0;
    const onDrop = () => seen++;
    window.addEventListener("drop", onDrop);
    await drop(new File(["x"], "guia.pdf", { type: "application/pdf" }));
    window.removeEventListener("drop", onDrop);
    expect(seen).toBe(0);
    await uploads[0]!.done();
    expect(applied).toEqual([url("guia.pdf")]);
  });
});
