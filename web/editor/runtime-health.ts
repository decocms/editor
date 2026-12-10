/** The Monitor's runtime-health card: the shape `site/runtime` answers (src/monitor-runtime.ts) and its plain-English hints. */

export type LoopPoint = { t: number; p99Ms: number | null; maxMs: number | null; utilization: number | null };
export type HeapPoint = { t: number; ratio: number; usedBytes: number; limitBytes: number };
export type InstancePoint = { t: number; count: number };
export type RuntimeData = {
  loop: LoopPoint[];
  heap: HeapPoint[];
  /** Processes reporting per bucket (absent from older editors' answers). */
  instances?: InstancePoint[];
  summary: { maxDelayMs: number | null; p99Ms: number | null; utilization: number | null; heapPeak: HeapPoint | null; instancesPeak?: number | null; instancesNow?: number | null };
};

/** Heap use above this share of the limit is a warning (the gauge's "poor" band). */
export const HEAP_WARN = 0.85;
const HEAP_WATCH = 0.7;

export type Hint = { tone: "warn" | "info" | "ok"; text: string };

export const hasRuntimeData = (d: RuntimeData | null | undefined): d is RuntimeData => !!d && ((Array.isArray(d.loop) && d.loop.length > 0) || (Array.isArray(d.heap) && d.heap.length > 0));

export function fmtBytes(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${Math.round(b / 1024)} KB`;
}

const dur = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)} ms`);

/** At most three hints, the worst first; one "all clear" hint when nothing stands out. */
export function runtimeHints(s: RuntimeData["summary"]): Hint[] {
  const out: Hint[] = [];
  if (s.maxDelayMs != null && s.maxDelayMs >= 1000) out.push({ tone: "warn", text: `Event loop blocked up to ${dur(s.maxDelayMs)} — a request handler is doing synchronous work.` });
  else if (s.maxDelayMs != null && s.maxDelayMs >= 200) out.push({ tone: "info", text: `Event loop stalled up to ${dur(s.maxDelayMs)} at times — look for large JSON parsing or long loops in loaders.` });
  if (s.heapPeak && s.heapPeak.ratio >= HEAP_WARN) out.push({ tone: "warn", text: `Heap reached ${Math.round(s.heapPeak.ratio * 100)}% of its ${fmtBytes(s.heapPeak.limitBytes)} limit — risk of out-of-memory restarts; look for caches that grow without bound.` });
  else if (s.heapPeak && s.heapPeak.ratio >= HEAP_WATCH) out.push({ tone: "info", text: `Heap peaked at ${Math.round(s.heapPeak.ratio * 100)}% of its limit — keep an eye on it after the next deploy.` });
  if (s.utilization != null && s.utilization >= 0.9) out.push({ tone: "warn", text: `Event loop busy ${Math.round(s.utilization * 100)}% of the time — the server is CPU-bound; add instances or cache more.` });
  else if (s.utilization != null && s.utilization >= 0.7) out.push({ tone: "info", text: `Event loop busy ${Math.round(s.utilization * 100)}% of the time — little headroom for traffic spikes.` });
  if (out.length === 0) out.push({ tone: "ok", text: "No event-loop stalls or memory pressure in this period." });
  return out;
}
