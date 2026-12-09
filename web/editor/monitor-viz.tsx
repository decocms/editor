// The Monitoring section's charts (Monitor v2, "hero numbers"): count-up numbers, delta chips, sparklines, Core Web
// Vitals gauges and the timeline with release flags. Plain SVG and CSS. Every animation is skipped when the person
// asks for reduced motion (and on the server, so a static render shows the final values).
import { Avatar } from "@decocms/ui/components/avatar.tsx";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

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

const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);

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
    const start = from.current;
    const t0 = performance.now();
    let id = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const now = start + (target - start) * easeOut(k);
      from.current = now;
      setV(now);
      if (k < 1) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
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
  if (Math.abs(d) < 0.005) return { tone: "flat", text: "same" };
  const good = invert ? d < 0 : d > 0;
  return { tone: good ? "good" : "bad", text: `${d > 0 ? "▲" : "▼"} ${kind === "rel" ? `${Math.abs(d * 100).toFixed(d < 0.1 && d > -0.1 ? 1 : 0)}%` : `${Math.abs(d * 100).toFixed(2)} pts`}` };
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

/** The stroke of a path drawn in from start to end (pathLength 1, dash offset 1 → 0). */
function drawStyle(entered: boolean, ms = 1400, delay = 0) {
  return { strokeDasharray: 1, strokeDashoffset: entered ? 0 : 1, transition: `stroke-dashoffset ${ms}ms cubic-bezier(.3,.7,.2,1) ${delay}ms` };
}

/** A clip that reveals its content from left to right (for lines with non-scaling strokes, where a dash offset can't). */
function Reveal({ id, entered, w, h, ms = 1400 }: { id: string; entered: boolean; w: number; h: number; ms?: number }) {
  return (
    <clipPath id={id}>
      <rect x={0} y={-h} width={w} height={h * 3} style={{ transformOrigin: "0 0", transform: `scaleX(${entered ? 1 : 0})`, transition: `transform ${ms}ms cubic-bezier(.3,.7,.2,1)` }} />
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
      <path d={`${line}L${W},${H}L0,${H}Z`} fill={`url(#fade${uid})`} style={{ opacity: entered ? 1 : 0, transition: "opacity 800ms 300ms" }} />
      <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" clipPath={`url(#${clip})`} />
    </svg>
  );
}

export type Band = "good" | "needs work" | "poor";
export const bandOf = (v: number, good: number, poor: number): Band => (v <= good ? "good" : v <= poor ? "needs work" : "poor");
const BAND_COLOR: Record<Band, string> = { good: "var(--success)", "needs work": "var(--warning)", poor: "var(--destructive)" };
const BAND_CHIP: Record<Band, string> = { good: "bg-success/15 text-success", "needs work": "bg-warning/15 text-warning", poor: "bg-destructive/15 text-destructive" };
const BAND_ICON: Record<Band, string> = { good: "✓", "needs work": "!", poor: "✕" };

/** The needle's angle in degrees for `v` on a 0..max semicircle: -90 at 0, +90 at max. */
export const needleDeg = (v: number, max: number) => (Math.min(Math.max(v, 0), max) / max) * 180 - 90;

/** The gauge's frame, shared with its skeleton so loading and loaded take the same space. */
export const GAUGE = {
  S: 200,
  th: 16,
  viewBox: "0 -16 200 162",
  svg: "w-full max-w-48",
  label: "mt-1 flex flex-wrap items-center justify-center gap-1.5 text-sm font-medium text-foreground",
} as const;

