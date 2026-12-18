// Site widgets: a field's own editor, served by the site at `/deco/widgets/<name>` on the preview's origin and framed
// in place of the field's default form. Only JSON crosses; the editor never runs site code. The constants and message
// shapes are a copy of `@decocms/blocks/protocol` (`src/protocol/widget.ts`), version 1: change both together.
import type { SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { schemaValueProblem, stableJson } from "./schema-value";

export { stableJson };

export const WIDGET_PROTOCOL_VERSION = 1;
export const WIDGET_PATH_PREFIX = "/deco/widgets/";
export const WIDGET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const WIDGET_MESSAGE = Object.freeze({
  ready: "deco:widget:ready",
  init: "deco:widget:init",
  change: "deco:widget:change",
  resize: "deco:widget:resize",
  error: "deco:widget:error",
  pickAsset: "deco:widget:pick-asset",
  asset: "deco:widget:asset",
} as const);
/** What this editor can do for a widget, in each `init`: a widget asks for an asset only when `init` says it can. */
export const WIDGET_CAPABILITIES = ["pick-asset"] as const;
export const WIDGET_ASSET_KINDS = ["image", "video", "file"] as const;
export type WidgetAssetKind = (typeof WIDGET_ASSET_KINDS)[number];
const REQUEST_ID_MAX = 64;

/** No `ready` in this time after the frame loaded: the field hides the widget and keeps its default form. */
export const WIDGET_READY_TIMEOUT_MS = 8000;
export const WIDGET_HEIGHT = { initial: 240, min: 80, max: 1600 } as const;
/** A larger value (as JSON) is not saved: the CMS refuses a block over 1 MiB anyway. */
export const WIDGET_MAX_VALUE_BYTES = 1024 * 1024;

export interface WidgetReadyMessage {
  type: typeof WIDGET_MESSAGE.ready;
  version: typeof WIDGET_PROTOCOL_VERSION;
  name: string;
}
export interface WidgetInitMessage {
  type: typeof WIDGET_MESSAGE.init;
  version: typeof WIDGET_PROTOCOL_VERSION;
  value: unknown;
  schema: unknown;
  locale: string;
  readOnly: boolean;
  capabilities?: string[];
}
export interface WidgetChangeMessage {
  type: typeof WIDGET_MESSAGE.change;
  value: unknown;
}
export interface WidgetResizeMessage {
  type: typeof WIDGET_MESSAGE.resize;
  height: number;
}
export interface WidgetErrorMessage {
  type: typeof WIDGET_MESSAGE.error;
  message: string;
}
export interface WidgetPickAssetMessage {
  type: typeof WIDGET_MESSAGE.pickAsset;
  requestId: string;
  accept: WidgetAssetKind;
}
export interface WidgetAssetMessage {
  type: typeof WIDGET_MESSAGE.asset;
  requestId: string;
  /** The URL that the editor's own image or file field would store; null when nothing was picked. */
  url: string | null;
}
export type WidgetToEditorMessage = WidgetReadyMessage | WidgetChangeMessage | WidgetResizeMessage | WidgetErrorMessage | WidgetPickAssetMessage;
export type EditorToWidgetMessage = WidgetInitMessage | WidgetAssetMessage;

/** The schema's widget name when it is a valid one, else null (the field keeps its default form only). */
export function widgetName(schema: SchemaProperty): string | null {
  return typeof schema.widget === "string" && WIDGET_NAME_PATTERN.test(schema.widget) ? schema.widget : null;
}

/** The widget's address: the preview's origin alone (no path, query or draft pointer), then the widget's path. Null when
 * the preview address is not an http(s) URL. */
export function widgetUrl(previewBaseUrl: string, name: string): string | null {
  let url: URL;
  try {
    url = new URL(previewBaseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return `${url.origin}${WIDGET_PATH_PREFIX}${name}`;
}

export const clampWidgetHeight = (height: number): number => Math.min(WIDGET_HEIGHT.max, Math.max(WIDGET_HEIGHT.min, Math.round(height)));

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAssetKind = (v: unknown): v is WidgetAssetKind => WIDGET_ASSET_KINDS.some((k) => k === v);

/** True unless the browser says that the person did not just act (a click or a key, also inside the widget's frame:
 * activation goes up to the frame's ancestors). A browser without `navigator.userActivation` is not asked. */
export function userIsActive(): boolean {
  const activation = typeof navigator === "undefined" ? undefined : (navigator as { userActivation?: { isActive: boolean } }).userActivation;
  return activation ? activation.isActive : true;
}

/** One asset picker for widgets at a time in this tab, whatever widget asked. */
let assetPickerOpen = false;

/** A message from a widget, by its `type`; null for anything else (another protocol, a wrong shape, another version). */
export function parseWidgetMessage(data: unknown): WidgetToEditorMessage | null {
  if (!isRecord(data)) return null;
  switch (data.type) {
    case WIDGET_MESSAGE.ready:
      return data.version === WIDGET_PROTOCOL_VERSION && typeof data.name === "string" ? { type: data.type, version: data.version, name: data.name } : null;
    case WIDGET_MESSAGE.change:
      return "value" in data ? { type: data.type, value: data.value } : null;
    case WIDGET_MESSAGE.resize:
      return typeof data.height === "number" && Number.isFinite(data.height) ? { type: data.type, height: data.height } : null;
    case WIDGET_MESSAGE.error:
      return typeof data.message === "string" ? { type: data.type, message: data.message } : null;
    case WIDGET_MESSAGE.pickAsset:
      return typeof data.requestId === "string" && data.requestId.length >= 1 && data.requestId.length <= REQUEST_ID_MAX && isAssetKind(data.accept)
        ? { type: data.type, requestId: data.requestId, accept: data.accept }
        : null;
    default:
      return null;
  }
}


/** What one framed widget sees of its field, and what it tells it. */
export interface WidgetSessionOptions {
  name: string;
  /** The iframe's `src`: messages must come from its origin, and go only to it. */
  src: string;
  /** The iframe's window, read at each message (null before it exists). */
  frame(): unknown;
  post(message: EditorToWidgetMessage, targetOrigin: string): void;
  schema: SchemaProperty;
  locale: string;
  readOnly: boolean;
  onChange(value: unknown): void;
  onHeight(px: number): void;
  /** The widget answered `ready`: the field shows it in place of its loading state. */
  onReady(): void;
  /** The widget is not usable: the field hides it and shows its default form. */
  onFail(reason: "timeout" | "error"): void;
  /** Opens the editor's asset picker; the URL picked, or null when the person closes it. The picker closes when
   * `signal` aborts (the session already answered null). */
  pickAsset(accept: WidgetAssetKind, signal: AbortSignal): Promise<string | null>;
  /** Whether the person just acted (`userIsActive` when absent). */
  userActive?(): boolean;
  log?(message: string, detail?: unknown): void;
}

export interface WidgetSession {
  /** A `message` event of the editor's window. */
  receive(event: { origin: string; source: unknown; data: unknown }): void;
  /** The field's value after a render. The widget gets it (`init`) only when it differs from the value the widget has. */
  sync(value: unknown): void;
  setReadOnly(readOnly: boolean): void;
  setLocale(locale: string): void;
  /** The wait for `ready` ended. */
  timeout(): void;
  /** The field goes away: an open picker closes, and its request is answered null. */
  close(): void;
  readonly state: "waiting" | "ready" | "failed";
}

export function createWidgetSession(opts: WidgetSessionOptions, initialValue: unknown): WidgetSession {
  const origin = new URL(opts.src).origin;
  const log = opts.log ?? ((message: string, detail?: unknown) => console.warn(`[site widget "${opts.name}"] ${message}`, detail ?? ""));
  let state: WidgetSession["state"] = "waiting";
  let value = initialValue;
  /** The value the widget has, as `stableJson`. Null before the first `init`. */
  let widgetHas: string | null = null;
  let { readOnly, locale } = opts;

  const init = () => {
    widgetHas = stableJson(value);
    opts.post({ type: WIDGET_MESSAGE.init, version: WIDGET_PROTOCOL_VERSION, value, schema: opts.schema, locale, readOnly, capabilities: [...WIDGET_CAPABILITIES] }, origin);
  };
  const answer = (requestId: string, url: string | null) => opts.post({ type: WIDGET_MESSAGE.asset, requestId, url }, origin);
  /** The request whose picker is open. Each valid request gets exactly one answer. */
  let pending: { requestId: string; abort: AbortController } | null = null;
  const endPick = (url: string | null) => {
    if (!pending) return;
    const { requestId } = pending;
    pending = null;
    assetPickerOpen = false;
    answer(requestId, url);
  };
  /** Closes an open picker with null: the widget turned view only, loaded again, failed, or its field went away. */
  const cancelPick = (why: string) => {
    if (!pending) return;
    log(`pick-asset answered null: ${why}`);
    pending.abort.abort();
    endPick(null);
  };
  const pick = ({ requestId, accept }: WidgetPickAssetMessage) => {
    if (pending?.requestId === requestId) return log("pick-asset dropped: this request is open");
    const refused =
      state !== "ready" ? "no init yet" : readOnly ? "the editor is view only" : assetPickerOpen ? "a picker is open" : !(opts.userActive ?? userIsActive)() ? "no user gesture" : null;
    if (refused) {
      log(`pick-asset answered null: ${refused}`);
      return answer(requestId, null);
    }
    const abort = new AbortController();
    pending = { requestId, abort };
    assetPickerOpen = true;
    opts
      .pickAsset(accept, abort.signal)
      .catch(() => null)
      .then((url) => {
        if (pending?.abort === abort) endPick(url);
      });
  };
  const fail = (reason: "timeout" | "error") => {
    cancelPick("the widget failed");
    state = "failed";
    opts.onFail(reason);
  };
  const change = (next: unknown) => {
    if (state !== "ready") return log("change dropped: no init yet");
    if (readOnly) return log("change dropped: the editor is view only");
    let json: string;
    try {
      json = stableJson(next);
    } catch (e) {
      return log("change dropped: the value is not JSON", e);
    }
    // The widget sent back what the field has: nothing to save.
    if (json === stableJson(value)) {
      widgetHas = json;
      return;
    }
    if (new TextEncoder().encode(json).length > WIDGET_MAX_VALUE_BYTES) return log(`change dropped: the value is larger than ${WIDGET_MAX_VALUE_BYTES} bytes`);
    const problem = schemaValueProblem(opts.schema, next, value);
    if (problem) return log("change dropped: the value does not match the field's schema", problem);
    widgetHas = json;
    value = next;
    opts.onChange(next);
  };

  return {
    get state() {
      return state;
    },
    receive(event) {
      if (state === "failed") return;
      const frame = opts.frame();
      if (!frame || event.source !== frame || event.origin !== origin) return;
      const message = parseWidgetMessage(event.data);
      if (!message) {
        if (isRecord(event.data) && event.data.type === WIDGET_MESSAGE.pickAsset) log("pick-asset dropped: wrong shape", event.data);
        return;
      }
      switch (message.type) {
        case WIDGET_MESSAGE.ready:
          if (message.name !== opts.name) return log(`ready dropped: it names the widget "${message.name}"`);
          cancelPick("the widget loaded again");
          state = "ready";
          opts.onReady();
          return init();
        case WIDGET_MESSAGE.error:
          log("error", message.message);
          return fail("error");
        case WIDGET_MESSAGE.resize:
          return opts.onHeight(clampWidgetHeight(message.height));
        case WIDGET_MESSAGE.change:
          return change(message.value);
        case WIDGET_MESSAGE.pickAsset:
          return pick(message);
      }
    },
    sync(next) {
      value = next;
      if (state === "ready" && stableJson(next) !== widgetHas) init();
    },
    setReadOnly(next) {
      if (next === readOnly) return;
      readOnly = next;
      if (readOnly) cancelPick("the editor is view only");
      if (state === "ready") init();
    },
    setLocale(next) {
      if (next === locale) return;
      locale = next;
      if (state === "ready") init();
    },
    timeout() {
      if (state === "waiting") fail("timeout");
    },
    close() {
      cancelPick("the field closed");
    },
  };
}
