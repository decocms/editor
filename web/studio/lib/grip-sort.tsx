// OURS (deco Editor): how a list is put in another order on a phone. Each row has a grip: a finger on it lifts the row at
// once, and the rest of the row keeps the tap and the swipe. dnd-kit does this on desktop. It is not used here because
// the pill grows while the row is dragged (web/editor/pill.tsx): all the rows move, with no scroll to tell dnd-kit so.
import { useT } from "@/i18n/use-t.ts";
import { cn } from "@decocms/ui/lib/utils.ts";
import { GripVertical } from "lucide-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

/** What is around the lists of a phone. */
export interface SortHost {
  /** A row is up: the height is the drag's. */
  hold(): void;
  /** Makes room for more rows. False: there is no more room. */
  grow(px: number): boolean;
  release(grew: boolean): void;
}
/** Null: not a phone. The lists use dnd-kit. */
const HostContext = createContext<SortHost | null>(null);
export const SortHostProvider = HostContext.Provider;
export const useSortHost = () => useContext(HostContext);

/** How near an edge the finger is when the list goes on by itself, and for how far it must have gone that way. */
const EDGE = 64;
const MEANT = 12;
const MOVE_MS = 200;
const DROP_MS = 180;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const calm = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Where a row of `from` goes when its top is at `at`: past the middle of a row, it takes that row's place. */
export function dropIndex(tops: readonly number[], sizes: readonly number[], from: number, at: number): number {
  const low = at + sizes[from]!;
  let to = from;
  for (let j = 0; j < tops.length; j++) {
    const middle = tops[j]! + sizes[j]! / 2;
    if (j < from && at < middle) return j;
    if (j > from && low > middle) to = j;
  }
  return to;
}

/** Whether `after` has the items of `before` in the same places. An item can have other content (someone's edit). */
export function samePlaces(before: readonly unknown[], after: readonly unknown[]): boolean {
  if (before.length !== after.length) return false;
  const changed = before.flatMap((x, i) => (x === after[i] ? [] : [i]));
  const now = changed.map((i) => JSON.stringify(after[i]));
  return changed.every((i, k) => {
    const mine = JSON.stringify(before[i]);
    return mine === now[k] || !now.includes(mine);
  });
}

interface Drag {
  pointer: number;
  from: number;
  to: number;
  rows: HTMLElement[];
  tops: number[];
  sizes: number[];
  /** Between two rows. */
  gap: number;
  scroller: HTMLElement | null;
  y: number;
  startY: number;
  /** From the row's top to the finger. */
  grab: number;
  /** The row's top in the list. */
  at: number;
  grew: boolean;
  frame: number;
  /** The one that holds the height. The phone layout can go before the drag ends. */
  host: SortHost | null;
}

export interface GripSort {
  list: RefObject<HTMLElement | null>;
  /** The row that is up. */
  lifted: number | null;
  grip(index: number): ReactNode;
  move(from: number, to: number): void;
  /** What a screen reader says. Put it next to the list. */
  status: ReactNode;
}

