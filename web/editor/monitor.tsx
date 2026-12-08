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
import { RefreshCw01, SearchMd, XClose } from "@untitledui/icons";
import { blockLabel, pagesOf, type ReleasesPage } from "./cms";
import { useOpenPage } from "./settings-link";
import { useEditorOptional } from "./store";
import { toast } from "sonner";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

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

/** A read that failed: one toast per view (the block itself hides). */
function failed(path: string, query: Record<string, string>, message: string) {
  const what = query.view ? `${path} ${query.view}` : path;
  toast.error(`Monitoring: couldn't read ${what}`, { id: `monitor:${what}`, description: message });
}

function useMonitor<T>(path: string, query: Record<string, string>, refreshKey: number): Load<T> {
  const call = useContext(Ctx)!;
  const [state, setState] = useState<Load<T>>({ kind: "loading" });
  const key = JSON.stringify(query);
  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    call(path, query).then(
      ({ status, body }) => {
        if (!live) return;
        const off = why(status, body);
        if (off) {
          if (!off.setup) failed(path, query, off.why);
          return setState({ kind: "off", ...off });
        }
        const b = body as { data?: T; reason?: string; window?: { startMs: number; endMs: number; stepS: number } };
        setState({ kind: "ok", data: (b.data ?? body) as T, reason: b.reason, window: b.window });
      },
      (e) => {
        if (!live) return;
        const message = e instanceof Error ? e.message : String(e);
        failed(path, query, message);
        setState({ kind: "error", message });
      },
    );
    return () => {
      live = false;
    };
  }, [call, path, key, refreshKey]);
  return state;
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


type Point = { t: number; requests: number; "2xx": number; "3xx": number; "4xx": number; "5xx": number; p95Ms: number | null };
type SiteRelease = { release: string; firstSeenMs: number };
type ReleaseMeta = NonNullable<ReleasesPage["revisions"][number]["meta"]>;
type RouteRow = { route: string; requests: number; p50Ms: number; p95Ms: number; errorRate: number };
type ErrorRow = { message: string; route: string | null; code: string | null; source: string | null; count: number; lastSeenMs: number };
type Aud = { visitors: number; pageviews: number; sessions: number | null; bounceRate: number | null; visitDurationS: number | null };
type Ranks = { rows: Array<{ key: string; count: number }> };
type AudienceRange = "24h" | "7d" | "30d";

/** A block of the view: skeleton while loading, hidden when its read failed (a toast says so) or has no data. */
function Block<T>({ title, state, empty, rows = 3, action, children }: { title: string; state: Load<T>; empty(d: T): boolean; rows?: number; action?(d: T): ReactNode; children(d: T): ReactNode }) {
  if (state.kind === "loading")
    return (
      <Card title={title}>
        <Body state={state} rows={rows}>
          {() => null}
        </Body>
      </Card>
    );
  if (state.kind !== "ok" || state.reason || state.data == null || empty(state.data)) return null;
  return (
    <Card title={title} action={action?.(state.data)}>
      {children(state.data)}
    </Card>
  );
}

const list = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);

