// Editing a section inside the preview: the site's page renders the section's own editor (`Edit` of its module) over
// the real section, for the one section the person selected, and sends back the section's whole new props. Only JSON
// crosses; the editor never runs site code. The message shapes are the shared spec's (version 1, every type starts with
// `deco:edit:`); the page finds "section i" by the wireframe's `data-deco-section-index`. Change both sides together.
import type { SchemaProperty } from "@/components/sections-editor/resolve-schema";
import { schemaValueProblem, stableJson } from "./schema-value";
import {
  createAssetRequests,
  WIDGET_ASSET_KINDS,
  WIDGET_MAX_VALUE_BYTES,
  type WidgetAssetKind,
} from "./site-widget-protocol";

export const EDIT_PROTOCOL_VERSION = 1;
export const EDIT_MESSAGE = Object.freeze({
  ready: "deco:edit:ready",
  start: "deco:edit:start",
  update: "deco:edit:update",
  stop: "deco:edit:stop",
  change: "deco:edit:change",
  error: "deco:edit:error",
  pickAsset: "deco:edit:pick-asset",
  asset: "deco:edit:asset",
} as const);
const EDIT_PREFIX = "deco:edit:";
/** What this editor can do for the page's edit, in each `start`. */
export const EDIT_CAPABILITIES = ["pick-asset"] as const;
/** A larger value (as JSON) is not saved: the CMS refuses a block over 1 MiB anyway. */
export const EDIT_MAX_VALUE_BYTES = WIDGET_MAX_VALUE_BYTES;
const REQUEST_ID_MAX = 64;
/** More keys than a page has sections: a `ready` with more is not a page's. */
const KEYS_MAX = 1000;
const KEY_MAX = 512;

type Obj = Record<string, unknown>;

export interface EditReadyMessage {
  type: typeof EDIT_MESSAGE.ready;
  version: typeof EDIT_PROTOCOL_VERSION;
  /** The manifest keys of the sections that export `Edit`. */
  keys: string[];
}
export interface EditChangeMessage {
  type: typeof EDIT_MESSAGE.change;
  sectionIndex: number;
  value: Obj;
}
export interface EditErrorMessage {
  type: typeof EDIT_MESSAGE.error;
  sectionIndex: number;
  message: string;
}
export interface EditPickAssetMessage {
  type: typeof EDIT_MESSAGE.pickAsset;
  requestId: string;
  accept: WidgetAssetKind;
}
export interface EditStartMessage {
  type: typeof EDIT_MESSAGE.start;
  version: typeof EDIT_PROTOCOL_VERSION;
  sectionIndex: number;
  manifestKey: string;
  props: Obj;
  locale: string;
  readOnly: boolean;
  capabilities: string[];
}
export interface EditUpdateMessage {
  type: typeof EDIT_MESSAGE.update;
  sectionIndex: number;
  props: Obj;
}
export interface EditStopMessage {
  type: typeof EDIT_MESSAGE.stop;
}
export interface EditAssetMessage {
  type: typeof EDIT_MESSAGE.asset;
  requestId: string;
  url: string | null;
}
export type PageToEditorEditMessage =
  | EditReadyMessage
  | EditChangeMessage
  | EditErrorMessage
  | EditPickAssetMessage;
export type EditorToPageEditMessage =
  | EditStartMessage
  | EditUpdateMessage
  | EditStopMessage
  | EditAssetMessage;

const isRecord = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isIndex = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isAssetKind = (v: unknown): v is WidgetAssetKind =>
  WIDGET_ASSET_KINDS.some((k) => k === v);

/** A message of the page's edit, by its `type`; null for anything else (another protocol, a wrong shape, another
 * version). */
