// The phone's one control: a pill over the page that grows into a panel and shrinks back. This file is the pill's body:
// its size (one spring for each side), the drag, the keyboard, the focus. What it shows is in web/editor/focus.tsx (the
// bar, the menu, the drafts) and in the parts of the editor that own a panel (`PillPanel`, `PillOver`).
import { tr } from "@/i18n/use-t.ts";
import { SortHostProvider, type SortHost } from "@/lib/grip-sort";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Check, ChevronDown, ChevronLeft, SearchMd, XCircle } from "@untitledui/icons";
import { createPortal, flushSync } from "react-dom";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties, type ReactNode, type RefObject } from "react";
import { keepsPage, openerOf, trailOf, type Panel, type PillEvent, type PillNav } from "./pill-nav";
import { useOpener, usePressed } from "./ui/opener";
import { SETTLE_MS } from "./ui/settled";
import { canGrow, dragHeight, letGoAt, letGoCloses, panelHeights, restDrag, side, stepSide } from "./pill-motion";

/** The pill at rest, and as a chip. */
export const REST_HEIGHT = 60;
const CHIP_HEIGHT = 44;
/** Between the pill and the edges of the page. */
const MARGIN = 16;
const MAX_WIDTH = 480;
/** The old content fades under the new one, or while the pill shrinks. */
const LINGER_MS = 160;

export const calm = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** The pill's height, width and distance from its lowest place, written to the element frame by frame. */
class Motion {
  el: HTMLElement | null = null;
  /** The shade over the page while a form is more than its usual height. */
  shade: HTMLElement | null = null;
  /** The page in sight behind that form gets darker as it grows. Over another panel it is dark already. */
  dims = false;
  /** The heights of the form in front; null: another panel, or the bar. */
  grows: { form: number; full: number } | null = null;
  h = side(REST_HEIGHT);
  w = side(0);
  b = side(0);
  /** A finger holds the height. */
  held = false;
  private frame = 0;
  private last = 0;
  private placed = false;

  paint() {
    if (!this.el) return;
    const { style } = this.el;
    const h = Math.max(36, this.h.x);
    style.height = `${h}px`;
    style.width = `${this.w.x}px`;
    style.left = `calc(50% - ${this.w.x / 2}px)`;
    style.bottom = `${this.b.x}px`;
    style.borderRadius = `${Math.min(30, h / 2)}px`;
    if (this.shade) this.shade.style.opacity = this.grows && this.dims ? String(Math.min(1, Math.max(0, (h - this.grows.form) / (this.grows.full - this.grows.form)))) : "0";
  }
  aim(h: number, w: number, b: number) {
    // The first place, and a page that was not measured yet: no motion from nothing.
    const now = !this.placed || calm();
    this.placed = w > 0;
    this.h.to = h;
    this.w.to = w;
    this.b.to = b;
    if (now) {
      for (const s of [this.h, this.w, this.b]) Object.assign(s, side(s.to));
      return this.paint();
    }
    if (!this.frame) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }
  private tick = (t: number) => {
    const seconds = Math.max(0, (t - this.last) / 1000) || 0.016;
    this.last = t;
    let moving = false;
    for (const s of [this.h, this.w, this.b]) if (!(this.held && s === this.h) && stepSide(s, seconds)) moving = true;
    this.paint();
    this.frame = moving ? requestAnimationFrame(this.tick) : 0;
  };
  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}

interface PillState {
  slot: HTMLElement | null;
  /** The width of a panel. */
  width: number;
  sizes: ReturnType<typeof panelHeights>;
  /** A form is as tall as the page lets it. */
  grown: boolean;
  setGrown(on: boolean): void;
  /** The panel on top: a `Panel`, or the id of a `PillOver`. */
  front: string | null;
  /** 1: the front panel is deeper than the one before it. -1: it is the way back. 0: from or to the bar. */
  dir: -1 | 0 | 1;
  problem: ReactNode;
  /** `form`: the panel has the two heights of a form. */
  report(id: string, height: number | null, form?: boolean): void;
  over(id: string, close: (() => void) | null): void;
  /** What is on the screen now has just changed under the finger: a second tap in the same place does nothing. */
  hold(): void;
}
const Ctx = createContext<PillState | null>(null);
/** The pill, on a phone; null: this part of the editor shows its dialogs. */
export const usePill = () => useContext(Ctx);

const editable = (el: Element | null) => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
/** Leaves the open panel, or a column of Content. A field that is saved when it is left (a page's path) is left first; when it then asks or
 * complains, the panel stays, or the answer would go nowhere. */
export function leave(run: () => void) {
  const el = document.activeElement as HTMLElement | null;
  const panel = el?.closest("[data-layer],[data-content-column]");
  if (!panel || !editable(el)) return run();
  const said = panel.querySelectorAll("[role=alert]").length;
  flushSync(() => el!.blur());
  if (!document.querySelector("[role=alertdialog]") && panel.querySelectorAll("[role=alert]").length <= said) run();
}

/** Whether the focus of `el` opens a keyboard on a phone. */
const typesIn = (el: Element | null) => editable(el) && !(el as HTMLElement).matches("select,[type=checkbox],[type=radio],[type=range],[type=file],[type=color],[type=button],[readonly]");
/** A tap beside the panel does not take the focus from it. */
const keepFocus = (e: { preventDefault(): void }) => e.preventDefault();