/** `list` is the element whose children with `data-sort-row` are the rows, one for each of `items`. */
export function useGripSort({
  items,
  nameOf,
  onMove,
  onLift,
}: {
  items: readonly unknown[];
  nameOf(index: number): string;
  onMove(from: number, to: number): void;
  /** Before the row goes up: closes what is open in the rows. */
  onLift?(): void;
}): GripSort {
  const t = useT();
  const host = useSortHost();
  const list = useRef<HTMLElement | null>(null);
  const [lifted, setLifted] = useState<number | null>(null);
  const [said, setSaid] = useState("");
  const drag = useRef<Drag | null>(null);
  /** The row comes down: only its look waits for this. */
  const drop = useRef<ReturnType<typeof setTimeout>>(undefined);
  const live = useRef({ items, nameOf, onMove, host });
  const rowsOf = () => [...(list.current?.querySelectorAll<HTMLElement>(":scope > [data-sort-row]") ?? [])];
  const say = (index: number, at: number, count: number) => setSaid(t("pill.position", { name: live.current.nameOf(index), at: at + 1, count }));

  const clear = (d: Drag) => {
    cancelAnimationFrame(d.frame);
    for (const r of d.rows) r.style.transition = r.style.transform = "";
    drag.current = null;
    d.host?.release(d.grew);
  };

  // The list changed under the finger. With the items in the same places the drag goes on; else the places that it
  // knows are not the list's any more, and it ends with no move. It ends too when the phone layout goes (a turn).
  useLayoutEffect(() => {
    const before = live.current.items;
    live.current = { items, nameOf, onMove, host };
    const d = drag.current;
    if (!d || (host && (before === items || samePlaces(before, items)))) return;
    clear(d);
    setLifted(null);
    setSaid(t("pill.moveStopped"));
  });
  useLayoutEffect(
    () => () => {
      clearTimeout(drop.current);
      if (drag.current) clear(drag.current);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const place = (d: Drag) => {
    const box = list.current!.getBoundingClientRect();
    const view = d.scroller?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
    const size = d.sizes[d.from]!;
    const inView = Math.max(view.top + 3, Math.min(view.bottom - size - 3, d.y - d.grab)) - box.top;
    d.at = Math.max(-8, Math.min(box.height - size + 8, inView));
    d.rows[d.from]!.style.transform = `translateY(${d.at - d.tops[d.from]!}px) scale(1.02)`;
    const to = dropIndex(d.tops, d.sizes, d.from, d.at);
    if (to === d.to) return;
    d.to = to;
    const step = size + d.gap;
    d.rows.forEach((r, j) => {
      if (j !== d.from) r.style.transform = j > d.from && j <= to ? `translateY(${-step}px)` : j < d.from && j >= to ? `translateY(${step}px)` : "";
    });
    say(d.from, to, d.rows.length);
  };

  /** At the foot the panel grows first: the rows come up as they do in a scroll. Then the list scrolls. */
  const follow = (d: Drag) => {
    const view = d.scroller?.getBoundingClientRect();
    if (view && d.scroller) {
      const box = list.current!.getBoundingClientRect();
      // On a small phone two rows and a half are in sight: the next row is not at the edge.
      const edge = Math.min(EDGE, view.height * 0.2);
      const speed = (near: number) => 1.5 + 5.5 * Math.min(1, near / edge) ** 1.5;
      const down = d.y - (view.bottom - edge);
      const up = view.top + edge - d.y;
      if (down > 0 && d.y > d.startY + MEANT && box.bottom > view.bottom - 4) {
        if (live.current.host?.grow(speed(down))) d.grew = true;
        else d.scroller.scrollTop += speed(down);
      } else if (up > 0 && d.y < d.startY - MEANT && box.top < view.top + 4) d.scroller.scrollTop -= speed(up);
    }
    place(d);
    d.frame = requestAnimationFrame(() => follow(d));
  };

  const lift = (e: PointerEvent<HTMLElement>, index: number) => {
    if (e.button !== 0 || !e.isPrimary || drag.current || e.currentTarget.matches(":disabled")) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    clearTimeout(drop.current);
    flushSync(() => {
      onLift?.();
      setLifted(index);
    });
    const rows = rowsOf();
    const row = rows[index];
    if (!row || !list.current) return setLifted(null);
    const box = list.current.getBoundingClientRect();
    const rects = rows.map((r) => r.getBoundingClientRect());
    // What was open above the row is closed: the row comes to the finger.
    const grab = Math.max(8, Math.min(rects[index]!.height - 8, e.clientY - rects[index]!.top));
    const d: Drag = {
      pointer: e.pointerId,
      from: index,
      to: index,
      rows,
      tops: rects.map((r) => r.top - box.top),
      sizes: rects.map((r) => r.height),
      gap: rects.length > 1 ? Math.max(0, rects[1]!.top - rects[0]!.bottom) : 0,
      scroller: scrollerOf(list.current),
      y: e.clientY,
      startY: e.clientY,
      grab,
      at: 0,
      grew: false,
      frame: 0,
      host,
    };
    drag.current = d;
    if (!calm()) rows.forEach((r, j) => j !== index && (r.style.transition = `transform ${MOVE_MS}ms ${EASE}`));
    host?.hold();
    navigator.vibrate?.(10);
    say(index, index, rows.length);
    follow(d);
  };

  /** The move is saved now, not after the row came down: a tap, another drag or a turn of the phone cannot lose it. */
  const settle = (cancel: boolean) => {
    const d = drag.current;
    if (!d) return;
    const { from } = d;
    const to = cancel ? from : d.to;
    const topsNow = () => rowsOf().map((r) => r.getBoundingClientRect().top);
    // What each row looks like now, in the new order.
    const before = topsNow();
    before.splice(to, 0, ...before.splice(from, 1));
    clear(d);
    flushSync(() => {
      setLifted(to);
      if (to !== from) live.current.onMove(from, to);
    });
    if (calm()) return setLifted(null);
    const after = topsNow();
    rowsOf().forEach((r, k) => {
      const way = (before[k] ?? 0) - (after[k] ?? 0);
      if (Math.abs(way) >= 1) r.animate?.([{ transform: `translateY(${way}px)` }, { transform: "none" }], { duration: DROP_MS, easing: EASE });
    });
    drop.current = setTimeout(() => setLifted(null), DROP_MS);
  };

  const move = (from: number, to: number) => {
    if (drag.current || to < 0 || to >= live.current.items.length) return;
    const name = live.current.nameOf(from);
    flushSync(() => {
      live.current.onMove(from, to);
      setSaid(t("pill.position", { name, at: to + 1, count: live.current.items.length }));
    });
  };

  // Escape puts the row back, and does not close the panel too.
  useLayoutEffect(() => {
    if (lifted === null) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      settle(true);
    };
    // The grip is not in the document any more: no `pointerup` comes to it.
    const onLost = (e: globalThis.PointerEvent) => void (drag.current?.pointer === e.pointerId && settle(true));
    addEventListener("keydown", onKey, true);
    addEventListener("lostpointercapture", onLost, true);
    return () => {
      removeEventListener("keydown", onKey, true);
      removeEventListener("lostpointercapture", onLost, true);
    };
  }, [lifted]); // eslint-disable-line react-hooks/exhaustive-deps

  const grip = (index: number) => (
    <button
      type="button"
      data-sort-grip
      aria-label={t("pill.move", { name: nameOf(index) })}
      aria-description={t("pill.moveHow")}
      onPointerDown={(e) => lift(e, index)}
      onPointerMove={(e) => {
        if (drag.current?.pointer === e.pointerId) drag.current.y = e.clientY;
      }}
      onPointerUp={(e) => drag.current?.pointer === e.pointerId && settle(false)}
      onPointerCancel={(e) => drag.current?.pointer === e.pointerId && settle(true)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e: KeyboardEvent) => {
        e.stopPropagation();
        const to = e.key === "ArrowUp" ? index - 1 : e.key === "ArrowDown" ? index + 1 : null;
        if (to === null) return;
        e.preventDefault();
        if (to < 0 || to >= items.length) return;
        move(index, to);
        const row = rowsOf()[to];
        row?.scrollIntoView?.({ block: "nearest" });
        row?.querySelector<HTMLElement>("[data-sort-grip]")?.focus({ preventScroll: true });
      }}
      className={cn(
        "flex w-11 shrink-0 touch-none items-center justify-center self-stretch text-muted-foreground select-none [-webkit-touch-callout:none] focus-ring disabled:invisible",
        lifted === index ? "cursor-grabbing" : "cursor-grab",
      )}
    >
      <GripVertical aria-hidden className="size-4.5" />
    </button>
  );

  return { list, lifted, grip, move, status: <p role="status" className="sr-only">{said}</p> };
}

/** What the lifted row looks like over the others. */
export const LIFTED_ROW = "relative z-10 rounded-2xl bg-card shadow-[0_12px_30px_rgb(20_40_40/0.24),0_0_0_1px_var(--border)] dark:shadow-[0_14px_34px_rgb(0_0_0/0.65),0_0_0_1px_var(--border)]";

function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return null;
}
