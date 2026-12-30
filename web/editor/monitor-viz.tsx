// The Monitoring section's charts (Monitor v2, "hero numbers"): count-up numbers, delta chips, sparklines, Core Web
// Vitals gauges and the timeline with release flags. Plain SVG, animated with `motion`. Every animation is skipped
// when the person asks for reduced motion (and on the server, so a static render shows the final values).
import { localeTag, decimal, tr, trn } from "@/i18n/use-t.ts";
import { PersonAvatar } from "../avatars.tsx";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { animate, AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PillOver } from "./pill";

const reducedNow = () => typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** True when animations must not run: the person asked for reduced motion, or there is no window. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(reducedNow);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const q = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(q.matches);
    q.addEventListener?.("change", on);
    return () => q.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

/** False on the first frame, true after it (true at once with reduced motion): the switch for CSS transitions. */
export function useEntered(): boolean {
  const reduced = useReducedMotion();
  const [entered, setEntered] = useState(reduced);
  useEffect(() => {
    if (reduced) return setEntered(true);
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)));
    return () => cancelAnimationFrame(id);
  }, [reduced]);
  return entered || reduced;
}


/** A number that runs from its last value (0 at first) to `target` in `ms` (at once with reduced motion). */
export function useTween(target: number, ms = 1100): number {
  const reduced = useReducedMotion();
  const [v, setV] = useState(() => (reduced ? target : 0));
  const from = useRef(v);
  useEffect(() => {
    if (reduced || !Number.isFinite(target)) {
      from.current = target;
      return setV(target);
    }
    const controls = animate(from.current, target, {
      duration: ms / 1000,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (now) => {
        from.current = now;
        setV(now);
      },
    });
    return () => controls.stop();
  }, [target, ms, reduced]);
  return reduced ? target : v;
}

/** Splits "648k" / "1.21 s" / "1.1%" into the number and its unit, so the unit can be smaller. */
export function splitUnit(s: string): [string, string] {
  const m = /^(.*?\d)\s*([^\d\s.,]+)$/.exec(s);
  return m ? [m[1]!, m[2]!] : [s, ""];
}

/** A number that counts up to `value`, printed by `format`, with its unit smaller. */
export function CountUp({ value, format, className }: { value: number; format(v: number): string; className?: string }) {
  const v = useTween(value);
  const [num, unit] = splitUnit(format(v));
  return (
    <span className={cn("tabular-nums", className)} aria-label={format(value)}>
      {num}
      {unit && <span className="ml-0.5 text-[0.45em] font-semibold text-muted-foreground">{unit}</span>}
    </span>
  );
}

export type Tone = "good" | "bad" | "flat";
const CHIP = { good: "success", bad: "destructive", flat: "secondary" } as const;

/** The change from `before` to `now` as a chip: relative (%) or in percentage points; green when it is better. */
export function deltaOf(now: number | null, before: number | null, kind: "rel" | "pts", invert = false): { tone: Tone; text: string } | null {
  if (now == null || before == null || (kind === "rel" && before === 0)) return null;
  const d = kind === "rel" ? (now - before) / before : now - before;
  if (Math.abs(d) < 0.005) return { tone: "flat", text: tr("monitor.same") };
  const good = invert ? d < 0 : d > 0;
  return { tone: good ? "good" : "bad", text: `${d > 0 ? "▲" : "▼"} ${kind === "rel" ? `${decimal(Math.abs(d * 100), d < 0.1 && d > -0.1 ? 1 : 0)}%` : tr("monitor.pts", { points: decimal(Math.abs(d * 100), 2) })}` };
}

export function DeltaChip({ now, before, kind, invert, className }: { now: number | null; before: number | null; kind: "rel" | "pts"; invert?: boolean; className?: string }) {
  const d = deltaOf(now, before, kind, invert);
  if (!d) return null;
  return (
    <Badge size="sm" variant={CHIP[d.tone]} className={cn("tabular-nums whitespace-nowrap", className)}>
      {d.text}
    </Badge>
  );
}

/** A clip that reveals its content from left to right (for lines with non-scaling strokes, where a dash offset can't). */
function Reveal({ id, entered, w, h, ms = 1400 }: { id: string; entered: boolean; w: number; h: number; ms?: number }) {
  return (
    <clipPath id={id}>
      <motion.rect x={0} y={-h} width={w} height={h * 3} style={{ originX: 0, originY: 0 }} initial={false} animate={{ scaleX: entered ? 1 : 0 }} transition={{ duration: ms / 1000, ease: [0.3, 0.7, 0.2, 1] }} />
    </clipPath>
  );
}

// ---- Smoothing (display only: tooltips always read the raw buckets) ----

type Pt = readonly [number, number];

/** Averages `values` into at most `n` equal buckets (order kept); fewer values than `n` come back as they are. */
export function bucketAvg(values: number[], n: number): number[] {
  if (values.length <= n || n < 1) return values.slice();
  const out: number[] = [];
  for (let b = 0; b < n; b++) {
    const a = Math.floor((b * values.length) / n),
      z = Math.floor(((b + 1) * values.length) / n);
    let sum = 0;
    for (let i = a; i < z; i++) sum += values[i]!;
    out.push(sum / Math.max(1, z - a));
  }
  return out;
}