/** Someone types in a form with a finger's keyboard. */
function useTyping(on: boolean, box: RefObject<HTMLElement | null>): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      const at = document.activeElement;
      setTyping(!!at?.closest("[data-layer=form]") && el.contains(at) && typesIn(at) && !!globalThis.matchMedia?.("(pointer: coarse)").matches);
    };
    // Between two fields nothing has the focus for a moment.
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(read, 80);
    };
    el.addEventListener("focusin", soon);
    el.addEventListener("focusout", soon);
    return () => {
      clearTimeout(timer);
      setTyping(false);
      el.removeEventListener("focusin", soon);
      el.removeEventListener("focusout", soon);
    };
  }, [on, box]);
  return typing;
}

const scrollerOf = (el: Element | null, within: Element): HTMLElement | null => {
  for (let at = el as HTMLElement | null; at && within.contains(at); at = at.parentElement) if (at.scrollHeight > at.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return null;
};

/** How much of the frame's foot the keyboard covers. It counts only while a field has the focus: a page zoomed by its
 * person also has a smaller visual viewport. */
function useKeyboard(frame: RefObject<HTMLElement | null>): number {
  const [covered, setCovered] = useState(0);
  useEffect(() => {
    const vv = globalThis.visualViewport;
    if (!vv) return;
    const read = () => {
      const foot = frame.current?.getBoundingClientRect().bottom ?? 0;
      const hidden = Math.round(foot - vv.offsetTop - vv.height);
      setCovered(hidden > 90 && vv.scale < 1.02 && editable(document.activeElement) ? hidden : 0);
    };
    vv.addEventListener("resize", read);
    vv.addEventListener("scroll", read);
    return () => {
      vv.removeEventListener("resize", read);
      vv.removeEventListener("scroll", read);
    };
  }, [frame]);
  return covered;
}

/** The room of `problem` over the bar: two lines of text, and the gap. */
const PROBLEM_ROOM = 72;
/** How long a keyboard takes to show in the visual viewport. */
export const KEYBOARD_WAIT_MS = 400;
/** In a frame of another site the visual viewport may stay as it is while the keyboard covers the frame's foot. Then the
 * field goes to the top of its panel, with room under the last one, and the browser is asked to show it. True: so it is. */
function useUnseenKeyboard(on: boolean, box: RefObject<HTMLElement | null>): boolean {
  const [unseen, setUnseen] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let roomy: HTMLElement | null = null;
    const height = () => globalThis.visualViewport?.height ?? innerHeight;
    const typing = () => editable(document.activeElement);
    // The height with no keyboard. Not the one at the focus: the keyboard of the field before it can still be there.
    let full = Math.max(height(), typing() ? innerHeight : 0);
    let width = innerWidth;
    const onSize = () => {
      if (innerWidth !== width) full = Math.max(height(), typing() ? innerHeight : 0);
      else full = typing() ? Math.max(full, height()) : height();
      width = innerWidth;
    };
    const undo = () => {
      clearTimeout(timer);
      if (roomy) roomy.style.paddingBottom = "";
      roomy = null;
      setUnseen(false);
    };
    const onIn = (e: FocusEvent) => {
      const field = e.target as HTMLElement;
      if (roomy?.contains(field) && editable(field)) clearTimeout(timer);
      else undo();
      if (!editable(field) || !globalThis.matchMedia?.("(pointer: coarse)").matches) return;
      timer = setTimeout(() => {
        // It did shrink (`useKeyboard`), or the whole frame did.
        if (document.activeElement !== field || full - height() > 90) return;
        setUnseen(true);
        const scroller = scrollerOf(field.parentElement, el) ?? field.closest("[data-layer]")?.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]");
        if (scroller?.contains(field)) {
          roomy = scroller;
          scroller.style.paddingBottom = `${Math.round(scroller.clientHeight * 0.7)}px`;
          const top = field.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          // The next field of the form, already in the upper part: nothing jumps.
          if (top < 0 || top > scroller.clientHeight * 0.4) scroller.scrollTop += top - 44;
        }
        field.scrollIntoView?.({ block: "nearest" });
      }, KEYBOARD_WAIT_MS);
    };
    // To the next field of the same form, the room stays: `onIn` decides.
    const onOut = (e: FocusEvent) => {
      if (!(roomy?.contains(e.relatedTarget as Node | null) && editable(e.relatedTarget as Element))) undo();
    };
    const vv = globalThis.visualViewport;
    vv?.addEventListener("resize", onSize);
    addEventListener("resize", onSize);
    el.addEventListener("focusin", onIn);
    el.addEventListener("focusout", onOut);
    return () => {
      undo();
      vv?.removeEventListener("resize", onSize);
      removeEventListener("resize", onSize);
      el.removeEventListener("focusin", onIn);
      el.removeEventListener("focusout", onOut);
    };
  }, [on, box]);
  return unseen;
}

/** The page (`children`) with the pill over it. The same elements with the pill off, so that turning the phone, or a
 * wider panel, keeps the page's state. */
