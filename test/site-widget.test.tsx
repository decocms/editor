// Site widgets: a field's own editor, framed from the site's preview origin over the field's default form. The editor
// trusts only its frame at its origin, checks every message, saves only values that fit the field, and falls back to
// the default form when the widget does not answer.
import { createRoot, useDom } from "./dom";
import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { resolveSchema, type SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";
import { SchemaForm } from "../web/studio/components/sections-editor/schema-form";
import { FormHostProvider } from "../web/editor/form-host";
import { siteWidgetOf } from "../web/editor/site-widget-field";
import {
  clampWidgetHeight,
  createWidgetSession,
  parseWidgetMessage,
  stableJson,
  WIDGET_MESSAGE,
  WIDGET_READY_TIMEOUT_MS,
  widgetName,
  widgetUrl,
  type EditorToWidgetMessage,
  type WidgetSessionOptions,
} from "../web/editor/site-widget-protocol";

useDom();

const SITE = "https://shop.deco.site";
const SRC = `${SITE}/deco/widgets/hotspots`;
const pinsSchema: SchemaProperty = {
  type: "array",
  widget: "hotspots",
  items: { type: "object", required: ["x", "y"], properties: { x: { type: "number" }, y: { type: "number" }, product: { type: "string" } } },
};

describe("the protocol", () => {
  test("a widget name is used only when it is valid", () => {
    for (const ok of ["hotspots", "a", "0-color-picker", "a".repeat(64)]) expect(widgetName({ type: "object", widget: ok })).toBe(ok);
    for (const bad of ["", "-a", "Hotspots", "a/b", "../x", "a b", "a".repeat(65), "hot_spots"]) expect(widgetName({ type: "object", widget: bad })).toBeNull();
    expect(widgetName({ type: "object" })).toBeNull();
  });
  test("the address is the preview's origin and the widget's path: no path, query or draft pointer", () => {
    expect(widgetUrl("https://shop.deco.site/p/x?__draft=abc#y", "hotspots")).toBe(SRC);
    expect(widgetUrl("http://localhost:8787/", "hotspots")).toBe("http://localhost:8787/deco/widgets/hotspots");
    expect(widgetUrl("javascript:alert(1)", "hotspots")).toBeNull();
    expect(widgetUrl("not a url", "hotspots")).toBeNull();
  });
  test("a widget only for a valid name, a known preview and a value that is not a loader", () => {
    expect(siteWidgetOf(pinsSchema, [], SITE)).toEqual({ name: "hotspots", src: SRC });
    expect(siteWidgetOf(pinsSchema, [], null)).toBeNull();
    expect(siteWidgetOf(pinsSchema, [], undefined)).toBeNull();
    expect(siteWidgetOf({ ...pinsSchema, widget: "Bad Name" }, [], SITE)).toBeNull();
    expect(siteWidgetOf(pinsSchema, { __resolveType: "site/loaders/pins.ts" }, SITE)).toBeNull();
  });
  test("messages are read by their type, and a wrong shape is nothing", () => {
    expect(parseWidgetMessage({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" })).toEqual({ type: "deco:widget:ready", version: 1, name: "hotspots" });
    expect(parseWidgetMessage({ type: WIDGET_MESSAGE.change, value: [1] })).toEqual({ type: "deco:widget:change", value: [1] });
    expect(parseWidgetMessage({ type: WIDGET_MESSAGE.change, value: undefined })).toEqual({ type: "deco:widget:change", value: undefined });
    expect(parseWidgetMessage({ type: WIDGET_MESSAGE.resize, height: 300 })).toEqual({ type: "deco:widget:resize", height: 300 });
    expect(parseWidgetMessage({ type: WIDGET_MESSAGE.error, message: "unknown widget" })).toEqual({ type: "deco:widget:error", message: "unknown widget" });
    for (const bad of [
      null,
      "deco:widget:ready",
      [],
      { type: WIDGET_MESSAGE.ready, version: 2, name: "hotspots" },
      { type: WIDGET_MESSAGE.ready, name: "hotspots" },
      { type: WIDGET_MESSAGE.ready, version: 1 },
      { type: WIDGET_MESSAGE.change },
      { type: WIDGET_MESSAGE.resize, height: "300" },
      { type: WIDGET_MESSAGE.resize, height: Number.NaN },
      { type: WIDGET_MESSAGE.resize, height: Infinity },
      { type: WIDGET_MESSAGE.error, message: 1 },
      { type: WIDGET_MESSAGE.init, version: 1, value: 1, schema: {}, locale: "en", readOnly: false },
      { type: "deco:ready" },
    ])
      expect(parseWidgetMessage(bad)).toBeNull();
  });
  test("the height is clamped to 80..1600 px", () => {
    expect([0, -5, 79.4, 80, 300.6, 1600, 99999].map(clampWidgetHeight)).toEqual([80, 80, 80, 80, 301, 1600, 1600]);
  });
  test("stable JSON does not depend on key order", () => {
    expect(stableJson({ b: 1, a: { d: 2, c: [{ f: 1, e: 2 }] } })).toBe(stableJson({ a: { c: [{ e: 2, f: 1 }], d: 2 }, b: 1 }));
    expect(stableJson(undefined)).not.toBe(stableJson(null));
  });
});

function session(over: Partial<WidgetSessionOptions> = {}, value: unknown = [{ x: 1, y: 2 }]) {
  const frame = { name: "the widget's window" };
  const posted: Array<{ message: EditorToWidgetMessage; origin: string }> = [];
  const changes: unknown[] = [];
  const heights: number[] = [];
  const fails: string[] = [];
  const logs: string[] = [];
  const s = createWidgetSession(
    {
      name: "hotspots",
      src: SRC,
      frame: () => frame,
      post: (message, origin) => posted.push({ message, origin }),
      schema: pinsSchema,
      locale: "pt-BR",
      readOnly: false,
      onChange: (v) => changes.push(v),
      onHeight: (h) => heights.push(h),
      onFail: (r) => fails.push(r),
      log: (m) => logs.push(m),
      ...over,
    },
    value,
  );
  const send = (data: unknown, from: { origin?: string; source?: unknown } = {}) => s.receive({ origin: from.origin ?? SITE, source: "source" in from ? from.source : frame, data });
  const ready = () => send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
  return { s, frame, posted, changes, heights, fails, logs, send, ready };
}

describe("a widget session", () => {
  test("ready → init with the value, schema, locale and readOnly, to the frame's origin only", () => {
    const w = session();
    w.ready();
    expect(w.s.state).toBe("ready");
    expect(w.posted).toEqual([{ origin: SITE, message: { type: "deco:widget:init", version: 1, value: [{ x: 1, y: 2 }], schema: pinsSchema, locale: "pt-BR", readOnly: false } }]);
  });
  test("change → onChange with the whole value; the value coming back is not sent again (loop guard)", () => {
    const w = session();
    w.ready();
    const next = [{ x: 1, y: 2 }, { x: 10, y: 20, product: "sku-1" }];
    w.send({ type: WIDGET_MESSAGE.change, value: next });
    expect(w.changes).toEqual([next]);
    w.s.sync(structuredClone(next));
    w.s.sync([{ y: 2, x: 1 }, { product: "sku-1", y: 20, x: 10 }]);
    expect(w.posted.length).toBe(1);
  });
  test("a value changed outside the widget is sent again; the same value is not", () => {
    const w = session();
    w.s.sync([{ x: 5, y: 5 }]);
    expect(w.posted).toEqual([]);
    w.ready();
    expect(w.posted[0]!.message.value).toEqual([{ x: 5, y: 5 }]);
    w.s.sync([{ x: 5, y: 5 }]);
    expect(w.posted.length).toBe(1);
    w.s.sync([]);
    expect(w.posted.length).toBe(2);
    expect(w.posted[1]!.message.value).toEqual([]);
  });
  test("a change equal to the field's value saves nothing", () => {
    const w = session();
    w.ready();
    w.send({ type: WIDGET_MESSAGE.change, value: [{ y: 2, x: 1 }] });
    expect(w.changes).toEqual([]);
  });
  test("messages from another origin, another window or no window are dropped", () => {
    const w = session();
    w.send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" }, { origin: "https://evil.example" });
    w.send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" }, { origin: "http://shop.deco.site" });
    w.send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" }, { source: { other: true } });
    w.send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" }, { source: null });
    expect(w.s.state).toBe("waiting");
    w.ready();
    w.send({ type: WIDGET_MESSAGE.change, value: [] }, { origin: "https://evil.example" });
    w.send({ type: WIDGET_MESSAGE.change, value: [] }, { source: window });
    w.send({ type: WIDGET_MESSAGE.error, message: "x" }, { origin: "https://evil.example" });
    expect(w.changes).toEqual([]);
    expect(w.fails).toEqual([]);
  });
  test("a frame that is not there yet trusts nothing", () => {
    const w = session({ frame: () => null });
    w.ready();
    expect(w.s.state).toBe("waiting");
  });
  test("bad shapes, another version and a ready for another widget are dropped", () => {
    const w = session();
    w.send({ type: WIDGET_MESSAGE.ready, version: 2, name: "hotspots" });
    w.send({ type: WIDGET_MESSAGE.ready, version: 1, name: "color" });
    w.send("deco:widget:ready");
    expect(w.s.state).toBe("waiting");
    expect(w.posted).toEqual([]);
  });
  test("a change before init is dropped", () => {
    const w = session();
    w.send({ type: WIDGET_MESSAGE.change, value: [] });
    expect(w.changes).toEqual([]);
  });
  test("a value that does not fit the field's schema is dropped and logged, never saved", () => {
    const w = session();
    w.ready();
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: "1", y: 2 }] });
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: 1 }] });
    w.send({ type: WIDGET_MESSAGE.change, value: { x: 1, y: 2 } });
    w.send({ type: WIDGET_MESSAGE.change, value: undefined });
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: 1, y: 2, at: new Date(0) }] });
    expect(w.changes).toEqual([]);
    expect(w.logs.filter((l) => l.includes("does not match")).length).toBe(5);
    // Nothing was saved, so the widget is not sent the old value again: a widget that answers each init with the same
    // bad change would otherwise loop.
    expect(w.posted.length).toBe(1);
  });
  test("a block reference or a key that the field does not have is dropped; the field's own block can stay", () => {
    const loader = { __resolveType: "site/loaders/x.ts", id: 1 };
    const w = session({ schema: { type: "array", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, link: { type: "block-ref" } } } } }, [{ x: 1, y: 2, link: loader }]);
    w.ready();
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: 1, y: 2, link: loader, __resolveType: "site/loaders/x.ts" }] });
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: 1, y: 2, link: { ...loader, id: 2 } }] });
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: 1, y: 2, link: loader, note: "x" }] });
    expect(w.changes).toEqual([]);
    expect(w.logs.filter((l) => l.includes("does not match")).length).toBe(3);
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: 5, y: 6, link: loader }] });
    expect(w.changes).toEqual([[{ x: 5, y: 6, link: loader }]]);
  });
  test("an oversized or cyclic value is dropped", () => {
    const w = session({ schema: { type: "string" } }, "");
    w.ready();
    w.send({ type: WIDGET_MESSAGE.change, value: "x".repeat(1024 * 1024 + 1) });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    w.send({ type: WIDGET_MESSAGE.change, value: cyclic });
    expect(w.changes).toEqual([]);
    expect(w.logs).toEqual(["change dropped: the value is larger than 1048576 bytes", "change dropped: the value is not JSON"]);
  });
  test("readOnly: init says so, and changes are dropped", () => {
    const w = session({ readOnly: true });
    w.ready();
    expect(w.posted[0]!.message.readOnly).toBe(true);
    w.send({ type: WIDGET_MESSAGE.change, value: [] });
    expect(w.changes).toEqual([]);
    w.s.setReadOnly(false);
    expect(w.posted[1]!.message.readOnly).toBe(false);
    w.send({ type: WIDGET_MESSAGE.change, value: [] });
    expect(w.changes).toEqual([[]]);
    w.s.setReadOnly(true);
    w.send({ type: WIDGET_MESSAGE.change, value: [{ x: 3, y: 3 }] });
    expect(w.changes).toEqual([[]]);
  });
  test("a new locale is sent again", () => {
    const w = session();
    w.ready();
    w.s.setLocale("en");
    expect(w.posted.map((p) => p.message.locale)).toEqual(["pt-BR", "en"]);
  });
  test("resize follows the widget, clamped", () => {
    const w = session();
    w.send({ type: WIDGET_MESSAGE.resize, height: 420 });
    w.send({ type: WIDGET_MESSAGE.resize, height: 5000 });
    w.send({ type: WIDGET_MESSAGE.resize, height: 10 });
    expect(w.heights).toEqual([420, 1600, 80]);
  });
  test("no ready before the timeout fails; a ready widget does not", () => {
    const late = session();
    late.s.timeout();
    expect(late.fails).toEqual(["timeout"]);
    late.ready();
    expect(late.posted).toEqual([]);
    const w = session();
    w.ready();
    w.s.timeout();
    expect(w.fails).toEqual([]);
  });
  test("an error fails the widget, and it is not heard again", () => {
    const w = session();
    w.send({ type: WIDGET_MESSAGE.error, message: "unknown widget" });
    expect(w.fails).toEqual(["error"]);
    w.ready();
    expect(w.posted).toEqual([]);
  });
  test("a second ready (the frame loaded again) gets init again", () => {
    const w = session();
    w.ready();
    w.ready();
    expect(w.posted.length).toBe(2);
  });
});

