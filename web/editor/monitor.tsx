// Monitoring of a v8 site, from Studio's monitoring routes and the editor's own warehouse reads (see src/studio.ts
// monitorCall): three tabs. Overview: requests and errors by kind with releases, one pages table, runtime. Logs: the
// error groups and the event stream. Tráfego: audience and Web Vitals (Deco Analytics), the pages and one page's
// detail. The range in the header applies to every read. Read only.
import { localeTag, decimal, tr, trn } from "@/i18n/use-t.ts";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { BigButton, Facts, Group, Pick, PillOver, Row, SearchField, usePill } from "./pill";
import { SectionHeader } from "./ui/section";
import { Segmented } from "./ui/segmented";
import { PersonAvatar } from "../avatars.tsx";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertCircle, CheckCircle, ChevronRight, RefreshCw01, SearchMd, XClose } from "@untitledui/icons";
import { blockLabel, pagesOf, type ReleasesPage } from "./cms";
import { BAND_CHIP, bandLabel, bandOf, BigNumber, CountUp, DeltaChip, deltaOf, filterEvents, GrowBar, LOG_LEVELS, LogsHistogram, LOGS_VISIBLE_STEP, MiniCombo, revealMore, RingGauge, Sparkline, StackBar, TimelineChart, TimelineSkeleton, type ErrorKind, type Flag } from "./monitor-viz";
import { fmtBytes, hasRuntimeData, HEAP_WARN, runtimeHints, type RuntimeData } from "./runtime-health";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useFocus } from "./focus";
import { useEditorOptional } from "./store";
import { authorOf, initialsOf, usePeople, type Person } from "./people";
import { toast } from "sonner";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** GET one monitoring path with its query; resolves to Studio's status and JSON body. */
export type MonitorTransport = (path: string, query: Record<string, string>) => Promise<{ status: number; body: unknown }>;

const Ctx = createContext<MonitorTransport | null>(null);
export const MonitorProvider = ({ call, children }: { call: MonitorTransport; children: ReactNode }) => <Ctx.Provider value={call}>{children}</Ctx.Provider>;

type Range = "1h" | "24h" | "7d";
type Load<T> = { kind: "loading" } | { kind: "ok"; data: T; reason?: string; window?: { startMs: number; endMs: number; stepS: number } } | { kind: "off"; why: string; setup: boolean } | { kind: "error"; message: string };

/** Who answered a failed read: the editor's own warehouse reads tag `source`; anything untagged came through Studio. */
const SOURCES: Record<string, string> = { clickhouse: "ClickHouse", get editor() {
      return tr("monitor.theEditor");
    }, get "customer-lake"() {
      return tr("monitor.theCustomerLake");
    }, get "control-plane"() {
      return tr("monitor.theControlPlane");
    }, onedollar: "OneDollarStats", analytics: "Deco Analytics" };
export const answeredBy = (source: string | undefined) => (source && Object.hasOwn(SOURCES, source) ? SOURCES[source]! : "Studio");

/** Why monitoring is off; `setup` when it means monitoring isn't set up (the plan, a traffic source, the data). */
function why(status: number, body: unknown): { why: string; setup: boolean } | null {
  const b = (body ?? {}) as { code?: string; available?: boolean; reason?: string; error?: string; source?: string };
  if (status === 403 && b.code === "feature_not_in_plan") return { why: tr("monitor.monitoringIsNotInThisOrganizations"), setup: true };
  if (status === 403) return { why: tr("monitor.youCantSeeThisSitesMonitoring"), setup: false };
  if (status === 404) return { why: tr("monitor.doesntListThisSiteAsOwned", { source: answeredBy(b.source) }), setup: false };
  if (status >= 400) return { why: tr("monitor.answered", { source: answeredBy(b.source), status }), setup: false };
  if (b.available === false) return { why: b.reason === "no-source" ? tr("monitor.noTrafficSourceForThisSite") : tr("monitor.monitoringDataIsntAvailableForThis"), setup: true };
  return null;
}

/** Monitoring isn't set up or sends no data: the docs of telemetry and analytics, and a prompt to set them up. */
const MONITOR_DOCS = [DOCS.telemetry, DOCS.telemetrySdk, DOCS.analytics];
const MONITOR_TASK = "Set up monitoring (telemetry and analytics of deco Blocks v8) for {site} in this repository";
const SETUP_REASONS = new Set(["no_telemetry", "server_metric_missing"]);

function MonitorSetup({ title, size }: { title: string; size?: "page" | "inline" }) {
  return <EmptyWithPrompt size={size} title={title} body={size === "inline" ? undefined : tr("monitor.setUpTelemetryInTheSites")} docs={MONITOR_DOCS} task={MONITOR_TASK} />;
}

/** Whether the site has monitoring at all, decided once for the whole section before any tab renders. */
export type Availability = { kind: "loading" } | { kind: "on" } | { kind: "audience-only"; title: string } | { kind: "off"; title: string; setup: boolean };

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

/** Probe the independent audience source only when the server metrics are missing. A refusal is not a reason to
 * probe another source. */
async function siteAvailability(call: MonitorTransport): Promise<Availability> {
  const { status, body } = await call("site/data", { ...AVAILABILITY_QUERY });
  const result = availability(status, body);
  const b = body as { available?: boolean; reason?: string } | null;
  if (result.kind !== "off" || !result.setup || status !== 200 || b?.available === false || !SETUP_REASONS.has(b?.reason ?? "")) return result;
  try {
    const audience = await call("audience", { ...AVAILABILITY_QUERY });
    if (audience.status === 200 && (audience.body as { available?: boolean } | null)?.available === true) return { kind: "audience-only", title: result.title };
    // The audience source can refuse the plan, access or ownership independently. Keep that refusal.
    if ([401, 403, 404].includes(audience.status)) return availability(audience.status, audience.body);
  } catch {
    // Without evidence of an audience source, keep the telemetry setup state.
  }
  return result;
}