export function PillFrame({
  on,
  nav,
  send,
  locked,
  over: fullBleed,
  bar,
  chip,
  problem,
  panels,
  children,
  screen,
}: {
  on: boolean;
  nav: PillNav;
  send(e: PillEvent): void;
  /** A publish is running: the pill stays as it is. */
  locked: boolean;
  /** The id of the open screen. */
  screen?: string;
  /** The screen goes under the pill (the page of the site); else it ends above it. */
  over: boolean;
  bar: ReactNode;
  chip: ReactNode;
  /** What must be seen now (a change that was not saved): over the bar, or in the panel that is open. */
  problem?: ReactNode;
  /** The frame's own panels (`PillPanel`s). */
  panels: ReactNode;
  children: ReactNode;
}) {
  usePressed();
  const frame = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState({ w: 0, h: 0, foot: 0, chip: 0 });
  const [heights, setHeights] = useState<Record<string, number>>({});
  const forms = useRef(new Set<string>());
  const [overs, setOvers] = useState<string[]>([]);
  const closers = useRef(new Map<string, () => void>());
  const [motion] = useState(() => new Motion());
  const keyboard = useKeyboard(frame);
  const typing = useTyping(on, box);
  const unseen = useUnseenKeyboard(on, box);
  const [pulled, setPulled] = useState(false);

  const report = useCallback((id: string, h: number | null, form = false) => {
    forms.current[form ? "add" : "delete"](id);
    setHeights((all) => {
      if (h === null) return id in all ? Object.fromEntries(Object.entries(all).filter(([k]) => k !== id)) : all;
      return all[id] === h ? all : { ...all, [id]: h };
    });
  }, []);
  const over = useCallback((id: string, close: (() => void) | null) => {
    if (close) closers.current.set(id, close);
    else closers.current.delete(id);
    setOvers((all) => (close ? (all.includes(id) ? all : [...all, id]) : all.includes(id) ? all.filter((x) => x !== id) : all));
  }, []);

  // Measured before the first paint, and with each change of the page's size.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!on || !el) return;
    const read = () => {
      const pads = getComputedStyle(el);
      const safe = Number.parseFloat(pads.paddingBottom) || 0;
      const next = { w: el.clientWidth, h: el.clientHeight - (Number.parseFloat(pads.paddingTop) || 0), foot: Math.max(12, safe - 6), chip: chipRef.current?.offsetWidth ?? 0 };
      setRoom((r) => (r.w === next.w && r.h === next.h && r.foot === next.foot && r.chip === next.chip ? r : next));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (chipRef.current) ro.observe(chipRef.current);
    return () => ro.disconnect();
  }, [on]);

  // A panel counts once its part of the editor has drawn it: a panel that nothing draws (a page that is gone) is the bar.
  const topOver = overs.filter((id) => id in heights).at(-1) ?? null;
  const front = topOver ?? (nav.panel && nav.panel in heights ? nav.panel : null);
  // What a tap uncovers does nothing for a moment: the second tap of a double tap would press it. That is a drawer that
  // opens, what was under a question or a list's drawer (`PillOver`) that closes, and another screen. The panels of the bar
  // do not count when they close or change: people go fast from one to the next. A press in another place counts at once.
  const shown = useRef({ front, topOver, screen });
  const press = useRef({ x: -Infinity, y: 0, ok: true });
  /** When it was uncovered, and where the finger was. */
  const uncovered = useRef({ at: -Infinity, x: -Infinity, y: 0 });
  const hold = useCallback(() => void (uncovered.current = { at: performance.now(), x: press.current.x, y: press.current.y }), []);
  useLayoutEffect(() => {
    const was = shown.current;
    if (was.topOver !== topOver || (!was.front && front) || was.screen !== screen) hold();
    shown.current = { front, topOver, screen };
  }, [front, topOver, screen, hold]);
  // On the document: the panels are portals, and a menu's items are outside the frame.
  useEffect(() => {
    if (!on) return;
    const settled = (e: MouseEvent) => performance.now() - uncovered.current.at >= SETTLE_MS || Math.hypot(e.clientX - uncovered.current.x, e.clientY - uncovered.current.y) > DOUBLE_TAP_PX;
    // A menu or a message drawn outside the frame was not uncovered.
    const stop = (e: Event) => frame.current?.contains(e.target as Node) && e.stopPropagation();
    // Some buttons (a menu's) answer to the press, not to the click.
    const onDown = (e: PointerEvent) => {
      const ok = settled(e);
      press.current = { x: e.clientX, y: e.clientY, ok };
      if (!ok) stop(e);
    };
    const onClick = (e: MouseEvent) => {
      // A key has no place on the screen, and no double tap.
      if (e.detail === 0 || (settled(e) && press.current.ok)) return;
      if (frame.current?.contains(e.target as Node)) e.preventDefault();
      stop(e);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [on]);
  const depth = topOver ? 10 + overs.indexOf(topOver) : trailOf(nav.panel).length;
  const before = useRef<{ front: string | null; depth: number; dir: -1 | 0 | 1 }>({ front: null, depth: 0, dir: 0 });
  if (before.current.front !== front) before.current = { front, depth, dir: front && before.current.front ? (depth >= before.current.depth ? 1 : -1) : 0 };
  const dir = before.current.dir;

  const width = Math.max(0, Math.min(MAX_WIDTH, room.w - MARGIN * 2));
  const sizes = useMemo(() => panelHeights(room.h - keyboard, keyboard > 0), [room.h, keyboard]);
  const mini = nav.mini && !front && !locked;
  // The next form opens at its usual height. An image or a section to add, over the form, is not its end.
  if (!front && pulled) setPulled(false);
  const twoHeights = !!front && forms.current.has(front) && canGrow(sizes);
  const modal = !!front && !(topOver === null && keepsPage(nav.panel));
  // A keyboard that the browser tells of takes its own part, and the page keeps what it can: what someone types shows in
  // it. One that it does not tell of covers the form's foot, so the form needs the room.
  const grown = canGrow(sizes) && (pulled || (typing && unseen && !keyboard));
  const setGrown = useCallback((to: boolean) => {
    setPulled(to);
    const at = document.activeElement as HTMLElement | null;
    // The keyboard goes, and the focus stays in the panel.
    if (!to && typesIn(at)) (box.current?.querySelector<HTMLElement>("[data-front]") ?? at!).focus({ preventScroll: true });
    if (!to && typesIn(document.activeElement as HTMLElement | null)) at!.blur();
  }, []);
  const height = front ? heights[front]! : mini ? CHIP_HEIGHT : REST_HEIGHT;
  const foot = keyboard ? keyboard + 8 : mini ? Math.max(4, room.foot - 12) : room.foot;
  useLayoutEffect(() => {
    if (!on) return;
    motion.el = box.current;
    motion.shade = shade.current;
    motion.grows = twoHeights ? sizes : null;
    motion.dims = !modal;
    motion.aim(height, mini ? Math.min(width, room.chip) : width, foot);
  }, [on, motion, height, width, mini, room.chip, foot, twoHeights, sizes, modal]);
  useEffect(() => () => motion.stop(), [motion]);

  // The field that has the focus stays in sight when the keyboard makes the panel smaller.
  useEffect(() => {
    const el = document.activeElement;
    if (!keyboard || !box.current?.contains(el) || !editable(el)) return;
    const t = setTimeout(() => {
      const scroller = scrollerOf(el!.parentElement, box.current!);
      if (!scroller) return;
      const a = el!.getBoundingClientRect();
      const b = scroller.getBoundingClientRect();
      if (a.bottom > b.bottom - 12) scroller.scrollTop += a.bottom - b.bottom + 12;
      else if (a.top < b.top + 12) scroller.scrollTop -= b.top + 12 - a.top;
    }, 260);
    return () => clearTimeout(t);
  }, [keyboard, height]);

  // A row dragged to the foot of a form makes it taller, and it stays so.
  const sortHost = useMemo<SortHost>(
    () => ({
      hold: () => void (motion.held = true),
      grow: (px) => {
        const at = motion.grows;
        if (!at || motion.h.x > at.full - 0.5) return false;
        motion.h.x = Math.min(at.full, motion.h.x + px);
        motion.h.v = 0;
        motion.paint();
        return true;
      },
      release: (grew) => {
        motion.held = false;
        if (grew && motion.grows) {
          setPulled(true);
          motion.h.to = motion.grows.full;
        }
        motion.aim(motion.h.to, motion.w.to, motion.b.to);
      },
    }),
    [motion],
  );

  const shut = () => leave(() => (topOver ? closers.current.get(topOver)?.() : send({ type: "close" })));
  const now = { front, height, mini, locked, nav, send, shut, heights: twoHeights ? sizes : null, grown, setGrown };
  const live = useRef(now);
  live.current = now;

  useEffect(() => {
    if (!on) return;
    // A menu or a dialog over the panel takes the key first (Radix marks the event).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && live.current.front && !live.current.locked) live.current.shut();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [on]);

  // Back in the bar: the focus goes to the button that the panel came from, unless something else took it.
  const lastPanel = useRef<Panel | null>(null);
  if (nav.panel) lastPanel.current = nav.panel;
  const wasFront = useRef<string | null>(null);
  useEffect(() => {
    const was = wasFront.current;
    wasFront.current = front;
    if (front || !was) return;
    const rest = (from: string) => {
      const now = document.activeElement;
      if (!now || now === document.body || (box.current?.contains(now) && now.closest(from))) box.current?.querySelector<HTMLElement>(`[data-rest="${lastPanel.current ? openerOf(lastPanel.current) : "left"}"]`)?.focus({ preventScroll: true });
    };
    if (was === lastPanel.current) return rest("*");
    // A `PillOver` gives it back by itself. The bar takes it only when that found nothing: the button that opened it can be in the bar too.
    const t = setTimeout(() => rest("[inert]"), OVER_BACK_MS + 10);
    return () => clearTimeout(t);
  }, [front]);

  usePillDrag(on, box, motion, live);

  const state = useMemo<PillState>(() => ({ slot, width, sizes, grown, setGrown, front, dir, problem, report, over, hold }), [slot, width, sizes, grown, setGrown, front, dir, problem, report, over, hold]);
  return (
    <Ctx.Provider value={on ? state : null}>
      <SortHostProvider value={on ? sortHost : null}>
      <div
        ref={frame}
        data-phone-frame={on || undefined}
        className={cn("flex min-h-0 flex-1 flex-col", on && "relative overflow-clip pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]")}
      >
        <div
          // Under a tall form nothing of the page can be read: the strip that shows gives the height back.
          inert={modal || (twoHeights && grown) || undefined}
          className={cn("flex min-h-0 flex-1 flex-col", on && fullBleed && "-mb-[env(safe-area-inset-bottom)]")}
          // Under a screen with lists and forms, the room of the pill: its last row can be read and tapped.
          style={on && !fullBleed ? { paddingBottom: (mini ? CHIP_HEIGHT + 12 : REST_HEIGHT + 20) + (problem ? PROBLEM_ROOM : 0) } : undefined}
        >
          {children}
        </div>
        {on && (
          <>
            <div aria-hidden onMouseDown={keepFocus} onClick={() => !locked && shut()} className={cn("absolute inset-0 z-20 bg-scrim transition-opacity duration-200 motion-reduce:transition-none", modal ? "opacity-100" : "pointer-events-none opacity-0")} />
            {/* Over the strip of the page that a grown form leaves: a tap there gives the page back. */}
            <div ref={shade} aria-hidden onMouseDown={keepFocus} onClick={() => setGrown(false)} className={cn("absolute inset-0 z-20 bg-scrim opacity-0", !(twoHeights && grown) && "pointer-events-none")} />
            {problem && !front && !locked && (
              <div className="absolute left-1/2 z-20 -translate-x-1/2" style={{ width, bottom: foot + height + 8 }}>
                {problem}
              </div>
            )}
            <div
              ref={box}
              data-pill={front ?? (mini ? "chip" : "bar")}
              data-fs-editor-pill=""
              // A panel is opaque: its texts are not read over the page.
              className={cn("absolute z-30 touch-manipulation overflow-clip text-foreground shadow-[0_10px_34px_rgb(20_40_40/0.22),0_0_0_0.5px_rgb(20_40_40/0.24)] backdrop-blur-xl backdrop-saturate-150 [-webkit-tap-highlight-color:transparent] dark:shadow-[0_10px_34px_rgb(0_0_0/0.5),0_0_0_0.5px_rgb(255_255_255/0.22)]", front ? "bg-background" : "bg-background/93")}
            >
              <div ref={setSlot} className="contents" />
              <Low shown={!front && !mini} style={{ width, height: REST_HEIGHT }} label={tr("pill.bar")}>
                {bar}
              </Low>
              <Low shown={mini} boxRef={chipRef} style={{ height: CHIP_HEIGHT }} className="w-max max-w-60">
                {chip}
              </Low>
            </div>
          </>
        )}
      </div>
      {on && panels}
      </SortHostProvider>
    </Ctx.Provider>
  );
}

/** The bar and the chip: at the pill's foot, always there, so the pill has something to shrink to. */
function Low({ shown, style, className, label, boxRef, children }: { shown: boolean; style: CSSProperties; className?: string; label?: string; boxRef?: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  return (
    <div
      ref={boxRef}
      role={label ? "group" : undefined}
      aria-label={label}
      inert={!shown || undefined}
      style={style}
      // It is visible at once: a hidden button cannot take the focus back.
      className={cn("pill-scale absolute bottom-0 left-1/2 -translate-x-1/2 select-none motion-reduce:transition-none", shown ? "visible opacity-100 transition-opacity delay-50 duration-150" : "invisible opacity-0 transition-[opacity,visibility] duration-100", className)}
    >
      {children}
    </div>
  );
}

/** The finger on the pill. Down on a panel: the pill follows it, and closes or springs back. Up on a form: it grows. On the bar: down shrinks it
 * to a chip, up opens the menu. */
function usePillDrag(
  on: boolean,
  box: RefObject<HTMLDivElement | null>,
  motion: Motion,
  live: RefObject<{ front: string | null; height: number; mini: boolean; locked: boolean; nav: PillNav; send(e: PillEvent): void; shut(): void; heights: { form: number; full: number } | null; grown: boolean; setGrown(on: boolean): void }>,
) {
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    let g: { x: number; y: number; t: number; d: number; v: number; from: number; open: boolean; dragging: boolean } | null = null;
    // The tap that ends a drag is not a tap on the button under the finger.
    let quietUntil = 0;
    const quiet = () => (quietUntil = Date.now() + 350);

    const down = (x: number, y: number, t: number, target: Element): boolean => {
      const { front, locked } = live.current!;
      if (locked || target.closest("input,textarea,select,[contenteditable=true],[role=slider],iframe")) return false;
      if (front && !target.closest("[data-grip]")) {
        // A form has its own gestures (lists to reorder, sliders): only its header moves the pill.
        const layer = target.closest("[data-layer]");
        if (layer?.getAttribute("data-layer") !== "fit" || (scrollerOf(target, el)?.scrollTop ?? 0) > 0) return false;
      }
      g = { x, y, t, d: 0, v: 0, from: motion.h.x, open: !!front, dragging: false };
      return true;
    };
    /** Whether the drag is the pill's (the page must not scroll). */
    const move = (x: number, y: number, t: number): boolean => {
      if (!g) return false;
      const dy = y - g.y;
      if (!g.dragging) {
        const across = Math.abs(x - g.x) > 12 && Math.abs(dy) < 8;
        const grows = !!live.current!.heights;
        if (across || (g.open && !grows && dy < -7)) {
          g = null;
          return false;
        }
        if (!g.open) {
          const meant = restDrag(dy);
          if (!meant) return true;
          const { mini, nav, send } = live.current!;
          g = null;
          quiet();
          if (meant === "shrink") send({ type: "shrink" });
          else if (mini) send({ type: "grow" });
          else if (!nav.editing) send({ type: "open", panel: "menu" });
          return true;
        }
        if (grows ? Math.abs(dy) < 7 : dy < 7) return dy > 0;
        g.dragging = true;
        motion.held = true;
      }
      g.v = (dy - g.d) / Math.max(1, t - g.t);
      g.d = dy;
      g.t = t;
      motion.h.x = dragHeight(g.from, dy, REST_HEIGHT, live.current!.heights?.full);
      motion.h.v = 0;
      motion.paint();
      return true;
    };
    const up = () => {
      const was = g;
      g = null;
      if (!was?.dragging) return;
      motion.held = false;
      quiet();
      motion.h.v = Math.max(-2600, Math.min(2600, -was.v * 1000));
      const { heights, grown, setGrown, shut } = live.current!;
      const to = heights ? letGoAt(heights, was.from, motion.h.x, was.v) : letGoCloses(was.from, motion.h.x, was.v) ? "close" : null;
      if (to === "close") shut();
      else if (to && grown !== (to === "full")) setGrown(!grown);
      // Back to the height it had, or a start for the way down: the spring goes on from the finger's place and speed.
      motion.aim(motion.h.to, motion.w.to, motion.b.to);
    };

    const onTouch = (e: TouchEvent) => {
      const target = e.target as Element;
      const at = e.touches[0]!;
      if (e.touches.length !== 1 || !down(at.clientX, at.clientY, e.timeStamp, target)) return;
      // On the touched node: it keeps the touch when it leaves the document, and over the page's frame.
      const onMove = (m: TouchEvent) => {
        const p = m.touches[0];
        if (p && move(p.clientX, p.clientY, m.timeStamp) && m.cancelable) m.preventDefault();
      };
      const onEnd = () => {
        target.removeEventListener("touchmove", onMove as EventListener);
        target.removeEventListener("touchend", onEnd);
        target.removeEventListener("touchcancel", onEnd);
        up();
      };
      target.addEventListener("touchmove", onMove as EventListener, { passive: false });
      target.addEventListener("touchend", onEnd);
      target.addEventListener("touchcancel", onEnd);
    };
    // A mouse in a narrow panel. The capture keeps the drag over the page's frame, which would take the pointer.
    const onPointerDown = (e: PointerEvent) => void (e.pointerType === "mouse" && e.button === 0 && down(e.clientX, e.clientY, e.timeStamp, e.target as Element));
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !g) return;
      const was = g.dragging;
      move(e.clientX, e.clientY, e.timeStamp);
      if (!was && g?.dragging) el.setPointerCapture(e.pointerId);
    };
    const onPointerUp = (e: PointerEvent) => void (e.pointerType === "mouse" && up());
    const onClick = (e: MouseEvent) => {
      if (Date.now() > quietUntil) return;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener("touchstart", onTouch, { passive: true });
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onPointerUp);
    el.addEventListener("click", onClick, true);
    return () => {
      motion.held = false;
      el.removeEventListener("touchstart", onTouch);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("pointercancel", onPointerUp);
      el.removeEventListener("click", onClick, true);
    };
  }, [on, box, motion, live]);
}