/** A gauge while it loads: the empty semicircle track at the gauge's size, and its label row. */
export function GaugeSkeleton() {
  const { S, th } = GAUGE,
    r = S / 2 - th,
    cx = S / 2,
    cy = S / 2 + 4;
  return (
    <div className="flex flex-col items-center" data-skeleton="gauge">
      <svg viewBox={GAUGE.viewBox} className={cn(GAUGE.svg, "animate-pulse")} aria-hidden>
        <path d={`M${cx - r},${cy}A${r},${r} 0 0 1 ${cx + r},${cy}`} stroke="var(--secondary-hover)" strokeWidth={th} strokeLinecap="round" fill="none" />
        <rect x={cx - 40} y={cy + 10} width={80} height={28} rx={6} fill="var(--secondary-hover)" />
      </svg>
      <div className={GAUGE.label}>
        <Skeleton className="h-5 w-24" />
      </div>
    </div>
  );
}

/** A semicircle gauge with the good / needs work / poor bands, its needle running to `value`. */
export function Gauge({ label, value, good, poor, format, tick, children }: { label: string; value: number; good: number; poor: number; format(v: number): string; tick(v: number): string; children?: ReactNode }) {
  const entered = useEntered();
  const shown = useTween(value, 1300);
  const max = poor * 1.5;
  const S = GAUGE.S,
    th = GAUGE.th,
    r = S / 2 - th,
    cx = S / 2,
    cy = S / 2 + 4;
  const ang = (x: number) => Math.PI * (1 - Math.min(x, max) / max);
  const pt = (x: number, rr = r) => [cx + rr * Math.cos(ang(x)), cy - rr * Math.sin(ang(x))] as const;
  const arc = (a: number, b: number) => {
    const [x1, y1] = pt(a),
      [x2, y2] = pt(b);
    return `M${x1},${y1}A${r},${r} 0 0 1 ${x2},${y2}`;
  };
  const band = bandOf(value, good, poor);
  const bands: Array<[number, number, Band]> = [
    [0, good, "good"],
    [good, poor, "needs work"],
    [poor, max, "poor"],
  ];
  return (
    <div className="flex flex-col items-center">
      <svg viewBox={GAUGE.viewBox} className={GAUGE.svg} role="img" aria-label={`${label} ${format(value)}, ${band}`}>
        {bands.map(([a, b, k]) => (
          <path key={k} d={arc(a, b)} stroke={BAND_COLOR[k]} strokeOpacity={0.22} strokeWidth={th} strokeLinecap="round" fill="none" />
        ))}
        {[good, poor].map((x) => {
          const [a, b] = pt(x, r + th / 2 + 2),
            [c, d] = pt(x, r - th / 2 - 2);
          return <line key={x} x1={a} y1={b} x2={c} y2={d} stroke="var(--card)" strokeWidth={2} />;
        })}
        <path d={arc(0, Math.max(value, max * 0.001))} stroke={BAND_COLOR[band]} strokeWidth={th * 0.45} strokeLinecap="round" fill="none" pathLength={1} style={drawStyle(entered, 1300)} />
        <g style={{ transformOrigin: `${cx}px ${cy}px`, transform: `rotate(${entered ? needleDeg(value, max) : -90}deg)`, transition: "transform 1.4s cubic-bezier(.2,.9,.25,1.1)" }}>
          <line x1={cx} y1={cy} x2={cx} y2={cy - r + th} stroke="var(--foreground)" strokeWidth={3} strokeLinecap="round" />
          <circle cx={cx} cy={cy} r={6} fill="var(--foreground)" />
        </g>
        {[good, poor].map((x) => {
          const [a, b] = pt(x, r + th + 6);
          return (
            <text key={x} x={a} y={b} textAnchor="middle" fontSize={10} fill="var(--muted-foreground)">
              {tick(x)}
            </text>
          );
        })}
        <text x={cx} y={cy + 32} textAnchor="middle" fontSize={30} fontWeight={600} fill="var(--foreground)" className="tabular-nums">
          {format(shown)}
        </text>
      </svg>
      <div className={GAUGE.label}>
        {label}
        <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", BAND_CHIP[band])}>
          <span aria-hidden>{BAND_ICON[band]}</span>
          {band}
        </span>
        {children}
      </div>
    </div>
  );
}