/** One availability check per transport (one per site), shared by every mount of the section and every tab. */
const checks = new WeakMap<MonitorTransport, Promise<Availability>>();
export function checkAvailability(call: MonitorTransport): Promise<Availability> {
  let p = checks.get(call);
  if (!p) {
    p = siteAvailability(call).catch(() => ({ kind: "on" }) as const);
    checks.set(call, p);
    // Do not cache a missing source forever. After telemetry setup, the next mount checks again.
    void p.then((a) => a.kind !== "on" && checks.get(call) === p && checks.delete(call));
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
  toast.error(tr("monitor.monitoringCouldntRead", { what }), { id: `monitor:${what}`, description: message });
}

/** On a phone the last answer stays while the same thing is read again, and when that read fails: a skeleton in its place
 * closed the drawer of a page and forgot the order of the list. */
function useMonitor<T>(path: string, query: Record<string, string>, refreshKey: number): Load<T> {
  const call = useContext(Ctx)!;
  const phone = usePill() !== null;
  const read = useRef<{ call: MonitorTransport; what: string } | null>(null);
  const [state, setState] = useState<Load<T>>({ kind: "loading" });
  const key = JSON.stringify(query);
  useEffect(() => {
    let live = true;
    const what = `${path} ${key}`;
    const again = phone && read.current?.call === call && read.current.what === what;
    read.current = { call, what };
    /** What is there stays; anything else gives way to `next`. */
    const unlessShown = (next: Load<T>) => setState((now) => (again && now.kind === "ok" ? now : next));
    unlessShown({ kind: "loading" });
    call(path, query).then(
      ({ status, body }) => {
        if (!live) return;
        const off = why(status, body);
        if (off) {
          if (off.setup) return setState({ kind: "off", ...off });
          failed(path, query, off.why);
          return unlessShown({ kind: "off", ...off });
        }
        const b = body as { data?: T; reason?: string; window?: { startMs: number; endMs: number; stepS: number } };
        setState({ kind: "ok", data: (b.data ?? body) as T, reason: b.reason, window: b.window });
      },
      (e) => {
        if (!live) return;
        const message = e instanceof Error ? e.message : String(e);
        failed(path, query, message);
        unlessShown({ kind: "error", message });
      },
    );
    return () => {
      live = false;
    };
  }, [call, path, key, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

const REASONS: Record<string, string> = {
  get no_telemetry() {
      return tr("monitor.noTelemetryFromThisSiteYet");
    },
  get server_metric_missing() {
      return tr("monitor.thisSitesDecocmsBlocksIsToo");
    },
  get no_requests() {
      return tr("monitor.noRequestsInThisPeriod");
    },
};

const fmt = {
  n: (v: number) => (v >= 1e6 ? `${decimal(v / 1e6, 1)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(0)}k` : v >= 1e3 ? `${decimal(v / 1e3, 1)}k` : String(Math.round(v))),
  ms: (v: number | null | undefined) => (v == null ? "–" : v >= 1000 ? `${decimal(v / 1000, 2)} s` : `${Math.round(v)} ms`),
  pct: (v: number | null | undefined, digits = 1) => (v == null ? "–" : `${decimal(v * 100, digits)}%`),
  ago: (ms: number) => {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    return s < 90 ? tr("monitor.sAgo", { count: Math.round(s) }) : s < 5400 ? tr("monitor.minAgo", { count: Math.round(s / 60) }) : s < 129600 ? tr("monitor.hAgo", { count: Math.round(s / 3600) }) : tr("monitor.dAgo", { count: Math.round(s / 86400) });
  },
  time: (ms: number, range: Range) => new Date(ms).toLocaleString(localeTag(), range === "7d" ? { weekday: "short", hour: "2-digit" } : { hour: "2-digit", minute: "2-digit" }),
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

interface Period {
  requests: number;
  errors5xx: number;
  errorRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
  cacheHitRate: number | null;
}

type Point = { t: number; requests: number; "2xx": number; "3xx": number; "4xx": number; "5xx": number; p95Ms: number | null };
type SiteRelease = { release: string; firstSeenMs: number };
type ReleaseMeta = NonNullable<ReleasesPage["revisions"][number]["meta"]>;
type ErrorRow = { message: string; route: string | null; code: string | null; source: string | null; count: number; lastSeenMs: number };
/** One row of the pages table (`site/pages`, src/monitor-pages.ts). */
type PageStat = { route: string; page: string; requests: number; errors5xx: number; errors4xx: number; errorRate: number; p50Ms: number | null; p95Ms: number | null; cacheHitRate: number | null; series: Array<{ t: number; requests: number; errors5xx: number }> };

/** A block of the view: `skeleton` (the block's own layout, at its loaded size) while loading, hidden when its read
 * failed (a toast says so) or has no data. `children` is a render function called after early returns: it must not
 * call hooks (put them in a component). */
function Block<T>({ title, state, empty, skeleton, skeletonAction, action, className, children }: { title: string; state: Load<T>; empty(d: T): boolean; skeleton: ReactNode; skeletonAction?: ReactNode; action?(d: T): ReactNode; className?: string; children(d: T): ReactNode }) {
  if (state.kind === "loading")
    return (
      <Card title={title} className={className} action={skeletonAction}>
        <div aria-busy="true" className="contents">
          {skeleton}
        </div>
      </Card>
    );
  if (state.kind !== "ok" || state.reason || state.data == null || empty(state.data)) return null;
  return (
    <Card title={title} action={action?.(state.data)} className={className}>
      {children(state.data)}
    </Card>
  );
}

const list = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);

/** The releases of the site (cms/releases), by id, for the flags' author and message; empty when unreadable. */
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
      (e: unknown) => live && toast.error(tr("monitor.monitoringCouldntReadTheReleases"), { id: "monitor:releases", description: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [client, tick]);
  return meta;
}

const peopleError = (e: unknown) =>
  toast.error(tr("monitor.monitoringCouldntReadWhoMadeThe"), { id: "monitor:people", description: e instanceof Error ? e.message : String(e) });

/** The monitoring transport of the site, when inside a `MonitorProvider`. */
export const useMonitorTransport = (): MonitorTransport | null => useContext(Ctx);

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

/** The flag of a release seen in traffic: its message and who launched it (name, avatar or initials). The commit
 * hash is kept as `hash` for the card's secondary text; a release without meta is "Release" at its time. */
export function flagOf(r: SiteRelease, meta: ReleaseMeta | null, time: (ms: number) => string, people: Map<string, Person> = new Map()): Flag {
  const who = authorOf(meta?.author, people);
  const author = who ? who.name || who.email : null;
  return {
    id: r.release,
    atMs: r.firstSeenMs,
    label: meta?.message?.trim() || tr("monitor.release", { time: time(r.firstSeenMs) }),
    initial: author ? initialsOf(author) : "·",
    author,
    image: who?.image ?? null,
    hash: r.release.slice(0, 7),
  };
}

function ReleaseCard({ flag, points, range }: { flag: Flag; points: Point[]; range: Range }) {
  const a = aroundRelease(points, flag.atMs, SPAN[range]);
  const rows: Array<{ label: string; now: number | null; before: number | null; kind: "rel" | "pts"; invert?: boolean; show(v: number | null): string }> = [
    { label: tr("monitor.5xxRate"), now: a.after.rate5xx, before: a.before.rate5xx, kind: "pts", invert: true, show: (v) => fmt.pct(v, 2) },
    { label: tr("monitor.latencyP95"), now: a.after.p95, before: a.before.p95, kind: "rel", invert: true, show: fmt.ms },
    { label: tr("monitor.requests"), now: a.after.requests, before: a.before.requests, kind: "rel", show: (v) => (v == null ? "–" : fmt.n(v)) },
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {flag.author ? (
          <PersonAvatar image={flag.image} name={flag.author} size="xs" className="shrink-0" />
        ) : (
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">{flag.initial}</span>
        )}
        <span className="min-w-0 truncate font-medium">{flag.author ?? <span className="font-mono">{flag.hash}</span>}</span>
        {flag.author && <span className="shrink-0 font-mono text-muted-foreground">{flag.hash}</span>}
        <span className="ml-auto text-muted-foreground">{new Date(flag.atMs).toLocaleString(localeTag(), { dateStyle: "short", timeStyle: "short" })}</span>
      </div>
      <p className="text-sm font-medium">{flag.label}</p>
      {flag.changes != null && <p className="text-muted-foreground">{trn("monitor.changeCount", flag.changes)}</p>}
      {a.empty ? (
        <p className="text-muted-foreground">{tr("monitor.notEnoughTrafficOnBothSides")}</p>
      ) : (
        <>
          <p className="text-muted-foreground">{tr("monitor.afterVsBefore", { range: spanLabel(range) })}</p>
          {rows.map((r) => (
            <div key={r.label} className="flex items-center gap-2">
              <span className="text-muted-foreground">{r.label}</span>
              <span className="ml-auto tabular-nums">
                {r.show(r.before)} → <b className="font-medium">{r.show(r.now)}</b>
              </span>
              <DeltaChip now={r.now} before={r.before} kind={r.kind} invert={r.invert} />
            </div>
          ))}
        </>
      )}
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

/** Whether an error's source is a section or a loader, from its path. */
export const sourceKind = (source: string | null): "section" | "loader" | null => (!source ? null : /(^|\/)sections\//.test(source) ? "section" : /(^|\/)loaders\//.test(source) || source.includes(" · ") ? "loader" : null);

/** The error groups' layout, shared by their skeleton. */
export const ERROR_ROW = { list: "divide-y divide-border", item: "flex w-full items-center gap-3 py-2 text-left", count: "min-w-16 text-2xl font-semibold text-foreground", head: "flex min-w-0 items-center gap-1.5" } as const;

export function ErrorsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <ul className={ERROR_ROW.list} data-skeleton="errors">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className={ERROR_ROW.item}>
          <span className={cn(ERROR_ROW.count, "flex h-8 items-center")}>
            <Skeleton className="h-7 w-14" />
          </span>
          <div className="min-w-0 flex-1">
            <div className={cn(ERROR_ROW.head, "h-4")}>
              <Skeleton className="h-4 w-14 rounded-full" />
              <Skeleton className="h-3 w-40" />
            </div>
            <div className="flex h-4 items-center">
              <Skeleton className="h-3 w-3/4" />
            </div>
          </div>
          <Skeleton className="h-3 w-12 shrink-0" />
        </li>
      ))}
    </ul>
  );
}

const groupKey = (message: string, route: string | null) => `${message}\u0000${route ?? ""}`;

/** One error group: count, section / loader badge, source, code, route and message, its sparkline, last seen. */
function ErrorItem({ r, spark, onOpen }: { r: ErrorRow; spark?: number[]; onOpen?: () => void }) {
  const kind = sourceKind(r.source);
  const body = (
    <>
      <CountUp value={r.count} format={fmt.n} className={ERROR_ROW.count} />
      <div className="min-w-0 flex-1">
        <div className={ERROR_ROW.head}>
          {kind && (
            <Badge size="sm" variant="secondary">
              {kind}
            </Badge>
          )}
          <code className="truncate font-mono text-xs" title={r.source ?? undefined}>
            {r.source ? r.source.split("/").pop() : "–"}
          </code>
          {r.code && (
            <Badge size="sm" variant="destructive">
              {r.code}
            </Badge>
          )}
        </div>
        <p className="truncate text-xs text-muted-foreground" title={r.message}>
          {r.route && <code className="mr-1 font-mono">{r.route}</code>}
          {r.message}
        </p>
      </div>
      {spark && spark.some((v) => v > 0) && <Sparkline values={spark} color="var(--destructive)" className="hidden h-7 w-28 shrink-0 sm:block" />}
      <span className="w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{fmt.ago(r.lastSeenMs)}</span>
    </>
  );
  return (
    <li>
      {onOpen ? (
        <button type="button" className={cn(ERROR_ROW.item, "rounded-md px-1 hover:bg-accent/50")} onClick={onOpen}>
          {body}
        </button>
      ) : (
        <div className={ERROR_ROW.item}>{body}</div>
      )}
    </li>
  );
}

/** The tone of a cell by thresholds (lower is better). */
const heat = (v: number, ok: number, bad: number) => (v <= ok ? "" : v <= bad ? "bg-warning/10 text-warning" : "bg-destructive/10 text-destructive");
const HEAT = "rounded px-1.5 py-0.5 font-medium";
const ERROR_HEAT = [0.005, 0.015] as const;
const P95_HEAT = [1000, 2500] as const;

// ---- Overview ------------------------------------------------------------------------------------------------------

type ErrorKindsData = { kinds: Array<{ t: number; section: number; loader: number; other: number }>; groups: Array<{ message: string; route: string; series: number[] }> };

const okData = <T,>(s: Load<T>): T | null => (s.kind === "ok" && !s.reason && s.data != null ? s.data : null);

/** The totals while they load. */
const TotalsSkeleton = () => <Skeleton className="h-4 w-72" />;

/** The chart's header: requests, 5xx rate, p95 and edge cache hit rate of the period, against the period before. */
function Totals({ summary }: { summary: Load<{ current: Period; previous: Period }> }) {
  const d = okData(summary);
  if (summary.kind === "loading") return <TotalsSkeleton />;
  if (!d?.current) return null;
  const c = d.current,
    p = d.previous;
  return (
    <span className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1">
        <b className="font-semibold text-foreground tabular-nums">{fmt.n(c.requests)}</b> {tr("monitor.requests2")}
        {p && <DeltaChip now={c.requests} before={p.requests} kind="rel" />}
      </span>
      <span className="flex items-center gap-1">
        <b className="font-semibold text-foreground tabular-nums">{fmt.pct(c.errorRate, 2)}</b> 5xx
        {p && <DeltaChip now={c.errorRate} before={p.errorRate} kind="pts" invert />}
      </span>
      {c.p95Ms != null && (
        <span>
          p95 <b className="font-semibold text-foreground tabular-nums">{fmt.ms(c.p95Ms)}</b>
        </span>
      )}
      {c.cacheHitRate != null && (
        <span>
          {tr("monitor.cache")} <b className="font-semibold text-foreground tabular-nums">{fmt.pct(c.cacheHitRate)}</b>
        </span>
      )}
    </span>
  );
}


function Timeline({ points, releases, range, kinds, phone }: { points: Point[]; releases: SiteRelease[]; range: Range; kinds: readonly ErrorKind[]; phone?: boolean }) {
  const meta = useReleaseMeta();
  const people = usePeople(useContext(Ctx), peopleError);
  const time = (ms: number) => fmt.time(ms, range);
  const flags = releases.map((r) => flagOf(r, releaseMetaOf(meta, r.release), time, people));
  return <TimelineChart points={points} flags={flags} spanMs={SPAN[range]} time={time} fmtN={fmt.n} fmtMs={fmt.ms} kinds={kinds} phone={phone} card={(f) => <ReleaseCard flag={f} points={points} range={range} />} />;
}

function RequestsErrorsBlock({ range, nonce }: { range: Range; nonce: number }) {
  const timeline = useMonitor<Point[]>("site/data", { view: "timeline", range }, nonce);
  const summary = useMonitor<{ current: Period; previous: Period }>("site/data", { view: "summary", range }, nonce);
  const releases = useMonitor<SiteRelease[]>("site/data", { view: "releases", range }, nonce);
  const rels = releases.kind === "ok" ? list(releases.data) : [];
  const kinds: ErrorKind[] = ["5xx", "4xx"];
  return (
    <Block title={tr("monitor.requestsAndErrors")} state={timeline} empty={(d) => !list(d).some((p) => p.requests > 0)} skeleton={<TimelineSkeleton />} skeletonAction={<TotalsSkeleton />} action={() => <Totals summary={summary} />}>
      {(pts) => <Timeline points={list(pts)} releases={rels} range={range} kinds={kinds} />}
    </Block>
  );
}

type SortKey = "route" | "requests" | "errorRate" | "p50Ms" | "p95Ms" | "cacheHitRate";

/** The page's name: of the CMS page whose path is the route, else what the site reported. */
function pageLabel(p: PageStat, cms: Map<string, string>): string | null {
  const name = cms.get(p.route);
  return name ? blockLabel(name) : p.page && !p.page.startsWith("route:") ? p.page : null;
}

/** The page's name next to its route. */
function PageName({ p, cms }: { p: PageStat; cms: Map<string, string> }) {
  const label = pageLabel(p, cms);
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <code className="truncate font-mono text-xs" title={p.route}>
        {p.route}
      </code>
      {label && <span className="truncate text-xs text-muted-foreground">{label}</span>}
    </span>
  );
}

const byKey = (key: SortKey, desc: boolean) => (a: PageStat, b: PageStat) => {
  const x = a[key] ?? -1,
    y = b[key] ?? -1;
  return (desc ? -1 : 1) * (x > y ? 1 : x < y ? -1 : 0);
};

/** The one pages table: route, requests, 5xx share, p50, p95 and edge cache hit (when the site reports it). */
function PagesTable({ rows }: { rows: PageStat[] }) {
  const cms = usePages();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "requests", desc: true });
  const withCache = rows.some((r) => r.cacheHitRate != null);
  const sorted = [...rows].sort(byKey(sort.key, sort.desc));
  const cols: Array<[SortKey, string]> = [
    ["route", tr("monitor.pathPage")],
    ["requests", tr("monitor.requests")],
    ["errorRate", tr("monitor.errors5xx")],
    ["p50Ms", "p50"],
    ["p95Ms", "p95"],
    ...(withCache ? ([["cacheHitRate", tr("monitor.cacheHit")]] as Array<[SortKey, string]>) : []),
  ];
  const by = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "route" }));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            {cols.map(([k, label], i) => (
              <th key={k} className={cn("pb-2 font-normal whitespace-nowrap", i > 0 && "text-right", i === 0 && "w-full")} aria-sort={sort.key === k ? (sort.desc ? "descending" : "ascending") : undefined}>
                <button type="button" className="hover:text-foreground" onClick={() => by(k)}>
                  {label}
                  {sort.key === k ? (sort.desc ? " ↓" : " ↑") : ""}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sorted.map((r) => (
            <tr key={r.route}>
              <td className="max-w-0 py-1.5 pr-3">
                <PageName p={r} cms={cms} />
              </td>
              <td className="py-1.5 pr-3 text-right font-medium whitespace-nowrap tabular-nums">{fmt.n(r.requests)}</td>
              <td className="py-1.5 pr-3 text-right whitespace-nowrap tabular-nums">
                <span className={cn(HEAT, heat(r.errorRate, ...ERROR_HEAT))}>{fmt.pct(r.errorRate, 2)}</span>
              </td>
              <td className="py-1.5 pr-3 text-right whitespace-nowrap tabular-nums">{fmt.ms(r.p50Ms)}</td>
              <td className="py-1.5 pr-3 text-right whitespace-nowrap tabular-nums">
                <span className={cn(HEAT, r.p95Ms != null && heat(r.p95Ms, ...P95_HEAT))}>{fmt.ms(r.p95Ms)}</span>
              </td>
              {withCache && <td className="py-1.5 pr-3 text-right whitespace-nowrap tabular-nums">{fmt.pct(r.cacheHitRate, 0)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


export function PagesSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2.5 pt-1" data-skeleton="pages">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-5 items-center gap-3">
          <Skeleton className="h-3.5" style={{ width: `${40 - i * 4}%` }} />
          {Array.from({ length: 5 }, (_, j) => (
            <Skeleton key={j} className="ml-auto h-3.5 w-12" />
          ))}
        </div>
      ))}
    </div>
  );
}

const rangeWord = (r: Range) => (r === "1h" ? tr("monitor.lastHour") : r === "24h" ? tr("monitor.last24Hours") : tr("monitor.last7Days"));

function PagesBlock({ state, range }: { state: Load<{ pages: PageStat[] }>; range: Range }) {
  return (
    <Block title={tr("monitor.pages")} state={state} empty={(d) => list(d.pages).length === 0} skeleton={<PagesSkeleton />} action={() => <span className="text-xs text-muted-foreground">{tr("monitor.clickAHeaderToSort", { range: rangeWord(range) })}</span>}>
      {(d) => <PagesTable rows={list(d.pages)} />}
    </Block>
  );
}

// The Overview on a phone: four numbers, the chart, a row for each page.

type Summary = { current: Period; previous: Period };

/** The colour is in the icon: the words are black, to be read on any background. */
const Bad = ({ very = true }: { very?: boolean }) => <AlertCircle size={14} aria-hidden className={cn("inline-block shrink-0 align-[-2px]", very ? "text-destructive" : "text-warning")} />;
const Good = () => <CheckCircle size={14} aria-hidden className="inline-block shrink-0 align-[-2px] text-success" />;

/** Why a page needs a look: the limits of the table of a wide screen, in words. */
function warningOf(r: PageStat, key: SortKey): { very: boolean; text: string } | null {
  const v = key === "errorRate" ? r.errorRate : key === "p95Ms" ? r.p95Ms : null;
  const [ok, bad] = key === "errorRate" ? ERROR_HEAT : P95_HEAT;
  return v == null || v <= ok ? null : { very: v > bad, text: tr(v > bad ? "monitor.veryHigh" : "monitor.high") };
}

/** The four numbers of the period, each with its change against the period before. */
function Numbers({ summary, before }: { summary: Summary | null; before: string }) {
  const c = summary?.current,
    p = summary?.previous;
  const items: Array<[label: string, value: string | null, delta: ReturnType<typeof deltaOf>]> = [
    [tr("monitor.requests"), c ? fmt.n(c.requests) : null, c && p ? deltaOf(c.requests, p.requests, "rel") : null],
    [tr("monitor.errors5xx"), c ? fmt.pct(c.errorRate, 2) : null, c && p ? deltaOf(c.errorRate, p.errorRate, "pts", true) : null],
    ["p95", c ? fmt.ms(c.p95Ms) : null, c && p ? deltaOf(c.p95Ms, p.p95Ms, "rel", true) : null],
    [tr("monitor.cacheHit"), c ? fmt.pct(c.cacheHitRate) : null, c && p ? deltaOf(c.cacheHitRate, p.cacheHitRate, "pts") : null],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2.5" data-numbers aria-busy={!summary || undefined}>
      {items.map(([label, value, delta]) => (
        <div key={label} className="flex min-w-0 flex-col rounded-[18px] bg-card px-4 py-3 shadow-[0_0_0_1px_var(--border)]">
          <dt className="text-[13px] leading-[18px] text-muted-foreground">{label}</dt>
          <dd className="h-[30px] text-2xl leading-[30px] font-semibold tracking-[-0.02em] tabular-nums">{value ?? <Skeleton className="my-1 h-5.5 w-20" />}</dd>
          <dd className={cn("min-h-[18px] text-[13px] leading-[18px]", delta && delta.tone !== "flat" ? "font-medium" : "text-muted-foreground")}>
            {delta?.text}
            {delta && delta.tone !== "flat" && (
              <>
                {" "}
                {delta.tone === "good" ? <Good /> : <Bad />}
                <span className="sr-only"> {tr(delta.tone === "good" ? "monitor.better" : "monitor.worse")}</span>
              </>
            )}
            {delta && <span className="sr-only"> {before}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Rows of the pages before "Show more". */
const PAGE_ROWS = 20;

function PageRows({ rows, onLogs }: { rows: PageStat[]; onLogs(route: string): void }) {
  const cms = usePages();
  const [sort, setSort] = useState<SortKey>("requests");
  const [all, setAll] = useState(false);
  // The route and not the row: the numbers of the drawer follow each read. A page that a read no longer has stays as it was.
  const [route, setRoute] = useState<string | null>(null);
  const last = useRef<PageStat | null>(null);
  const open = route === null ? null : (rows.find((r) => r.route === route) ?? last.current);
  last.current = open;
  const from = useRef<HTMLElement | null>(null);
  const withCache = rows.some((r) => r.cacheHitRate != null);
  const facts = (r: PageStat): Array<[SortKey, string, string]> => [
    ["requests", tr("monitor.requests"), fmt.n(r.requests)],
    ["errorRate", tr("monitor.errors5xx"), fmt.pct(r.errorRate, 2)],
    ["p50Ms", "p50", fmt.ms(r.p50Ms)],
    ["p95Ms", "p95", fmt.ms(r.p95Ms)],
    ...(withCache ? ([["cacheHitRate", tr("monitor.cacheHit"), fmt.pct(r.cacheHitRate, 0)]] as Array<[SortKey, string, string]>) : []),
  ];
  // By path, a row still has a number: its requests.
  const shown = (r: PageStat) => facts(r).find(([k]) => k === sort) ?? facts(r)[0]!;
  const sorted = [...rows].sort(byKey(sort, sort !== "route"));
  const nameOf = (r: PageStat) => pageLabel(r, cms) ?? r.route;
  return (
    <section aria-label={tr("monitor.pages")}>
      <div className="flex items-center justify-between gap-3 pt-3 pb-2 pl-1">
        <h2 className="text-[13px] leading-[18px] text-muted-foreground">{tr("monitor.pages")}</h2>
        <Pick<SortKey> label={tr("monitor.sortBy")} value={sort} onChange={setSort} options={[...facts(rows[0]!).map(([value, text]) => ({ value, text })), { value: "route" as const, text: tr("monitor.path") }]} />
      </div>
      <div onClickCapture={(e) => (from.current = (e.target as Element).closest("button"))}>
        <Group>
          {(all ? sorted : sorted.slice(0, PAGE_ROWS)).map((r) => {
            const label = pageLabel(r, cms);
            const [key, what, value] = shown(r);
            const here = warningOf(r, key);
            const others = facts(r).flatMap(([k, name, v]) => {
              const w = k === key ? null : warningOf(r, k);
              return w ? [{ ...w, text: `${name} ${v}, ${w.text}` }] : [];
            });
            return (
              <Row
                key={r.route}
                whole
                onClick={() => setRoute(r.route)}
                label={[label, r.route, `${what}: ${value}`, here?.text, ...others.map((w) => w.text)].filter(Boolean).join(", ")}
                sub={
                  (label || others.length > 0) && (
                    <>
                      {label && <code className="block font-mono">{r.route}</code>}
                      {others.map((w) => (
                        <span key={w.text} className="block text-foreground">
                          <Bad very={w.very} /> {w.text}
                        </span>
                      ))}
                    </>
                  )
                }
                end={
                  <>
                    <span className="shrink-0 text-[17px] font-semibold tabular-nums">
                      {here && <Bad very={here.very} />} {value}
                    </span>
                    <ChevronRight size={18} className="shrink-0 text-muted-foreground" />
                  </>
                }
              >
                {label ?? <code className="font-mono text-[15px]">{r.route}</code>}
              </Row>
            );
          })}
        </Group>
      </div>
      {!all && sorted.length > PAGE_ROWS && (
        <div className="pt-3">
          <BigButton quiet onClick={() => setAll(true)}>
            {tr("monitor.showMore", { count: sorted.length - PAGE_ROWS })}
          </BigButton>
        </div>
      )}
      <PillOver
        open={!!open}
        onClose={() => {
          setRoute(null);
          setTimeout(() => from.current?.isConnected && from.current.focus({ preventScroll: true }));
        }}
        title={open ? nameOf(open) : ""}
        subtitle={open && pageLabel(open, cms) && <code className="font-mono">{open.route}</code>}
      >
        {open && (
          <>
            {/* The header cuts a long path: here it is whole. */}
            {open.route.length > 24 && <p className="px-1 font-mono text-[13px] leading-[18px] text-muted-foreground [overflow-wrap:anywhere]">{open.route}</p>}
            <Facts items={facts(open).map(([key, name, value]): [string, ReactNode] => {
                const w = warningOf(open, key);
                return [
                  name,
                  <span key={name}>
                    <b className="text-[22px] leading-7 font-semibold tabular-nums">{value}</b>
                    {w && (
                      <span className="block text-[13px] leading-[18px]">
                        <Bad very={w.very} /> {w.text}
                      </span>
                    )}
                  </span>,
                ];
              })} />
            <BigButton quiet onClick={() => onLogs(open.route)}>
              {tr("monitor.seeLogs")}
            </BigButton>
          </>
        )}
      </PillOver>
    </section>
  );
}

function PageRowsSkeleton() {
  return (
    <div aria-busy="true" data-skeleton="pages">
      <div className="flex h-16 items-center justify-between pt-1 pl-1">
        <span className="text-[13px] text-muted-foreground">{tr("monitor.pages")}</span>
        <Skeleton className="h-11 w-32 rounded-full" />
      </div>
      <Group>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex min-h-13 items-center gap-3 px-3.5">
            <span className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5" style={{ width: `${55 - i * 6}%` }} />
              <Skeleton className="h-3 w-20" />
            </span>
            <Skeleton className="h-4 w-10" />
          </div>
        ))}
      </Group>
    </div>
  );
}

const CHART_CARD = "rounded-[18px] border-0 shadow-[0_0_0_1px_var(--border)]";

function PhoneOverview({ range, nonce, onLogs, onRetry }: { range: Range; nonce: number; onLogs(route: string): void; onRetry(): void }) {
  const summary = useMonitor<Summary>("site/data", { view: "summary", range }, nonce);
  const timeline = useMonitor<Point[]>("site/data", { view: "timeline", range }, nonce);
  const releases = useMonitor<SiteRelease[]>("site/data", { view: "releases", range }, nonce);
  const pages = useMonitor<{ pages: PageStat[] }>("site/pages", { range }, nonce);
  const numbers = okData(summary)?.current ? okData(summary) : null;
  const rows = list(okData(pages)?.pages);
  const points = list(okData(timeline));
  const drawn = points.some((p) => p.requests > 0);
  // Each block hides when it has nothing. With all of them hidden, the screen says why.
  const reads = [summary, timeline, pages];
  if (!reads.some((s) => s.kind === "loading") && !drawn && !rows.length && !numbers?.current.requests) {
    const failure = reads.find((s) => s.kind === "error" || (s.kind === "off" && !s.setup));
    const why = failure && (failure.kind === "error" ? failure.message : failure.kind === "off" ? failure.why : "");
    return failure ? (
      <Empty kind="error" title={tr("monitor.couldntLoad")} body={why} actions={[{ label: tr("common.retry"), primary: true, onClick: onRetry }]} />
    ) : (
      <Empty kind="results" title={tr("monitor.noRequestsInThisPeriod")} body={range === "7d" ? undefined : tr("monitor.tryALongerPeriod")} />
    );
  }
  return (
    <>
      {(numbers || summary.kind === "loading") && <Numbers summary={numbers} before={tr("monitor.vsThePeriodBefore")} />}
      <Block title={tr("monitor.requestsAndErrors")} className={CHART_CARD} state={timeline} empty={() => !drawn} skeleton={<TimelineSkeleton phone />}>
        {() => <Timeline phone points={points} releases={list(okData(releases))} range={range} kinds={["5xx", "4xx"]} />}
      </Block>
      {pages.kind === "loading" ? <PageRowsSkeleton /> : rows.length > 0 && <PageRows rows={rows} onLogs={onLogs} />}
      <RuntimeBlock range={range} nonce={nonce} />
    </>
  );
}

function Overview({ range, nonce }: { range: Range; nonce: number }) {
  const pages = useMonitor<{ pages: PageStat[] }>("site/pages", { range }, nonce);
  return (
    <>
      <RequestsErrorsBlock range={range} nonce={nonce} />
      <PagesBlock state={pages} range={range} />
      <RuntimeBlock range={range} nonce={nonce} />
    </>
  );
}

// ---- Runtime -------------------------------------------------------------------------------------------------------

/** The runtime row's layout, shared by the loaded row and its skeleton. */
export const RUNTIME = {
  grid: "grid grid-cols-1 items-center gap-6 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.1fr]",
  tile: "flex flex-col",
  label: "text-xs text-muted-foreground",
  value: "mt-1 h-7 text-2xl leading-7 font-semibold tabular-nums text-foreground",
  spark: "mt-2 h-14",
  big: "mt-1 text-6xl leading-none font-semibold tracking-tight text-foreground",
  hints: "mt-4 flex flex-col gap-1.5 text-sm",
} as const;

function RuntimeTile({ label, value, sub, spark, color }: { label: string; value: string; sub?: string; spark: Array<number | null>; color?: string }) {
  return (
    <div className={RUNTIME.tile}>
      <p className={RUNTIME.label}>{label}</p>
      <p className={RUNTIME.value}>
        {value}
        {sub && <span className="ml-1 text-xs font-normal text-muted-foreground">{sub}</span>}
      </p>
      <div className={RUNTIME.spark}>
        <Sparkline values={spark} color={color} className="h-14" />
      </div>
    </div>
  );
}

export function RuntimeSkeleton() {
  return (
    <div data-skeleton="runtime">
      <div className={RUNTIME.grid}>
        {[tr("monitor.memoryHeap"), tr("monitor.eventLoopDelayP99"), tr("monitor.eventLoopUtilization")].map((l) => (
          <div key={l} className={RUNTIME.tile}>
            <p className={RUNTIME.label}>{l}</p>
            <span className={cn(RUNTIME.value, "flex items-center")}>
              <Skeleton className="h-6 w-20" />
            </span>
            <Skeleton className={cn(RUNTIME.spark, "w-full")} />
          </div>
        ))}
        <div className={RUNTIME.tile}>
          <p className={RUNTIME.label}>{tr("monitor.instancesNow")}</p>
          <Skeleton className="mt-1 h-14 w-20" />
        </div>
      </div>
    </div>
  );
}

const HINT_TONE = { warn: "text-warning", info: "text-foreground", ok: "text-muted-foreground" } as const;

/** Memory, event loop and instances of a Node.js site (blocks 8.28+ on Next.js). Hidden when the site sends none
 * (Workers, older blocks). No CPU: the site sends no process CPU metric. */
function RuntimeBlock({ range, nonce }: { range: Range; nonce: number }) {
  const state = useMonitor<RuntimeData>("site/runtime", { range }, nonce);
  return (
    <Block title={tr("monitor.runtime")} state={state} empty={(d) => !hasRuntimeData(d)} skeleton={<RuntimeSkeleton />}>
      {(d) => {
        const s = d.summary;
        const peak = s.heapPeak;
        const loop = list(d.loop);
        const heap = list(d.heap);
        return (
          <>
            <div className={RUNTIME.grid}>
              {heap.length > 0 && <RuntimeTile label={tr("monitor.memoryHeapPeak")} value={peak ? fmtBytes(peak.usedBytes) : "–"} sub={peak ? tr("monitor.of", { limit: fmtBytes(peak.limitBytes) }) : undefined} spark={heap.map((p) => p.usedBytes)} color={peak && peak.ratio >= HEAP_WARN ? "var(--warning)" : "var(--chart-1)"} />}
              {loop.length > 0 && <RuntimeTile label={tr("monitor.eventLoopDelayP99")} value={fmt.ms(s.p99Ms)} sub={s.maxDelayMs != null ? tr("monitor.max", { value: fmt.ms(s.maxDelayMs) }) : undefined} spark={loop.map((p) => p.p99Ms)} color={s.maxDelayMs != null && s.maxDelayMs >= 1000 ? "var(--warning)" : undefined} />}
              {loop.length > 0 && <RuntimeTile label={tr("monitor.eventLoopUtilization")} value={fmt.pct(s.utilization, 0)} spark={loop.map((p) => p.utilization)} color="var(--chart-4)" />}
              {s.instancesPeak != null && (
                <div className={RUNTIME.tile}>
                  <p className={RUNTIME.label}>{tr("monitor.instancesNow")}</p>
                  <span className="flex items-baseline gap-2">
                    <BigNumber value={s.instancesNow ?? 0} className={RUNTIME.big} />
                    <span className="text-xs text-muted-foreground tabular-nums">{tr("monitor.max2", { value: s.instancesPeak })}</span>
                  </span>
                </div>
              )}
            </div>
            <ul className={RUNTIME.hints}>
              {runtimeHints(s).map((h) => (
                <li key={h.text} className={HINT_TONE[h.tone]}>
                  {h.text}
                </li>
              ))}
            </ul>
          </>
        );
      }}
    </Block>
  );
}

// ---- Tráfego -------------------------------------------------------------------------------------------------------

type Aud = { visitors: number; pageviews: number; sessions: number | null; bounceRate: number | null; visitDurationS: number | null };
type Ranks = { rows: Array<{ key: string; count: number }> };
type AudienceRange = "24h" | "7d";

/** Audience reads whole days (Studio's audience has no 1 h range): the last hour reads today. */
const audienceRange = (r: Range): AudienceRange => (r === "1h" ? "24h" : r);

const VITALS = [
  { key: "lcp_p75", label: "LCP", good: 2500, poor: 4000, unit: "ms" },
  { key: "inp_p75", label: "INP", good: 200, poor: 500, unit: "ms" },
  { key: "cls_p75", label: "CLS", good: 0.1, poor: 0.25, unit: "" },
  { key: "fcp_p75", label: "FCP", good: 1800, poor: 3000, unit: "ms" },
  { key: "ttfb_p75", label: "TTFB", good: 800, poor: 1800, unit: "ms" },
] as const;
type VitalsData = { vitals?: Array<Record<string, number | null>> };

/** Core Web Vitals (Deco Analytics) for the selected range; Studio's analytics reads 1 h, 24 h and 7 d alike. */
function useVitals(range: Range, nonce: number): Load<VitalsData> {
  const status = useMonitor<{ registered?: boolean }>("analytics/status", {}, nonce);
  const registered = status.kind === "ok" && status.data?.registered === true;
  const call = useContext(Ctx)!;
  const [s, set] = useState<Load<VitalsData>>({ kind: "loading" });
  useEffect(() => {
    if (!registered) return;
    let live = true;
    set({ kind: "loading" });
    call("analytics/data", { view: "vitals", range }).then(
      ({ status, body }) => {
        if (!live) return;
        const off = why(status, body);
        if (off && !off.setup) failed("analytics/data", { view: "vitals" }, off.why);
        set(off ? { kind: "off", ...off } : { kind: "ok", data: ((body as { data?: unknown }).data ?? {}) as VitalsData });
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
  }, [registered, range, nonce, call]);
  if (status.kind === "loading") return LOADING;
  if (!registered) return { kind: "off", why: tr("monitor.decoAnalyticsIsNotSetUp"), setup: true };
  return s;
}

const vitalShow = (unit: string, v: number) => (unit ? fmt.ms(v) : decimal(v, 2));

type AudPoint = { t: string; visitors: number; pageviews: number };
type Kpi = { key: string; label: string; value: number; before: number | null; format(v: number): string; invert?: boolean; spark: number[] | null; color: string };

const fmtDuration = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s` : `${Math.round(s)} s`);

/** The smaller KPIs beside visitors: pageviews always, bounce rate and visit duration only when the source reports
 * them (OneDollarStats does; the customer lake doesn't). Sparklines from the timeline when it has 2+ points. */
export function audienceKpis(aud: Aud, prev: Aud | null, points: AudPoint[]): Kpi[] {
  const series = points.length > 1 ? points : null;
  const out: Kpi[] = [{ key: "pageviews", label: tr("monitor.pageviews"), value: aud.pageviews, before: prev?.pageviews ?? null, format: fmt.n, spark: series?.map((p) => p.pageviews) ?? null, color: "var(--chart-1)" }];
  if (aud.bounceRate != null) out.push({ key: "bounce", label: tr("monitor.bounceRate"), value: aud.bounceRate, before: prev?.bounceRate ?? null, format: (v) => `${decimal(v, 1)}%`, invert: true, spark: null, color: "var(--chart-4)" });
  if (aud.visitDurationS != null) out.push({ key: "duration", label: tr("monitor.visitDuration"), value: aud.visitDurationS, before: prev?.visitDurationS ?? null, format: fmtDuration, spark: null, color: "var(--chart-2)" });
  return out;
}

/** The vitals the site reports (others hidden), each with its band, and how many are good. */
export function vitalsShown(v: Record<string, number | null> | null) {
  const shown = v ? VITALS.flatMap((m) => (v[m.key] != null && Number.isFinite(v[m.key]) ? [{ ...m, value: v[m.key]!, band: bandOf(v[m.key]!, m.good, m.poor) }] : [])) : [];
  return { shown, green: shown.filter((m) => m.band === "good").length };
}

const DEVICE_COLORS = ["bg-chart-2", "bg-chart-1", "bg-chart-4", "bg-brand-soft"];
/** Devices as shares of one bar (biggest first, at most 4). */
export function deviceSplit(rows: Array<{ key: string; count: number }>) {
  const top = rows.filter((r) => r.count > 0).slice(0, 4);
  const total = top.reduce((n, r) => n + r.count, 0);
  return total ? top.map((r, i) => ({ key: r.key || "(unknown)", pct: (r.count / total) * 100, className: DEVICE_COLORS[i]! })) : [];
}

function Ranked({ rows, color }: { rows: Array<{ key: string; count: number }>; color: string }) {
  const total = Math.max(1, rows.reduce((n, r) => n + r.count, 0));
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.slice(0, 5).map((r, i) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,6rem)_1fr_2.5rem] items-center gap-2 text-xs">
          <span className="truncate" title={r.key}>
            {r.key || "(direct)"}
          </span>
          <GrowBar pct={(r.count / total) * 100} delay={i * 70} className={color} />
          <span className="text-right text-muted-foreground tabular-nums">{Math.round((r.count / total) * 100)}%</span>
        </li>
      ))}
    </ul>
  );
}

const STRIP_CAPTION = "mb-1.5 text-xs text-muted-foreground";
const AUD_SECTION = "mt-4 border-t border-border pt-3";

/** Why the audience card has nothing to show: the summary read's reason (failures were toasted), else no visits. */
export function audienceOff(summary: Load<unknown>): { why: string; setup: boolean } {
  if (summary.kind === "off") return { why: summary.why, setup: summary.setup };
  if (summary.kind === "error") return { why: tr("monitor.couldntReadTheAudience", { message: summary.message }), setup: false };
  return { why: tr("monitor.noVisitsRecordedInThisRange"), setup: false };
}

export interface AudienceData {
  aud: Aud | null;
  prev: Aud | null;
  points: AudPoint[];
  vitals: Record<string, number | null> | null;
  sources: Ranks | null;
  devices: Ranks | null;
  countries: Ranks | null;
}

/** Layout B: visitors in large with its line, the smaller KPIs, devices on one bar, sources and countries; beside it
 * the Web Vitals as ring gauges. Whatever the data lacks is left out. */
export function AudienceView({ d, note }: { d: AudienceData; note?: ReactNode }) {
  const { aud, prev, points } = d;
  const hasVisitors = !!aud && typeof aud.visitors === "number";
  const kpis = hasVisitors ? audienceKpis(aud!, prev, points) : [];
  const { shown: vitals, green } = vitalsShown(d.vitals);
  const devices = deviceSplit(list(d.devices?.rows));
  const ranks = ([[tr("monitor.sources"), d.sources, "bg-brand-soft"], [tr("monitor.countries"), d.countries, "bg-chart-1"]] as const).filter(([, r]) => list(r?.rows).length > 0);
  const hasMain = hasVisitors || devices.length > 0 || ranks.length > 0;
  return (
    <div className={cn("grid items-start gap-4", hasMain && vitals.length > 0 && "lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]")}>
      {hasMain && (
        <Card title={tr("monitor.audience")} action={note}>
          {hasVisitors && (
            <>
              <div className="flex items-baseline gap-2.5">
                <CountUp value={aud!.visitors} format={fmt.n} className="text-6xl leading-none font-semibold tracking-tight" />
                {prev && <DeltaChip now={aud!.visitors} before={prev.visitors} kind="rel" />}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{tr("monitor.visitors")}{prev ? ` · ${tr("monitor.vsThePeriodBefore")}` : ""}</p>
              {points.length > 1 && <Sparkline values={points.map((p) => p.visitors)} className="mt-2 h-24" />}
              <div className={cn(AUD_SECTION, "grid grid-cols-1 gap-4 sm:grid-cols-3")}>
                {kpis.map((k) => (
                  <div key={k.key} data-kpi={k.key}>
                    <p className={STRIP_CAPTION}>{k.label}</p>
                    <div className="flex items-center gap-1.5">
                      <CountUp value={k.value} format={k.format} className="text-2xl leading-7 font-semibold" />
                      {k.before != null && <DeltaChip now={k.value} before={k.before} kind="rel" invert={k.invert} />}
                    </div>
                    {k.spark && <Sparkline values={k.spark} color={k.color} className="mt-1.5" />}
                  </div>
                ))}
              </div>
            </>
          )}
          {devices.length > 0 && (
            <div className={cn(hasVisitors && AUD_SECTION)} data-devices>
              <p className={STRIP_CAPTION}>{tr("monitor.devices")}</p>
              <StackBar parts={devices} />
              <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                {devices.map((p) => (
                  <span key={p.key} className="flex items-center gap-1">
                    <span className={cn("size-2 rounded-xs", p.className)} />
                    {p.key} <span className="tabular-nums">{Math.round(p.pct)}%</span>
                  </span>
                ))}
              </div>
            </div>
          )}
          {ranks.length > 0 && (
            <div className={cn("grid gap-6 sm:grid-cols-2", (hasVisitors || devices.length > 0) && AUD_SECTION)}>
              {ranks.map(([label, r, color]) => (
                <div key={label}>
                  <p className={STRIP_CAPTION}>{label}</p>
                  <Ranked rows={list(r!.rows)} color={color} />
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
      {vitals.length > 0 && (
        <Card title="Core Web Vitals" action={<span className="text-xs text-muted-foreground">p75 · site</span>}>
          <p className="mb-3 text-xs text-muted-foreground" data-vitals-green>
            <b className="font-semibold text-foreground tabular-nums">
              {green}/{vitals.length}
            </b>{" "}{tr("monitor.inTheGreen")}
          </p>
          <ul className="flex flex-col gap-3.5">
            {vitals.map((m) => (
              <li key={m.key} className="flex items-center gap-3">
                <RingGauge value={m.value} good={m.good} poor={m.poor} format={(v) => vitalShow(m.unit, v)} />
                <div className="text-xs">
                  <p className="text-sm font-medium">
                    {m.label} <span className="text-xs font-normal text-muted-foreground">p75</span>
                  </p>
                  <span className={cn("rounded-full px-1.5 py-px text-[10px] font-medium", BAND_CHIP[m.band])}>{bandLabel(m.band)}</span>
                  <p className="mt-1 text-muted-foreground">{tr("monitor.good", { value: vitalShow(m.unit, m.good) })}</p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

/** The Tráfego tab's top: reads the audience (summary, timeline, sources, devices, countries) and the Web Vitals. */
function AudienceStrip({ range, nonce }: { range: Range; nonce: number }) {
  const ar = audienceRange(range);
  const summary = useMonitor<{ summary?: Aud; previous?: Aud | null } & Partial<Aud>>("audience", { view: "summary", range: ar }, nonce);
  const timeline = useMonitor<{ points?: AudPoint[] }>("audience", { view: "timeline", range: ar }, nonce);
  const sources = useMonitor<Ranks>("audience", { view: "sources", range: ar }, nonce);
  const devices = useMonitor<Ranks>("audience", { view: "devices", range: ar }, nonce);
  const countries = useMonitor<Ranks>("audience", { view: "countries", range: ar }, nonce);
  const vitals = useVitals(range, nonce);
  const states = [summary, timeline, sources, devices, countries, vitals];
  if (states.some((s) => s.kind === "loading"))
    return (
      <div aria-busy="true" className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]" data-skeleton="audience">
        <Card title={tr("monitor.audience")}>
          <Skeleton className="h-14 w-40" />
          <Skeleton className="mt-3 h-24 w-full" />
          <div className={cn(AUD_SECTION, "grid grid-cols-3 gap-4")}>
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="flex flex-col gap-2">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-6 w-24" />
              </div>
            ))}
          </div>
        </Card>
        <Card title="Core Web Vitals">
          <div className="flex flex-col gap-3.5">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="size-20 rounded-full" />
                <Skeleton className="h-4 w-24" />
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  const sum = okData(summary);
  const aud = sum ? ((sum.summary ?? sum) as Aud) : null;
  const d: AudienceData = {
    aud,
    prev: sum?.previous ?? null,
    points: list(okData(timeline)?.points),
    vitals: okData(vitals)?.vitals?.[0] ?? null,
    sources: okData(sources),
    devices: okData(devices),
    countries: okData(countries),
  };
  const empty = !(aud && typeof aud.visitors === "number") && vitalsShown(d.vitals).shown.length === 0 && [d.sources, d.devices, d.countries].every((r) => list(r?.rows).length === 0);
  if (empty) {
    const off = audienceOff(summary);
    return (
      <Card title={tr("monitor.audience")}>
        {off.setup ? <MonitorSetup size="inline" title={off.why} /> : <p className="text-sm text-muted-foreground" data-audience-empty>{off.why}</p>}
      </Card>
    );
  }
  return <AudienceView d={d} note={range === "1h" ? <span className="text-xs text-muted-foreground">{tr("monitor.visitorsAndSourcesAreReadBy")}</span> : undefined} />;
}

type PathRow = { path: string; template: string; page: string; count: number; p95Ms: number | null; errors5xx: number };

/** The pages, and the selected one's detail: its numbers, requests and 5xx over time, busiest URLs, error groups. */
function PagesExplorer({ range, nonce, onLogs }: { range: Range; nonce: number; onLogs(route: string): void }) {
  const pages = useMonitor<{ pages: PageStat[] }>("site/pages", { range }, nonce);
  const paths = useMonitor<{ top: PathRow[] }>("site/paths", { range }, nonce);
  const errors = useMonitor<ErrorRow[]>("site/data", { view: "errors", range }, nonce);
  const [sel, setSel] = useState<string | null>(null);
  const cms = usePages();
  const rows = list(okData(pages)?.pages);
  if (pages.kind === "loading")
    return (
      <Card title={tr("monitor.pages")}>
        <div aria-busy="true" className="contents">
          <PagesSkeleton />
        </div>
      </Card>
    );
  if (rows.length === 0) return null;
  const r = rows.find((x) => x.route === sel) ?? rows[0]!;
  const urls = list(okData(paths)?.top).filter((u) => u.template === r.route);
  const errs = list(okData(errors)).filter((e) => e.route === r.route);
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <Card title={tr("monitor.pages")} action={<span className="text-xs text-muted-foreground">{tr("monitor.clickAPageForItsDetail")}</span>}>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="w-full pb-2 font-normal">{tr("common.page")}</th>
              <th className="pb-2 text-right font-normal">{tr("monitor.requests")}</th>
              <th className="pb-2 pl-3 text-right font-normal">{tr("monitor.errors")}</th>
              <th className="pb-2 pl-3 text-right font-normal">p95</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((x) => (
              <tr key={x.route} className={cn("cursor-pointer hover:bg-accent/50", x.route === r.route && "bg-brand/15")} onClick={() => setSel(x.route)} aria-selected={x.route === r.route}>
                <td className="max-w-0 py-1.5 pr-3">
                  <PageName p={x} cms={cms} />
                </td>
                <td className="py-1.5 text-right tabular-nums">{fmt.n(x.requests)}</td>
                <td className="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums">
                  <span className={cn(HEAT, heat(x.errorRate, 0.005, 0.015))}>{fmt.pct(x.errorRate, 2)}</span>
                </td>
                <td className="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums">
                  <span className={cn(HEAT, x.p95Ms != null && heat(x.p95Ms, 1000, 2500))}>{fmt.ms(x.p95Ms)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={r.route} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.2 }} className="lg:sticky lg:top-2">
          <Card
            title={r.route}
            action={
              <Button variant="ghost" size="xs" onClick={() => onLogs(r.route)}>
                {tr("monitor.seeThisPagesLogs")}
              </Button>
            }
          >
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  [tr("monitor.requests"), fmt.n(r.requests)],
                  [tr("monitor.errors5xx"), fmt.pct(r.errorRate, 2)],
                  ["p50 / p95", `${fmt.ms(r.p50Ms)} / ${fmt.ms(r.p95Ms)}`],
                  ...(r.cacheHitRate != null ? [[tr("monitor.cacheHit"), fmt.pct(r.cacheHitRate, 0)]] : []),
                ] as Array<[string, string]>
              ).map(([l, v]) => (
                <div key={l}>
                  <p className="text-xs text-muted-foreground">{l}</p>
                  <p className="text-base font-semibold tabular-nums">{v}</p>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs text-muted-foreground">{tr("monitor.requestsLineAnd5xxBars", { range: rangeWord(range) })}</p>
            <MiniCombo requests={r.series.map((p) => p.requests)} errors={r.series.map((p) => p.errors5xx)} className="mt-1" />
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <p className="mb-1 text-xs text-muted-foreground">{tr("monitor.busiestUrls")}</p>
                {urls.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{tr("monitor.noUrlsReportedForThisRoute")}</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {urls.slice(0, 6).map((u) => (
                      <li key={u.path} className="flex items-center justify-between gap-2 py-1 text-xs">
                        <code className="truncate font-mono" title={u.path}>
                          {u.path}
                        </code>
                        <span className="shrink-0 tabular-nums">{fmt.n(u.count)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <p className="mb-1 text-xs text-muted-foreground">{tr("monitor.errorsOnThisPage")}</p>
                {errs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{tr("monitor.noErrorGroups")}</p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {errs.slice(0, 5).map((e) => (
                      <li key={groupKey(e.message, e.route)} className="flex min-w-0 items-center gap-1.5 text-xs">
                        <Badge size="sm" variant="destructive">
                          {e.code ?? sourceKind(e.source) ?? fmt.n(e.count)}
                        </Badge>
                        <span className="truncate" title={e.message}>
                          {e.message}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Card>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function TrafficTab({ range, nonce, onLogs }: { range: Range; nonce: number; onLogs(route: string): void }) {
  return (
    <>
      <AudienceStrip range={range} nonce={nonce} />
      <PagesExplorer range={range} nonce={nonce} onLogs={onLogs} />
    </>
  );
}

// ---- Shell ---------------------------------------------------------------------------------------------------------

type Tab = "overview" | "logs" | "traffic";
const tabs = (): Array<[Tab, string]> => [
  ["overview", tr("monitor.overview")],
  ["logs", tr("monitor.logs")],
  ["traffic", tr("monitor.traffic")],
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
  if (avail.kind === "audience-only") return <MonitorTabs key="audience-only" telemetrySetup={avail.title} />;
  return <MonitorTabs />;
}

/** What the Logs tab shows: the error groups or the stream, and the stream's route or group filter. */
type LogsState = { mode: "grouped" | "stream"; route: string | null; group: { message: string; route: string | null; label: string } | null };

/** While the availability check runs: the section's real frame with the Overview's skeletons, and every control
 * inert so nothing can be opened before the answer. */
export function MonitorTabs({ pending = false, telemetrySetup }: { pending?: boolean; telemetrySetup?: string }) {
  const [tab, setTab] = useState<Tab>(telemetrySetup ? "traffic" : "overview");
  const [range, setRange] = useState<Range>("24h");
  const [nonce, setNonce] = useState(0);
  const read = useContext(Ctx);
  const phone = usePill() !== null;
  // The reads that the refresh button starts skip the server's cache (`fresh`); the timer's do not. A block can read in
  // two steps (Web Vitals), so it is a short time and not one render.
  const freshUntil = useRef(0);
  const call = useMemo<MonitorTransport | null>(() => read && ((path, query) => read(path, Date.now() < freshUntil.current ? { ...query, fresh: "1" } : query)), [read]);
  const refresh = () => {
    freshUntil.current = Date.now() + 5_000;
    setNonce((n) => n + 1);
  };
  const [logs, setLogs] = useState<LogsState>({ mode: "grouped", route: null, group: null });
  // Like Studio: refresh every minute on the last hour.
  useEffect(() => {
    if (range !== "1h") return;
    const t = setInterval(() => setNonce((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, [range]);
  const openLogs = (route: string) => {
    setLogs({ mode: "stream", route, group: null });
    setTab("logs");
  };
  return (
    <MotionConfig reducedMotion="user">
      <div className="flex min-h-0 flex-1 flex-col">
        <SectionHeader
          title={tr("common.monitoring")}
          description={tr(`monitor.rangeCompared.${range}`)}
          views={<Segmented<Tab> label={tr("monitor.monitoringViews")} disabled={pending} value={tab} onChange={setTab} options={tabs()} />}
          actions={
            <>
              <Segmented<Range> label={tr("monitor.timeRange")} disabled={pending} value={range} onChange={setRange} options={[["1h", "1 h"], ["24h", "24 h"], ["7d", "7 d"]]} />
              <Button variant="ghost" size="icon-sm" aria-label={tr("monitor.refresh")} disabled={pending} onClick={refresh}>
                <RefreshCw01 size={14} />
              </Button>
            </>
          }
          phone={{
            end: (
              <>
                <Button variant="ghost" size="icon" className="size-11 rounded-[14px]" aria-label={tr("monitor.refresh")} disabled={pending} onClick={refresh}>
                  {/* The page stays while it is read again: a turn says that the tap was heard. */}
                  <RefreshCw01 key={nonce} size={20} className={nonce ? "animate-[spin_600ms_ease-out_1] motion-reduce:animate-none" : undefined} />
                </Button>
                <Pick<Range> label={tr("monitor.timeRange")} disabled={pending} value={range} onChange={setRange} options={(["1h", "24h", "7d"] as const).map((v) => ({ value: v, text: tr(`monitor.range.${v}`), short: v.replace(/(\d+)/, "$1 ") }))} />
              </>
            ),
          }}
        />
        {/* A view of a phone starts at its top: "See logs" is asked from far down the Overview. */}
        <div key={phone ? tab : undefined} className="min-h-0 flex-1 overflow-auto">
          <div className={cn("mx-auto flex max-w-6xl flex-col gap-4 p-6", phone && "gap-3 px-4 pt-1 pb-4", phone && tab === "overview" && "min-h-full")} aria-busy={pending || undefined}>
            {pending && <OverviewSkeleton />}
            <Ctx.Provider value={call}>
              {!pending && tab === "overview" && (phone ? <PhoneOverview range={range} nonce={nonce} onLogs={openLogs} onRetry={refresh} /> : <Overview range={range} nonce={nonce} />)}
              {!pending && tab === "logs" && <LogsTab range={range} nonce={nonce} state={logs} setState={setLogs} />}
              {!pending && tab === "traffic" && <TrafficTab range={range} nonce={nonce} onLogs={openLogs} />}
            </Ctx.Provider>
            {!pending && telemetrySetup && <MonitorSetup title={telemetrySetup} size="inline" />}
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}

const LOADING: Load<never> = { kind: "loading" };

/** The Overview's layout with every block loading, shown before the availability check answers. */
function OverviewSkeleton() {
  const phone = useFocus().on;
  if (phone)
    return (
      <>
        <Numbers summary={null} before="" />
        <Block title={tr("monitor.requestsAndErrors")} className={CHART_CARD} state={LOADING} empty={() => true} skeleton={<TimelineSkeleton phone />}>
          {() => null}
        </Block>
        <PageRowsSkeleton />
      </>
    );
  return (
    <>
      <Block title={tr("monitor.requestsAndErrors")} state={LOADING} empty={() => true} skeleton={<TimelineSkeleton />} skeletonAction={<TotalsSkeleton />}>
        {() => null}
      </Block>
      <Block title={tr("monitor.pages")} state={LOADING} empty={() => true} skeleton={<PagesSkeleton />}>
        {() => null}
      </Block>
      <Block title={tr("monitor.runtime")} state={LOADING} empty={() => true} skeleton={<RuntimeSkeleton />}>
        {() => null}
      </Block>
    </>
  );
}

// ---- Logs ----------------------------------------------------------------------------------------------------------

interface SiteEvent {
  id: string;
  timestamp: number | string;
  kind: "log" | "span";
  level: string;
  service: string;
  message: string;
  durationMs: number | null;
  traceId: string | null;
  spanId?: string | null;
  attributes?: Record<string, unknown>;
}
interface EventsPage {
  total: number;
  histogram: Array<{ t: number | string; error: number; warn: number; info: number; ok: number; debug: number }>;
  events: SiteEvent[];
  nextCursor: string | null;
  facets?: { levels?: Partial<Record<string, number>> };
}
const LEVELS = LOG_LEVELS;
const LEVEL_TONE: Record<string, string> = { error: "text-destructive", warn: "text-warning", info: "text-foreground", ok: "text-success", debug: "text-muted-foreground" };

/** The Logs tab: the error groups (what the Errors tab showed, with a sparkline each) or the stream; a group or a
 * page opens the stream filtered to it. */
function LogsTab({ range, nonce, state, setState }: { range: Range; nonce: number; state: LogsState; setState(s: LogsState): void }) {
  const phone = usePill() !== null;
  return (
    <>
      <div className={phone ? "contents" : "flex items-center justify-end"}>
        <Segmented<LogsState["mode"]>
          value={state.mode}
          onChange={(mode) => setState({ ...state, mode })}
          options={[
            ["grouped", tr("monitor.groupedErrors")],
            ["stream", tr("monitor.stream")],
          ]}
        />
      </div>
      {state.mode === "grouped" ? (
        <ErrorGroups range={range} nonce={nonce} onOpen={(group) => setState({ mode: "stream", route: group.route, group })} />
      ) : (
        <Logs key={`${state.route}|${state.group?.message ?? ""}`} range={range} nonce={nonce} route={state.group ? state.group.route : state.route} group={state.group} onClear={() => setState({ ...state, route: null, group: null })} />
      )}
    </>
  );
}


function ErrorGroups({ range, nonce, onOpen }: { range: Range; nonce: number; onOpen(g: NonNullable<LogsState["group"]>): void }) {
  const errors = useMonitor<ErrorRow[]>("site/data", { view: "errors", range }, nonce);
  const kinds = useMonitor<ErrorKindsData>("site/error-kinds", { range }, nonce);
  const series = new Map(list(okData(kinds)?.groups).map((g) => [groupKey(g.message, g.route), g.series] as const));
  return (
    <Block
      title={tr("monitor.groupedErrors")}
      state={errors}
      skeleton={<ErrorsSkeleton rows={6} />}
      empty={(d) => list(d).length === 0}
      action={(d) => (
        <span className="text-xs text-muted-foreground">
          {tr("monitor.errorsGroupsClickOneForIts", { errors: fmt.n(list(d).reduce((n, e) => n + e.count, 0)), groups: list(d).length })}
        </span>
      )}
    >
      {(d) => (
        <ul className={ERROR_ROW.list}>
          {[...list(d)]
            .sort((a, b) => b.count - a.count)
            .map((r) => (
              <ErrorItem key={groupKey(r.message, r.route)} r={r} spark={series.get(groupKey(r.message, r.route))} onOpen={() => onOpen({ message: r.message, route: r.route, label: r.source ? r.source.split("/").pop()! : r.message.slice(0, 40) })} />
            ))}
        </ul>
      )}
    </Block>
  );
}

/** One of the kinds and levels of the stream, on a phone: several can be on. */
function LogToggle({ on, onClick, children }: { on: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("inline-flex h-11 shrink-0 items-center rounded-full px-3.5 text-[15px] focus-ring", on ? "bg-foreground font-semibold text-background" : "bg-card shadow-[inset_0_0_0_1px_var(--border)]")}>
      {children}
    </button>
  );
}

/** The event stream. With a route, the route's own logs (the editor's `site/route-events`, matched on the logs'
 * `http.route`); with a group, its message as the search. */
function Logs({ range, nonce, route, group, onClear }: { range: Range; nonce: number; route: string | null; group: LogsState["group"]; onClear(): void }) {
  const call = useContext(Ctx)!;
  const phone = usePill() !== null;
  const [levels, setLevels] = useState<string[]>(group ? ["error"] : ["error", "warn", "info"]);
  const [kinds, setKinds] = useState<string[]>(["log"]);
  const [q, setQ] = useState("");
  const [typed, setTyped] = useState("");
  const [state, setState] = useState<{ page: EventsPage | null; loading: boolean; error: string | null }>({ page: null, loading: true, error: null });
  const [open, setOpen] = useState<string | null>(null);
  // Studio sends 100 events a page; the list shows them 25 at a time (see revealMore).
  const [shown, setShown] = useState(LOGS_VISIBLE_STEP);
  useEffect(() => {
    const t = setTimeout(() => setTyped(q.trim()), 400);
    return () => clearTimeout(t);
  }, [q]);
  // A group searches its message (Studio's search is a substring of the message, at most 200 characters).
  const query = group ? group.message.slice(0, 200) : typed;
  // Every request gets a number; only the latest one may write the list. Without this, a slower response for an
  // earlier filter (or a "Load more" page of it) landed after the new one and put e.g. warn rows under "error" only.
  const seq = useRef(0);
  const load = useCallback(
    async (cursor: string | null) => {
      const id = ++seq.current;
      // A new query drops the old rows (the skeleton shows) so they are never read as results of the new filters.
      setState((s) => ({ page: cursor ? s.page : null, loading: true, error: null }));
      if (!cursor) {
        setOpen(null);
        setShown(LOGS_VISIBLE_STEP);
      }
      const params: Record<string, string> = route ? { range, route, levels: levels.filter((l) => l !== "ok").join(",") } : { range, levels: levels.join(","), kinds: kinds.join(",") };
      if (query) params.q = query;
      if (cursor) params.cursor = cursor;
      try {
        const { status, body } = await call(route ? "site/route-events" : "site/events", params);
        if (id !== seq.current) return;
        const off = why(status, body);
        if (off && cursor) {
          toast.error(tr("monitor.couldNotLoadMoreEvents", { why: off.why }));
          return setState((s) => ({ ...s, loading: false }));
        }
        if (off) return setState({ page: null, loading: false, error: off.why });
        const p = body as EventsPage;
        setState((s) => ({ loading: false, error: null, page: cursor && s.page ? { ...s.page, events: [...s.page.events, ...p.events], nextCursor: p.nextCursor } : p }));
      } catch (e) {
        if (id !== seq.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (cursor) {
          toast.error(tr("monitor.couldNotLoadMoreEvents2", { msg }));
          return setState((s) => ({ ...s, loading: false }));
        }
        toast.error(tr("monitor.monitoringCouldntReadTheLogs"), { id: "monitor:logs", description: msg });
        setState((s) => ({ ...s, loading: false, error: msg }));
      }
    },
    [call, range, levels.join(), kinds.join(), query, route],
  );
  useEffect(() => {
    void load(null);
  }, [load, nonce]);
  // Spans are only "error" or "ok": turning Spans on also selects "ok", or only failed spans would ever show.
  const toggleKind = (k: string) => {
    if (k === "span" && !kinds.includes("span") && !levels.includes("ok")) setLevels([...levels, "ok"]);
    toggle(kinds, k, setKinds);
  };
  const stamp = (ts: number | string) => (range === "1h" ? new Date(ts).toLocaleTimeString(localeTag()) : new Date(ts).toLocaleString(localeTag(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  const received = Object.values(state.page?.facets?.levels ?? { x: 1 }).reduce<number>((n, v) => n + (v ?? 0), 0);
  const toggle = (list: string[], v: string, set: (l: string[]) => void) => set(list.includes(v) ? (list.length > 1 ? list.filter((x) => x !== v) : list) : [...list, v]);
  const hist = state.page?.histogram ?? [];
  const events = filterEvents(state.page?.events ?? [], levels, route ? ["log"] : kinds);
  const visible = events.slice(0, shown);
  const more = () => {
    const r = revealMore(shown, events.length, !!state.page?.nextCursor);
    setShown(r.shown);
    if (r.fetch) void load(state.page!.nextCursor);
  };
  const kindLabel = (k: "log" | "span") => (k === "log" ? tr("monitor.logs") : tr("monitor.spans"));
  const shownLevels = LEVELS.filter((l) => !route || l !== "ok");
  return (
    <>
      {phone ? (
        <>
          {!group && <SearchField value={q} onChange={(v) => setQ(v.slice(0, 200))} placeholder={tr("monitor.searchMessages")} className="mb-0" />}
          {(group || route) && (
            <button type="button" onClick={onClear} aria-label={`${tr("monitor.clearFilter")}: ${group ? group.label : route}`} className="flex min-h-11 items-center gap-2 self-start rounded-[14px] bg-foreground/6 py-2 pr-3 pl-3.5 text-left text-[15px] leading-5 focus-ring">
              <span className="[overflow-wrap:anywhere]">{group ? tr("monitor.group", { label: group.label }) : tr("monitor.route", { route: route! })}</span>
              <XClose size={18} className="shrink-0" />
            </button>
          )}
          <div role="group" aria-label={tr("monitor.whatToShow")} className="-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:none]">
            {!route && (["log", "span"] as const).map((k) => <LogToggle key={k} on={kinds.includes(k)} onClick={() => toggleKind(k)}>{kindLabel(k)}</LogToggle>)}
            {shownLevels.map((l) => (
              <LogToggle key={l} on={levels.includes(l)} onClick={() => toggle(levels, l, setLevels)}>
                <span className="capitalize">{l}</span>
              </LogToggle>
            ))}
          </div>
        </>
      ) : (
      <div className="flex flex-wrap items-center gap-2">
        {group ? null : (
          <div className="relative min-w-56 flex-1">
            <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-8 pl-8" placeholder={tr("monitor.searchMessages")} maxLength={200} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
        {(group || route) && (
          <Badge variant="destructive" className="max-w-96 gap-1">
            <span className="truncate">{group ? tr("monitor.group", { label: group.label }) : tr("monitor.route", { route: route! })}</span>
            <button type="button" aria-label={tr("monitor.clearFilter")} className="ml-1" onClick={onClear}>
              ✕
            </button>
          </Badge>
        )}
        {group && <span className="flex-1" />}
        {!route &&
          (["log", "span"] as const).map((k) => (
            <Button key={k} size="xs" variant={kinds.includes(k) ? "secondary" : "ghost"} onClick={() => toggleKind(k)}>
              {kindLabel(k)}
            </Button>
          ))}
        <span className="mx-1 h-4 w-px bg-border" />
        {shownLevels.map((l) => (
          <Button key={l} size="xs" variant={levels.includes(l) ? "secondary" : "ghost"} onClick={() => toggle(levels, l, setLevels)} className="capitalize">
            {l}
          </Button>
        ))}
      </div>
      )}
      {hist.length > 0 && <LogsHistogram hist={hist} levels={levels} fmtN={fmt.n} />}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground">
          <span>{state.page ? tr("monitor.events", { count: fmt.n(route ? events.length : state.page.total), more: route && state.page.nextCursor ? "+" : "" }) : ""}</span>
        </div>
        {state.error ? (
          <Empty size="inline" kind="error" title={state.error} />
        ) : !state.page && state.loading ? (
          <div className="flex flex-col gap-2 p-4">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-5" />
            ))}
          </div>
        ) : state.page && events.length === 0 ? (
          <Empty size="inline" kind="results" title={!query && !route && received === 0 ? tr("monitor.noLogsReceivedInThisRange") : tr("monitor.noEventsMatch")} />
        ) : (
          <ul className="divide-y divide-border font-mono text-xs">
            {visible.map((e, i) => {
              const key = `${e.id}:${i}`;
              const isOpen = open === key;
              return (
                <li key={key}>
                  <button
                    className={cn("flex w-full items-start gap-3 px-4 py-1.5 text-left hover:bg-accent/50", phone && "min-h-11 flex-wrap gap-y-0.5 py-2.5 focus-visible:bg-accent focus-visible:outline-none")}
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? `log-${key}` : undefined}
                    onClick={() => {
                      // Selecting text to copy must not collapse the row.
                      if (window.getSelection()?.toString()) return;
                      setOpen(isOpen ? null : key);
                    }}
                  >
                    <span className="shrink-0 text-muted-foreground tabular-nums" title={new Date(e.timestamp).toISOString()}>
                      {stamp(e.timestamp)}
                    </span>
                    <span className={cn("w-10 shrink-0 uppercase", LEVEL_TONE[e.level], phone && "text-foreground")}>{e.level}</span>
                    {/* On a phone the message has the whole line, under the time. */}
                    <span className={cn("min-w-0 flex-1", phone && "order-last basis-full", isOpen ? "break-all whitespace-pre-wrap select-text" : "truncate")}>{e.message}</span>
                    {e.durationMs != null && <span className="shrink-0 text-muted-foreground">{fmt.ms(e.durationMs)}</span>}
                  </button>
                  {isOpen && (
                    <pre id={`log-${key}`} className="overflow-x-auto bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
                      {JSON.stringify({ timestamp: new Date(e.timestamp).toISOString(), kind: e.kind, service: e.service, traceId: e.traceId, spanId: e.spanId ?? null, ...(e.attributes ?? {}) }, null, 2)}
                    </pre>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {state.page && (events.length > shown || state.page.nextCursor) && (
          <div className="p-3">
            <Button variant="outline" size="sm" className={cn(phone && "h-11 rounded-full px-5 text-[15px]")} disabled={state.loading} onClick={more}>
              {state.loading ? tr("common.loading") : tr("common.loadMore")}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
