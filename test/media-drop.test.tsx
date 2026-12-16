// A file dropped on an image or file field: it uploads in the picker dialog, which stays open until the upload ends.
import "./dom";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, test } from "bun:test";
import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AssetsProvider, type AssetsApi } from "../web/editor/assets";
import { FileField } from "../web/studio/components/sections-editor/fields/file-field";
import { ImageField } from "../web/studio/components/sections-editor/fields/image-field";

const URL_NEW = "https://assets.example.com/loja/new.png";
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
  const uploads: { name: string; done(url?: string): Promise<void>; fail(message: string): Promise<void> }[] = [];
  const api: AssetsApi = {
    list: async () => ({ storage: { id: "site", name: "Site", publicUrlBase: null }, items: [], next: null }),
    upload: (file) =>
      new Promise((resolve, reject) => {
        uploads.push({
          name: file.name,
          done: (url = URL_NEW) => step(() => resolve({ key: file.name, publicUrl: url })),
          fail: (message) => step(() => reject(new Error(message))),
        });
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
  return { uploads, applied, form, drop };
}

const dialog = () => document.querySelector('[role="dialog"]');
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent!.trim() === name)!;
const click = (el: Element) => step(() => (el as HTMLElement).click());
const escape = () => step(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
const clickOutside = () =>
  step(() => {
    const overlay = document.querySelector('[data-slot="dialog-overlay"]')!;
    overlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });

describe("a file dropped on a media field", () => {
  test("opens the dialog and uploads once, then applies the URL once and closes", async () => {
    const { uploads, applied, drop } = await mount();
    expect(dialog()).toBeNull();
    await drop(png());
    expect(dialog()!.textContent).toContain("Uploading…");
    expect(uploads.map((u) => u.name)).toEqual(["new.png"]);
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

  test("the dialog can't be dismissed, or another file chosen, while it uploads", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png());
    await escape();
    await clickOutside();
    await click(button("Close"));
    expect(dialog()).not.toBeNull();
    for (const name of ["Cancel", "Use URL", "Uploading…"]) expect(button(name).matches(":disabled") || !!button(name).closest("fieldset:disabled")).toBe(true);
    await uploads[0]!.done();
    expect(applied).toEqual([URL_NEW]);
  });

  test("a failure shows in the dialog, which can be retried", async () => {
    const { uploads, applied, drop } = await mount();
    await drop(png());
    await uploads[0]!.fail("Too big");
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain("new.png: Too big");
    expect(applied).toEqual([]);
    await click(button("Try again"));
    expect(uploads.map((u) => u.name)).toEqual(["new.png", "new.png"]);
    await uploads[1]!.done();
    expect(applied).toEqual([URL_NEW]);
    expect(dialog()).toBeNull();
  });

  test("after a failure the dialog closes by Escape or outside, and opens again without the error", async () => {
    for (const dismiss of [escape, clickOutside]) {
      const { uploads, applied, drop } = await mount();
      await drop(png());
      await uploads[0]!.fail("Too big");
      await dismiss();
      expect(dialog()).toBeNull();
      await click(document.getElementById("media")!);
      expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
      expect(applied).toEqual([]);
      if (dismiss === escape) await step(() => root.unmount());
    }
  });

  test("an upload that ends after the form is gone changes nothing", async () => {
    const { uploads, applied, form, drop } = await mount();
    await drop(png());
    await step(() => form.leave());
    await uploads[0]!.done();
    expect(applied).toEqual([]);
  });

  test("a wrong type opens nothing", async () => {
    for (const format of ["image-uri", "video-uri"] as const) {
      const { uploads, drop } = await mount(format);
      await drop(new File(["x"], "a.pdf", { type: "application/pdf" }));
      expect(dialog()).toBeNull();
      expect(uploads).toEqual([]);
      if (format === "image-uri") await step(() => root.unmount());
    }
  });

  test("only the first accepted file is sent", async () => {
    const { uploads, drop } = await mount();
    await drop(new File(["x"], "a.pdf", { type: "application/pdf" }), png("b.png"), png("c.png"));
    expect(uploads.map((u) => u.name)).toEqual(["b.png"]);
  });

  test("a file field takes any file, and the window does not see the drop", async () => {
    const { uploads, applied, drop } = await mount("file-uri");
    let seen = 0;
    const onDrop = () => seen++;
    window.addEventListener("drop", onDrop);
    await drop(new File(["x"], "guia.pdf", { type: "application/pdf" }));
    window.removeEventListener("drop", onDrop);
    expect(seen).toBe(0);
    await uploads[0]!.done("https://assets.example.com/loja/guia.pdf");
    expect(applied).toEqual(["https://assets.example.com/loja/guia.pdf"]);
  });
});
