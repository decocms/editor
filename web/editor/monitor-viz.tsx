// The Monitoring section's charts (Monitor v2, "hero numbers"): count-up numbers, delta chips, sparklines, Core Web
// Vitals gauges and the timeline with release flags. Plain SVG and CSS. Every animation is skipped when the person
// asks for reduced motion (and on the server, so a static render shows the final values).
import { Badge } from "@decocms/ui/components/badge.tsx";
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

/** A small line of `values` (nulls skipped) that draws in, with a faint area under it. */
export function Sparkline({ values, color = "var(--brand-soft)", className }: { values: Array<number | null>; color?: string; className?: string }) {
  const entered = useEntered();
  const clip = "clip" + useId().replace(/[^\w-]/g, "");
  const nums = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (nums.length < 2) return null;
  const W = 160,
    H = 36;
  const lo = Math.min(...nums),
    hi = Math.max(...nums);
  const pts = values.map((v, i) => (v == null || !Number.isFinite(v) ? null : [(i / (values.length - 1)) * W, H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4)] as const)).filter((p) => p != null);
  const line = "M" + pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={cn("h-9 w-full", className)} aria-hidden>
      <path d={`${line}L${pts.at(-1)![0]},${H}L${pts[0]![0]},${H}Z`} fill={color} style={{ opacity: entered ? 0.08 : 0, transition: "opacity 800ms 300ms" }} />
      <Reveal id={clip} entered={entered} w={W} h={H} />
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

/** A semicircle gauge with the good / needs work / poor bands, its needle running to `value`. */
export function Gauge({ label, value, good, poor, format, tick, children }: { label: string; value: number; good: number; poor: number; format(v: number): string; tick(v: number): string; children?: ReactNode }) {
  const entered = useEntered();
  const shown = useTween(value, 1300);
  const max = poor * 1.5;
  const S = 200,
    th = 16,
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
      <svg viewBox={`0 -16 ${S} ${S / 2 + th + 46}`} className="w-full max-w-48" role="img" aria-label={`${label} ${format(value)}, ${band}`}>
        {bands.map(([a, b, k]) => (
          <path key={k} d={arc(a, b)} stroke={BAND_COLOR[k]} strokeOpacity={0.22} strokeWidth={th} fill="none" />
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
      <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5 text-sm font-medium text-foreground">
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
/** One release flag: where (ms), what it says (the release message, never a commit hash), who (an initial). */
export type Flag = { id: string; atMs: number; label: string; initial: string; author: string | null };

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

/** The timeline: requests as an area (drawn in from the left), 5xx as bars in their own strip below (its own scale),
 * releases as labelled flags. Hovering the plot shows the bucket; hovering a flag shades `spanMs` before and after
 * it and shows `card(flag)`. */
export function TimelineChart({ points, flags, spanMs, time, fmtN, fmtMs, card }: { points: TimelinePoint[]; flags: Flag[]; spanMs: number; time(ms: number): string; fmtN(v: number): string; fmtMs(v: number | null): string; card(f: Flag): ReactNode }) {
  const entered = useEntered();
  const [hover, setHover] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const clip = "clip" + useId().replace(/[^\w-]/g, "");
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
  const line = "M" + points.map((p) => `${mid(p).toFixed(1)},${y(p.requests).toFixed(1)}`).join("L");
  const area = `${line}L${mid(points.at(-1)!)},${H}L${mid(points[0]!)},${H}Z`;
  const ok = "M" + points.map((p) => `${mid(p).toFixed(1)},${y(p["2xx"]).toFixed(1)}`).join("L");
  const emax = Math.max(1, ...points.map((p) => p["5xx"]));
  const bw = (step / Math.max(1, t1 - t0)) * W;
  const seen = flags.filter((f) => f.atMs >= t0 && f.atMs <= t1).sort((a, b) => a.atMs - b.atMs);
  const rows = flagRows(seen.map((f) => xr(f.atMs)));
  const flagBand = seen.length ? (Math.max(...rows) + 1) * 30 + 6 : 0;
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
                style={{ top: rows[i]! * 30, ...(right ? { right: `${(1 - x) * 100}%` } : { left: `${x * 100}%` }), transitionDelay: `${900 + i * 150}ms` }}
                onPointerEnter={() => setActive(f.id)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(f.id)}
                onBlur={() => setActive(null)}
                aria-label={`Release: ${f.label}${f.author ? ` by ${f.author}` : ""}`}
              >
                <span className={cn("grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-semibold bg-brand text-brand-foreground")}>{f.initial}</span>
                <span className="truncate">{f.label}</span>
              </button>
            );
          })}
        </div>
      )}
      <div ref={plot} className="relative" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-56 w-full overflow-visible" role="img" aria-label="Requests over time">
          {grid.map((v) => (
            <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
          ))}
          {act && (
            <>
              <rect x={xr(act.atMs - spanMs) * W} y={0} width={(spanMs / (t1 - t0)) * W} height={H} fill="var(--muted-foreground)" opacity={0.12} />
              <rect x={xr(act.atMs) * W} y={0} width={(spanMs / (t1 - t0)) * W} height={H} fill="var(--brand)" opacity={0.25} />
            </>
          )}
          <path d={area} fill="var(--brand)" style={{ opacity: entered ? 0.25 : 0, transition: "opacity 900ms 400ms" }} />
          <path d={ok} fill="none" stroke="var(--success)" strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" style={{ opacity: entered ? 1 : 0, transition: "opacity 900ms 600ms" }} />
          <Reveal id={clip} entered={entered} w={W} h={H} />
          <path d={line} fill="none" stroke="var(--brand-soft)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" clipPath={`url(#${clip})`} />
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
        <svg viewBox={`0 0 ${W} ${EH}`} preserveAspectRatio="none" className="mt-2 h-10 w-full" role="img" aria-label="5xx errors over time">
          <line x1={0} x2={W} y1={EH} y2={EH} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
          {points.map((p, i) =>
            p["5xx"] > 0 ? (
              <rect
                key={p.t}
                x={mid(p) - bw / 2 + bw * 0.15}
                width={bw * 0.7}
                y={EH - (p["5xx"] / emax) * EH}
                height={(p["5xx"] / emax) * EH}
                rx={1}
                fill="var(--destructive)"
                style={{ opacity: hover === i ? 1 : 0.8, transformOrigin: `0 ${EH}px`, transform: `scaleY(${entered ? 1 : 0})`, transition: `transform 700ms cubic-bezier(.2,.8,.2,1) ${300 + (i / points.length) * 900}ms` }}
              />
            ) : null,
          )}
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
      <div className="mt-1 flex items-center justify-between gap-3 text-[11px] text-muted-foreground tabular-nums">
        <span>{points[0] && time(points[0].t)}</span>
        <span className="flex items-center gap-3">
          <Legend swatch="h-0.5 w-3 bg-brand-soft">Requests</Legend>
          <Legend swatch="h-0 w-3 border-t border-dashed border-success">2xx</Legend>
          <Legend swatch="h-2 w-1.5 rounded-sm bg-destructive">5xx (own scale)</Legend>
        </span>
        <span>{points.at(-1) && time(points.at(-1)!.t)}</span>
      </div>
    </div>
  );
}

const Legend = ({ swatch, children }: { swatch: string; children: ReactNode }) => (
  <span className="flex items-center gap-1">
    <span className={cn("inline-block", swatch)} />
    {children}
  </span>
);
