// Monitoring of a v8 site, from Studio's monitoring routes (see src/studio.ts monitorCall): the site's own telemetry
// (requests, status codes, latency, cache, routes, errors, upstream calls, releases, logs), and traffic and Core Web
// Vitals when the site has Deco Analytics. Read only.
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { SectionHeader } from "./ui/section";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { RefreshCw01, SearchMd } from "@untitledui/icons";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { countryStats, Globe, timelineRequests, type CountryStat } from "./globe";

/** GET one monitoring path with its query; resolves to Studio's status and JSON body. */
export type MonitorTransport = (path: string, query: Record<string, string>) => Promise<{ status: number; body: unknown }>;

const Ctx = createContext<MonitorTransport | null>(null);
export const MonitorProvider = ({ call, children }: { call: MonitorTransport; children: ReactNode }) => <Ctx.Provider value={call}>{children}</Ctx.Provider>;

type Range = "1h" | "24h" | "7d";
type Load<T> = { kind: "loading" } | { kind: "ok"; data: T; reason?: string; window?: { startMs: number; endMs: number; stepS: number } } | { kind: "off"; why: string; setup: boolean } | { kind: "error"; message: string };

/** Why monitoring is off; `setup` when it means monitoring isn't set up (the plan, a traffic source, the data). */
function why(status: number, body: unknown): { why: string; setup: boolean } | null {
  const b = (body ?? {}) as { code?: string; available?: boolean; reason?: string; error?: string };
  if (status === 403 && b.code === "feature_not_in_plan") return { why: "Monitoring is not in this organization's plan.", setup: true };
  if (status === 403) return { why: "You can't see this site's monitoring.", setup: false };
  if (status === 404) return { why: "Studio doesn't list this site as owned by the organization.", setup: false };
  if (status >= 400) return { why: `Studio answered ${status}.`, setup: false };
  if (b.available === false) return { why: b.reason === "no-source" ? "No traffic source for this site yet." : "Monitoring data isn't available for this site.", setup: true };
  return null;
}

/** Monitoring isn't set up or sends no data: the docs of telemetry and analytics, and a prompt to set them up. */
const MONITOR_DOCS = [DOCS.telemetry, DOCS.telemetrySdk, DOCS.analytics];
const MONITOR_TASK = "Set up monitoring (telemetry and analytics of deco Blocks v8) for {site} in this repository";
const SETUP_REASONS = new Set(["no_telemetry", "server_metric_missing"]);

function MonitorSetup({ title, size }: { title: string; size?: "page" | "inline" }) {
  return <EmptyWithPrompt size={size} title={title} body={size === "inline" ? undefined : "Set up telemetry in the site's repository, or copy a prompt for your coding agent."} docs={MONITOR_DOCS} task={MONITOR_TASK} />;
}

/** Whether the site has monitoring at all, decided once for the whole section before any tab renders. */
export type Availability = { kind: "loading" } | { kind: "on" } | { kind: "off"; title: string; setup: boolean };

/** The range the availability check reads: the widest, so a site with any telemetry in it counts as set up. */
export const AVAILABILITY_QUERY = { view: "summary", range: "7d" } as const;

/** Reads Studio's answer to AVAILABILITY_QUERY: off when the plan, access or telemetry is missing; on otherwise (a
 * transport failure is on, so the tabs show their own errors and can be retried). */
export function availability(status: number, body: unknown): Availability {
  const off = why(status, body);
  if (off) return { kind: "off", title: off.why, setup: off.setup };
  const reason = (body as { reason?: string } | null)?.reason;
  if (reason && SETUP_REASONS.has(reason)) return { kind: "off", title: REASONS[reason]!, setup: true };
  return { kind: "on" };
}

/** One availability check per transport (one per site), shared by every mount of the section and every tab. */
const checks = new WeakMap<MonitorTransport, Promise<Availability>>();
export function checkAvailability(call: MonitorTransport): Promise<Availability> {
  let p = checks.get(call);
  if (!p) {
    p = call("site/data", { ...AVAILABILITY_QUERY }).then(
      ({ status, body }) => availability(status, body),
      () => ({ kind: "on" }) as const,
    );
    checks.set(call, p);
    // Don't cache "off" forever: a refresh after setting telemetry up asks again.
    void p.then((a) => a.kind === "off" && checks.get(call) === p && checks.delete(call));
  }
  return p;
}

function useAvailability(): Availability {
  const call = useContext(Ctx)!;
  const [state, setState] = useState<Availability>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    void checkAvailability(call).then((a) => live && setState(a));
    return () => {
      live = false;
    };
  }, [call]);
  return state;
}