/** The releases of the site (cms/releases), by id, for the markers' author and message; empty when unreadable. */
function useReleaseMeta(): Map<string, ReleaseMeta> {
  const ed = useEditorOptional();
  const client = ed?.client;
  const tick = ed?.releasesTick ?? 0;
  const [meta, setMeta] = useState<Map<string, ReleaseMeta>>(() => new Map());
  useEffect(() => {
    if (!client) return;
    let live = true;
    client.releases(null).then(
      (page) => {
        if (!live) return;
        const m = new Map<string, ReleaseMeta>();
        for (const r of page.revisions) if (r.meta) m.set(r.id, r.meta);
        setMeta(m);
      },
      (e: unknown) => live && toast.error("Monitoring: couldn't read the releases", { id: "monitor:releases", description: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [client, tick]);
  return meta;
}

/** The meta of a release seen in traffic (`deco.release`, the release's commit SHA): same id, or one id a prefix of the other. */
export function releaseMetaOf(meta: Map<string, ReleaseMeta>, id: string): ReleaseMeta | null {
  const exact = meta.get(id);
  if (exact) return exact;
  if (id.length < 7) return null;
  for (const [k, v] of meta) if (k.startsWith(id) || id.startsWith(k)) return v;
  return null;
}

/** Requests, 2xx, 5xx rate and mean p95 of the buckets `spanMs` before and after `atMs`, and the change between them. */
export function aroundRelease(points: Point[], atMs: number, spanMs: number) {
  const sum = (ps: Point[]) => {
    const req = ps.reduce((n, p) => n + p.requests, 0);
    const p95s = ps.map((p) => p.p95Ms).filter((v): v is number => v != null);
    return { requests: req, ok: ps.reduce((n, p) => n + p["2xx"], 0), rate5xx: req ? ps.reduce((n, p) => n + p["5xx"], 0) / req : null, p95: p95s.length ? p95s.reduce((a, b) => a + b, 0) / p95s.length : null };
  };
  const before = sum(points.filter((p) => p.t >= atMs - spanMs && p.t < atMs));
  const after = sum(points.filter((p) => p.t >= atMs && p.t < atMs + spanMs));
  return { before, after, empty: before.requests === 0 || after.requests === 0 };
}

const SPAN: Record<Range, number> = { "1h": 15 * 60_000, "24h": 2 * 3600_000, "7d": 12 * 3600_000 };
const spanLabel = (r: Range) => (r === "1h" ? "15 min" : r === "24h" ? "2 h" : "12 h");

const SERIES = [
  { key: "requests", label: "Requests", color: "var(--foreground)", value: (p: Point) => p.requests, show: (v: number) => fmt.n(v) },
  { key: "5xx", label: "5xx", color: "var(--destructive, #ef4444)", value: (p: Point) => p["5xx"], show: (v: number) => fmt.n(v) },
  { key: "p95", label: "Latency p95", color: "var(--chart-4, #f59e0b)", value: (p: Point) => p.p95Ms, show: (v: number) => fmt.ms(v) },
  { key: "2xx", label: "2xx", color: "var(--success, #16a34a)", value: (p: Point) => p["2xx"], show: (v: number) => fmt.n(v) },
] as const;

function Line({ points, s, releases, open, onOpen, t0, t1 }: { points: Point[]; s: (typeof SERIES)[number]; releases: SiteRelease[]; open: string | null; onOpen(id: string): void; t0: number; t1: number }) {
  const W = 600,
    H = 80;
  const vals = points.map((p) => s.value(p));
  const nums = vals.filter((v): v is number => v != null);
  const max = Math.max(1, ...nums);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const d = points
    .map((p, i) => (vals[i] == null ? null : `${x(p.t)},${H - ((vals[i] as number) / max) * (H - 4)}`))
    .filter(Boolean)
    .map((xy, i) => `${i ? "L" : "M"}${xy}`)
    .join(" ");
  const last = nums.at(-1);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-medium text-foreground">{s.label}</span>
        <span className="text-muted-foreground tabular-nums">{last == null ? "–" : s.show(last)}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H + 12}`} className="h-24 w-full overflow-visible" preserveAspectRatio="none" role="img" aria-label={`${s.label} over time`}>
        <path d={d} fill="none" stroke={s.color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
        {releases.map((r) => (
          <g key={r.release} className="cursor-pointer" onClick={() => onOpen(r.release)}>
            <title>{`Release ${r.release.slice(0, 12)} · ${new Date(r.firstSeenMs).toLocaleString()}`}</title>
            <line x1={x(r.firstSeenMs)} x2={x(r.firstSeenMs)} y1={0} y2={H} stroke="currentColor" strokeOpacity={open === r.release ? 0.9 : 0.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
            <rect x={x(r.firstSeenMs) - 6} y={H} width={12} height={12} fill="transparent" />
            <rect x={x(r.firstSeenMs) - 3} y={H + 2} width={6} height={8} className="fill-primary stroke-foreground" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
    </div>
  );
}

function ReleaseDrawer({ release, meta, points, range, onClose }: { release: SiteRelease; meta: ReleaseMeta | null; points: Point[]; range: Range; onClose(): void }) {
  const a = aroundRelease(points, release.firstSeenMs, SPAN[range]);
  const span = spanLabel(range);
  const tiles: Array<{ label: string; now: number | null; before: number | null; kind: "rel" | "pts"; invert?: boolean }> = [
    { label: "Requests", now: a.after.requests, before: a.before.requests, kind: "rel" },
    { label: "5xx rate", now: a.after.rate5xx, before: a.before.rate5xx, kind: "pts", invert: true },
    { label: "Latency p95", now: a.after.p95, before: a.before.p95, kind: "rel", invert: true },
    { label: "2xx", now: a.after.ok, before: a.before.ok, kind: "rel" },
  ];
  return (
    <div className="mt-3 rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Release</span>
        <code className="font-mono text-xs">{release.release.slice(0, 12)}</code>
        <Badge size="sm" variant="secondary">{new Date(release.firstSeenMs).toLocaleString()}</Badge>
        {meta && (
          <Badge size="sm" variant="secondary">
            {meta.author} · {meta.via}
          </Badge>
        )}
        {meta?.message && <span className="min-w-0 truncate text-muted-foreground">“{meta.message}”</span>}
        <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Close" onClick={onClose}>
          <XClose size={14} />
        </Button>
      </div>
      {!meta && <p className="mt-1 text-xs text-muted-foreground">This release isn't in the site's release list (cms/releases), so its author and message are unknown.</p>}
      {a.empty ? (
        <p className="mt-2 text-xs text-muted-foreground">Not enough traffic on both sides of this release to compare.</p>
      ) : (
        <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
          {tiles.map((t) => (
            <div key={t.label} className="rounded-lg border border-border bg-card p-2">
              <p className="text-[11px] text-muted-foreground">
                {t.label} · {span} after vs before
              </p>
              <div className="h-5">
                <Delta now={t.now} before={t.before} kind={t.kind} invert={t.invert} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Timeline({ points, releases, range }: { points: Point[]; releases: SiteRelease[]; range: Range }) {
  const [open, setOpen] = useState<string | null>(null);
  const meta = useReleaseMeta();
  const step = points.length > 1 ? points[1]!.t - points[0]!.t : 0;
  const t0 = points[0]?.t ?? 0;
  const t1 = (points.at(-1)?.t ?? 0) + step;
  const seen = releases.filter((r) => r.firstSeenMs >= t0 && r.firstSeenMs <= t1);
  const opened = seen.find((r) => r.release === open) ?? null;
  return (
    <div>
      <div className="grid gap-x-6 gap-y-3 lg:grid-cols-2">
        {SERIES.map((s) => (
          <Line key={s.key} points={points} s={s} releases={seen} open={open} onOpen={(id) => setOpen(id === open ? null : id)} t0={t0} t1={t1} />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground tabular-nums">
        <span>{points[0] && fmt.time(points[0].t, range)}</span>
        {seen.length > 0 && <span>Click a release marker for who published it and what changed after it.</span>}
        <span>{points.at(-1) && fmt.time(points.at(-1)!.t, range)}</span>
      </div>
      {opened && <ReleaseDrawer release={opened} meta={releaseMetaOf(meta, opened.release)} points={points} range={range} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** The CMS pages of the open draft (path → page block name), empty until the content index is read. */
function usePages(): Map<string, string> {
  const ed = useEditorOptional();
  const index = ed?.index ?? null;
  const meta = ed?.meta ?? null;
  return useMemo(() => new Map(index ? pagesOf(index, meta).map((p) => [p.path, p.name] as const) : []), [index, meta]);
}

function OpenInEditor({ page }: { page: string | null }) {
  const open = useOpenPage();
  if (!open) return null;
  return (
    <Button size="xs" variant="outline" className="whitespace-nowrap" onClick={() => open(page)}>
      Open in editor
    </Button>
  );
}

function ErrorsBlock({ state, limit }: { state: Load<ErrorRow[]>; limit?: number }) {
  const pages = usePages();
  return (
    <Block
      title="Errors by section / loader"
      state={state}
      empty={(d) => list(d).length === 0}
      action={(d) => <Badge size="sm" variant="destructive">{fmt.n(list(d).reduce((n, e) => n + e.count, 0))}</Badge>}
    >
      {(d) => (
        <Table
          rows={[...list(d)].sort((a, b) => b.count - a.count).slice(0, limit)}
          empty="No errors."
          cols={[
            { label: "Source", cell: (r) => <code className="font-mono text-xs whitespace-nowrap" title={r.source ?? undefined}>{r.source ? r.source.split("/").pop() : "–"}</code> },
            { label: "Code", cell: (r) => (r.code ? <Badge size="sm" variant="destructive">{r.code}</Badge> : "–") },
            { label: "Route", cell: (r) => <code className="font-mono text-xs whitespace-nowrap">{r.route ?? "–"}</code> },
            { label: "Message", grow: true, cell: (r) => <span title={r.message}>{r.message}</span> },
            { label: "Count", right: true, cell: (r) => fmt.n(r.count) },
            { label: "Last seen", right: true, cell: (r) => fmt.ago(r.lastSeenMs) },
            { label: " ", right: true, cell: (r) => <OpenInEditor page={(r.route && pages.get(r.route)) || null} /> },
          ]}
        />
      )}
    </Block>
  );
}

function RoutesBlock({ state }: { state: Load<RouteRow[]> }) {
  const pages = usePages();
  return (
    <Block title="Routes × CMS pages" state={state} empty={(d) => list(d).length === 0} rows={5}>
      {(d) => {
        const rows = list(d);
        const max = Math.max(1, ...rows.map((r) => r.requests));
        return (
          <>
            <Table
              rows={rows}
              empty="No requests."
              cols={[
                { label: "Route", cell: (r) => <code className="font-mono text-xs whitespace-nowrap">{r.route}</code> },
                {
                  label: "CMS page",
                  grow: true,
                  cell: (r) => {
                    const p = pages.get(r.route);
                    return p ? <span className="font-medium">{blockLabel(p)}</span> : <span className="text-muted-foreground">no exact match</span>;
                  },
                },
                { label: "Requests", right: true, cell: (r) => <span className="flex items-center justify-end gap-2">{fmt.n(r.requests)} <Bar v={r.requests} max={max} /></span> },
                { label: "p95", right: true, cell: (r) => fmt.ms(r.p95Ms) },
                { label: "Errors", right: true, cell: (r) => <span className={r.errorRate > 0.01 ? "text-destructive" : ""}>{fmt.pct(r.errorRate)}</span> },
                { label: " ", right: true, cell: (r) => (pages.has(r.route) ? <OpenInEditor page={pages.get(r.route)!} /> : null) },
              ]}
            />
            <p className="mt-2 text-xs text-muted-foreground">A route matches a page when the route is exactly the page's path.</p>
          </>
        );
      }}
    </Block>
  );
}

function AudienceBlock({ range, nonce }: { range: AudienceRange; nonce: number }) {
  const pages = useMonitor<Ranks>("audience", { view: "pages", range }, nonce);
  const sources = useMonitor<Ranks>("audience", { view: "sources", range }, nonce);
  const pageRows = pages.kind === "ok" && !pages.reason ? list(pages.data?.rows) : [];
  const sourceRows = sources.kind === "ok" && !sources.reason ? list(sources.data?.rows) : [];
  const loading = pages.kind === "loading" || sources.kind === "loading";
  const state: Load<null> = loading ? LOADING : { kind: "ok", data: null };
  if (!loading && pageRows.length === 0 && sourceRows.length === 0) return null;
  return (
    <Block title="Top pages & sources" state={state} empty={() => false} rows={5}>
      {() => (
        <div className={cn("grid gap-6", pageRows.length > 0 && sourceRows.length > 0 && "lg:grid-cols-2")}>
          {pageRows.length > 0 && (
            <div>
              <p className="mb-1 text-xs text-muted-foreground">Pages · pageviews</p>
              <Ranked rows={pageRows} mono />
            </div>
          )}
          {sourceRows.length > 0 && (
            <div>
              <p className="mb-1 text-xs text-muted-foreground">Sources · visitors</p>
              <Ranked rows={sourceRows} />
            </div>
          )}
        </div>
      )}
    </Block>
  );
}

const VITALS = [
  { key: "lcp_p75", label: "LCP", good: 2500, poor: 4000, unit: "ms" },
  { key: "inp_p75", label: "INP", good: 200, poor: 500, unit: "ms" },
  { key: "cls_p75", label: "CLS", good: 0.1, poor: 0.25, unit: "" },
  { key: "fcp_p75", label: "FCP", good: 1800, poor: 3000, unit: "ms" },
  { key: "ttfb_p75", label: "TTFB", good: 800, poor: 1800, unit: "ms" },
] as const;
type VitalsData = { vitals?: Array<Record<string, number | null>>; previous?: Array<Record<string, number | null>> | Record<string, number | null> };

function VitalsBlock({ range, nonce }: { range: Range; nonce: number }) {
  const status = useMonitor<{ registered?: boolean }>("analytics/status", {}, nonce);
  const registered = status.kind === "ok" && status.data?.registered === true;
  const vitals = useVitals(registered, range === "1h" ? "24h" : range, nonce);
  if (status.kind !== "loading" && !registered) return null;
  const state: Load<VitalsData> = status.kind === "loading" ? LOADING : vitals;
  return (
    <Block title="Core Web Vitals (p75)" state={state} empty={(d) => !VITALS.some((m) => d.vitals?.[0]?.[m.key] != null)}>
      {(d) => {
        const v = d.vitals![0]!;
        const prev = Array.isArray(d.previous) ? d.previous[0] : d.previous;
        return (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {VITALS.filter((m) => v[m.key] != null).map((m) => {
              const val = v[m.key]!;
              const band = val <= m.good ? "good" : val <= m.poor ? "needs work" : "poor";
              return (
                <div key={m.key} className="rounded-lg border border-border p-3">
                  <p className="text-xs text-muted-foreground">{m.label}</p>
                  <p className="text-xl font-semibold tabular-nums">{m.unit ? fmt.ms(val) : val.toFixed(3)}</p>
                  <div className="flex items-center gap-2">
                    <Badge size="sm" variant={band === "good" ? "success" : band === "poor" ? "destructive" : "warning"}>{band}</Badge>
                    {prev && <Delta now={val} before={prev[m.key] ?? null} kind="rel" invert />}
                  </div>
                </div>
              );
            })}
            {typeof v.samples === "number" && <p className="col-span-full text-xs text-muted-foreground">{fmt.n(v.samples)} samples</p>}
          </div>
        );
      }}
    </Block>
  );
}

type Tile = { label: string; value: string; delta: ReactNode };

function SummaryBlock({ range, nonce }: { range: Range; nonce: number }) {
  const site = useMonitor<{ current: Period; previous: Period }>("site/data", { view: "summary", range }, nonce);
  const raw = useMonitor<{ summary?: Aud; previous?: Aud } & Partial<Aud>>("audience", { view: "summary", range: audienceRange(range) }, nonce);
  const tiles: Tile[] = [];
  if (site.kind === "ok" && !site.reason && site.data?.current) {
    const c = site.data.current,
      p = site.data.previous;
    tiles.push({ label: "Requests", value: fmt.n(c.requests), delta: p && <Delta now={c.requests} before={p.requests} kind="rel" /> });
    tiles.push({ label: "5xx error rate", value: fmt.pct(c.errorRate, 2), delta: p && <Delta now={c.errorRate} before={p.errorRate} kind="pts" invert /> });
    if (c.p95Ms != null) tiles.push({ label: "Latency p95", value: fmt.ms(c.p95Ms), delta: p && <Delta now={c.p95Ms} before={p.p95Ms} kind="rel" invert /> });
  }
  if (raw.kind === "ok" && !raw.reason && raw.data) {
    // Studio answers { summary, previous } (older builds: the summary itself with `previous`).
    const c = (raw.data.summary ?? raw.data) as Aud,
      p = raw.data.previous;
    if (typeof c.visitors === "number") tiles.push({ label: "Visitors", value: fmt.n(c.visitors), delta: p && <Delta now={c.visitors} before={p.visitors} kind="rel" /> });
    if (typeof c.pageviews === "number") tiles.push({ label: "Pageviews", value: fmt.n(c.pageviews), delta: p && <Delta now={c.pageviews} before={p.pageviews} kind="rel" /> });
    if (c.bounceRate != null) tiles.push({ label: "Bounce rate", value: fmt.pct(c.bounceRate, 0), delta: p && <Delta now={c.bounceRate} before={p.bounceRate} kind="pts" invert /> });
  }
  const loading = site.kind === "loading" || raw.kind === "loading";
  if (!loading && tiles.length === 0) return null;
  return <Kpis tiles={tiles} loading={loading} />;
}

const KPI_SKELETON = ["Requests", "5xx error rate", "Latency p95", "Visitors", "Pageviews", "Bounce rate"];

function Kpis({ tiles, loading }: { tiles: Tile[]; loading: boolean }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {loading
        ? KPI_SKELETON.map((l) => (
            <div key={l} className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs text-muted-foreground">{l}</p>
              <Skeleton className="mt-2 h-7 w-20" />
            </div>
          ))
        : tiles.map((t) => (
            <div key={t.label} className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs text-muted-foreground">{t.label}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{t.value}</p>
              <div className="mt-0.5 flex h-4 items-center gap-1">
                {t.delta}
                {t.delta && <span className="text-[11px] text-muted-foreground">vs previous</span>}
              </div>
            </div>
          ))}
    </div>
  );
}

const audienceRange = (r: Range): AudienceRange => (r === "1h" ? "24h" : r);

function TimelineBlock({ range, nonce }: { range: Range; nonce: number }) {
  const timeline = useMonitor<Point[]>("site/data", { view: "timeline", range }, nonce);
  const releases = useMonitor<SiteRelease[]>("site/data", { view: "releases", range }, nonce);
  const rels = releases.kind === "ok" ? list(releases.data) : [];
  return (
    <Block title="Timeline" state={timeline} empty={(d) => !list(d).some((p) => p.requests > 0)} rows={6}>
      {(pts) => <Timeline points={list(pts)} releases={rels} range={range} />}
    </Block>
  );
}

function Overview({ range, nonce }: { range: Range; nonce: number }) {
  const errors = useMonitor<ErrorRow[]>("site/data", { view: "errors", range }, nonce);
  return (
    <>
      <SummaryBlock range={range} nonce={nonce} />
      <TimelineBlock range={range} nonce={nonce} />
      <ErrorsBlock state={errors} limit={5} />
    </>
  );
}

function PagesTab({ range, nonce }: { range: Range; nonce: number }) {
  const routes = useMonitor<RouteRow[]>("site/data", { view: "routes", range }, nonce);
  return (
    <>
      <RoutesBlock state={routes} />
      <AudienceBlock range={audienceRange(range)} nonce={nonce} />
    </>
  );
}

function ErrorsTab({ range, nonce }: { range: Range; nonce: number }) {
  const errors = useMonitor<ErrorRow[]>("site/data", { view: "errors", range }, nonce);
  return <ErrorsBlock state={errors} />;
}

function TrafficTab({ range, nonce }: { range: Range; nonce: number }) {
  return (
    <>
      <AudienceBlock range={audienceRange(range)} nonce={nonce} />
      <VitalsBlock range={range} nonce={nonce} />
      {range === "1h" && <p className="text-xs text-muted-foreground">Traffic and vitals use 24 h, their shortest range.</p>}
    </>
  );
}

type Tab = "overview" | "pages" | "errors" | "traffic" | "logs";
const TABS: Array<[Tab, string]> = [
  ["overview", "Overview"],
  ["pages", "Pages"],
  ["errors", "Errors"],
  ["traffic", "Traffic & vitals"],
  ["logs", "Logs"],
];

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

/** While the availability check runs: the section's real frame with the Overview's skeletons, and every control
 * inert so nothing can be opened before the answer. */
export function MonitorTabs({ pending = false }: { pending?: boolean }) {
  const [tab, setTab] = useState<Tab>("overview");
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
        description={`Last ${range === "1h" ? "hour" : range === "24h" ? "24 hours" : "7 days"}, compared with the period before`}
        actions={
          <>
            <Segmented<Range> disabled={pending} value={range} onChange={setRange} options={[["1h", "1 h"], ["24h", "24 h"], ["7d", "7 d"]]} />
            <Button variant="ghost" size="icon-sm" aria-label="Refresh" disabled={pending} onClick={() => setNonce(nonce + 1)}>
              <RefreshCw01 size={14} />
            </Button>
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Segmented<Tab> disabled={pending} value={tab} onChange={setTab} options={TABS} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 p-6" aria-busy={pending || undefined}>
          {pending && <OverviewSkeleton />}
          {!pending && tab === "overview" && <Overview range={range} nonce={nonce} />}
          {!pending && tab === "pages" && <PagesTab range={range} nonce={nonce} />}
          {!pending && tab === "errors" && <ErrorsTab range={range} nonce={nonce} />}
          {!pending && tab === "traffic" && <TrafficTab range={range} nonce={nonce} />}
          {!pending && tab === "logs" && <Logs range={range} nonce={nonce} />}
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

/** The Overview's layout with every block loading, shown before the availability check answers. */
function OverviewSkeleton() {
  return (
    <>
      <Kpis tiles={[]} loading />
      <Block title="Timeline" state={LOADING} empty={() => true} rows={6}>
        {() => null}
      </Block>
      <Block title="Errors by section / loader" state={LOADING} empty={() => true}>
        {() => null}
      </Block>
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
        if (off && !off.setup) failed("analytics/data", { view: "vitals" }, off.why);
        set(off ? { kind: "off", ...off } : { kind: "ok", data: ((body as { data?: unknown }).data ?? {}) as never });
      },
      (e) => {
        if (!live) return;
        failed("analytics/data", { view: "vitals" }, String(e));
        set({ kind: "error", message: String(e) });
      },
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