/** A centred 3-point moving average (the ends average with their one neighbour). */
export function smooth3(values: number[]): number[] {
  return values.map((v, i) => {
    const a = values[i - 1],
      b = values[i + 1];
    const ns = [v, ...(a == null ? [] : [a]), ...(b == null ? [] : [b])];
    return ns.reduce((x, y) => x + y, 0) / ns.length;
  });
}

/** An SVG path through `pts` with monotone cubic interpolation in x (d3's monotoneX: never overshoots the data). */
export function monotonePath(pts: readonly Pt[]): string {
  const n = pts.length;
  if (!n) return "";
  const f = (v: number) => (Math.round(v * 10) / 10).toString();
  if (n < 3) return "M" + pts.map(([x, y]) => `${f(x)},${f(y)}`).join("L");
  const d: number[] = [],
    m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((pts[i + 1]![1] - pts[i]![1]) / (pts[i + 1]![0] - pts[i]![0] || 1));
  m[0] = d[0]!;
  m[n - 1] = d[n - 2]!;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / d[i]!,
      b = m[i + 1]! / d[i]!,
      h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * d[i]!;
      m[i + 1] = t * b * d[i]!;
    }
  }
  let s = `M${f(pts[0]![0])},${f(pts[0]![1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i]!,
      [x1, y1] = pts[i + 1]!,
      dx = (x1 - x0) / 3;
    s += `C${f(x0 + dx)},${f(y0 + m[i]! * dx)} ${f(x1 - dx)},${f(y1 - m[i + 1]! * dx)} ${f(x1)},${f(y1)}`;
  }
  return s;
}

/** A soft vertical gradient (color at `top` opacity → transparent) for the fill under an area. */
const Fade = ({ id, color, top }: { id: string; color: string; top: number }) => (
  <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stopColor={color} stopOpacity={top} />
    <stop offset="100%" stopColor={color} stopOpacity={0} />
  </linearGradient>
);

/** A small line of `values` (nulls skipped) that draws in, with a faint area under it. */
export function Sparkline({ values, color = "var(--brand-soft)", className }: { values: Array<number | null>; color?: string; className?: string }) {
  const entered = useEntered();
  const uid = useId().replace(/[^\w-]/g, "");
  const clip = "clip" + uid;
  const nums = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (nums.length < 2) return null;
  const W = 160,
    H = 36;
  const shown = smooth3(bucketAvg(nums, 20));
  const lo = Math.min(...shown),
    hi = Math.max(...shown);
  const pts = shown.map((v, i) => [(i / (shown.length - 1)) * W, H - 3 - ((v - lo) / (hi - lo || 1)) * (H - 6)] as const);
  const line = monotonePath(pts);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn("h-9 w-full", className)} aria-hidden>
      <defs>
        <Fade id={"fade" + uid} color={color} top={0.22} />
        <Reveal id={clip} entered={entered} w={W} h={H} />
      </defs>
      <motion.path d={`${line}L${W},${H}L0,${H}Z`} fill={`url(#fade${uid})`} initial={false} animate={{ opacity: entered ? 1 : 0 }} transition={{ duration: 0.8, delay: 0.3 }} />
      <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" clipPath={`url(#${clip})`} />
    </svg>
  );
}

export type Band = "good" | "needs work" | "poor";
export const bandOf = (v: number, good: number, poor: number): Band => (v <= good ? "good" : v <= poor ? "needs work" : "poor");
/** The band in the interface's language. */
export const bandLabel = (b: Band): string => tr(b === "good" ? "monitor.bandGood" : b === "poor" ? "monitor.poor" : "monitor.needsWork");
export const BAND_CHIP: Record<Band, string> = { good: "bg-success/15 text-success-text", "needs work": "bg-warning/15 text-warning-text", poor: "bg-destructive/15 text-destructive-text" };

/** A bar that grows from 0 to `pct` of its track. */
export function GrowBar({ pct, delay = 0, className }: { pct: number; delay?: number; className?: string }) {
  const entered = useEntered();
  return (
    <div className="relative h-3.5 overflow-hidden rounded bg-muted">
      <motion.div className={cn("absolute inset-y-0 left-0 rounded bg-brand-soft", className)} initial={false} animate={{ width: `${entered ? Math.max(1, Math.min(100, pct)) : 0}%` }} transition={{ duration: 1, ease: [0.2, 0.8, 0.2, 1], delay: delay / 1000 }} />
    </div>
  );
}

/** Bars side by side on one track (shares of a whole, e.g. devices), each growing from 0 to its `pct`. */
export function StackBar({ parts }: { parts: Array<{ key: string; pct: number; className: string }> }) {
  const entered = useEntered();
  return (
    <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
      {parts.map((p, i) => (
        <motion.div key={p.key} className={cn("h-full", p.className)} initial={false} animate={{ width: `${entered ? Math.max(0, Math.min(100, p.pct)) : 0}%` }} transition={{ duration: 1, ease: [0.2, 0.8, 0.2, 1], delay: i * 0.09 }} />
      ))}
    </div>
  );
}

/** Where a value sits on a gauge (0..1): the poor threshold at 2/3 of the arc, capped at the end. */
export const gaugeShare = (v: number, poor: number) => Math.max(0, Math.min(1, v / (poor * 1.5)));