/** `keep`: a refresh keeps the data on screen (no skeletons) and a failed refresh is a toast, not an error state. */
function useMonitor<T>(path: string, query: Record<string, string>, refreshKey: number, keep = false): Load<T> {
  const call = useContext(Ctx)!;
  const [state, setState] = useState<Load<T>>({ kind: "loading" });
  const shown = useRef(false);
  const key = JSON.stringify(query);
  useEffect(() => {
    let live = true;
    const quiet = keep && shown.current;
    if (!quiet) setState({ kind: "loading" });
    call(path, query).then(
      ({ status, body }) => {
        if (!live) return;
        const off = why(status, body);
        if (off && quiet && status >= 500) return void toast.error("Could not refresh monitoring", { id: "monitor-refresh", description: off.why });
        if (off) return setState({ kind: "off", ...off });
        const b = body as { data?: T; reason?: string; window?: { startMs: number; endMs: number; stepS: number } };
        shown.current = true;
        setState({ kind: "ok", data: (b.data ?? body) as T, reason: b.reason, window: b.window });
      },
      (e) => {
        if (!live) return;
        const message = e instanceof Error ? e.message : String(e);
        if (quiet) return void toast.error("Could not refresh monitoring", { id: "monitor-refresh", description: message });
        setState({ kind: "error", message });
      },
    );
    return () => {
      live = false;
    };
  }, [call, path, key, refreshKey]);
  useEffect(() => {
    shown.current = false;
  }, [call, path, key]);
  return state;
}

/** A tick every `ms` while the page is visible; paused while hidden, and one tick on coming back after a pause
 * long enough to have missed one. */
export function useVisibleTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let last = Date.now();
    let timer: ReturnType<typeof setInterval> | null = null;
    const bump = () => {
      last = Date.now();
      setTick((n) => n + 1);
    };
    const start = () => {
      if (timer || document.hidden) return;
      if (Date.now() - last >= ms) bump();
      timer = setInterval(bump, ms);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVis = () => (document.hidden ? stop() : start());
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ms]);
  return tick;
}

const REASONS: Record<string, string> = {
  no_telemetry: "No telemetry from this site yet. v8 sites send it from @decocms/blocks once deployed.",
  server_metric_missing: "This site's @decocms/blocks is too old to send request metrics (needs 8.5 or newer).",
  no_requests: "No requests in this period.",
};

const fmt = {
  n: (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(0)}k` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(Math.round(v))),
  ms: (v: number | null | undefined) => (v == null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`),
  pct: (v: number | null | undefined, digits = 1) => (v == null ? "–" : `${(v * 100).toFixed(digits)}%`),
  ago: (ms: number) => {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    return s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
  },
  time: (ms: number, range: Range) => new Date(ms).toLocaleString(undefined, range === "7d" ? { weekday: "short", hour: "2-digit" } : { hour: "2-digit", minute: "2-digit" }),
};

function Card({ title, children, className, action }: { title: string; children: ReactNode; className?: string; action?: ReactNode }) {
  return (
    <section className={cn("flex flex-col rounded-xl border border-border bg-card", className)}>
      <header className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {action}
      </header>
      <div className="min-h-0 flex-1 px-4 pb-4">{children}</div>
    </section>
  );
}

function Body<T>({ state, children, rows = 3 }: { state: Load<T>; children(data: T): ReactNode; rows?: number }) {
  if (state.kind === "loading")
    return (
      <div className="flex flex-col gap-2 py-1">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-5" />
        ))}
      </div>
    );
  if (state.kind === "off") return state.setup ? <MonitorSetup size="inline" title={state.why} /> : <Empty size="inline" kind="setup" title={state.why} />;
  if (state.kind === "error") return <Empty size="inline" kind="error" title={state.message} />;
  if (state.reason && SETUP_REASONS.has(state.reason)) return <MonitorSetup size="inline" title={REASONS[state.reason]!} />;
  if (state.reason) return <Empty size="inline" kind={state.reason === "no_requests" ? "results" : "setup"} title={REASONS[state.reason] ?? state.reason} />;
  return <>{children(state.data)}</>;
}

interface Period {
  requests: number;
  errors5xx: number;
  errorRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
  cacheHitRate: number | null;
}

function Delta({ now, before, invert, kind }: { now: number | null; before: number | null; invert?: boolean; kind: "rel" | "pts" }) {
  if (now == null || before == null || (kind === "rel" && before === 0)) return null;
  const d = kind === "rel" ? (now - before) / before : now - before;
  if (Math.abs(d) < 0.005) return <span className="text-xs text-muted-foreground">same</span>;
  const good = invert ? d < 0 : d > 0;
  return (
    <span className={cn("text-xs", good ? "text-success" : "text-destructive")}>
      {d > 0 ? "▲" : "▼"} {kind === "rel" ? `${Math.abs(d * 100).toFixed(0)}%` : `${Math.abs(d * 100).toFixed(1)} pts`}
    </span>
  );
}