export function parseEditMessage(
  data: unknown,
): PageToEditorEditMessage | null {
  if (!isRecord(data)) return null;
  switch (data.type) {
    case EDIT_MESSAGE.ready: {
      const keys = data.keys;
      if (
        data.version !== EDIT_PROTOCOL_VERSION ||
        !Array.isArray(keys) ||
        keys.length > KEYS_MAX
      )
        return null;
      if (
        !keys.every(
          (k): k is string =>
            typeof k === "string" && k.length > 0 && k.length <= KEY_MAX,
        )
      )
        return null;
      return { type: data.type, version: data.version, keys: [...keys] };
    }
    case EDIT_MESSAGE.change:
      return isIndex(data.sectionIndex) && isRecord(data.value)
        ? {
            type: data.type,
            sectionIndex: data.sectionIndex,
            value: data.value,
          }
        : null;
    case EDIT_MESSAGE.error:
      return isIndex(data.sectionIndex) && typeof data.message === "string"
        ? {
            type: data.type,
            sectionIndex: data.sectionIndex,
            message: data.message,
          }
        : null;
    case EDIT_MESSAGE.pickAsset:
      return typeof data.requestId === "string" &&
        data.requestId.length >= 1 &&
        data.requestId.length <= REQUEST_ID_MAX &&
        isAssetKind(data.accept)
        ? { type: data.type, requestId: data.requestId, accept: data.accept }
        : null;
    default:
      return null;
  }
}

/** The section that the selection offers to the page's edit. */
export interface EditTarget {
  /** Changes when the edit is about another section: another draft, page, page variant, section, section variant or
   * saved block. */
  id: string;
  /** The draft and the page: when they change, the page's edit stops before a new one starts. */
  scope: string;
  /** Indexed like the wireframe's sections (`data-deco-section-index`). */
  sectionIndex: number;
  /** The section's module: the page starts an edit only for a key it named in `ready`. */
  manifestKey: string;
  /** The section's saved props, without `__resolveType`. */
  props: Obj;
  /** The section's props schema: each `change` must fit it. */
  schema: SchemaProperty;
  /** Writes the section's new props (without `__resolveType`) the way its form in the panel does. */
  apply(props: Obj): void;
}

/** A frame of the preview: its window, and the origin of the address it loaded. */
export interface EditFrame {
  window: {
    postMessage(message: EditorToPageEditMessage, targetOrigin: string): void;
  } | null;
  origin: string;
}

export interface PreviewEditOptions {
  /** The preview's frames now (the one on screen, and one that loads behind it). Only they are heard, each at the
   * origin of its address. */
  frames(): EditFrame[];
  locale: string;
  readOnly: boolean;
  /** Opens the editor's asset picker (see `createAssetRequests`). */
  pickAsset(
    accept: WidgetAssetKind,
    signal: AbortSignal,
  ): Promise<string | null>;
  userActive?(): boolean;
  log?(message: string, detail?: unknown): void;
  /** The clock, in ms (`Date.now` when absent). */
  now?(): number;
}

export interface PreviewEditSession {
  /** A `message` event of the editor's window. */
  receive(event: { origin: string; source: unknown; data: unknown }): void;
  /** The selected section after a render: null for none, "hold" while its block is read again (the page keeps its
   * edit; changes wait for the block). */
  setTarget(target: EditTarget | "hold" | null): void;
  setReadOnly(readOnly: boolean): void;
  setLocale(locale: string): void;
  /** The section a page edits now, or null. */
  editing(): number | null;
  /** The preview goes away: an open picker closes with null. */
  close(): void;
}

/** One document of a frame that said `ready`. */
interface Doc {
  frame: NonNullable<EditFrame["window"]>;
  origin: string;
  keys: Set<string>;
  /** The target that the document edits, after its `start`. */
  started: EditTarget | null;
  /** The props that the document has, as `stableJson`: the last ones sent or received. */
  has: string | null;
  /** The edit that a `stop` or a new `start` ended, and when: the page flushes its last change on that. `save`: false
   * when the draft or the page changed (the flush would go to another place: it is dropped). */
  ended: { target: EditTarget; at: number; save: boolean } | null;
}