const RING = { c: 40, r: 32, a0: Math.PI * 0.75, sweep: Math.PI * 1.5 } as const;
const ringAt = (share: number, r: number = RING.r) => [RING.c + r * Math.cos(RING.a0 + RING.sweep * share), RING.c + r * Math.sin(RING.a0 + RING.sweep * share)] as const;
const ringArc = (share: number) => {
  const [x0, y0] = ringAt(0),
    [x1, y1] = ringAt(share);
  return `M${x0.toFixed(2)},${y0.toFixed(2)}A${RING.r},${RING.r} 0 ${RING.sweep * share > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
};
const BAND_STROKE: Record<Band, string> = { good: "var(--success)", "needs work": "var(--warning)", poor: "var(--destructive)" };

/** A 270° ring with the value's arc drawn in (its band's color), ticks at the good and poor thresholds and the value
 * counting up in the middle. */
export function RingGauge({ value, good, poor, format, className }: { value: number; good: number; poor: number; format(v: number): string; className?: string }) {
  const entered = useEntered();
  const reduced = useReducedMotion();
  const band = bandOf(value, good, poor);
  const tick = (v: number, color: string) => {
    const s = gaugeShare(v, poor);
    const [x0, y0] = ringAt(s, RING.r - 7),
      [x1, y1] = ringAt(s, RING.r + 7);
    return <line x1={x0} y1={y0} x2={x1} y2={y1} stroke={color} strokeWidth={2} strokeLinecap="round" />;
  };
  return (
    <div className={cn("relative size-20 shrink-0", className)}>
      <svg viewBox="0 0 80 80" className="size-20" aria-hidden>
        <path d={ringArc(1)} fill="none" stroke="var(--muted)" strokeWidth={8} strokeLinecap="round" />
        <motion.path d={ringArc(Math.max(0.005, gaugeShare(value, poor)))} fill="none" stroke={BAND_STROKE[band]} strokeWidth={8} strokeLinecap="round" initial={false} animate={{ pathLength: entered ? 1 : 0 }} transition={reduced ? { duration: 0 } : { duration: 1.2, ease: [0.16, 1, 0.3, 1] }} />
        {tick(good, "var(--success)")}
        {tick(poor, "var(--destructive)")}
      </svg>
      <span className="absolute inset-0 grid place-items-center">
        <CountUp value={value} format={format} className="text-sm leading-none font-semibold" />
      </span>
    </div>
  );
}

// ---- Timeline ----

/** The error kinds stacked under the requests: 5xx and 4xx from the request metric, loader and section from error logs. */
export const ERROR_KINDS = [
  { key: "5xx", label: "5xx", color: "var(--destructive)" },
  { key: "4xx", label: "4xx", color: "var(--warning)" },
  { key: "loader", label: "loader", color: "var(--chart-1)" },
  { key: "section", label: "section", color: "var(--chart-4)" },
] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number]["key"];

export type TimelinePoint = { t: number; requests: number; "2xx": number; "5xx": number; "4xx"?: number; loader?: number; section?: number; p95Ms: number | null };
/** One release flag: where (ms), what it says (the release message, never a commit hash), who launched it (name,
 * avatar, initials; null when unknown), the short commit hash (card only) and how many changes it carried (null when
 * the release data has no count). */
export type Flag = { id: string; atMs: number; label: string; initial: string; author: string | null; image: string | null; hash: string; changes?: number | null };

/** Flags whose markers would overlap: consecutive x (0..1, sorted) closer than `gap` join one cluster, placed at its
 * first flag. Returns the indexes of each cluster. */
export function flagClusters(xs: number[], gap = 0.04): number[][] {
  const out: number[][] = [];
  let last = -Infinity;
  xs.forEach((x, i) => {
    if (out.length && x - last < gap) out.at(-1)!.push(i);
    else out.push([i]);
    last = x;
  });
  return out;
}

/** Where the markers sit, as a share of the chart's height. */
export const MARKER_TOP = 0.4;

/** The author's avatar, or initials on a muted circle when the release has no named author. */
function FlagFace({ f, className }: { f: Flag; className?: string }) {
  return f.author ? (
    <PersonAvatar image={f.image} name={f.author} size="2xs" className={cn("size-5 shrink-0", className)} />
  ) : (
    <span className={cn("grid size-5 shrink-0 place-items-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground", className)}>{f.initial}</span>
  );
}

/** A compact release marker: avatar plus the number of changes, the full name and author in `aria-label`/the card. */
function FlagMarker({ f, active, onActive, className, ...motionProps }: { f: Flag; active: boolean; onActive(id: string | null): void; className?: string } & React.ComponentProps<typeof motion.button>) {
  return (
    <motion.button
      type="button"
      className={cn("flex items-center gap-1 rounded-full border p-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums shadow-xs", f.changes != null && "pr-1.5", active ? "border-brand-soft bg-brand/20 text-foreground" : "border-border bg-card text-foreground", className)}
      onPointerEnter={() => onActive(f.id)}
      onPointerLeave={() => onActive(null)}
      onFocus={() => onActive(f.id)}
      onBlur={() => onActive(null)}
      aria-label={[`${tr("monitor.releaseFlag", { label: f.label })}${f.author ? ` ${tr("monitor.releaseBy", { author: f.author })}` : ""}`, f.changes != null && trn("monitor.changeCount", f.changes)].filter(Boolean).join(", ")}
      {...motionProps}
    >
      <FlagFace f={f} />
      {f.changes != null && <span>{f.changes}</span>}
    </motion.button>
  );
}

/** Round marks for an axis of whole things from 0 to `max`: at most 4, and never less than 1 apart. */
export function roundTicks(max: number): number[] {
  if (!(max >= 1)) return [];
  const power = Math.max(1, 10 ** Math.floor(Math.log10(max / 4)));
  const step = [1, 2, power === 1 ? 3 : 2.5, 5, 10].map((m) => m * power).find((s) => max / s <= 4)!;
  return Array.from({ length: Math.floor(max / step + 1e-9) }, (_, i) => (i + 1) * step);
}
/** "2,0k" → "2k". */
const roundLabel = (s: string) => s.replace(/[.,]0(?=\D|$)/, "");

/** The timeline: requests as a smoothed area (drawn in from the left), the error kinds as
 * stacked bars at the bottom on their own scale (legend toggles them), releases as dashed lines with a compact marker
 * (avatar + changes) mid-chart; markers that would overlap cluster into a "+N" badge that stacks them on hover.
 * Hovering the plot shows the bucket; hovering a marker shades `spanMs` before and after it and shows `card(flag)`.
 * `kinds` lists the error kinds that have data (others are left out of the bars and the legend).
 * `phone`: the numbers of the axis have a column of their own (over the plot, the line went through them), a finger on
 * the plot shows its bucket until a tap somewhere else, and a release opens in the drawer. Only the 5xx show at first:
 * the 4xx are so many more that a peak of 5xx is lost among them. */
export function TimelineChart({ points, flags, spanMs, time, fmtN, fmtMs, card, kinds = ["5xx"], phone = false }: { points: TimelinePoint[]; flags: Flag[]; spanMs: number; time(ms: number): string; fmtN(v: number): string; fmtMs(v: number | null): string; card(f: Flag): ReactNode; kinds?: readonly ErrorKind[]; phone?: boolean }) {
  const entered = useEntered();
  const reduced = useReducedMotion();
  const [hover, setHover] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [off, setOff] = useState<ReadonlySet<ErrorKind>>(() => new Set(phone ? kinds.filter((k) => k !== "5xx") : []));
  const [flagsOpen, setFlagsOpen] = useState<Flag[] | null>(null);
  const uid = useId().replace(/[^\w-]/g, "");
  const clip = "clip" + uid;
  const plot = useRef<HTMLDivElement>(null);
  const step = points.length > 1 ? points[1]!.t - points[0]!.t : 1;
  const t0 = points[0]?.t ?? 0;
  const t1 = (points.at(-1)?.t ?? 0) + step;
  const W = 1000,
    H = 240;
  const EH = H * 0.32;
  const xr = (t: number) => (t - t0) / Math.max(1, t1 - t0);
  const max = Math.max(1, ...points.map((p) => p.requests)) * 1.1;
  const y = (v: number) => H - (v / max) * H;
  const mid = (p: TimelinePoint) => xr(p.t + step / 2) * W;
  // Display series: at most 56 bucket averages, lightly smoothed, drawn as monotone curves.
  const N = 56;
  const xs = bucketAvg(points.map(mid), N);
  const curve = (vals: number[], yf: (v: number) => number) => monotonePath(smooth3(bucketAvg(vals, N)).map((v, i) => [xs[i]!, yf(v)] as const));
  const line = curve(points.map((p) => p.requests), y);
  const x0 = xs[0] ?? 0,
    xn = xs.at(-1) ?? 0;
  const area = `${line}L${xn},${H}L${x0},${H}Z`;
  const shownKinds = ERROR_KINDS.filter((k) => kinds.includes(k.key));
  const on = shownKinds.filter((k) => !off.has(k.key));
  const errOf = (p: TimelinePoint, k: ErrorKind) => Number(p[k] ?? 0) || 0;
  const emax = Math.max(1, ...points.map((p) => on.reduce((s, k) => s + errOf(p, k.key), 0)));
  const bw = W / Math.max(1, points.length);
  const seen = flags.filter((f) => f.atMs >= t0 && f.atMs <= t1).sort((a, b) => a.atMs - b.atMs);
  const clusters = flagClusters(seen.map((f) => xr(f.atMs))).map((ix) => ix.map((i) => seen[i]!));
  const act = seen.find((f) => f.id === active) ?? null;
  const hp = hover == null ? null : points[hover];
  const grid = phone ? roundTicks(max / 1.1) : [0.25, 0.5, 0.75, 1].map((k) => (max / 1.1) * k);
  const onMove = (e: React.PointerEvent) => {
    const r = plot.current?.getBoundingClientRect();
    if (!r || !points.length) return;
    const k = (e.clientX - r.left) / r.width;
    setHover(Math.max(0, Math.min(points.length - 1, Math.floor(k * points.length))));
  };
  // A finger that leaves the plot leaves the numbers there, to be read.
  useEffect(() => {
    if (!phone || hover == null) return;
    const away = (e: PointerEvent) => !plot.current?.contains(e.target as Node) && setHover(null);
    addEventListener("pointerdown", away);
    return () => removeEventListener("pointerdown", away);
  }, [phone, hover == null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setHover(null), [points]);
  const flagButton = useRef<HTMLElement | null>(null);
  const toggle = (k: ErrorKind) =>
    setOff((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  return (
    <div className="relative select-none">
      <div ref={plot} className={cn("relative", phone && "ml-9 touch-pan-y")} onPointerDown={phone ? onMove : undefined} onPointerMove={onMove} onPointerLeave={(e) => !(phone && e.pointerType === "touch") && setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn(TIMELINE.chart, phone && TIMELINE.phoneChart, "overflow-visible")} role="img" aria-label={tr("monitor.requestsAndErrorsOverTime")}>
          <defs>
            <Fade id={"area" + uid} color="var(--brand-soft)" top={0.35} />
          </defs>
          {grid.map((v) => (
            <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeOpacity={0.6} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
          ))}
          {act && (
            <>
              <rect x={xr(act.atMs - spanMs) * W} y={0} width={(spanMs / (t1 - t0)) * W} height={H} fill="var(--muted-foreground)" opacity={0.12} />
              <rect x={xr(act.atMs) * W} y={0} width={(spanMs / (t1 - t0)) * W} height={H} fill="var(--brand)" opacity={0.25} />
            </>
          )}
          <motion.path d={area} fill={`url(#area${uid})`} initial={false} animate={{ opacity: entered ? 1 : 0 }} transition={{ duration: 0.9, delay: 0.4 }} />
          <g data-errors="">
            {points.map((p, i) => {
              let top = H;
              return on.map((k, j) => {
                const v = errOf(p, k.key);
                if (v <= 0) return null;
                const h = (v / emax) * EH;
                top -= h;
                return (
                  <motion.rect
                    key={`${p.t}-${k.key}`}
                    x={i * bw + bw * 0.2}
                    y={top}
                    width={bw * 0.6}
                    height={h}
                    rx={1.5}
                    fill={k.color}
                    opacity={0.85}
                    style={{ originY: 1 }}
                    initial={false}
                    animate={{ scaleY: entered ? 1 : 0 }}
                    transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 22, delay: 0.3 + Math.min(i * 0.004, 0.4) + j * 0.02 }}
                  />
                );
              });
            })}
          </g>
          <Reveal id={clip} entered={entered} w={W} h={H} />
          <path d={line} fill="none" stroke="var(--brand-soft)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" clipPath={`url(#${clip})`} />
          {seen.map((f) => (
            <line key={f.id} x1={xr(f.atMs) * W} x2={xr(f.atMs) * W} y1={0} y2={H} stroke="var(--foreground)" strokeOpacity={active === f.id ? 0.9 : 0.45} strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          ))}
          {hp && <line x1={mid(hp)} x2={mid(hp)} y1={0} y2={H} stroke="var(--foreground)" strokeOpacity={0.4} vectorEffect="non-scaling-stroke" />}
        </svg>
        {grid.map((v) => (
          <span key={v} className={cn("pointer-events-none absolute text-muted-foreground tabular-nums", phone ? "right-full mr-2 -translate-y-1/2 text-xs leading-4" : "left-1 -translate-y-full text-[10px]")} style={{ top: `${(y(v) / H) * 100}%` }}>
            {phone ? roundLabel(fmtN(v)) : fmtN(v)}
          </span>
        ))}
        {clusters.map((group, ci) => {
          const first = group[0]!;
          const x = xr(first.atMs);
          const right = x > 0.85;
          const pos = { top: `${MARKER_TOP * 100}%`, ...(right ? { right: `${(1 - x) * 100}%` } : { left: `${x * 100}%` }) };
          const appear = { initial: false as const, animate: { opacity: entered ? 1 : 0, scale: entered ? 1 : 0.9 }, transition: reduced ? { duration: 0 } : { type: "spring" as const, stiffness: 320, damping: 20, delay: 0.8 + ci * 0.15 } };
          if (phone)
            return (
              <motion.button
                key={first.id}
                type="button"
                aria-haspopup="dialog"
                aria-label={group.length === 1 ? tr("monitor.releaseFlag", { label: first.label }) : tr("monitor.releases", { count: group.length, labels: group.map((f) => f.label).join("; ") })}
                className={cn("absolute z-10 flex size-11 -translate-y-1/2 items-center justify-center rounded-full focus-ring", right ? "translate-x-1/2" : "-translate-x-1/2")}
                style={pos}
                onPointerDown={(e: React.PointerEvent) => e.stopPropagation()}
                onClick={(e: React.MouseEvent<HTMLElement>) => {
                  flagButton.current = e.currentTarget;
                  setHover(null);
                  setFlagsOpen(group);
                }}
              >
                <span className="flex items-center rounded-full border border-border bg-card p-0.5 text-[11px] font-medium text-foreground tabular-nums shadow-xs">
                  <FlagFace f={first} />
                  {group.length > 1 && <span className="px-1">+{group.length - 1}</span>}
                </span>
              </motion.button>
            );
          if (group.length === 1) return <FlagMarker key={first.id} f={first} active={active === first.id} onActive={setActive} className={cn("absolute z-10 -translate-y-1/2", !right && "-translate-x-1/2")} style={pos} {...appear} />;
          const key = group.map((f) => f.id).join();
          const isOpen = open === key;
          return (
            <motion.div
              key={key}
              data-cluster={group.length}
              className={cn("absolute z-10 -translate-y-1/2", !right && "-translate-x-1/2", isOpen && "z-30")}
              style={pos}
              {...appear}
              onPointerEnter={() => setOpen(key)}
              onPointerLeave={() => {
                setOpen(null);
                setActive(null);
              }}
              onFocus={() => setOpen(key)}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(null);
              }}
            >
              <button type="button" aria-expanded={isOpen} aria-label={tr("monitor.releases", { count: group.length, labels: group.map((f) => f.label).join("; ") })} className="flex items-center rounded-full border border-border bg-card p-0.5 pr-1.5 text-[11px] font-medium text-foreground tabular-nums shadow-xs">
                <FlagFace f={first} />
                <FlagFace f={group[1]!} className="-ml-2 ring-2 ring-card" />
                <span className="ml-1">+{group.length - 1}</span>
              </button>
              <AnimatePresence>
                {isOpen && (
                  <motion.div className={cn("absolute top-full flex flex-col gap-1 pt-1", right ? "right-0 items-end" : "left-1/2 -translate-x-1/2 items-center")} initial={reduced ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -4 }} transition={{ type: "spring", stiffness: 420, damping: 30 }}>
                    {group.map((f, i) => (
                      <FlagMarker key={f.id} f={f} active={active === f.id} onActive={setActive} initial={reduced ? false : { opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 28, delay: i * 0.03 }} />
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          );
        })}
        {hp && !act && (
          <div className="pointer-events-none absolute top-2 z-20 min-w-40 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md" style={xr(hp.t) > 0.6 ? { right: `${(1 - xr(hp.t)) * 100 + 1}%` } : { left: `${xr(hp.t + step) * 100 + 1}%` }}>
            <p className="font-medium">{time(hp.t)}</p>
            <p>
              {tr("monitor.requests")} <b className="font-medium tabular-nums">{fmtN(hp.requests)}</b>
            </p>
            <p>
              2xx <b className="font-medium tabular-nums">{hp.requests ? decimal((hp["2xx"] / hp.requests) * 100, 1) : "–"}%</b>
            </p>
            {shownKinds.map((k) => (
              <p key={k.key}>
                {k.label} <b className="font-medium tabular-nums">{fmtN(errOf(hp, k.key))}</b>
              </p>
            ))}
            <p>
              {tr("monitor.latencyP95")} <b className="font-medium tabular-nums">{fmtMs(hp.p95Ms)}</b>
            </p>
          </div>
        )}
        {act && (
          <div className="pointer-events-none absolute top-2 z-20 w-72 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-md" style={xr(act.atMs) > 0.55 ? { right: `${(1 - xr(act.atMs)) * 100 + 1}%` } : { left: `${xr(act.atMs) * 100 + 1}%` }}>
            {card(act)}
          </div>
        )}
      </div>
      {phone && (
        <PillOver
          open={!!flagsOpen}
          title={flagsOpen && flagsOpen.length > 1 ? tr("monitor.releasesTitle") : tr("monitor.releaseTitle")}
          onClose={() => {
            setFlagsOpen(null);
            setTimeout(() => flagButton.current?.focus({ preventScroll: true }));
          }}
        >
          <ul className="flex flex-col divide-y divide-border px-1 text-[15px] leading-[21px]">
            {(flagsOpen ?? []).map((f) => (
              <li key={f.id} className="py-3 first:pt-1">
                {card(f)}
              </li>
            ))}
          </ul>
        </PillOver>
      )}
      <TimelineLegend phone={phone} start={points[0] && time(points[0].t)} end={points.at(-1) && (phone && Date.now() < t1 + step ? tr("monitor.now") : time(points.at(-1)!.t))} kinds={shownKinds.map((k) => ({ ...k, on: !off.has(k.key), toggle: () => toggle(k.key) }))} />
    </div>
  );
}