function Kpis({ state }: { state: Load<{ current: Period; previous: Period }> }) {
  const tiles = (c?: Period, p?: Period) => [
    { label: "Requests", value: c ? fmt.n(c.requests) : "", delta: c && p && <Delta now={c.requests} before={p.requests} kind="rel" /> },
    { label: "5xx error rate", value: c ? fmt.pct(c.errorRate, 2) : "", delta: c && p && <Delta now={c.errorRate} before={p.errorRate} kind="pts" invert /> },
    { label: "Latency p50", value: c ? fmt.ms(c.p50Ms) : "", delta: c && p && <Delta now={c.p50Ms} before={p.p50Ms} kind="rel" invert /> },
    { label: "Latency p95", value: c ? fmt.ms(c.p95Ms) : "", delta: c && p && <Delta now={c.p95Ms} before={p.p95Ms} kind="rel" invert /> },
    { label: "Cache hit rate", value: c ? fmt.pct(c.cacheHitRate, 0) : "", delta: c && p && <Delta now={c.cacheHitRate} before={p.cacheHitRate} kind="pts" /> },
  ];
  if (state.kind !== "ok" || state.reason)
    return (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {tiles().map((t) => (
          <div key={t.label} className="rounded-xl border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">{t.label}</p>
            {state.kind === "loading" ? <Skeleton className="mt-2 h-7 w-20" /> : <p className="mt-1 text-2xl font-semibold text-muted-foreground">–</p>}
          </div>
        ))}
      </div>
    );
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
      {tiles(state.data.current, state.data.previous).map((t) => (
        <div key={t.label} className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">{t.label}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{t.value}</p>
          <div className="mt-0.5 h-4">{t.delta}</div>
        </div>
      ))}
    </div>
  );
}

type Point = { t: number; requests: number; "2xx": number; "3xx": number; "4xx": number; "5xx": number; p95Ms: number | null };
const STATUS = [
  { key: "2xx", label: "2xx", color: "var(--chart-1, #4f8cff)" },
  { key: "3xx", label: "3xx", color: "var(--chart-2, #8b5cf6)" },
  { key: "4xx", label: "4xx", color: "var(--chart-4, #f59e0b)" },
  { key: "5xx", label: "5xx", color: "var(--destructive, #ef4444)" },
] as const;

function Timeline({ points, releases, range }: { points: Point[]; releases: Array<{ release: string; firstSeenMs: number }>; range: Range }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 800,
    H = 160;
  const max = Math.max(1, ...points.map((p) => p.requests));
  const bw = W / Math.max(1, points.length);
  const t0 = points[0]?.t ?? 0;
  const t1 = (points.at(-1)?.t ?? 0) + (points.length > 1 ? points[1]!.t - points[0]!.t : 0);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const h = hover !== null ? points[hover] : null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {STATUS.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-px bg-foreground/60" /> release
        </span>
        <span className="ml-auto tabular-nums">
          {h ? `${fmt.time(h.t, range)} · ${h.requests} req · 5xx ${h["5xx"]} · p95 ${fmt.ms(h.p95Ms)}` : `peak ${fmt.n(max)} per bucket`}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full" preserveAspectRatio="none" onMouseLeave={() => setHover(null)} role="img" aria-label="Requests over time by status">
        {points.map((p, i) => {
          let y = H;
          return (
            <g key={p.t} onMouseEnter={() => setHover(i)}>
              <rect x={i * bw} y={0} width={bw} height={H} fill={hover === i ? "var(--muted)" : "transparent"} />
              {STATUS.map((s) => {
                const v = p[s.key];
                if (!v) return null;
                const bh = (v / max) * (H - 4);
                y -= bh;
                return <rect key={s.key} x={i * bw + bw * 0.15} y={y} width={bw * 0.7} height={bh} fill={s.color} rx={1} />;
              })}
            </g>
          );
        })}
        {releases
          .filter((r) => r.firstSeenMs >= t0 && r.firstSeenMs <= t1)
          .map((r) => (
            <line key={r.release} x1={x(r.firstSeenMs)} x2={x(r.firstSeenMs)} y1={0} y2={H} stroke="currentColor" strokeOpacity={0.55} strokeDasharray="3 3" vectorEffect="non-scaling-stroke">
              <title>{`Release ${r.release.slice(0, 12)} · ${new Date(r.firstSeenMs).toLocaleString()}`}</title>
            </line>
          ))}
      </svg>
      <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
        <span>{points[0] && fmt.time(points[0].t, range)}</span>
        <span>{points.at(-1) && fmt.time(points.at(-1)!.t, range)}</span>
      </div>
    </div>
  );
}