describe("resolveSchema keeps `widget`", () => {
  const meta = (pins: Record<string, unknown>, defs: Record<string, unknown> = {}) =>
    ({
      manifest: { blocks: { sections: { "site/sections/Banner.tsx": { $ref: "#/definitions/Props" } } } },
      schema: { definitions: { Props: { type: "object", properties: { pins } }, ...defs } },
    }) as never;
  const pinsOf = (m: never) => resolveSchema("site/sections/Banner.tsx", m)?.properties?.pins;
  test("on the field", () => {
    expect(pinsOf(meta({ type: "array", widget: "hotspots", items: { type: "object", properties: { x: { type: "number" } } } }))?.widget).toBe("hotspots");
  });
  test("on the type, through a $ref and a `T | null`", () => {
    const defs = { Pins: { type: "object", widget: "hotspots", properties: { x: { type: "number" } } } };
    expect(pinsOf(meta({ $ref: "#/definitions/Pins" }, defs))?.widget).toBe("hotspots");
    expect(pinsOf(meta({ anyOf: [{ $ref: "#/definitions/Pins" }, { type: "null" }] }, defs))?.widget).toBe("hotspots");
  });
  test("the field's own name wins over its type's", () => {
    const defs = { Pins: { type: "object", widget: "hotspots", properties: {} } };
    expect(pinsOf(meta({ $ref: "#/definitions/Pins", widget: "pins-v2" }, defs))?.widget).toBe("pins-v2");
  });
  test("on a union of literals", () => {
    expect(pinsOf(meta({ anyOf: [{ const: "a" }, { const: "b" }], widget: "swatch" }))?.widget).toBe("swatch");
  });
  test("no widget, no key", () => {
    expect(pinsOf(meta({ type: "string" }))).not.toHaveProperty("widget");
  });
});