/** The frame of the timeline, shared with its skeleton. */
export const TIMELINE = { chart: "h-60 w-full", phoneChart: "h-44", legend: "mt-1 flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted-foreground tabular-nums" } as const;

type LegendKind = { key: string; label: string; color: string; on: boolean; toggle(): void };

function TimelineLegend({ start, end, kinds, phone }: { start: ReactNode; end: ReactNode; kinds: LegendKind[]; phone?: boolean }) {
  if (phone)
    return (
      <>
        <div className="flex justify-between pt-1.5 pl-9 text-xs leading-4 text-muted-foreground tabular-nums">
          <span>{start}</span>
          <span>{end}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 text-[13px] text-muted-foreground">
          <Legend swatch="mr-0.5 size-2.5 rounded-xs bg-brand-soft">{tr("monitor.requests")}</Legend>
          {kinds.map((k) => (
            <button key={k.key} type="button" aria-pressed={k.on} onClick={k.toggle} className={cn("-mx-1.5 inline-flex h-11 items-center gap-1.5 rounded-lg px-1.5 focus-ring", !k.on && "line-through")}>
              <span className="size-2.5 rounded-xs" style={k.on ? { background: k.color } : { boxShadow: `inset 0 0 0 1.5px ${k.color}` }} />
              {tr("monitor.errorsKind", { kind: k.label })}
            </button>
          ))}
        </div>
        <p className="text-[13px] leading-[18px] text-muted-foreground">{tr("monitor.errorsOwnScale")}</p>
      </>
    );
  return (
    <div className={TIMELINE.legend}>
      <span>{start}</span>
      <span className="flex flex-wrap items-center gap-3">
        <Legend swatch="h-0.5 w-3 rounded-full bg-brand-soft">{tr("monitor.requests")}</Legend>
        {kinds.map((k) => (
          <button key={k.key} type="button" aria-pressed={k.on} onClick={k.toggle} className={cn("flex items-center gap-1 rounded px-1 hover:bg-accent", !k.on && "opacity-40")}>
            <span className="inline-block size-2.5 rounded-xs" style={{ background: k.color }} />
            {k.label}
          </button>
        ))}
      </span>
      <span>{end}</span>
    </div>
  );
}