function Table<T>({ rows, cols, empty }: { rows: T[]; cols: Array<{ label: string; cell(r: T): ReactNode; right?: boolean; grow?: boolean }>; empty: string }) {
  if (rows.length === 0) return <Empty size="inline" kind="results" title={empty} />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            {cols.map((c) => (
              <th key={c.label} className={cn("pb-2 font-normal", c.right && "text-right", c.grow && "w-full")}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c.label} className={cn("py-1.5 pr-3 last:pr-0", c.right && "text-right tabular-nums whitespace-nowrap", c.grow && "max-w-0 truncate")}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Bar = ({ v, max }: { v: number; max: number }) => (
  <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
    <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(2, (v / Math.max(1, max)) * 100)}%` }} />
  </div>
);

type Tab = "live" | "health" | "logs" | "traffic";

export function MonitorView() {
  const avail = useAvailability();
  if (avail.kind === "loading") return <MonitorTabs pending />;
  if (avail.kind === "off")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        {avail.setup ? <MonitorSetup title={avail.title} /> : <Empty kind="setup" title={avail.title} />}
      </div>
    );
  return <MonitorTabs />;
}

/** While the availability check runs: the section's real frame with the Live tab's skeletons, and every control
 * inert so nothing can be opened before the answer. */
export function MonitorTabs({ pending = false }: { pending?: boolean }) {
  const [tab, setTab] = useState<Tab>("live");
  const [range, setRange] = useState<Range>("24h");
  const [nonce, setNonce] = useState(0);
  // Like Studio: refresh every minute on the last hour.
  useEffect(() => {
    if (range !== "1h") return;
    const t = setInterval(() => setNonce((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, [range]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="Monitoring"
        description="Requests, latency, errors and logs of the live site"
        actions={
          <>
            <Segmented<Range> disabled={pending || tab === "live"} value={range} onChange={setRange} options={[["1h", "1 h"], ["24h", "24 h"], ["7d", "7 d"]]} />
            <Button variant="ghost" size="icon-sm" aria-label="Refresh" disabled={pending} onClick={() => setNonce(nonce + 1)}>
              <RefreshCw01 size={14} />
            </Button>
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Segmented<Tab> disabled={pending} value={tab} onChange={setTab} options={[["live", "Live"], ["health", "Health"], ["logs", "Logs"], ["traffic", "Traffic & vitals"]]} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 p-6" aria-busy={pending || undefined}>
          {pending && <LiveSkeleton />}
          {!pending && tab === "live" && <Live nonce={nonce} />}
          {!pending && tab === "health" && <Health range={range} nonce={nonce} />}
          {!pending && tab === "logs" && <Logs range={range} nonce={nonce} />}
          {!pending && tab === "traffic" && <Traffic range={range} nonce={nonce} />}
        </div>
      </div>
    </div>
  );
}

function Segmented<T extends string>({ value, onChange, options, disabled }: { value: T; onChange(v: T): void; options: Array<[T, string]>; disabled?: boolean }) {
  return (
    <div className="flex rounded-lg bg-muted p-0.5 text-sm">
      {options.map(([v, label]) => (
        <button key={v} type="button" disabled={disabled} className={cn("rounded-md px-3 py-1 disabled:pointer-events-none disabled:opacity-60", value === v ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground")} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

const LOADING: Load<never> = { kind: "loading" };
const LIVE_POLL_MS = 60_000;

function LiveLayout({ globe, visitors, requests, table }: { globe: ReactNode; visitors: ReactNode; requests: ReactNode; table: ReactNode }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <Card title="Visitors by country" action={<span className="text-xs text-muted-foreground">last 24 h · refreshes every minute</span>}>
        {globe}
      </Card>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-1">
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">Visitors (24 h)</p>
            {visitors}
          </div>
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">Requests (last hour)</p>
            {requests}
          </div>
        </div>
        <Card title="Top countries">{table}</Card>
      </div>
    </div>
  );
}

function LiveSkeleton() {
  return <LiveLayout globe={<Skeleton className="aspect-[4/3] w-full rounded-lg" />} visitors={<Skeleton className="mt-2 h-7 w-20" />} requests={<Skeleton className="mt-2 h-7 w-20" />} table={<Body state={LOADING} rows={6}>{() => null}</Body>} />;
}

/** Live: the globe of visitors by country (audience countries, 24 h: the shortest window traffic has) and the
 * requests of the last hour, polled every minute while the page is visible. Not real time: pulses animate the totals. */
function Live({ nonce }: { nonce: number }) {
  const tick = useVisibleTick(LIVE_POLL_MS);
  const key = nonce * 1e6 + tick;
  const countries = useMonitor<unknown>("audience", { view: "countries", range: "24h" }, key, true);
  const visitors = useMonitor<{ summary?: { visitors: number }; visitors?: number }>("audience", { view: "summary", range: "24h" }, key, true);
  const hour = useMonitor<unknown>("site/data", { view: "timeline", range: "1h" }, key, true);
  const stats = useMemo<CountryStat[]>(() => (countries.kind === "ok" ? countryStats(countries.data) : []), [countries]);
  const big = (v: string) => <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{v}</p>;
  const stat = <T,>(s: Load<T>, value: (d: T) => string) =>
    s.kind === "loading" ? <Skeleton className="mt-2 h-7 w-20" /> : s.kind === "ok" && !s.reason ? big(value(s.data)) : s.kind === "ok" && s.reason === "no_requests" ? big("0") : <p className="mt-1 text-2xl font-semibold text-muted-foreground" title={s.kind === "off" ? s.why : s.kind === "error" ? s.message : undefined}>–</p>;
  return (
    <LiveLayout
      globe={
        countries.kind === "ok" && stats.length > 0 ? (
          <Globe countries={stats} className="aspect-[4/3] w-full rounded-lg" />
        ) : (
          <Body state={countries} rows={8}>
            {() => <Empty size="inline" kind="results" title="No visitors in the last 24 hours." />}
          </Body>
        )
      }
      visitors={stat(visitors, (d) => fmt.n(d.summary?.visitors ?? d.visitors ?? 0))}
      requests={stat(hour, (d) => fmt.n(timelineRequests(d)))}
      table={
        <Body state={countries} rows={6}>
          {() => (
            <Table
              rows={stats.slice(0, 10)}
              empty="No visitors yet."
              cols={[
                { label: "Country", grow: true, cell: (r) => <span title={r.code}>{r.name}</span> },
                { label: "Visitors", right: true, cell: (r) => fmt.n(r.visitors) },
                { label: "Share", right: true, cell: (r) => fmt.pct(r.share) },
              ]}
            />
          )}
        </Body>
      }
    />
  );
}

function Health({ range, nonce }: { range: Range; nonce: number }) {
  const summary = useMonitor<{ current: Period; previous: Period }>("site/data", { view: "summary", range }, nonce);
  const timeline = useMonitor<Point[]>("site/data", { view: "timeline", range }, nonce);
  const releases = useMonitor<Array<{ release: string; firstSeenMs: number }>>("site/data", { view: "releases", range }, nonce);
  const routes = useMonitor<Array<{ route: string; requests: number; p50Ms: number; p95Ms: number; errorRate: number }>>("site/data", { view: "routes", range }, nonce);
  const errors = useMonitor<Array<{ message: string; route: string | null; code: string | null; source: string | null; count: number; lastSeenMs: number }>>("site/data", { view: "errors", range }, nonce);
  const upstreams = useMonitor<Array<{ provider: string; operation: string; calls: number; p95Ms: number; errorRate: number; cachedRate: number }>>("site/data", { view: "upstreams", range }, nonce);
  const rels = releases.kind === "ok" && Array.isArray(releases.data) ? releases.data : [];
  if (summary.kind === "off") return summary.setup ? <MonitorSetup title={summary.why} /> : <Empty size="inline" kind="setup" title={summary.why} />;
  if (summary.kind === "ok" && summary.reason && SETUP_REASONS.has(summary.reason)) return <MonitorSetup title={REASONS[summary.reason]!} />;
  return (
    <>
      <Kpis state={summary} />
      <Card title="Requests">
        <Body state={timeline}>{(pts) => <Timeline points={pts} releases={rels} range={range} />}</Body>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Top routes">
          <Body state={routes}>
            {(rows) => {
              const max = Math.max(...rows.map((r) => r.requests), 1);
              return (
                <Table
                  rows={rows}
                  empty="No requests."
                  cols={[
                    { label: "Route", grow: true, cell: (r) => <code className="font-mono text-xs">{r.route}</code> },
                    { label: "Requests", right: true, cell: (r) => <span className="flex items-center justify-end gap-2">{fmt.n(r.requests)} <Bar v={r.requests} max={max} /></span> },
                    { label: "p95", right: true, cell: (r) => fmt.ms(r.p95Ms) },
                    { label: "Errors", right: true, cell: (r) => <span className={r.errorRate > 0.01 ? "text-destructive" : ""}>{fmt.pct(r.errorRate)}</span> },
                  ]}
                />
              );
            }}
          </Body>
        </Card>
        <Card title="Releases">
          <Body state={releases}>
            {(rows) => (
              <Table
                rows={[...rows].sort((a, b) => b.firstSeenMs - a.firstSeenMs)}
                empty="No release seen in this period."
                cols={[
                  { label: "Release", grow: true, cell: (r) => <code className="font-mono text-xs">{r.release.slice(0, 16)}</code> },
                  { label: "First seen", right: true, cell: (r) => <span title={new Date(r.firstSeenMs).toLocaleString()}>{fmt.ago(r.firstSeenMs)}</span> },
                ]}
              />
            )}
          </Body>
        </Card>
      </div>
      <Card title="Errors" action={errors.kind === "ok" && errors.data.length > 0 ? <Badge size="sm" variant="destructive">{errors.data.reduce((n, e) => n + e.count, 0)}</Badge> : undefined}>
        <Body state={errors}>
          {(rows) => (
            <Table
              rows={rows}
              empty="No errors logged in this period."
              cols={[
                { label: "Message", grow: true, cell: (r) => <span title={r.message}>{r.message}</span> },
                { label: "Route", cell: (r) => <code className="font-mono text-xs whitespace-nowrap">{r.route ?? "–"}</code> },
                { label: "Count", right: true, cell: (r) => fmt.n(r.count) },
                { label: "Last", right: true, cell: (r) => fmt.ago(r.lastSeenMs) },
              ]}
            />
          )}
        </Body>
      </Card>
      <Card title="Upstream calls">
        <Body state={upstreams}>
          {(rows) => (
            <Table
              rows={rows}
              empty="No upstream calls in this period."
              cols={[
                { label: "Provider", cell: (r) => <span className="whitespace-nowrap">{r.provider}</span> },
                { label: "Operation", grow: true, cell: (r) => <code className="font-mono text-xs">{r.operation}</code> },
                { label: "Calls", right: true, cell: (r) => fmt.n(r.calls) },
                { label: "p95", right: true, cell: (r) => fmt.ms(r.p95Ms) },
                { label: "Errors", right: true, cell: (r) => <span className={r.errorRate > 0.01 ? "text-destructive" : ""}>{fmt.pct(r.errorRate)}</span> },
                { label: "Cached", right: true, cell: (r) => fmt.pct(r.cachedRate, 0) },
              ]}
            />
          )}
        </Body>
      </Card>
    </>
  );
}

interface SiteEvent {
  id: string;
  timestamp: number | string;
  kind: "log" | "span";
  level: string;
  service: string;
  message: string;
  durationMs: number | null;
  traceId: string | null;
  attributes?: Record<string, unknown>;
}
interface EventsPage {
  total: number;
  histogram: Array<{ t: number; error: number; warn: number; info: number; ok: number; debug: number }>;
  events: SiteEvent[];
  nextCursor: string | null;
}
const LEVELS = ["error", "warn", "info", "ok", "debug"] as const;
const LEVEL_TONE: Record<string, string> = { error: "text-destructive", warn: "text-warning", info: "text-foreground", ok: "text-success", debug: "text-muted-foreground" };

function Logs({ range, nonce }: { range: Range; nonce: number }) {
  const call = useContext(Ctx)!;
  const [levels, setLevels] = useState<string[]>(["error", "warn", "info"]);
  const [kinds, setKinds] = useState<string[]>(["log"]);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [state, setState] = useState<{ page: EventsPage | null; loading: boolean; error: string | null }>({ page: null, loading: true, error: null });
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 400);
    return () => clearTimeout(t);
  }, [q]);
  const load = useCallback(
    async (cursor: string | null) => {
      setState((s) => ({ ...s, loading: true, error: null }));
      const params: Record<string, string> = { range, levels: levels.join(","), kinds: kinds.join(",") };
      if (query) params.q = query;
      if (cursor) params.cursor = cursor;
      try {
        const { status, body } = await call("site/events", params);
        const off = why(status, body);
        if (off) return setState({ page: null, loading: false, error: off.why });
        const p = body as EventsPage;
        setState((s) => ({ loading: false, error: null, page: cursor && s.page ? { ...p, events: [...s.page.events, ...p.events] } : p }));
      } catch (e) {
        setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
      }
    },
    [call, range, levels.join(), kinds.join(), query],
  );
  useEffect(() => {
    void load(null);
  }, [load, nonce]);
  const toggle = (list: string[], v: string, set: (l: string[]) => void) => set(list.includes(v) ? (list.length > 1 ? list.filter((x) => x !== v) : list) : [...list, v]);
  const hist = state.page?.histogram ?? [];
  const hmax = Math.max(1, ...hist.map((h) => LEVELS.reduce((n, l) => n + (h[l] ?? 0), 0)));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-8" placeholder="Search messages" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {(["log", "span"] as const).map((k) => (
          <Button key={k} size="xs" variant={kinds.includes(k) ? "secondary" : "ghost"} onClick={() => toggle(kinds, k, setKinds)}>
            {k === "log" ? "Logs" : "Spans"}
          </Button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" />
        {LEVELS.map((l) => (
          <Button key={l} size="xs" variant={levels.includes(l) ? "secondary" : "ghost"} onClick={() => toggle(levels, l, setLevels)} className="capitalize">
            {l}
          </Button>
        ))}
      </div>
      {hist.length > 0 && (
        <div className="flex h-12 items-end gap-px" aria-label="Events over time">
          {hist.map((h) => {
            const total = LEVELS.reduce((n, l) => n + (h[l] ?? 0), 0);
            return (
              <div key={h.t} className="flex flex-1 flex-col justify-end" style={{ height: "100%" }} title={`${new Date(h.t).toLocaleString()} · ${total}`}>
                {h.error > 0 && <div className="bg-destructive" style={{ height: `${(h.error / hmax) * 100}%` }} />}
                {h.warn > 0 && <div className="bg-warning" style={{ height: `${(h.warn / hmax) * 100}%` }} />}
                {total - h.error - h.warn > 0 && <div className="bg-muted-foreground/40" style={{ height: `${((total - h.error - h.warn) / hmax) * 100}%` }} />}
              </div>
            );
          })}
        </div>
      )}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground">
          <span>{state.page ? `${fmt.n(state.page.total)} events` : ""}</span>
        </div>
        {state.error ? (
          <Empty size="inline" kind="error" title={state.error} />
        ) : !state.page && state.loading ? (
          <div className="flex flex-col gap-2 p-4">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-5" />
            ))}
          </div>
        ) : state.page?.events.length === 0 ? (
          <Empty size="inline" kind="results" title="No events match." />
        ) : (
          <ul className="divide-y divide-border font-mono text-xs">
            {state.page?.events.map((e) => (
              <li key={e.id}>
                <button className="flex w-full items-start gap-3 px-4 py-1.5 text-left hover:bg-accent/50" onClick={() => setOpen(open === e.id ? null : e.id)}>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{new Date(e.timestamp).toLocaleTimeString()}</span>
                  <span className={cn("w-10 shrink-0 uppercase", LEVEL_TONE[e.level])}>{e.level}</span>
                  <span className={cn("min-w-0 flex-1", open === e.id ? "break-all whitespace-pre-wrap" : "truncate")}>{e.message}</span>
                  {e.durationMs != null && <span className="shrink-0 text-muted-foreground">{fmt.ms(e.durationMs)}</span>}
                </button>
                {open === e.id && e.attributes && Object.keys(e.attributes).length > 0 && (
                  <pre className="overflow-x-auto bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">{JSON.stringify({ service: e.service, traceId: e.traceId, ...e.attributes }, null, 2)}</pre>
                )}
              </li>
            ))}
          </ul>
        )}
        {state.page?.nextCursor && (
          <div className="p-3">
            <Button variant="outline" size="sm" disabled={state.loading} onClick={() => void load(state.page!.nextCursor)}>
              {state.loading ? "Loading…" : "Load more"}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

type AudienceRange = "24h" | "7d" | "30d";
const VITALS = [
  { key: "lcp_p75", label: "LCP", good: 2500, poor: 4000, unit: "ms" },
  { key: "inp_p75", label: "INP", good: 200, poor: 500, unit: "ms" },
  { key: "cls_p75", label: "CLS", good: 0.1, poor: 0.25, unit: "" },
  { key: "ttfb_p75", label: "TTFB", good: 800, poor: 1800, unit: "ms" },
  { key: "fcp_p75", label: "FCP", good: 1800, poor: 3000, unit: "ms" },
] as const;

function Traffic({ range, nonce }: { range: Range; nonce: number }) {
  const ar: AudienceRange = range === "1h" ? "24h" : range;
  type Aud = { visitors: number; pageviews: number; sessions: number | null; bounceRate: number | null; visitDurationS: number | null };
  const raw = useMonitor<{ summary?: Aud; previous?: Aud } & Partial<Aud>>("audience", { view: "summary", range: ar }, nonce);
  // Studio answers { summary, previous } (older builds: the summary itself with `previous`).
  const summary: Load<Aud & { previous?: Aud }> = raw.kind === "ok" ? { ...raw, data: { ...((raw.data.summary ?? raw.data) as Aud), previous: raw.data.previous } } : raw;
  const timeline = useMonitor<{ points: Array<{ t: number; visitors: number; pageviews: number }> }>("audience", { view: "timeline", range: ar }, nonce);
  const pages = useMonitor<{ rows: Array<{ key: string; count: number }> }>("audience", { view: "pages", range: ar }, nonce);
  const sources = useMonitor<{ rows: Array<{ key: string; count: number }> }>("audience", { view: "sources", range: ar }, nonce);
  const status = useMonitor<{ registered?: boolean; configured?: boolean }>("analytics/status", {}, nonce);
  const registered = status.kind === "ok" && (status.data as { registered?: boolean }).registered === true;
  const vitals = useVitals(registered, range === "1h" ? "24h" : range, nonce);
  return (
    <>
      <p className="text-xs text-muted-foreground">Traffic ranges: {ar === "24h" && range === "1h" ? "24 h (the shortest for traffic)" : ar}.</p>
      <Card title="Visitors">
        <Body state={summary}>
          {(s) => (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  ["Visitors", fmt.n(s.visitors), s.previous && <Delta now={s.visitors} before={s.previous.visitors} kind="rel" />],
                  ["Pageviews", fmt.n(s.pageviews), s.previous && <Delta now={s.pageviews} before={s.previous.pageviews} kind="rel" />],
                  ["Bounce rate", fmt.pct(s.bounceRate, 0), null],
                  ["Visit duration", s.visitDurationS == null ? "–" : `${Math.round(s.visitDurationS)} s`, null],
                ].map(([l, v, d]) => (
                  <div key={l as string}>
                    <p className="text-xs text-muted-foreground">{l}</p>
                    <p className="text-xl font-semibold tabular-nums">{v}</p>
                    <div className="h-4">{d}</div>
                  </div>
                ))}
              </div>
              {timeline.kind === "ok" && timeline.data.points?.length > 0 && <Spark points={timeline.data.points} />}
            </div>
          )}
        </Body>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Top pages">
          <Body state={pages}>{(d) => <Ranked rows={d.rows ?? []} mono />}</Body>
        </Card>
        <Card title="Sources">
          <Body state={sources}>{(d) => <Ranked rows={d.rows ?? []} />}</Body>
        </Card>
      </div>
      <Card title="Core Web Vitals (p75)">
        {status.kind === "loading" ? (
          <Skeleton className="h-16" />
        ) : !registered ? (
          <Empty size="inline" kind="setup" title="This site doesn't send Deco Analytics yet. Install it from Studio to see Web Vitals." />
        ) : (
          <Body state={vitals}>
            {(d) => {
              const v = (d.vitals?.[0] ?? {}) as Record<string, number | null>;
              return (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                  {VITALS.map((m) => {
                    const val = v[m.key];
                    const band = val == null ? null : val <= m.good ? "good" : val <= m.poor ? "needs work" : "poor";
                    return (
                      <div key={m.key} className="rounded-lg border border-border p-3">
                        <p className="text-xs text-muted-foreground">{m.label}</p>
                        <p className="text-xl font-semibold tabular-nums">{val == null ? "–" : m.unit ? fmt.ms(val) : val.toFixed(3)}</p>
                        {band && <Badge size="sm" variant={band === "good" ? "success" : band === "poor" ? "destructive" : "warning"}>{band}</Badge>}
                      </div>
                    );
                  })}
                  <p className="col-span-full text-xs text-muted-foreground">{v.samples ? `${fmt.n(v.samples as number)} samples` : ""}</p>
                </div>
              );
            }}
          </Body>
        )}
      </Card>
    </>
  );
}

function useVitals(enabled: boolean, range: "24h" | "7d", nonce: number): Load<{ vitals?: Array<Record<string, number | null>> }> {
  const call = useContext(Ctx)!;
  const [s, set] = useState<Load<{ vitals?: Array<Record<string, number | null>> }>>({ kind: "loading" });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    call("analytics/data", { view: "vitals", range }).then(
      ({ status, body }) => {
        if (!live) return;
        const off = why(status, body);
        set(off ? { kind: "off", ...off } : { kind: "ok", data: ((body as { data?: unknown }).data ?? {}) as never });
      },
      (e) => live && set({ kind: "error", message: String(e) }),
    );
    return () => {
      live = false;
    };
  }, [enabled, range, nonce, call]);
  return s;
}

function Ranked({ rows, mono }: { rows: Array<{ key: string; count: number }>; mono?: boolean }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  if (rows.length === 0) return <Empty size="inline" kind="results" title="Nothing yet." />;
  return (
    <ul className="flex flex-col gap-1">
      {rows.slice(0, 10).map((r) => (
        <li key={r.key} className="relative flex items-center justify-between gap-3 rounded px-2 py-1 text-sm">
          <span className="absolute inset-y-0 left-0 rounded bg-primary/10" style={{ width: `${(r.count / max) * 100}%` }} />
          <span className={cn("relative min-w-0 truncate", mono && "font-mono text-xs")}>{r.key || "(direct)"}</span>
          <span className="relative tabular-nums text-muted-foreground">{fmt.n(r.count)}</span>
        </li>
      ))}
    </ul>
  );
}

function Spark({ points }: { points: Array<{ t: number; visitors: number; pageviews: number }> }) {
  const W = 800,
    H = 80;
  const max = Math.max(1, ...points.map((p) => p.pageviews));
  const path = (k: "visitors" | "pageviews") =>
    points.map((p, i) => `${i ? "L" : "M"}${(i / Math.max(1, points.length - 1)) * W},${H - (p[k] / max) * (H - 4)}`).join(" ");
  const area = useMemo(() => `${path("pageviews")} L${W},${H} L0,${H} Z`, [points]);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-20 w-full" preserveAspectRatio="none" role="img" aria-label="Pageviews and visitors over time">
      <path d={area} fill="var(--primary)" fillOpacity={0.1} />
      <path d={path("pageviews")} fill="none" stroke="var(--primary)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      <path d={path("visitors")} fill="none" stroke="var(--muted-foreground)" strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