export interface PanelProps {
  title: string;
  /** Under the title, small. */
  subtitle?: ReactNode;
  /** The way back, with the name of where it goes. */
  back?: { label: string; go(): void } | null;
  /** The right end of the header: `Close` by default, `Done` where the work is saved as it is made; null: nothing. */
  end?: { label: string; go(): void } | null;
  /** `form`: about half the page, which stays in sight; its header pulls it up to almost all of it. `tall`: almost all of it. `fit`: its content's height. */
  size?: "form" | "tall" | "fit";
  /** Stays at the panel's foot. */
  footer?: ReactNode;
  /** The body lays itself out and scrolls by itself. */
  bare?: boolean;
  /** The id of the text that says what the panel is about, for a screen reader. */
  describedBy?: string;
  /** What the panel shows: when it changes and the focus went with the old content, the panel takes it. */
  view?: string;
  children: ReactNode;
}

/** A panel of the pill, drawn while `nav` is at it or at one under it. `close` is its default way out. */
export function PillPanel({ id, nav, send, ...p }: PanelProps & { id: Panel; nav: PillNav; send(e: PillEvent): void }) {
  const trail = trailOf(nav.panel);
  return <Layer id={id} shown={trail.includes(id)} {...p} end={p.end === undefined ? { label: tr("common.close"), go: () => send({ type: "close" }) } : p.end} />;
}