/** The timeline while it loads: the chart and the legend, at their sizes. */
export function TimelineSkeleton({ phone = false }: { phone?: boolean }) {
  const time = <Skeleton className="inline-block h-3 w-10 align-middle" />;
  const kinds = phone ? ["5xx", "4xx"].map((key) => ({ key, label: key, color: "var(--muted-foreground)", on: key === "5xx", toggle: () => {} })) : [];
  return (
    <div className="relative" data-skeleton="timeline" inert={phone || undefined}>
      <Skeleton className={cn(TIMELINE.chart, phone && cn(TIMELINE.phoneChart, "ml-9 w-auto"))} />
      <TimelineLegend phone={phone} start={time} end={time} kinds={kinds} />
    </div>
  );
}

const Legend = ({ swatch, children }: { swatch: string; children: ReactNode }) => (
  <span className="flex items-center gap-1">
    <span className={cn("inline-block", swatch)} />
    {children}
  </span>
);

/** A number that counts up to `value` when it changes (the runtime's instances, the error groups' counts). */
export function BigNumber({ value, className }: { value: number; className?: string }) {
  const v = useTween(value, 900);
  return (
    <span className={cn("tabular-nums", className)} aria-label={String(value)}>
      {Math.round(v)}
    </span>
  );
}

/** A small requests line with error bars under it (the page detail's chart). */
export function MiniCombo({ requests, errors, className }: { requests: number[]; errors: number[]; className?: string }) {
  const entered = useEntered();
  const reduced = useReducedMotion();
  const uid = useId().replace(/[^\w-]/g, "");
  const W = 400,
    H = 80;
  if (requests.length < 2) return null;
  const n = requests.length,
    bw = W / n,
    mx = Math.max(1, ...requests),
    em = Math.max(1, ...errors);
  const line = monotonePath(requests.map((v, i) => [(i + 0.5) * bw, H - (v / mx) * H * 0.95] as const));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn("h-20 w-full", className)} role="img" aria-label={tr("monitor.requestsAnd5xxOverTime")}>
      <defs>
        <Reveal id={"mc" + uid} entered={entered} w={W} h={H} />
      </defs>
      {errors.map((e, i) =>
        e > 0 ? (
          <motion.rect key={i} x={i * bw + bw * 0.2} y={H - (e / em) * H * 0.4} width={bw * 0.6} height={(e / em) * H * 0.4} rx={1} fill="var(--destructive)" opacity={0.8} style={{ originY: 1 }} initial={false} animate={{ scaleY: entered ? 1 : 0 }} transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 22, delay: 0.2 + i * 0.01 }} />
        ) : null,
      )}
      <path d={line} fill="none" stroke="var(--brand-soft)" strokeWidth={2} vectorEffect="non-scaling-stroke" clipPath={`url(#mc${uid})`} />
    </svg>
  );
}

