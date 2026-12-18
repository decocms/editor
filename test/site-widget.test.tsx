// Site widgets: a field's own editor, framed from the site's preview origin in place of the field's default form. The
// editor trusts only its frame at its origin, checks every message, saves only values that fit the field, opens its
// asset picker for the widget, and falls back to the default form when the widget does not answer.
import { createRoot, useDom } from "./dom";
import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { resolveSchema, type SchemaProperty } from "../web/studio/components/sections-editor/resolve-schema";
import { SchemaForm } from "../web/studio/components/sections-editor/schema-form";
import { AssetsProvider, type AssetsApi } from "../web/editor/assets";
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
  type WidgetAssetKind,
  type WidgetInitMessage,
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

/** `pick-asset` messages of a wrong shape: no or empty or too long or not a string `requestId`, an unknown `accept`. */
const BAD_PICKS = [
  { type: WIDGET_MESSAGE.pickAsset, accept: "image" },
  { type: WIDGET_MESSAGE.pickAsset, requestId: "", accept: "image" },
  { type: WIDGET_MESSAGE.pickAsset, requestId: "r".repeat(65), accept: "image" },
  { type: WIDGET_MESSAGE.pickAsset, requestId: 1, accept: "image" },
  { type: WIDGET_MESSAGE.pickAsset, requestId: "r1" },
  { type: WIDGET_MESSAGE.pickAsset, requestId: "r1", accept: "audio" },
  { type: WIDGET_MESSAGE.pickAsset, requestId: "r1", accept: ["image"] },
];
const isInit = (m: EditorToWidgetMessage): m is WidgetInitMessage => m.type === WIDGET_MESSAGE.init;
const initsOf = (posted: Array<{ message: EditorToWidgetMessage }>) => posted.map((p) => p.message).filter(isInit);
const assetsOf = (posted: Array<{ message: EditorToWidgetMessage; origin: string }>) => posted.filter((p) => p.message.type === WIDGET_MESSAGE.asset);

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
    for (const accept of ["image", "video", "file"])
      expect(parseWidgetMessage({ type: WIDGET_MESSAGE.pickAsset, requestId: "r1", accept })).toEqual({ type: "deco:widget:pick-asset", requestId: "r1", accept });
    expect(parseWidgetMessage({ type: WIDGET_MESSAGE.pickAsset, requestId: "r".repeat(64), accept: "file", extra: 1 })).toEqual({ type: "deco:widget:pick-asset", requestId: "r".repeat(64), accept: "file" });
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
      ...BAD_PICKS,
      { type: WIDGET_MESSAGE.asset, requestId: "r1", url: "https://x" },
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
  const readies: true[] = [];
  /** The picker requests: each waits until the test ends it. */
  const picks: Array<{ accept: WidgetAssetKind; signal: AbortSignal; end(url: string | null): Promise<void> }> = [];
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
      onReady: () => readies.push(true),
      pickAsset: (accept, signal) =>
        new Promise((resolve) => {
          picks.push({
            accept,
            signal,
            end: async (url) => {
              resolve(url);
              await new Promise((r) => setTimeout(r, 0));
            },
          });
        }),
      userActive: () => true,
      log: (m) => logs.push(m),
      ...over,
    },
    value,
  );
  const send = (data: unknown, from: { origin?: string; source?: unknown } = {}) => s.receive({ origin: from.origin ?? SITE, source: "source" in from ? from.source : frame, data });
  const ready = () => send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
  const pick = (requestId = "r1", accept: WidgetAssetKind = "image", from: { origin?: string; source?: unknown } = {}) => send({ type: WIDGET_MESSAGE.pickAsset, requestId, accept }, from);
  return { s, frame, posted, changes, heights, fails, logs, readies, picks, send, ready, pick };
}

