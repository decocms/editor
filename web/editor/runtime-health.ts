/** The Monitor's runtime-health card: the shape `site/runtime` answers (src/monitor-runtime.ts) and its plain-English hints. */
import { decimal, tr } from "@/i18n/use-t.ts";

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
  if (b >= 1024 ** 3) return `${decimal(b / 1024 ** 3, 1)} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${Math.round(b / 1024)} KB`;
}

const dur = (ms: number) => (ms >= 1000 ? `${decimal(ms / 1000, 1)}s` : `${Math.round(ms)} ms`);

/** At most three hints, the worst first; one "all clear" hint when nothing stands out. */
export function runtimeHints(s: RuntimeData["summary"]): Hint[] {
  const out: Hint[] = [];
  if (s.maxDelayMs != null && s.maxDelayMs >= 1000) out.push({ tone: "warn", text: tr("runtimeHealth.eventLoopBlockedUpToA", { maxDelayMs: dur(s.maxDelayMs) }) });
  else if (s.maxDelayMs != null && s.maxDelayMs >= 200) out.push({ tone: "info", text: tr("runtimeHealth.eventLoopStalledUpToAt", { maxDelayMs: dur(s.maxDelayMs) }) });
  if (s.heapPeak && s.heapPeak.ratio >= HEAP_WARN) out.push({ tone: "warn", text: tr("runtimeHealth.heapReachedOfItsLimitRisk", { count: Math.round(s.heapPeak.ratio * 100), limitBytes: fmtBytes(s.heapPeak.limitBytes) }) });
  else if (s.heapPeak && s.heapPeak.ratio >= HEAP_WATCH) out.push({ tone: "info", text: tr("runtimeHealth.heapPeakedAtOfItsLimit", { count: Math.round(s.heapPeak.ratio * 100) }) });
  if (s.utilization != null && s.utilization >= 0.9) out.push({ tone: "warn", text: tr("runtimeHealth.eventLoopBusyOfTheTime", { count: Math.round(s.utilization * 100) }) });
  else if (s.utilization != null && s.utilization >= 0.7) out.push({ tone: "info", text: tr("runtimeHealth.eventLoopBusyOfTheTime2", { count: Math.round(s.utilization * 100) }) });
  if (out.length === 0) out.push({ tone: "ok", text: tr("runtimeHealth.noEventLoopStallsOrMemory") });
  return out;
}