// --- Logs tab: severity filter, stacked histogram, time axis ---------------------------------------------------------

export const LOG_LEVELS = ["error", "warn", "info", "ok", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type LevelBucket = { t: number | string } & Partial<Record<LogLevel, number>>;

/** Only the events whose level and kind are selected (an empty selection means every one, as on the server). */
export function filterEvents<E extends { level: string; kind: string }>(events: readonly E[], levels: readonly string[], kinds: readonly string[]): E[] {
  return events.filter((e) => (!levels.length || levels.includes(e.level)) && (!kinds.length || kinds.includes(e.kind)));
}

/** Rows the Logs list shows at a time; Studio's page (100) is larger, so most "Load more" clicks need no request. */
export const LOGS_VISIBLE_STEP = 25;

/**
 * What "Load more" does: reveal the next {@link LOGS_VISIBLE_STEP} rows, and fetch Studio's next page only when the
 * rows already loaded are used up (fewer than the new count) and there is a cursor to fetch with.
 */
export function revealMore(shown: number, loaded: number, hasCursor: boolean): { shown: number; fetch: boolean } {
  const next = shown + LOGS_VISIBLE_STEP;
  return { shown: next, fetch: hasCursor && loaded < next };
}

/** Each bucket's counts for the selected levels only (in {@link LOG_LEVELS} order), and their total. */
export function levelBars(hist: readonly LevelBucket[], levels: readonly string[]): Array<{ t: number; counts: Array<{ level: LogLevel; n: number }>; total: number }> {
  const sel = LOG_LEVELS.filter((l) => !levels.length || levels.includes(l));
  return hist.map((h) => {
    const counts = sel.map((level) => ({ level, n: Number(h[level] ?? 0) || 0 }));
    return { t: new Date(h.t).getTime(), counts, total: counts.reduce((s, c) => s + c.n, 0) };
  });
}

const MIN = 60_000;
const TICK_STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].map((m) => m * MIN);

