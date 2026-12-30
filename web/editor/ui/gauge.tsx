// The share of an experiment on a phone: a half circle that the thumb turns. The colour is who sees the variant, grey is
// who sees the original. It is one slider for the keyboard and a screen reader. Only the white knob turns it: a finger that
// scrolls over the arc changes nothing, and a tap on the arc jumps there.
import { cn } from "@decocms/ui/lib/utils.ts";
import { Minus, Plus } from "@untitledui/icons";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";
import { tr } from "@/i18n/use-t.ts";

/** Where the knob holds a little. */
export const SNAPS = [0, 10, 25, 50, 75, 100] as const;
const HOLD = 1.6;

/** The share under a finger that took the knob at `from` when it was at `value`. The knob does not jump to the finger, and
 * the ends of the arc are always 0 and 100, wherever on the knob the finger is. */
export function carried(p: number, from: number, value: number): number {
  if (p <= 0) return 0;
  if (p >= 100) return 100;
  return p < from ? (p * value) / from : 100 - ((100 - p) * (100 - value)) / (100 - from);
}
/** A typed share, as a whole number from 0 to 100; null when it is not a number. "7,5" is 8. */
export function parseShare(text: string): number | null {
  const t = text.trim().replace(/\s*%$/, "").replace(",", ".");
  return /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? Math.round(clamp(Number(t))) : null;
}
// The drawing: 300 by 166, the centre at 150,146.
const W = 300;
const H = 166;
const CX = 150;
const CY = 146;
const R = 124;
const ARC = `M${CX - R} ${CY}A${R} ${R} 0 0 1 ${CX + R} ${CY}`;
const clamp = (v: number) => Math.max(0, Math.min(100, v));

/** The share at a point of the drawing, not rounded; null near the centre and under it, where a small move would be a big
 * change. */
export function shareAt(x: number, y: number): number | null {
  const dx = x - CX;
  const dy = CY - y;
  if (Math.hypot(dx, dy) < 56 || (dy < 0 && Math.abs(dx) < 70)) return null;
  return dy < 0 ? (dx < 0 ? 0 : 100) : (1 - Math.atan2(dy, dx) / Math.PI) * 100;
}
/** A turned knob: whole numbers, and it holds at the snaps. */
export const turned = (v: number): number => SNAPS.find((s) => Math.abs(s - v) <= HOLD) ?? Math.round(clamp(v));
/** A tap on the arc: a snap near it, or the nearest 5. */
export const tapped = (v: number): number => SNAPS.find((s) => Math.abs(s - v) <= 4) ?? Math.round(clamp(v) / 5) * 5;

const KEYS: Record<string, (v: number) => number> = {
  ArrowRight: (v) => v + 1,
  ArrowUp: (v) => v + 1,
  ArrowLeft: (v) => v - 1,
  ArrowDown: (v) => v - 1,
  PageUp: (v) => v + 10,
  PageDown: (v) => v - 10,
  Home: () => 0,
  End: () => 100,
};