describe("a widget session", () => {
  test("ready → init with the value, schema, locale and readOnly, to the frame's origin only", () => {
    const w = session();
    w.ready();
    expect(w.s.state).toBe("ready");
    expect(w.readies.length).toBe(1);
    expect(w.posted).toEqual([
      { origin: SITE, message: { type: "deco:widget:init", version: 1, value: [{ x: 1, y: 2 }], schema: pinsSchema, locale: "pt-BR", readOnly: false, capabilities: ["pick-asset"] } },
    ]);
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
    expect(initsOf(w.posted)[0]!.value).toEqual([{ x: 5, y: 5 }]);
    w.s.sync([{ x: 5, y: 5 }]);
    expect(w.posted.length).toBe(1);
    w.s.sync([]);
    expect(w.posted.length).toBe(2);
    expect(initsOf(w.posted)[1]!.value).toEqual([]);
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
    expect(initsOf(w.posted)[0]!.readOnly).toBe(true);
    w.send({ type: WIDGET_MESSAGE.change, value: [] });
    expect(w.changes).toEqual([]);
    w.s.setReadOnly(false);
    expect(initsOf(w.posted)[1]!.readOnly).toBe(false);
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
    expect(initsOf(w.posted).map((m) => m.locale)).toEqual(["pt-BR", "en"]);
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

describe("a widget asks for an asset", () => {
  const answer = (requestId: string, url: string | null) => ({ origin: SITE, message: { type: "deco:widget:asset", requestId, url } });

  test("the picker opens with the widget's kind, and the URL picked goes to the frame's origin only", async () => {
    const w = session();
    w.ready();
    w.pick("r1", "video");
    expect(w.picks.map((p) => p.accept)).toEqual(["video"]);
    expect(assetsOf(w.posted)).toEqual([]);
    await w.picks[0]!.end("https://assets.example.com/loja/a.mp4");
    expect(assetsOf(w.posted)).toEqual([answer("r1", "https://assets.example.com/loja/a.mp4")]);
  });
  test("a closed picker answers null, and the next request opens it again", async () => {
    const w = session();
    w.ready();
    w.pick("r1");
    await w.picks[0]!.end(null);
    w.pick("r2", "file");
    await w.picks[1]!.end("https://x/a.pdf");
    expect(assetsOf(w.posted)).toEqual([answer("r1", null), answer("r2", "https://x/a.pdf")]);
  });
  test("view only: null at once, no picker", () => {
    const w = session({ readOnly: true });
    w.ready();
    w.pick("r1");
    expect(w.picks).toEqual([]);
    expect(assetsOf(w.posted)).toEqual([answer("r1", null)]);
  });
  test("a widget that turns view only while the picker is open: the picker closes, null once, then init", async () => {
    const w = session();
    w.ready();
    w.pick("r1");
    w.s.setReadOnly(true);
    expect(w.picks[0]!.signal.aborted).toBe(true);
    expect(w.posted.slice(1).map((p) => [p.message.type, p.message.type === "deco:widget:init" ? p.message.readOnly : p.message.url])).toEqual([
      ["deco:widget:asset", null],
      ["deco:widget:init", true],
    ]);
    await w.picks[0]!.end("https://x/a.png");
    expect(assetsOf(w.posted)).toEqual([answer("r1", null)]);
  });
  test("a widget that loads again while the picker is open: the picker closes, null once, then init", async () => {
    const w = session();
    w.ready();
    w.pick("r1");
    w.ready();
    expect(w.picks[0]!.signal.aborted).toBe(true);
    expect(w.posted.map((p) => p.message.type)).toEqual(["deco:widget:init", "deco:widget:asset", "deco:widget:init"]);
    await w.picks[0]!.end("https://x/a.png");
    expect(assetsOf(w.posted)).toEqual([answer("r1", null)]);
    w.pick("r2");
    expect(w.picks.length).toBe(2);
    await w.picks[1]!.end(null);
  });
  test("the same request again while its picker is open is dropped: one answer per request", async () => {
    const w = session();
    w.ready();
    w.pick("r1");
    w.pick("r1");
    expect(assetsOf(w.posted)).toEqual([]);
    await w.picks[0]!.end("/assets/a.png");
    expect(assetsOf(w.posted)).toEqual([answer("r1", "/assets/a.png")]);
  });
  test("a field that closes with its picker open answers null once and frees the picker", async () => {
    const w = session();
    w.ready();
    w.pick("r1");
    w.s.close();
    expect(w.picks[0]!.signal.aborted).toBe(true);
    expect(assetsOf(w.posted)).toEqual([answer("r1", null)]);
    await w.picks[0]!.end("https://x/a.png");
    expect(assetsOf(w.posted).length).toBe(1);
    const next = session();
    next.ready();
    next.pick("n1");
    expect(next.picks.length).toBe(1);
    await next.picks[0]!.end(null);
  });
  test("one picker at a time in the tab: a second request, from this widget or another, gets null", async () => {
    const w = session();
    const other = session();
    w.ready();
    other.ready();
    w.pick("r1");
    w.pick("r2");
    other.pick("o1");
    expect(w.picks.length + other.picks.length).toBe(1);
    expect(assetsOf(w.posted)).toEqual([answer("r2", null)]);
    expect(assetsOf(other.posted)).toEqual([answer("o1", null)]);
    await w.picks[0]!.end("https://x/a.png");
    other.pick("o2");
    expect(other.picks.length).toBe(1);
    await other.picks[0]!.end(null);
  });
  test("no user gesture: null at once, no picker", () => {
    const w = session({ userActive: () => false });
    w.ready();
    w.pick("r1");
    expect(w.picks).toEqual([]);
    expect(assetsOf(w.posted)).toEqual([answer("r1", null)]);
    expect(w.logs).toContain("pick-asset answered null: no user gesture");
  });
  test("before ready: null, no picker", () => {
    const w = session();
    w.pick("r1");
    expect(w.picks).toEqual([]);
    expect(assetsOf(w.posted)).toEqual([answer("r1", null)]);
  });
  test("a wrong shape is dropped and logged, with no answer", () => {
    const w = session();
    w.ready();
    for (const bad of BAD_PICKS) w.send(bad);
    expect(w.picks).toEqual([]);
    expect(assetsOf(w.posted)).toEqual([]);
    expect(w.logs.filter((l) => l === "pick-asset dropped: wrong shape").length).toBe(BAD_PICKS.length);
  });
  test("a request from another origin or window is ignored", () => {
    const w = session();
    w.ready();
    w.pick("r1", "image", { origin: "https://evil.example" });
    w.pick("r2", "image", { source: window });
    w.pick("r3", "image", { source: null });
    expect(w.picks).toEqual([]);
    expect(w.posted.length).toBe(1);
    expect(w.logs).toEqual([]);
  });
  test("a widget that fails while its picker is open gets null once, and frees the picker", async () => {
    const w = session();
    w.ready();
    w.pick("r1");
    w.send({ type: WIDGET_MESSAGE.error, message: "crashed" });
    expect(w.picks[0]!.signal.aborted).toBe(true);
    await w.picks[0]!.end("https://x/a.png");
    expect(assetsOf(w.posted)).toEqual([answer("r1", null)]);
    const next = session();
    next.ready();
    next.pick("n1");
    expect(next.picks.length).toBe(1);
    await next.picks[0]!.end(null);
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

/** A storage with no files, where an upload ends at once at `<name>` under the site's assets. */
const noAssets: AssetsApi = {
  maxBytes: 1024 * 1024,
  list: async () => ({ storage: { id: "site", name: "Site", publicUrlBase: null }, items: [], next: null }),
  upload: async (file) => ({ key: file.name, publicUrl: `https://assets.example.com/loja/${file.name}` }),
  remove: async () => {},
};

describe("the field in the form", () => {
  const formSchema: SchemaProperty = { type: "object", properties: { pins: { ...pinsSchema, title: "Pins" } } };
  let root: Root | null = null;
  const dialog = () => document.querySelector('[role="dialog"]');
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

  async function mount({ value = { pins: [{ x: 1, y: 2 }] } as Record<string, unknown>, previewBaseUrl = SITE as string | null, readOnly = false, assets = null as AssetsApi | null } = {}) {
    const state = { value, saved: [] as unknown[] };
    const posted: Array<{ message: EditorToWidgetMessage; origin: string }> = [];
    const win = { postMessage: mock((message: EditorToWidgetMessage, origin: string) => void posted.push({ message, origin })) };
    const queryClient = new QueryClient();
    const host = { assetBase: null, loaded: () => true, load: async () => {}, readOnly };
    const draw = () =>
      root!.render(
        <QueryClientProvider client={queryClient}>
        <AssetsProvider api={assets ?? noAssets}>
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
        </AssetsProvider>
        </QueryClientProvider>,
      );
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => draw());
    const frame = document.querySelector("iframe");
    if (frame) Object.defineProperty(frame, "contentWindow", { value: win });
    const send = (data: unknown, origin = SITE, source: unknown = win) => act(() => void window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as never })));
    return { state, posted, frame, send, redraw: () => act(async () => draw()) };
  }

  /** The default form of the list: its label shows only there (the frame's title is not text). */
  const formShown = () => document.body.textContent!.includes("Pins");
  const loading = () => document.querySelector("[data-site-widget=hotspots] [role=status]");

  test("the frame on the site's origin, with the sandbox, in place of the default form", async () => {
    const { frame } = await mount();
    expect(frame?.getAttribute("src")).toBe(SRC);
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms");
    expect(frame?.getAttribute("loading")).toBe("lazy");
    expect(frame?.getAttribute("title")).toBe("Pins: the site's editor");
    expect(frame?.style.height).toBe("240px");
    const box = document.querySelector("[data-site-widget=hotspots]")!;
    expect(box.firstElementChild).toBe(frame);
    expect(box.querySelectorAll("iframe").length).toBe(1);
    expect(formShown()).toBe(false);
  });

  test("while it loads: a loading state over the frame at its start height, and no form", async () => {
    const { frame, send } = await mount();
    expect(loading()?.textContent).toBe("Loading the site's editor…");
    expect(frame?.className).toContain("opacity-0");
    expect(formShown()).toBe(false);
    await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
    expect(loading()).toBeNull();
    expect(frame?.className).not.toContain("opacity-0");
    expect(formShown()).toBe(false);
  });

  test("no preview origin: the default form only", async () => {
    await mount({ previewBaseUrl: null });
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.body.textContent).toContain("Pins");
  });

  test("ready → init, change → saved, the saved value is not sent back, an outside edit is", async () => {
    const { state, posted, send, redraw } = await mount();
    await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
    expect(initsOf(posted).map((m) => [m.type, m.value, m.capabilities])).toEqual([["deco:widget:init", [{ x: 1, y: 2 }], ["pick-asset"]]]);
    expect(posted.map((p) => p.origin)).toEqual([SITE]);
    expect(initsOf(posted)[0]!.schema).not.toHaveProperty("widget");
    await send({ type: WIDGET_MESSAGE.change, value: [{ x: 1, y: 2 }, { x: 50, y: 50 }] });
    expect(state.saved).toEqual([{ pins: [{ x: 1, y: 2 }, { x: 50, y: 50 }] }]);
    expect(posted.length).toBe(1);
    expect(formShown()).toBe(false);
    state.value = { pins: [] };
    await redraw();
    expect(initsOf(posted).map((m) => m.value)).toEqual([[{ x: 1, y: 2 }], []]);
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

  test("no ready 8 s after the frame loaded: the frame goes, a one-line notice, then the default form", async () => {
    jest.useFakeTimers();
    const { frame } = await mount();
    await act(async () => void frame!.dispatchEvent(new Event("load")));
    await act(async () => void jest.advanceTimersByTime(WIDGET_READY_TIMEOUT_MS - 1));
    expect(document.querySelector("iframe")).not.toBeNull();
    expect(formShown()).toBe(false);
    await act(async () => void jest.advanceTimersByTime(1));
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.body.textContent).not.toContain("Loading the site's editor");
    const box = document.querySelector("[data-site-widget=hotspots]")!;
    expect(box.firstElementChild?.getAttribute("role")).toBe("note");
    expect(box.firstElementChild?.textContent).toBe("The site's editor for this field did not load. Use the form below.");
    expect(formShown()).toBe(true);
  });

  test("an error from the widget: the same fallback", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { send } = await mount();
    await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
    expect(formShown()).toBe(false);
    await send({ type: WIDGET_MESSAGE.error, message: "unknown widget" });
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("[role=note]")).not.toBeNull();
    expect(formShown()).toBe(true);
    warn.mockRestore();
  });

  test("view only: init says readOnly, and a change saves nothing", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { state, posted, send } = await mount({ readOnly: true });
    await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
    expect(initsOf(posted)[0]!.readOnly).toBe(true);
    await send({ type: WIDGET_MESSAGE.change, value: [] });
    expect(state.saved).toEqual([]);
    await send({ type: WIDGET_MESSAGE.pickAsset, requestId: "r1", accept: "image" });
    expect(dialog()).toBeNull();
    expect(assetsOf(posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "r1", url: null }]);
    warn.mockRestore();
  });

  describe("the asset picker", () => {
    const pick = (send: (data: unknown) => Promise<void>, accept = "image", requestId = "r1") => send({ type: WIDGET_MESSAGE.pickAsset, requestId, accept });
    /** `act`, and a moment for Radix's timers. */
    const step = (run: () => void) =>
      act(async () => {
        run();
        await new Promise((r) => setTimeout(r, 20));
      });
    const button = (name: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent!.trim() === name)!;
    const useUrl = async (url: string) => {
      const input = dialog()!.querySelector<HTMLInputElement>("#asset-picker-url")!;
      await step(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, url);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await step(() => button("Use URL").click());
    };

    test("opens the image picker; the URL used goes to the frame's origin, and the dialog closes", async () => {
      const { posted, send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(send));
      expect(dialog()?.textContent).toContain("Choose an image");
      await useUrl("https://assets.example.com/loja/a.png");
      expect(dialog()).toBeNull();
      expect(assetsOf(posted)).toEqual([{ origin: SITE, message: { type: "deco:widget:asset", requestId: "r1", url: "https://assets.example.com/loja/a.png" } }]);
    });

    test("a file uploaded in the picker answers its URL", async () => {
      const { posted, send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(send, "video"));
      const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
      expect(input.accept).toBe("video/*");
      await step(() => {
        Object.defineProperty(input, "files", { value: [new File(["x"], "intro.mp4", { type: "video/mp4" })], configurable: true });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await step(() => {});
      expect(dialog()).toBeNull();
      expect(assetsOf(posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "r1", url: "https://assets.example.com/loja/intro.mp4" }]);
    });

    test("a relative path is sent as the field would store it: the widget is on the site's origin", async () => {
      const { posted, send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(send, "file"));
      await useUrl("/assets/guia.pdf");
      expect(assetsOf(posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "r1", url: "/assets/guia.pdf" }]);
    });

    test("a widget that fails with the dialog open: the dialog closes, null once, then the default form", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const { posted, send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(send));
      expect(dialog()).not.toBeNull();
      await step(() => void send({ type: WIDGET_MESSAGE.error, message: "crashed" }));
      expect(dialog()).toBeNull();
      expect(formShown()).toBe(true);
      expect(assetsOf(posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "r1", url: null }]);
      warn.mockRestore();
    });

    test("an image picker refuses what can't be an image's src", async () => {
      const { posted, send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(send));
      await useUrl("javascript:alert(1)");
      expect(dialog()?.querySelector("[role=alert]")).not.toBeNull();
      expect(assetsOf(posted)).toEqual([]);
      await step(() => button("Cancel").click());
      expect(assetsOf(posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "r1", url: null }]);
    });

    test("a video or file request opens the picker of that kind", async () => {
      const { send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(send, "video"));
      expect(dialog()?.textContent).toContain("Choose a video");
      await step(() => button("Cancel").click());
      await step(() => void pick(send, "file", "r2"));
      expect(dialog()?.textContent).toContain("Choose a file");
      await step(() => button("Cancel").click());
    });

    test("cancel answers null; a request while the dialog is open answers null and keeps it", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const { posted, send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(send, "image", "r1"));
      await step(() => void pick(send, "file", "r2"));
      expect(dialog()?.textContent).toContain("Choose an image");
      expect(assetsOf(posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "r2", url: null }]);
      await step(() => button("Cancel").click());
      expect(dialog()).toBeNull();
      expect(assetsOf(posted).map((p) => p.message)).toEqual([
        { type: "deco:widget:asset", requestId: "r2", url: null },
        { type: "deco:widget:asset", requestId: "r1", url: null },
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    test("a request from another origin opens nothing", async () => {
      const { posted, send } = await mount();
      await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void send({ type: WIDGET_MESSAGE.pickAsset, requestId: "r1", accept: "image" }, "https://evil.example"));
      expect(dialog()).toBeNull();
      expect(assetsOf(posted)).toEqual([]);
    });

    test("no user gesture: null, no dialog", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true });
      try {
        const { posted, send } = await mount();
        await send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
        await step(() => void pick(send));
        expect(dialog()).toBeNull();
        expect(assetsOf(posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "r1", url: null }]);
      } finally {
        delete (navigator as { userActivation?: unknown }).userActivation;
        warn.mockRestore();
      }
    });

    test("a field that goes away with its picker open frees the picker for the next widget", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const first = await mount();
      await first.send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(first.send));
      expect(dialog()).not.toBeNull();
      await step(() => root!.unmount());
      document.body.innerHTML = "";
      const second = await mount();
      await second.send({ type: WIDGET_MESSAGE.ready, version: 1, name: "hotspots" });
      await step(() => void pick(second.send, "image", "s1"));
      expect(dialog()).not.toBeNull();
      await step(() => button("Cancel").click());
      expect(assetsOf(second.posted).map((p) => p.message)).toEqual([{ type: "deco:widget:asset", requestId: "s1", url: null }]);
      expect(warn.mock.calls.map((c) => c[0])).toEqual(['[site widget "hotspots"] pick-asset answered null: the field closed']);
      warn.mockRestore();
    });
  });
});
