/**
 * The preview's side of the Studio channel (a Blocks v8 site's page; see
 * `studio-modules/messages.ts`). When the framed page says `deco:ready`,
 * Studio answers `deco:load` for each of its modules (the wireframe, HTML
 * swap) and then talks to them once the page says `deco:loaded`.
 *
 * While a frame loads behind the page on screen (a reload), the page on screen
 * is still the one the person uses: its wireframe is heard and spoken to until
 * the new frame takes its place (`shown`).
 *
 * Only the frame's own window is heard (`event.source`), at the origin it
 * says `deco:ready` from; Studio answers to that origin alone. A new
 * `deco:ready` is a new document: what the old one had loaded is forgotten.
 * The page says `deco:ready` only to a Studio origin its binding trusts
 * (Studio's production and staging origins by default, `DEFAULT_STUDIO_ORIGINS`;
 * a Studio elsewhere never hears it) and imports a module only on the origin
 * of the `deco:load` naming it, so the modules are named on Studio's own
 * origin (`studioOrigin`, `location.origin`).
 *
 * {@link StudioChannelHost.refresh} asks HTML swap to show a save, or a new
 * URL of the page (a save's moved draft pointer: the frame keeps its src and
 * doesn't navigate; preview.tsx `nextFrameSwap`). It is
 * false when the page has no HTML swap, or when `url` isn't on the origin the
 * frame's document spoke from (a frame that navigated away never learns a
 * draft pointer), or while the frame is a new document that has not said
 * `deco:ready` and loaded HTML swap yet (a reload loading behind the page on
 * screen): the preview loads the frame then;
 * a swap that fails, or doesn't start in {@link SWAP_START_TIMEOUT_MS},
 * reports `onSwapFailed` so the preview reloads after all.
 */
import {
  CHANNEL_MESSAGE,
  type PageChannelMessage,
} from "@/studio-modules/channel";
import {
  HTML_SWAP_ERROR_REASONS,
  HTML_SWAP_TIMING_FIELDS,
  STUDIO_MODULE_NAMES,
  studioModuleUrl,
  type HtmlSwapErrorReason,
  type HtmlSwapIn,
  type HtmlSwapOut,
  type HtmlSwapTiming,
  type StudioModuleName,
  type WireframeIn,
  type WireframeOut,
} from "@/studio-modules/messages";

/** How long a refresh may wait for HTML swap's `start` before the preview reloads instead. */
export const SWAP_START_TIMEOUT_MS = 2_000;

/**
 * Why a swap failed: no `start` in {@link SWAP_START_TIMEOUT_MS} (`no_start`),
 * the page reported an error (`page`), or one with a known reason (HTML swap's
 * {@link HtmlSwapErrorReason}: `router_refresh_timeout`, the page's router did
 * not end its refresh in time), or HTML swap failed to load (`module`).
 */
export type SwapFailure = "no_start" | "page" | "module" | HtmlSwapErrorReason;

/** The page's `reason` (untrusted) as a {@link SwapFailure}: a known one, else `page`. */
export function swapErrorReason(raw: unknown): SwapFailure {
  return (HTML_SWAP_ERROR_REASONS as readonly unknown[]).includes(raw)
    ? (raw as HtmlSwapErrorReason)
    : "page";
}

export interface StudioChannelHostOptions {
  /** Studio's origin: where the modules are served from (`location.origin`). */
  studioOrigin: string;
  /** Studio's build version, in the module URLs. */
  build: string;
  /** The frame's window right now. */
  frame: () => Window | null;
  /**
   * The window on screen, while `frame` is one that loads behind it: a tap in it still selects its section. Null when
   * it shows another page than the one that is open.
   */
  shown?: () => Window | null;
  /** A wireframe module loaded in a new document: send it the page's state. */
  onWireframeReady?: () => void;
  /** The modules loaded in the frame's document changed (read them with `has`). */
  onModulesChange?: () => void;
  /** `old`: from the page on screen while a newer one loads, so its sections can differ from the ones that are open. */
  onWireframe?: (message: WireframeOut, old?: boolean) => void;
  /** The swap asked for last is in the page. */
  onSwapEnd?: (info: SwapEndInfo) => void;
  /** The swap asked for last failed or never started: reload instead. */
  onSwapFailed?: (reason: SwapFailure, info: SwapEndInfo) => void;
  /**
   * The `start` of a swap that had failed as `no_start` came after all, from
   * the document it was asked of, `ms` after the ask: the page was busy (its
   * main thread), not gone. Only measured; nothing changes.
   */
  onLateStart?: (ms: number) => void;
}