/** `onChange` runs when the finger lets go, not for each step. */
export function Gauge({ value, onChange, label, disabled }: { value: number; onChange(v: number): void; label: string; disabled?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const turn = useRef<{ id: number; x: number; y: number; from: number; v: number; on: boolean } | null>(null);
  const number = useRef<HTMLButtonElement>(null);
  const v = held ?? value;

  const set = (to: number) => {
    const next = Math.round(clamp(to));
    if (next !== value && !disabled) onChange(next);
  };
  const at = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return shareAt(((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H);
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || !e.isPrimary || turn.current) return;
    const p = at(e);
    turn.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: p ?? value, v: value, on: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent) => {
    const t = turn.current;
    if (!t || e.pointerId !== t.id) return;
    if (!t.on && Math.hypot(e.clientX - t.x, e.clientY - t.y) < 6) return;
    t.on = true;
    const p = at(e);
    const next = p === null ? t.v : turned(carried(p, t.from, value));
    if (next !== t.v && (SNAPS as readonly number[]).includes(next)) navigator.vibrate?.(8);
    t.v = next;
    setHeld(next);
  };
  const up = (keep: boolean) => (e: ReactPointerEvent) => {
    const t = turn.current;
    if (!t || e.pointerId !== t.id) return;
    turn.current = null;
    setHeld(null);
    if (keep && t.on) set(t.v);
  };
  const tap = (e: ReactMouseEvent) => {
    const p = at(e);
    if (p !== null) set(tapped(p));
  };
  /** The number is a field while it is typed. `keep` false: Escape. */
  const typed = (keep: boolean, back: boolean) => {
    if (typing === null) return;
    const n = parseShare(typing);
    setTyping(null);
    if (keep && n !== null) set(n);
    if (back) setTimeout(() => number.current?.focus({ preventScroll: true }));
  };

  const still = held !== null ? "" : "transition-[rotate,stroke-dasharray] duration-220 ease-out motion-reduce:transition-none";
  const NUMBER = "absolute top-[38%] left-1/2 h-[35%] min-h-11 w-[46%] -translate-x-1/2 rounded-[14px] p-0 text-center text-[15.4cqw] leading-none font-bold tracking-[-0.03em] tabular-nums";
  const step = (by: number, text: string, Icon: typeof Plus) => (
    <button type="button" aria-label={text} disabled={disabled || v + by < 0 || v + by > 100} onClick={() => set(value + by)} className="flex size-12 items-center justify-center rounded-full bg-foreground/7 active:bg-foreground/14 disabled:opacity-35 focus-ring">
      <Icon size={20} />
    </button>
  );
  const side = (name: string, share: number, dot: string, className?: string) => (
    <div className={className}>
      <p className="text-sm whitespace-nowrap text-muted-foreground">
        <span aria-hidden className={cn("mr-1.5 inline-block size-2.5 rounded-full", dot)} />
        {name}
      </p>
      <p className="text-[19px] leading-[25px] font-semibold tabular-nums">{share}%</p>
    </div>
  );
  return (
    <div className="select-none">
      <div ref={box} className="@container relative mx-auto mt-1 aspect-[300/166] w-full max-w-75">
        <svg viewBox={`0 0 ${W} ${H}`} aria-hidden className="block size-full overflow-visible fill-none">
          <path d={ARC} strokeWidth={24} className="stroke-share-rest" />
          <path d={ARC} strokeWidth={24} pathLength={100} strokeDasharray={`${v} 200`} className={cn("stroke-share", still)} />
          {SNAPS.map((s) => {
            const a = Math.PI * (1 - s / 100);
            return <circle key={s} cx={CX + 103 * Math.cos(a)} cy={CY - 103 * Math.sin(a)} r={2} className={s === v ? "fill-foreground" : "fill-foreground/35"} />;
          })}
          {!disabled && <path data-arc d={ARC} strokeWidth={52} onClick={tap} className="cursor-pointer stroke-transparent [pointer-events:stroke]" />}
        </svg>
        {typing !== null ? (
          <input
            autoFocus
            inputMode="numeric"
            enterKeyHint="done"
            autoComplete="off"
            maxLength={6}
            aria-label={label}
            value={typing}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setTyping(e.target.value)}
            onBlur={() => typed(true, false)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== "Escape") return;
              // Escape ends the typing, not the drawer.
              e.preventDefault();
              e.stopPropagation();
              typed(e.key === "Enter", true);
            }}
            className={cn(NUMBER, "bg-foreground/7 text-[15.4cqw]! outline-none select-text")}
          />
        ) : (
          <button ref={number} type="button" disabled={disabled} aria-label={tr("rules.typeTheShare", { share: v })} onClick={() => setTyping(String(v))} className={cn(NUMBER, "active:bg-muted focus-ring")}>
            {v}%
          </button>
        )}
        <p aria-hidden className="pointer-events-none absolute inset-x-0 top-3/4 text-center text-sm leading-5 text-muted-foreground">
          {v === 0 ? tr("rules.off") : v === 100 ? tr("rules.everyoneSeesIt") : tr("rules.ofTheVisitors")}
        </p>
        <div className={cn("pointer-events-none absolute inset-x-0 h-0", still)} style={{ top: `${(CY / H) * 100}%`, rotate: `${v * 1.8}deg` }}>
          <div
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={v}
            aria-valuetext={v === 0 ? tr("rules.nobodySeesIt") : v === 100 ? tr("rules.everyoneSeesIt") : tr("rules.shareText", { share: v, rest: 100 - v })}
            aria-disabled={disabled || undefined}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up(true)}
            onPointerCancel={up(false)}
            onKeyDown={(e) => {
              const key = KEYS[e.key];
              if (!key || disabled) return;
              e.preventDefault();
              set(key(value));
            }}
            className={cn("pointer-events-auto absolute top-0 -mt-7 -ml-7 flex size-14 touch-none items-center justify-center rounded-full focus-ring", disabled ? "hidden" : "cursor-grab active:cursor-grabbing")}
            style={{ left: `${((CX - R) / W) * 100}%` }}
          >
            <span className={cn("size-8.5 rounded-full bg-white shadow-[0_2px_7px_rgb(0_0_0/0.4),0_0_0_0.5px_rgb(0_0_0/0.25)] transition-shadow", held !== null && "shadow-[0_2px_7px_rgb(0_0_0/0.4),0_0_0_7px_color-mix(in_srgb,var(--share)_26%,transparent)]")} />
          </div>
        </div>
      </div>
      <div className="mx-auto mt-2.5 grid max-w-84 grid-cols-[minmax(0,1fr)_48px_48px_minmax(0,1fr)] items-center gap-2">
        {side(tr("rules.variant"), v, "bg-share")}
        {step(-1, tr("rules.less"), Minus)}
        {step(1, tr("rules.more"), Plus)}
        {side(tr("rules.original"), 100 - v, "bg-share-rest", "text-right")}
      </div>
    </div>
  );
}

/** The same share, small, beside its number in a list. */
export function ShareRing({ value }: { value: number }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className="size-8 shrink-0 fill-none">
      <circle cx={16} cy={16} r={12.5} strokeWidth={6} className="stroke-share-rest" />
      {value > 0 && <circle cx={16} cy={16} r={12.5} strokeWidth={6} pathLength={100} strokeDasharray={`${value} 100`} transform="rotate(-90 16 16)" className="stroke-share" />}
    </svg>
  );
}