/** When a list has drawn what is left of it, after a panel over it closed. */
const OVER_BACK_MS = 50;
/** A panel over the open one, held open by the part of the editor that asks for it. `onClose` is its only way out. When it
 * closes, the focus goes back to the button that opened it, or to `backTo`. */
export function PillOver({ open, onClose, backTo, ...p }: Omit<PanelProps, "end"> & { open: boolean; onClose(): void; end?: PanelProps["end"]; backTo?: HTMLElement | null }) {
  const id = useId();
  const pill = usePill();
  const close = useRef(onClose);
  close.current = onClose;
  const over = pill?.over;
  useLayoutEffect(() => {
    if (!open || !over) return;
    over(id, () => close.current());
    return () => over(id, null);
  }, [open, id, over]);
  const focusBack = useOpener(open, backTo);
  useEffect(() => {
    if (!open) return;
    return () => {
      // After the panel under it has taken the focus; and once more, when the list has drawn what is left of it.
      setTimeout(() => focusBack());
      setTimeout(() => focusBack(true), OVER_BACK_MS);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Layer id={id} shown={open} {...p} end={p.end === undefined ? (p.back ? null : { label: tr("common.close"), go: onClose }) : p.end} />;
}

function Layer({ id, shown, title, subtitle, back, end, size = "fit", footer, bare, describedBy, view, children }: PanelProps & { id: string; shown: boolean }) {
  const pill = usePill();
  const el = useRef<HTMLDivElement>(null);
  // What a closing panel showed stays, and answers nothing, until the pill is small again.
  const [mounted, setMounted] = useState(shown);
  if (shown && !mounted) setMounted(true);
  useEffect(() => {
    if (shown || !mounted) return;
    const t = setTimeout(() => setMounted(false), calm() ? 0 : LINGER_MS);
    return () => clearTimeout(t);
  }, [shown, mounted]);
  const last = useRef({ title, subtitle, back, end, footer, children });
  if (shown) last.current = { title, subtitle, back, end, footer, children };
  const c = last.current;

  const report = pill?.report;
  const drawn = shown && mounted && !!pill?.slot;
  // A form is as tall as the pill while a finger pulls it, so its own height says nothing.
  const formHeight = size === "form" && pill ? (pill.grown ? pill.sizes.full : pill.sizes.form) : null;
  useLayoutEffect(() => {
    const node = el.current;
    if (!drawn || !node || !report) return;
    if (formHeight !== null) return report(id, formHeight, true);
    const read = () => report(id, node.offsetHeight);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(node);
    return () => ro.disconnect();
  }, [drawn, id, report, formHeight]);
  useLayoutEffect(() => {
    if (drawn && report) return () => report(id, null);
  }, [drawn, id, report]);

  const front = pill?.front === id && shown;
  useEffect(() => {
    const node = el.current;
    // A field with `data-autofocus` takes it: `autoFocus` runs too early, while the panel is still inert.
    if (front && node && !node.contains(document.activeElement)) (node.querySelector<HTMLElement>("[data-autofocus]") ?? node).focus({ preventScroll: true });
  }, [front]);
  useEffect(() => {
    if (front && (!document.activeElement || document.activeElement === document.body)) el.current?.focus({ preventScroll: true });
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!pill?.slot || !mounted) return null;
  const { width, sizes, dir } = pill;
  return createPortal(
    <div
      ref={el}
      role="dialog"
      aria-label={c.title}
      aria-describedby={describedBy}
      aria-modal={front && size !== "form" ? true : undefined}
      tabIndex={-1}
      data-layer={size}
      data-front={front || undefined}
      inert={!front || undefined}
      style={{ width, ...(size === "fit" ? { maxHeight: sizes.fit } : { height: size === "form" ? `max(${sizes.form}px, 100%)` : sizes.tall }) }}
      className={cn(
        "absolute top-0 left-1/2 flex -translate-x-1/2 flex-col outline-none duration-200 ease-out motion-reduce:transition-none",
        // In front it is visible at once: a hidden element cannot take the focus.
        front ? "transition-[opacity,transform]" : "transition-[opacity,visibility,transform]",
        front ? "visible opacity-100 starting:opacity-0" : "invisible opacity-0 duration-100",
        front && dir > 0 && "starting:translate-x-[calc(-50%+28px)]",
        // Under a deeper panel, and on the way out to the one under it.
        !front && shown && "translate-x-[calc(-50%-28px)]",
        !front && !shown && pill.front && "translate-x-[calc(-50%+28px)]",
      )}
    >
      <div data-grip className="pill-scale relative shrink-0 cursor-grab touch-none select-none active:cursor-grabbing">
        <div aria-hidden className="mx-auto mt-[7px] h-[5px] w-9 rounded-full bg-foreground/20" />
        {size === "form" && canGrow(sizes) && (
          <button
            type="button"
            aria-expanded={pill.grown}
            aria-label={pill.grown ? tr("pill.shorter") : tr("pill.taller")}
            onClick={() => pill.setGrown(!pill.grown)}
            className="absolute top-0 left-1/2 h-11 w-24 -translate-x-1/2 rounded-xl focus-ring"
          />
        )}
        {c.back ? (
          <div className="grid min-h-12 grid-cols-[minmax(76px,auto)_minmax(0,1fr)_minmax(76px,auto)] items-center px-2 max-[359px]:grid-cols-[auto_minmax(0,1fr)_auto]">
            <HeaderButton onClick={() => leave(c.back!.go)} aria={tr("pill.backTo", { name: c.back.label })} className="justify-self-start pl-1">
              <ChevronLeft size={20} className="shrink-0" />
              <span className="max-w-24 truncate">{c.back.label}</span>
            </HeaderButton>
            <div className="min-w-0 text-center">
              <h2 className="truncate text-[17px] leading-[21px] font-semibold">{c.title}</h2>
              {c.subtitle && <p className="truncate text-[13px] leading-4 text-muted-foreground">{c.subtitle}</p>}
            </div>
            {c.end && <HeaderButton onClick={() => leave(c.end!.go)} strong className="justify-self-end">{c.end.label}</HeaderButton>}
          </div>
        ) : c.title && c.end !== null ? (
          <div className="flex min-h-12 items-center pr-2 pl-5">
            <div className="min-w-0 flex-1">
              <h2 className="line-clamp-2 text-xl leading-[26px] break-words font-bold tracking-[-0.015em]">{c.title}</h2>
              {c.subtitle && <p className="truncate text-[13px] leading-4 text-muted-foreground">{c.subtitle}</p>}
            </div>
            {c.end && <HeaderButton onClick={() => leave(c.end!.go)} strong>{c.end.label}</HeaderButton>}
          </div>
        ) : null}
      </div>
      {front && pill.problem && <div className="shrink-0 px-3 pt-1 pb-2">{pill.problem}</div>}
      {bare ? c.children : <div className="pill-scale min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-4 [scrollbar-width:none]">{c.children}</div>}
      {c.footer && <div className="pill-scale shrink-0 px-4 pt-2 pb-4">{c.footer}</div>}
    </div>,
    pill.slot,
  );
}

function HeaderButton({ onClick, strong, aria, className, children }: { onClick(): void; strong?: boolean; aria?: string; className?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={aria} className={cn("relative inline-flex h-11 min-w-11 items-center justify-center gap-0.5 rounded-xl px-3 text-base active:bg-foreground/6 focus-ring", strong && "font-semibold", className)}>
      {children}
    </button>
  );
}

// ---- What the panels are made of ----

/** A small caption over a group. */
export function Label({ children }: { children: ReactNode }) {
  return <p className="px-1 pt-4 pb-2 text-[13px] leading-[18px] text-muted-foreground first:pt-1">{children}</p>;
}

export function Group({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-col divide-y divide-border overflow-hidden rounded-[18px] bg-card shadow-[0_0_0_1px_var(--border)] not-first:mt-3 [p+&]:mt-0!">{children}</div>;
}

/** Two taps nearer than this are one double tap. */
const DOUBLE_TAP_PX = 40;

const ROW = "flex min-h-13 w-full items-center gap-3 px-3.5 py-1.5 text-left text-base leading-[21px] active:bg-accent focus-visible:bg-accent focus-visible:outline-none";
/** `whole`: the name and its line wrap, so nothing is cut (a list of a screen; a panel keeps one line). */
export function Row({ onClick, href, selected, disabled, lead, sub, end, whole, label, children }: { onClick?(): void; href?: string; selected?: boolean; disabled?: boolean; lead?: ReactNode; sub?: ReactNode; end?: ReactNode; whole?: boolean; label?: string; children: ReactNode }) {
  const line = whole ? "[overflow-wrap:anywhere]" : "truncate";
  const inside = (
    <>
      {lead}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={line}>{children}</span>
        {sub && <span className={cn(line, "text-[13px] leading-[17px] text-muted-foreground")}>{sub}</span>}
      </span>
      {end}
      {selected && <Check size={20} className="shrink-0" />}
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" aria-label={label} className={ROW}>
      {inside}
    </a>
  ) : (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} aria-current={selected || undefined} className={cn(ROW, disabled && "opacity-60")}>
      {inside}
    </button>
  );
}

/** The one action of a panel. `quiet`: a second one, or one that is not the panel's purpose. */
export function BigButton({ quiet, type = "button", disabled, onClick, href, className, children }: { quiet?: boolean; type?: "button" | "submit"; disabled?: boolean; onClick?(): void; href?: string; className?: string; children: ReactNode }) {
  const style = cn(
    "flex min-h-13.5 w-full items-center justify-center gap-2 rounded-[18px] px-3 py-1.5 text-[17px] leading-snug font-semibold transition-opacity active:opacity-80 disabled:opacity-40 focus-ring max-[359px]:text-base",
    quiet ? "bg-foreground/6 text-foreground" : "bg-foreground text-background",
    className,
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={style}>
      {children}
    </a>
  ) : (
    <button type={type} disabled={disabled} onClick={onClick} className={style}>
      {children}
    </button>
  );
}

/** 16px text: iOS zooms the page into a smaller field. */
export function SearchField({ value, onChange, placeholder, className }: { value: string; onChange(v: string): void; placeholder: string; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className={cn("mb-3 flex h-11 items-center gap-2 rounded-[14px] bg-foreground/6 pl-3 text-muted-foreground focus-within:shadow-[0_0_0_2px_var(--foreground)]", className)}>
      <SearchMd size={20} className="shrink-0" />
      <input
        ref={input}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 min-w-0 flex-1 appearance-none bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          aria-label={tr("ui.clearSearch")}
          // The focus stays in the field, and the keyboard open.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
          className="flex size-11 shrink-0 items-center justify-center rounded-[14px] focus-ring"
        >
          <XCircle size={20} />
        </button>
      ) : (
        <span className="w-3 shrink-0" />
      )}
    </label>
  );
}

/** A square action of a panel, in a row of two to four. */
export function Tile({ icon: Icon, label, onClick, href, disabled, destructive }: { icon: ComponentType<{ size?: number }>; label: string; onClick?(): void; href?: string; disabled?: boolean; destructive?: boolean }) {
  const style = cn("flex h-18 min-w-0 flex-1 flex-col items-center justify-center gap-1.5 rounded-[18px] bg-foreground/6 px-1 text-[13px] leading-4 font-medium active:bg-foreground/12 disabled:opacity-40 focus-ring", destructive && "text-destructive-text");
  const inside = (
    <>
      <Icon size={22} />
      <span className="line-clamp-2 max-w-full text-center">{label}</span>
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={style}>
      {inside}
    </a>
  ) : (
    <button type="button" onClick={onClick} disabled={disabled} className={style}>
      {inside}
    </button>
  );
}

/** What is known about one thing, in two columns: a small name over its value. */
export function Facts({ items }: { items: ReadonlyArray<[name: string, value: ReactNode]> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-1 py-3">
      {items.map(([name, value]) => (
        <div key={name} className="min-w-0">
          <dt className="text-[13px] leading-[18px] text-muted-foreground">{name}</dt>
          <dd className="text-base leading-[22px] [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const CHOICE = "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[15px] whitespace-nowrap focus-ring disabled:opacity-60";

/** Filters in one row that scrolls sideways, to the edges of the screen. */
export function Chips<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: ReadonlyArray<readonly [value: T, text: string]>; onChange(v: T): void; disabled?: boolean }) {
  return (
    <div role="group" aria-label={label} className="-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:none]">
      {options.map(([v, text]) => (
        <button key={v} type="button" disabled={disabled} aria-pressed={v === value} onClick={() => onChange(v)} className={cn(CHOICE, v === value ? "bg-foreground font-semibold text-background" : "bg-card shadow-[inset_0_0_0_1px_var(--border)]")}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** One choice of a few, that shows what is chosen and asks in the drawer: a range, an order. `short`: for the button. */
export function Pick<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: ReadonlyArray<{ value: T; text: string; short?: string }>; onChange(v: T): void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const now = options.find((o) => o.value === value);
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" disabled={disabled} aria-haspopup="dialog" aria-label={`${label}: ${now?.text ?? ""}`} onClick={() => setOpen(true)} className={cn(CHOICE, "bg-card shadow-[inset_0_0_0_1px_var(--border)]")}>
        {now?.short ?? now?.text}
        <ChevronDown size={17} className="text-muted-foreground" />
      </button>
      <PillOver open={open} onClose={close} title={label} size="fit">
        <Group>
          {options.map((o) => (
            <Row
              key={o.value}
              selected={o.value === value}
              onClick={() => {
                if (o.value !== value) onChange(o.value);
                close();
              }}
            >
              {o.text}
            </Row>
          ))}
        </Group>
      </PillOver>
    </>
  );
}