/** A bar that grows from 0 to `pct` of its track. */
export function GrowBar({ pct, delay = 0, className }: { pct: number; delay?: number; className?: string }) {
  const entered = useEntered();
  return (
    <div className="relative h-3.5 overflow-hidden rounded bg-muted">
      <div className={cn("absolute inset-y-0 left-0 rounded bg-brand-soft", className)} style={{ width: `${entered ? Math.max(1, Math.min(100, pct)) : 0}%`, transition: `width 1s cubic-bezier(.2,.8,.2,1) ${delay}ms` }} />
    </div>
  );
}

// ---- Timeline ----

export type TimelinePoint = { t: number; requests: number; "2xx": number; "5xx": number; p95Ms: number | null };
/** One release flag: where (ms), what it says (the release message, never a commit hash), who launched it (name,
 * avatar, initials; null when unknown) and the short commit hash, shown only in the card. */
export type Flag = { id: string; atMs: number; label: string; initial: string; author: string | null; image: string | null; hash: string };

/** The flag rows: a flag goes one row down when it starts within `gap` (0..1 of the width) of the last in its row. */
export function flagRows(xs: number[], gap = 0.2): number[] {
  const lastInRow: number[] = [];
  return xs.map((x) => {
    let row = lastInRow.findIndex((l) => x - l >= gap);
    if (row < 0) row = lastInRow.length < 2 ? lastInRow.length : lastInRow.indexOf(Math.min(...lastInRow));
    lastInRow[row] = x;
    return row;
  });
}

/** The timeline: requests as a smoothed area (drawn in from the left), 5xx as a thin smoothed area in its own strip below (its own scale),
 * releases as labelled flags. Hovering the plot shows the bucket; hovering a flag shades `spanMs` before and after
 * it and shows `card(flag)`. */