/** Tick marks on local clock boundaries (whole hours when the window is long enough) in [t0, t1], at most `max` of them. */
export function timeTicks(t0: number, t1: number, max = 8): number[] {
  if (!(t1 > t0)) return [];
  const step = TICK_STEPS.find((s) => (t1 - t0) / s <= max) ?? TICK_STEPS.at(-1)!;
  const g = Math.min(step, 60 * MIN) / MIN; // walk granularity, in local wall-clock minutes (DST-safe)
  const d = new Date(t0);
  d.setSeconds(0, 0);
  d.setMinutes(Math.floor(d.getMinutes() / g) * g);
  const out: number[] = [];
  for (; d.getTime() <= t1; d.setMinutes(d.getMinutes() + g)) {
    const m = d.getHours() * 60 + d.getMinutes();
    if (d.getTime() >= t0 && m % Math.min(step / MIN, 1440) === 0) out.push(d.getTime());
  }
  return out;
}

const hm = (t: number) => new Date(t).toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" });
const day = (t: number) => new Date(t).toLocaleDateString(localeTag(), { month: "short", day: "numeric" });

/** A tick's label: the local time, with the date at midnight (and on every tick of a multi-day window). */
export function tickLabel(t: number, spanMs: number): string {
  const d = new Date(t);
  if (spanMs > 2 * 1440 * MIN) return d.getHours() === 0 && d.getMinutes() === 0 ? day(t) : `${day(t)} ${hm(t)}`;
  return d.getHours() === 0 && d.getMinutes() === 0 ? day(t) : hm(t);
}