/**
 * Where the swap asked last stands while it is still pending (only measured):
 * when the page said `html-swap:start` (ms after the ask, null if it hasn't),
 * and whether its end (or error) came from a window the host no longer hears
 * (the document it was asked of, once a frame loads behind it).
 */
export interface SwapProgress {
  startMs: number | null;
  endedElsewhere: boolean;
}

/**
 * Where an ended swap's time went (only measured): `startMs` when the page
 * said `html-swap:start` (ms after the ask, null if it never did), and
 * `timing`, the page's own parts (`html-swap:end` / `error`), checked by
 * {@link swapTimingOf}. No `timing` when the page sent none (a module of an
 * older build, a swap ended by a new document or a timeout).
 */
export interface SwapEndInfo {
  startMs: number | null;
  timing?: HtmlSwapTiming;
}

/** The longest part a page may report, ms; a longer one (a sleeping tab) is dropped. */
const SWAP_TIMING_MAX_MS = 60 * 60 * 1000;

/**
 * The page's `timing` (untrusted: the site's page sends it) reduced to what
 * {@link HtmlSwapTiming} allows: `mode` one of its values, and each known
 * field a finite number from 0 to an hour, rounded. Anything else is dropped;
 * undefined when nothing is left.
 */
export function swapTimingOf(raw: unknown): HtmlSwapTiming | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const given = raw as Record<string, unknown>;
  const out: HtmlSwapTiming = {};
  if (given.mode === "html" || given.mode === "router") out.mode = given.mode;
  for (const key of HTML_SWAP_TIMING_FIELDS) {
    const v = given[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= SWAP_TIMING_MAX_MS) {
      out[key] = Math.round(v);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

type Timer = ReturnType<typeof setTimeout>;

export class StudioChannelHost {
  private origin: string | null = null;
  /** The window whose document said `deco:ready` last: `loaded` and `origin` are its. */
  private readyWindow: Window | null = null;
  private readonly urls: Record<StudioModuleName, string>;
  private loaded = new Set<StudioModuleName>();
  /** The windows whose document loaded the wireframe, with its origin. */
  private wireframes = new WeakMap<Window, string>();
  private swapId = 0;
  private pendingSwap: { id: number; started: boolean; at: number; startedAt: number | null; endedElsewhere: boolean } | null = null;
  private startTimer: Timer | null = null;
  /** The last swap that failed as `no_start`: its late `start` is measured. */
  private timedOut: { id: number; at: number; window: Window | null } | null = null;
  /** When the frame's document said `deco:ready` last (`performance.now()`). */
  private readyAtMs: number | null = null;

  constructor(private readonly options: StudioChannelHostOptions) {
    this.urls = Object.fromEntries(
      STUDIO_MODULE_NAMES.map((name) => [
        name,
        studioModuleUrl(options.studioOrigin, name, options.build),
      ]),
    ) as Record<StudioModuleName, string>;
  }

  /**
   * Whether `name` is loaded in the frame's current document. A frame loading
   * behind the shown one (a reload: `frame` names it at once) has none until
   * its own document says `deco:ready`: what the shown one loaded is not its.
   */
  has(name: StudioModuleName): boolean {
    return this.loaded.has(name) && this.isReadyFrame();
  }

  /** When the frame's current document said `deco:ready` (`performance.now()`), or null. */
  get readyAt(): number | null {
    return this.readyAtMs;
  }

  /** The swap asked last, while it is pending (see {@link SwapProgress}); null when none is. */
  get swapProgress(): SwapProgress | null {
    const p = this.pendingSwap;
    if (!p) return null;
    return { startMs: p.startedAt === null ? null : p.startedAt - p.at, endedElsewhere: p.endedElsewhere };
  }

  /** Handles one `message` event of Studio's window; true when it was the channel's. */
  handle(event: Pick<MessageEvent, "data" | "origin" | "source">): boolean {
    if (this.lateStart(event)) return true;
    const frame = this.options.frame();
    if (!frame || event.source !== frame) {
      this.noteElsewhere(event);
      return this.shownPick(event);
    }
    const data = event.data as { type?: unknown } | null;
    if (!data || typeof data.type !== "string") return false;
    if (data.type === CHANNEL_MESSAGE.ready) {
      // A sandboxed frame (origin `null`) or an origin that isn't one can't
      // be answered: posting to it would throw. Ignored; nothing changes.
      if (!isAnswerableOrigin(event.origin)) return false;
      this.ready(event.origin);
      return true;
    }
    if (event.origin !== this.origin) return false;
    const message = data as PageChannelMessage | WireframeOut | HtmlSwapOut;
    switch (message.type) {
      case CHANNEL_MESSAGE.loaded: {
        const name = this.nameOf(message.url);
        if (!name) return true;
        this.loaded.add(name);
        if (name === "wireframe") this.wireframes.set(frame, event.origin);
        this.options.onModulesChange?.();
        if (name === "wireframe") this.options.onWireframeReady?.();
        return true;
      }
      case CHANNEL_MESSAGE.loadError: {
        const name = this.nameOf(message.url);
        if (name === "wireframe") this.wireframes.delete(frame);
        if (name && this.loaded.delete(name)) {
          this.options.onModulesChange?.();
        }
        if (name === "html-swap") this.failSwap("module");
        return true;
      }
      case "wireframe:hover":
      case "wireframe:select":
      case "wireframe:link":
      case "wireframe:landed":
        this.options.onWireframe?.(message);
        return true;
      case "html-swap:start":
        if (this.pendingSwap?.id === message.id) {
          this.pendingSwap.started = true;
          this.pendingSwap.startedAt ??= performance.now();
          this.clearStartTimer();
        }
        return true;
      case "html-swap:end": {
        const pending = this.pendingSwap;
        if (pending?.id !== message.id) return true;
        this.pendingSwap = null;
        this.clearStartTimer();
        this.options.onSwapEnd?.(endInfo(pending, message.timing));
        return true;
      }
      case "html-swap:error":
        if (this.pendingSwap?.id === message.id) {
          this.failSwap(swapErrorReason(message.reason), message.timing);
        }
        return true;
      default:
        return false;
    }
  }

  /**
   * Posts to the wireframe, also to the one of the page on screen while a
   * frame loads behind it; false when neither has it. The arrival at a link's
   * section goes only to the newest document, which says when it landed.
   */
  wireframe(message: WireframeIn): boolean {
    const posted = this.post("wireframe", message);
    const shown = this.options.shown?.();
    // Also when it is `frame` again: the page that loaded behind it, and said `deco:ready` last, is gone.
    const alone = shown === this.options.frame();
    if (!shown || (alone ? posted : message.type === "wireframe:scroll-to" && message.flash)) return posted;
    return this.postTo(shown, message) || posted;
  }

  /** `window` shows a page that is not the open one: its outlines go. */
  leave(window: Window): void {
    this.postTo(window, { type: "wireframe:deactivate" });
  }

  private postTo(window: Window, message: WireframeIn): boolean {
    const origin = this.wireframes.get(window);
    if (origin) window.postMessage(message, origin);
    return !!origin;
  }

  /**
   * Asks HTML swap to show the page's current content, or `url`'s (a new URL
   * of the page: a save moved its draft pointer). False when the page has
   * none: the caller loads the frame.
   */
  refresh(url?: string): boolean {
    // The URL (its draft pointer) goes only to a document of its own origin:
    // a frame that navigated elsewhere never learns it, and loads it instead.
    if (url !== undefined && !this.isFrameOrigin(url)) return false;
    const id = ++this.swapId;
    const message: HtmlSwapIn = url
      ? { type: "html-swap:refresh", id, url }
      : { type: "html-swap:refresh", id };
    if (!this.post("html-swap", message)) return false;
    this.pendingSwap = { id, started: false, at: performance.now(), startedAt: null, endedElsewhere: false };
    this.clearStartTimer();
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      const pending = this.pendingSwap;
      if (pending?.id === id && !pending.started) {
        this.timedOut = { id, at: pending.at, window: this.readyWindow };
        this.failSwap("no_start");
      }
    }, SWAP_START_TIMEOUT_MS);
    return true;
  }

  /**
   * Stop waiting for the swap asked last, without a callback: the preview
   * gave up on it (it reloads instead). Its late `html-swap:end` or `error`,
   * and the next document's `deco:ready`, no longer end it.
   */
  abandonSwap(): void {
    this.clearStartTimer();
    this.pendingSwap = null;
  }

  /** The frame is going away (unmount, a new base): forget it and stop waiting. */
  dispose(): void {
    this.clearStartTimer();
    this.pendingSwap = null;
    this.loaded.clear();
    this.wireframes = new WeakMap();
    this.origin = null;
    this.readyWindow = null;
    this.readyAtMs = null;
    this.timedOut = null;
  }

  private ready(origin: string) {
    // A new document: the old one's modules are gone with it. One loaded
    // while a swap was pending was fetched since, so it shows the save.
    this.origin = origin;
    this.readyWindow = this.options.frame();
    if (this.readyWindow) this.wireframes.delete(this.readyWindow);
    this.readyAtMs = performance.now();
    if (this.loaded.size) {
      this.loaded.clear();
      this.options.onModulesChange?.();
    }
    const pending = this.pendingSwap;
    if (pending) {
      this.pendingSwap = null;
      this.clearStartTimer();
      this.options.onSwapEnd?.(endInfo(pending, undefined));
    }
    const frame = this.options.frame();
    for (const name of STUDIO_MODULE_NAMES) {
      frame?.postMessage(
        { type: CHANNEL_MESSAGE.load, url: this.urls[name] },
        origin,
      );
    }
  }

  private post(name: StudioModuleName, message: WireframeIn | HtmlSwapIn) {
    const frame = this.options.frame();
    // Posted to a document that never loaded the module, nothing hears it: a
    // swap then waited SWAP_START_TIMEOUT_MS, failed and reloaded once more.
    if (!frame || !this.origin || !this.has(name)) return false;
    frame.postMessage(message, this.origin);
    return true;
  }

  private isReadyFrame(): boolean {
    const frame = this.options.frame();
    return !!frame && frame === this.readyWindow;
  }

  private isFrameOrigin(url: string): boolean {
    try {
      return new URL(url).origin === this.origin;
    } catch {
      return false;
    }
  }

  private nameOf(url: unknown): StudioModuleName | null {
    return STUDIO_MODULE_NAMES.find((name) => this.urls[name] === url) ?? null;
  }

  private failSwap(reason: SwapFailure, timing?: unknown) {
    this.clearStartTimer();
    const pending = this.pendingSwap;
    if (!pending) return;
    this.pendingSwap = null;
    this.options.onSwapFailed?.(reason, endInfo(pending, timing));
  }

  /**
   * The late `start` of the swap that failed as `no_start`, from the window it
   * was asked of (a frame may be loading behind it by now): measured once.
   */
  private lateStart(event: Pick<MessageEvent, "data" | "origin" | "source">): boolean {
    const late = this.timedOut;
    const data = event.data as { type?: unknown; id?: unknown } | null;
    if (!late || data?.type !== "html-swap:start" || data.id !== late.id) return false;
    if (event.source !== late.window || event.origin !== this.origin) return false;
    this.timedOut = null;
    this.options.onLateStart?.(performance.now() - late.at);
    return true;
  }

  /** A section or a link picked in the page on screen while a frame loads behind it. */
  private shownPick(event: Pick<MessageEvent, "data" | "origin" | "source">): boolean {
    const shown = this.options.shown?.();
    if (!shown || event.source !== shown || this.wireframes.get(shown) !== event.origin) return false;
    const message = event.data as WireframeOut | null;
    if (message?.type !== "wireframe:select" && message?.type !== "wireframe:link") return false;
    this.options.onWireframe?.(message, true);
    return true;
  }

  /**
   * The pending swap's end (or error) from a window that is not the frame the
   * host hears now (a frame loading behind the one it was asked of): ignored
   * as before, only noted for {@link swapProgress}.
   */
  private noteElsewhere(event: Pick<MessageEvent, "data" | "origin" | "source">) {
    const pending = this.pendingSwap;
    const data = event.data as { type?: unknown; id?: unknown } | null;
    if (!pending || event.source !== this.readyWindow || event.origin !== this.origin) return;
    if ((data?.type === "html-swap:end" || data?.type === "html-swap:error") && data.id === pending.id) pending.endedElsewhere = true;
  }

  private clearStartTimer() {
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
  }
}

/** The {@link SwapEndInfo} of the swap `pending`, ending now with the page's `timing` (if any). */
function endInfo(pending: { at: number; startedAt: number | null }, timing: unknown): SwapEndInfo {
  const parts = swapTimingOf(timing);
  return { startMs: pending.startedAt === null ? null : pending.startedAt - pending.at, ...(parts ? { timing: parts } : {}) };
}

/** Whether `origin` is a real origin a `postMessage` can target (not `null`). */
function isAnswerableOrigin(origin: unknown): origin is string {
  if (typeof origin !== "string" || origin === "null") return false;
  try {
    const parsed = new URL(origin).origin;
    return parsed !== "null" && parsed === origin;
  } catch {
    return false;
  }
}