/** The page debounces a change by 400 ms and flushes it on `stop` or a new `start`: a change for the section that just
 * ended, this soon after, is that flush. A change of the new edit needs an action and the debounce first. */
export const EDIT_FLUSH_GRACE_MS = 400;

export function createPreviewEditSession(
  opts: PreviewEditOptions,
): PreviewEditSession {
  const log =
    opts.log ??
    ((message: string, detail?: unknown) =>
      console.warn(`[preview edit] ${message}`, detail ?? ""));
  const now = opts.now ?? (() => Date.now());
  let { readOnly, locale } = opts;
  let target: EditTarget | null = null;
  /** The target's block is being read again: changes are dropped, the page keeps its edit. */
  let held = false;
  const docs = new Map<unknown, Doc>();
  const assets = createAssetRequests({
    pickAsset: opts.pickAsset,
    userActive: opts.userActive,
    log,
  });

  const post = (doc: Doc, message: EditorToPageEditMessage) =>
    doc.frame.postMessage(message, doc.origin);
  const start = (doc: Doc, t: EditTarget) => {
    if (doc.started && doc.started.id !== t.id)
      doc.ended = { target: doc.started, at: now(), save: true };
    doc.started = t;
    doc.has = stableJson(t.props);
    post(doc, {
      type: EDIT_MESSAGE.start,
      version: EDIT_PROTOCOL_VERSION,
      sectionIndex: t.sectionIndex,
      manifestKey: t.manifestKey,
      props: t.props,
      locale,
      readOnly,
      capabilities: [...EDIT_CAPABILITIES],
    });
  };
  /** `save`: the page's last change of the edit may still be saved (same draft and page). */
  const stop = (doc: Doc, save: boolean) => {
    if (!doc.started) return;
    doc.ended = { target: doc.started, at: now(), save };
    doc.started = null;
    doc.has = null;
    assets.cancel("the edit stopped", doc);
    post(doc, { type: EDIT_MESSAGE.stop });
  };
  /** Brings one document to the target: stop, start, update or nothing. */
  const sync = (doc: Doc) => {
    const t = target;
    const offered = t && doc.keys.has(t.manifestKey) ? t : null;
    if (!offered) return stop(doc, true);
    if (doc.started?.id === offered.id) {
      // The newest props and write (the page's body of this render).
      doc.started = offered;
      const json = stableJson(offered.props);
      if (json === doc.has) return;
      doc.has = json;
      return post(doc, {
        type: EDIT_MESSAGE.update,
        sectionIndex: offered.sectionIndex,
        props: offered.props,
      });
    }
    // Another draft or page: the old edit ends first, and its flush would go to the wrong place. Another section of the
    // same page: `start` replaces it.
    if (doc.started && doc.started.scope !== offered.scope) stop(doc, false);
    start(doc, offered);
  };
  /** Forgets the documents of frames that went away. */
  const prune = (frames: EditFrame[]) => {
    for (const [win, doc] of docs) {
      if (frames.some((f) => f.window === win && f.origin === doc.origin))
        continue;
      assets.cancel("the frame went away", doc);
      docs.delete(win);
    }
  };

  const change = (doc: Doc, sectionIndex: number, value: Obj) => {
    const t = target;
    const current =
      t && doc.started?.id === t.id && sectionIndex === t.sectionIndex
        ? t
        : null;
    const ended =
      doc.ended &&
      doc.ended.target.sectionIndex === sectionIndex &&
      now() - doc.ended.at <= EDIT_FLUSH_GRACE_MS
        ? doc.ended
        : null;
    // The page's flush of the edit that just ended comes before any change of the new one.
    if (ended) doc.ended = null;
    if (ended && !ended.save)
      return log(
        "change dropped: it is the last change of an edit in another draft or page",
      );
    const into = ended?.target ?? current;
    if (!into) {
      if (!t || doc.started?.id !== t.id)
        return log("change dropped: no edit started");
      return log(
        `change dropped: section ${sectionIndex} is not the one in edit (${t.sectionIndex})`,
      );
    }
    if (readOnly) return log("change dropped: the editor is view only");
    if (held)
      return log("change dropped: the section's block is being read again");
    let json: string;
    try {
      json = stableJson(value);
    } catch (e) {
      return log("change dropped: the value is not JSON", e);
    }
    if (new TextEncoder().encode(json).length > EDIT_MAX_VALUE_BYTES)
      return log(
        `change dropped: the value is larger than ${EDIT_MAX_VALUE_BYTES} bytes`,
      );
    // The page sent back what the section has: nothing to save.
    if (json === stableJson(into.props)) {
      if (into === current) doc.has = json;
      return;
    }
    const problem = schemaValueProblem(into.schema, value, into.props);
    if (problem)
      return log(
        "change dropped: the value does not match the section's schema",
        problem,
      );
    if (into === current) {
      doc.has = json;
      // The next change is checked against this one, before the store's render brings it back.
      target = { ...current, props: value };
      doc.started = target;
    }
    into.apply(value);
  };

  return {
    receive(event) {
      const frames = opts.frames();
      prune(frames);
      const frame = frames.find(
        (f) => f.window !== null && f.window === event.source,
      );
      if (!frame?.window || event.origin !== frame.origin) return;
      const message = parseEditMessage(event.data);
      if (!message) {
        if (
          isRecord(event.data) &&
          typeof event.data.type === "string" &&
          event.data.type.startsWith(EDIT_PREFIX)
        )
          log(`${event.data.type} dropped: wrong shape`, event.data);
        return;
      }
      let doc = docs.get(frame.window);
      if (message.type === EDIT_MESSAGE.ready) {
        // A new mount (or a client navigation): the page forgot its edit; an open picker of it answers null.
        if (doc) assets.cancel("the page loaded again", doc);
        doc = {
          frame: frame.window,
          origin: frame.origin,
          keys: new Set(message.keys),
          started: null,
          has: null,
          ended: null,
        };
        docs.set(frame.window, doc);
        return sync(doc);
      }
      if (!doc) return log(`${message.type} dropped: no ready yet`);
      switch (message.type) {
        case EDIT_MESSAGE.change:
          return change(doc, message.sectionIndex, message.value);
        case EDIT_MESSAGE.error:
          return log(
            `the page cannot edit section ${message.sectionIndex}`,
            message.message,
          );
        case EDIT_MESSAGE.pickAsset: {
          const d = doc;
          return assets.pick(
            message,
            !d.started
              ? "no edit started"
              : readOnly
                ? "the editor is view only"
                : null,
            (url) =>
              post(d, {
                type: EDIT_MESSAGE.asset,
                requestId: message.requestId,
                url,
              }),
            d,
          );
        }
      }
    },
    setTarget(next) {
      if (next === "hold") {
        held = true;
        return;
      }
      held = false;
      target = next;
      prune(opts.frames());
      for (const doc of docs.values()) sync(doc);
    },
    setReadOnly(next) {
      if (next === readOnly) return;
      readOnly = next;
      for (const doc of docs.values()) {
        if (readOnly) assets.cancel("the editor is view only", doc);
        // A new `start` replaces the edit, with the new mode.
        if (doc.started && target) start(doc, target);
      }
    },
    setLocale(next) {
      if (next === locale) return;
      locale = next;
      for (const doc of docs.values())
        if (doc.started && target) start(doc, target);
    },
    editing() {
      const t = target;
      if (!t) return null;
      for (const doc of docs.values())
        if (doc.started?.id === t.id) return t.sectionIndex;
      return null;
    },
    close() {
      for (const doc of docs.values()) assets.cancel("the preview closed", doc);
    },
  };
}