/** The bucket's range, local time: "Dec 9, 14:00 – 14:15". */
export function bucketRange(t: number, stepMs: number): string {
  const end = t + stepMs;
  return `${day(t)}, ${hm(t)} – ${day(end) === day(t) ? "" : `${day(end)}, `}${hm(end)}`;
}

const LEVEL_BG: Record<LogLevel, string> = { error: "bg-destructive", warn: "bg-warning", info: "bg-muted-foreground/40", ok: "bg-muted-foreground/40", debug: "bg-muted-foreground/40" };

/** The Logs tab's events-over-time bars: stacked by the selected levels, hour ticks below, the bucket on hover. */
export function LogsHistogram({ hist, levels, stepMs, fmtN }: { hist: readonly LevelBucket[]; levels: readonly string[]; stepMs?: number; fmtN(v: number): string }) {
  const [hover, setHover] = useState<number | null>(null);
  const entered = useEntered();
  const bars = levelBars(hist, levels);
  if (!bars.length) return null;
  const step = stepMs ?? (bars.length > 1 ? bars[1]!.t - bars[0]!.t : 60_000);
  const t0 = bars[0]!.t;
  const t1 = bars.at(-1)!.t + step;
  const max = Math.max(1, ...bars.map((b) => b.total));
  const ticks = timeTicks(t0, t1);
  const x = (t: number) => ((t - t0) / (t1 - t0)) * 100;
  const hb = hover == null ? null : bars[hover];
  const sum = bars.reduce((n, b) => n + b.total, 0);
  const peak = bars.reduce((m, b) => (b.total > m.total ? b : m), bars[0]!);
  return (
    <div className="relative">
      <div className="flex h-24 items-end gap-px" role="img" aria-label={[tr("monitor.eventsOverTime", { total: fmtN(sum) }), peak.total > 0 && tr("monitor.eventsPeak", { count: fmtN(peak.total), when: bucketRange(peak.t, step) })].filter(Boolean).join(", ")} onPointerLeave={() => setHover(null)}>
        {bars.map((b, i) => (
          <motion.div key={b.t} className={cn("flex flex-1 flex-col-reverse", hover === i && "opacity-80")} style={{ height: "100%", originY: 1 }} initial={false} animate={{ scaleY: entered ? 1 : 0 }} transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1], delay: Math.min(i * 0.008, 0.4) }} onPointerEnter={() => setHover(i)}>
            {b.counts.map((c) => c.n > 0 && <div key={c.level} className={LEVEL_BG[c.level]} style={{ height: `${(c.n / max) * 100}%` }} />)}
          </motion.div>
        ))}
      </div>
      <div className="relative h-4 border-t border-border" aria-hidden>
        {ticks.map((t) => (
          <span key={t} className="absolute top-0 flex -translate-x-1/2 flex-col items-center text-[10px] text-muted-foreground tabular-nums whitespace-nowrap" style={{ left: `${x(t)}%` }}>
            <span className="h-1 w-px bg-border" />
            {tickLabel(t, t1 - t0)}
          </span>
        ))}
      </div>
      {hb && (
        <div className="pointer-events-none absolute bottom-full z-10 mb-1 min-w-36 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md" style={x(hb.t) > 60 ? { right: `${100 - x(hb.t + step)}%` } : { left: `${x(hb.t)}%` }}>
          <p className="font-medium">{bucketRange(hb.t, step)}</p>
          {hb.counts.map((c) => (
            <p key={c.level} className="flex items-center justify-between gap-3 capitalize">
              <span className="flex items-center gap-1.5">
                <span className={cn("size-2 rounded-xs", LEVEL_BG[c.level])} />
                {c.level}
              </span>
              <b className="font-medium tabular-nums">{fmtN(c.n)}</b>
            </p>
          ))}
          {hb.counts.length > 1 && (
            <p className="mt-1 flex justify-between gap-3 border-t border-border pt-1">
              {tr("monitor.total")} <b className="font-medium tabular-nums">{fmtN(hb.total)}</b>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