describe("the field in the form", () => {
  const formSchema: SchemaProperty = { type: "object", properties: { pins: { ...pinsSchema, title: "Pins" } } };
  let root: Root | null = null;
  let quiet: ReturnType<typeof spyOn> | null = null;
  beforeEach(() => {
    // happy-dom does not load frames, and says so on the console.
    const error = console.error.bind(console);
    quiet = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes("Iframe page loading is disabled")) error(...args);
    });
  });
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    quiet?.mockRestore();
    jest.useRealTimers();
  });

  async function mount({ value = { pins: [{ x: 1, y: 2 }] } as Record<string, unknown>, previewBaseUrl = SITE as string | null, readOnly = false } = {}) {
    const state = { value, saved: [] as unknown[] };
    const posted: Array<{ message: EditorToWidgetMessage; origin: string }> = [];
    const win = { postMessage: mock((message: EditorToWidgetMessage, origin: string) => void posted.push({ message, origin })) };
    const queryClient = new QueryClient();
    const host = { assetBase: null, loaded: () => true, load: async () => {}, readOnly };
    const draw = () =>
      root!.render(
        <QueryClientProvider client={queryClient}>
        <FormHostProvider value={host}>
          <SchemaForm
            schema={formSchema}
            value={state.value}
            onChange={(v) => {
              state.value = v as Record<string, unknown>;
              state.saved.push(v);
              draw();
            }}
            persistDefaults={false}
            basePath=""
            previewBaseUrl={previewBaseUrl}
          />
        </FormHostProvider>
        </QueryClientProvider>,
      );
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => draw());
    const frame = document.querySelector("iframe");
    if (frame) Object.defineProperty(frame, "contentWindow", { value: win });
    const send = (data: unknown, origin = SITE, source: unknown = win) => act(() => void window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as never })));
    return { state, posted, frame, send, redraw: () => act(async () => draw()) };
  }

  test("the frame on the site's origin, with the sandbox, then the default form", async () => {
    const { frame } = await mount();
    expect(frame?.getAttribute("src")).toBe(SRC);
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms");
    expect(frame?.getAttribute("loading")).toBe("lazy");
    expect(frame?.getAttribute("title")).toBe("Pins: the site's editor");
    expect(frame?.style.height).toBe("240px");
    const box = document.querySelector("[data-site-widget=hotspots]")!;
    expect(box.firstElementChild).toBe(frame);
    // The default form of the list is still there, below.
    expect(box.querySelectorAll("iframe").length).toBe(1);
    expect(box.textContent).toContain("Pins");
  });

  test("no preview origin: the default form only", async () => {
    await mount({ previewBaseUrl: null });
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.body.textContent).toContain("Pins");
  });

  test("ready → init, change → saved, the saved value is not sent back, an outside edit is", async () => {
    const { state, posted, send, redraw } = await mount();
    await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
    expect(posted.map((p) => [p.message.type, p.origin, p.message.value])).toEqual([["deco:widget:init", SITE, [{ x: 1, y: 2 }]]]);
    expect(posted[0]!.message.schema).not.toHaveProperty("widget");
    await send({ type: WIDGET_MESSAGE.change, value: [{ x: 1, y: 2 }, { x: 50, y: 50 }] });
    expect(state.saved).toEqual([{ pins: [{ x: 1, y: 2 }, { x: 50, y: 50 }] }]);
    expect(posted.length).toBe(1);
    state.value = { pins: [] };
    await redraw();
    expect(posted.map((p) => p.message.value)).toEqual([[{ x: 1, y: 2 }], []]);
  });

  test("a change from another origin or window, or that does not fit, is not saved", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { state, send } = await mount();
    await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
    await send({ type: WIDGET_MESSAGE.change, value: [] }, "https://evil.example");
    await send({ type: WIDGET_MESSAGE.change, value: [] }, SITE, window);
    await send({ type: WIDGET_MESSAGE.change, value: [{ x: "left" }] });
    expect(state.saved).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test("resize sets the frame's height, clamped", async () => {
    const { frame, send } = await mount();
    await send({ type: WIDGET_MESSAGE.resize, height: 512 });
    expect(frame?.style.height).toBe("512px");
    await send({ type: WIDGET_MESSAGE.resize, height: 1e9 });
    expect(frame?.style.height).toBe("1600px");
  });

  test("no ready 8 s after the frame loaded: the frame goes, a one-line notice, the default form stays", async () => {
    jest.useFakeTimers();
    const { frame } = await mount();
    await act(async () => void frame!.dispatchEvent(new Event("load")));
    await act(async () => void jest.advanceTimersByTime(WIDGET_READY_TIMEOUT_MS - 1));
    expect(document.querySelector("iframe")).not.toBeNull();
    await act(async () => void jest.advanceTimersByTime(1));
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("[role=note]")?.textContent).toBe("The site's editor for this field did not load. Use the form below.");
    expect(document.body.textContent).toContain("Pins");
  });

  test("an error from the widget: the same fallback", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { send } = await mount();
    await send({ type: WIDGET_MESSAGE.error, message: "unknown widget" });
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("[role=note]")).not.toBeNull();
    warn.mockRestore();
  });

  test("view only: init says readOnly, and a change saves nothing", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { state, posted, send } = await mount({ readOnly: true });
    await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
    expect(posted[0]!.message.readOnly).toBe(true);
    await send({ type: WIDGET_MESSAGE.change, value: [] });
    expect(state.saved).toEqual([]);
    warn.mockRestore();
  });
});