export function TimelineChart({ points, flags, spanMs, time, fmtN, fmtMs, card }: { points: TimelinePoint[]; flags: Flag[]; spanMs: number; time(ms: number): string; fmtN(v: number): string; fmtMs(v: number | null): string; card(f: Flag): ReactNode }) {
  const entered = useEntered();
  const [hover, setHover] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const uid = useId().replace(/[^\w-]/g, "");
  const clip = "clip" + uid;
  const plot = useRef<HTMLDivElement>(null);
  const step = points.length > 1 ? points[1]!.t - points[0]!.t : 1;
  const t0 = points[0]?.t ?? 0;
  const t1 = (points.at(-1)?.t ?? 0) + step;
  const W = 1000,
    H = 220,
    EH = 48;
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
  const ok = curve(points.map((p) => p["2xx"]), y);
  const e5 = smooth3(bucketAvg(points.map((p) => p["5xx"]), N));
  const emax = Math.max(1e-9, ...e5);
  const errLine = monotonePath(e5.map((v, i) => [xs[i]!, EH - 2 - (v / emax) * (EH - 6)] as const));
  const hasErr = points.some((p) => p["5xx"] > 0);
  const seen = flags.filter((f) => f.atMs >= t0 && f.atMs <= t1).sort((a, b) => a.atMs - b.atMs);
  const rows = flagRows(seen.map((f) => xr(f.atMs)));
  const flagBand = seen.length ? (Math.max(...rows) + 1) * TIMELINE.flagRow + TIMELINE.flagPad : 0;
  const act = seen.find((f) => f.id === active) ?? null;
  const hp = hover == null ? null : points[hover];
  const grid = [0.25, 0.5, 0.75, 1].map((k) => (max / 1.1) * k);
  const onMove = (e: React.PointerEvent) => {
    const r = plot.current?.getBoundingClientRect();
    if (!r || !points.length) return;
    const k = (e.clientX - r.left) / r.width;
    setHover(Math.max(0, Math.min(points.length - 1, Math.floor(k * points.length))));
  };
  return (
    <div className="relative select-none">
      {seen.length > 0 && (
        <div className="relative" style={{ height: flagBand }}>
          {seen.map((f, i) => {
            const x = xr(f.atMs);
            const right = x > 0.72;
            return (
              <button
                key={f.id}
                type="button"
                className={cn(
                  "absolute flex max-w-56 items-center gap-1.5 rounded-lg border py-0.5 pr-2 pl-0.5 text-xs font-medium whitespace-nowrap shadow-xs transition-[opacity,colors] duration-500 motion-reduce:transition-none",
                  active === f.id ? "border-brand-soft bg-brand/20 text-foreground" : "border-border bg-card text-foreground",
                  entered ? "opacity-100" : "opacity-0",
                )}
                style={{ top: rows[i]! * TIMELINE.flagRow, ...(right ? { right: `${(1 - x) * 100}%` } : { left: `${x * 100}%` }), transitionDelay: `${900 + i * 150}ms` }}
                onPointerEnter={() => setActive(f.id)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(f.id)}
                onBlur={() => setActive(null)}
                aria-label={`Release: ${f.label}${f.author ? ` by ${f.author}` : ""}`}
              >
                {f.author ? (
                  <Avatar shape="circle" url={f.image ?? undefined} fallback={f.author} size="2xs" className="size-5 shrink-0" />
                ) : (
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground">{f.initial}</span>
                )}
                <span className="truncate">{f.label}</span>
              </button>
            );
          })}
        </div>
      )}
      <div ref={plot} className="relative" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn(TIMELINE.chart, "overflow-visible")} role="img" aria-label="Requests over time">
          <defs>
            <Fade id={"area" + uid} color="var(--brand-soft)" top={0.35} />
            <Fade id={"err" + uid} color="var(--destructive)" top={0.3} />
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
          <path d={area} fill={`url(#area${uid})`} style={{ opacity: entered ? 1 : 0, transition: "opacity 900ms 400ms" }} />
          <path d={ok} fill="none" stroke="var(--success)" strokeWidth={2} strokeDasharray="1 5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" style={{ opacity: entered ? 1 : 0, transition: "opacity 900ms 600ms" }} />
          <Reveal id={clip} entered={entered} w={W} h={H} />
          <path d={line} fill="none" stroke="var(--brand-soft)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" clipPath={`url(#${clip})`} />
          {seen.map((f) => (
            <line key={f.id} x1={xr(f.atMs) * W} x2={xr(f.atMs) * W} y1={-flagBand} y2={H} stroke="var(--foreground)" strokeOpacity={active === f.id ? 0.9 : 0.45} strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          ))}
          {hp && <line x1={mid(hp)} x2={mid(hp)} y1={0} y2={H} stroke="var(--foreground)" strokeOpacity={0.4} vectorEffect="non-scaling-stroke" />}
        </svg>
        {grid.map((v) => (
          <span key={v} className="pointer-events-none absolute left-1 -translate-y-full text-[10px] text-muted-foreground tabular-nums" style={{ top: `${(y(v) / H) * 100}%` }}>
            {fmtN(v)}
          </span>
        ))}
        <svg viewBox={`0 0 ${W} ${EH}`} preserveAspectRatio="none" className={TIMELINE.strip} role="img" aria-label="5xx errors over time">
          <line x1={0} x2={W} y1={EH} y2={EH} stroke="var(--border)" strokeOpacity={0.6} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
          {hasErr && (
            <g style={{ opacity: entered ? 1 : 0, transition: "opacity 900ms 500ms" }}>
              <path d={`${errLine}L${xn},${EH}L${x0},${EH}Z`} fill={`url(#err${uid})`} />
              <path d={errLine} fill="none" stroke="var(--destructive)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </g>
          )}
          {hp && <line x1={mid(hp)} x2={mid(hp)} y1={0} y2={EH} stroke="var(--foreground)" strokeOpacity={0.4} vectorEffect="non-scaling-stroke" />}
        </svg>
        {hp && (
          <div className="pointer-events-none absolute top-2 z-10 min-w-40 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md" style={xr(hp.t) > 0.6 ? { right: `${(1 - xr(hp.t)) * 100 + 1}%` } : { left: `${xr(hp.t + step) * 100 + 1}%` }}>
            <p className="font-medium">{time(hp.t)}</p>
            <p>Requests <b className="font-medium tabular-nums">{fmtN(hp.requests)}</b></p>
            <p>2xx <b className="font-medium tabular-nums">{hp.requests ? ((hp["2xx"] / hp.requests) * 100).toFixed(1) : "–"}%</b></p>
            <p>5xx <b className="font-medium tabular-nums">{fmtN(hp["5xx"])}</b></p>
            <p>Latency p95 <b className="font-medium tabular-nums">{fmtMs(hp.p95Ms)}</b></p>
          </div>
        )}
        {act && (
          <div className="pointer-events-none absolute top-2 z-20 w-72 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-md" style={xr(act.atMs) > 0.55 ? { right: `${(1 - xr(act.atMs)) * 100 + 1}%` } : { left: `${xr(act.atMs) * 100 + 1}%` }}>
            {card(act)}
          </div>
        )}
      </div>
      <TimelineLegend start={points[0] && time(points[0].t)} end={points.at(-1) && time(points.at(-1)!.t)} />
    </div>
  );
}

/** The frame of the timeline, shared with its skeleton: flag row (per row), chart, 5xx strip. */
export const TIMELINE = { flagRow: 30, flagPad: 6, chart: "h-56 w-full", strip: "mt-2 h-10 w-full" } as const;

function TimelineLegend({ start, end }: { start: ReactNode; end: ReactNode }) {
  return (
    <div className="mt-1 flex items-center justify-between gap-3 text-[11px] text-muted-foreground tabular-nums">
      <span>{start}</span>
      <span className="flex items-center gap-3">
        <Legend swatch="h-0.5 w-3 rounded-full bg-brand-soft">Requests</Legend>
        <Legend swatch="h-0 w-3 border-t-2 border-dotted border-success">2xx</Legend>
        <Legend swatch="h-0.5 w-3 rounded-full bg-destructive">5xx (own scale)</Legend>
      </span>
      <span>{end}</span>
    </div>
  );
}

/** The timeline while it loads: one row of release flags, the chart, the 5xx strip and the legend, at their sizes. */
export function TimelineSkeleton() {
  const time = <Skeleton className="inline-block h-3 w-10 align-middle" />;
  return (
    <div className="relative" data-skeleton="timeline">
      <div className="relative" style={{ height: TIMELINE.flagRow + TIMELINE.flagPad }}>
        <Skeleton className="absolute top-0 left-[38%] h-[26px] w-48 rounded-lg" />
      </div>
      <Skeleton className={TIMELINE.chart} />
      <Skeleton className={TIMELINE.strip} />
      <TimelineLegend start={time} end={time} />
    </div>
  );
}

const Legend = ({ swatch, children }: { swatch: string; children: ReactNode }) => (
  <span className="flex items-center gap-1">
    <span className={cn("inline-block", swatch)} />
    {children}
  </span>
);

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

const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (t: number) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });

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
      <div className="flex h-24 items-end gap-px" role="img" aria-label={`Events over time: ${fmtN(sum)} total${peak.total ? `, peak ${fmtN(peak.total)} at ${bucketRange(peak.t, step)}` : ""}`} onPointerLeave={() => setHover(null)}>
        {bars.map((b, i) => (
          <div key={b.t} className={cn("flex flex-1 flex-col-reverse", hover === i && "opacity-80")} style={{ height: "100%" }} onPointerEnter={() => setHover(i)}>
            {b.counts.map((c) => c.n > 0 && <div key={c.level} className={LEVEL_BG[c.level]} style={{ height: `${(c.n / max) * 100}%` }} />)}
          </div>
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
              Total <b className="font-medium tabular-nums">{fmtN(hb.total)}</b>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
