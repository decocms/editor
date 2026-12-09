// Monitoring of a v8 site, from Studio's monitoring routes (see src/studio.ts monitorCall): the site's own telemetry
// (requests, status codes, latency, cache, routes, errors, upstream calls, releases, logs), and traffic and Core Web
// Vitals when the site has Deco Analytics. Read only.
import { DOCS, Empty, EmptyWithPrompt } from "./empty";
import { SectionHeader } from "./ui/section";
import { Avatar } from "@decocms/ui/components/avatar.tsx";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { RefreshCw01, SearchMd } from "@untitledui/icons";
import { blockLabel, pagesOf, type ReleasesPage } from "./cms";
import { CountUp, DeltaChip, filterEvents, Gauge, GaugeSkeleton, GrowBar, LOG_LEVELS, LogsHistogram, LOGS_VISIBLE_STEP, revealMore, Sparkline, TimelineChart, TimelineSkeleton, type Flag } from "./monitor-viz";
import { fmtBytes, hasRuntimeData, HEAP_WARN, runtimeHints, type RuntimeData } from "./runtime-health";
import { useEditorOptional } from "./store";
import { toast } from "sonner";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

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

interface Period {
  requests: number;
  errors5xx: number;
  errorRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
  cacheHitRate: number | null;
}

type Col<T> = { label: string; cell(r: T): ReactNode; right?: boolean; grow?: boolean };

function Table<T>({ rows, cols, empty }: { rows: T[]; cols: Array<Col<T>>; empty: string }) {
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

type Point = { t: number; requests: number; "2xx": number; "3xx": number; "4xx": number; "5xx": number; p95Ms: number | null };
type SiteRelease = { release: string; firstSeenMs: number };
type ReleaseMeta = NonNullable<ReleasesPage["revisions"][number]["meta"]>;
type RouteRow = { route: string; requests: number; p50Ms: number; p95Ms: number; errorRate: number };
type ErrorRow = { message: string; route: string | null; code: string | null; source: string | null; count: number; lastSeenMs: number };
type Aud = { visitors: number; pageviews: number; sessions: number | null; bounceRate: number | null; visitDurationS: number | null };
type Ranks = { rows: Array<{ key: string; count: number }> };
type AudienceRange = "24h" | "7d" | "30d";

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
      (e: unknown) => live && toast.error("Monitoring: couldn't read the releases", { id: "monitor:releases", description: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [client, tick]);
  return meta;
}

/** The org's members by user id (`monitor/people`), to name release authors; empty until read or when unreadable. */
function usePeople(): Map<string, Person> {
  const call = useContext(Ctx)!;
  const [people, setPeople] = useState<Map<string, Person>>(() => new Map());
  useEffect(() => {
    let live = true;
    call("people", {}).then(
      ({ status, body }) => {
        if (!live) return;
        const p = (body as { people?: Record<string, Person> } | null)?.people;
        if (status === 200 && p && typeof p === "object") return setPeople(new Map(Object.entries(p)));
        // 403/404: the person can't list members, or an older server; the flags fall back to the commit hash.
        if (status >= 500) toast.error("Monitoring: couldn't read who made the releases", { id: "monitor:people", description: `HTTP ${status}` });
      },
      (e: unknown) => live && toast.error("Monitoring: couldn't read who made the releases", { id: "monitor:people", description: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [call]);
  return people;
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

/** A release author as Studio's members name them (`GET monitor/people`: user id → person). */
export type Person = { name: string | null; email: string | null; image: string | null };

/** Up to two initials of a name ("Ana Souza" → "AS", "ana@x.com" → "A"). */
export function initialsOf(name: string): string {
  const words = name.replace(/@.*$/, "").split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words[0]![0]! + words.at(-1)![0]! : (words[0] ?? name).slice(0, 1)).toUpperCase() || "·";
}

/** Who made a release: the member behind its author (a Studio user id, or an email in older records); null when
 * it can't be named (a raw user id is never shown). */
export function authorOf(author: string | null | undefined, people: Map<string, Person>): Person | null {
  const a = author?.trim();
  if (!a) return null;
  const known = people.get(a);
  if (known && (known.name || known.email)) return known;
  if (a.includes("@")) return [...people.values()].find((p) => p.email === a) ?? { name: null, email: a, image: null };
  return null;
}

/** The flag of a release seen in traffic: its message and who launched it (name, avatar or initials). The commit
 * hash is kept as `hash` for the card's secondary text; a release without meta is "Release" at its time. */
export function flagOf(r: SiteRelease, meta: ReleaseMeta | null, time: (ms: number) => string, people: Map<string, Person> = new Map()): Flag {
  const who = authorOf(meta?.author, people);
  const author = who ? who.name || who.email : null;
  return {
    id: r.release,
    atMs: r.firstSeenMs,
    label: meta?.message?.trim() || `Release · ${time(r.firstSeenMs)}`,
    initial: author ? initialsOf(author) : "·",
    author,
    image: who?.image ?? null,
    hash: r.release.slice(0, 7),
  };
}

function ReleaseCard({ flag, points, range }: { flag: Flag; points: Point[]; range: Range }) {
  const a = aroundRelease(points, flag.atMs, SPAN[range]);
  const rows: Array<{ label: string; now: number | null; before: number | null; kind: "rel" | "pts"; invert?: boolean; show(v: number | null): string }> = [
    { label: "5xx rate", now: a.after.rate5xx, before: a.before.rate5xx, kind: "pts", invert: true, show: (v) => fmt.pct(v, 2) },
    { label: "Latency p95", now: a.after.p95, before: a.before.p95, kind: "rel", invert: true, show: fmt.ms },
    { label: "Requests", now: a.after.requests, before: a.before.requests, kind: "rel", show: (v) => (v == null ? "–" : fmt.n(v)) },
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {flag.author ? (
          <Avatar shape="circle" url={flag.image ?? undefined} fallback={flag.author} size="xs" className="shrink-0" />
        ) : (
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">{flag.initial}</span>
        )}
        <span className="min-w-0 truncate font-medium">{flag.author ?? <span className="font-mono">{flag.hash}</span>}</span>
        {flag.author && <span className="shrink-0 font-mono text-muted-foreground">{flag.hash}</span>}
        <span className="ml-auto text-muted-foreground">{new Date(flag.atMs).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</span>
      </div>
      <p className="text-sm font-medium">{flag.label}</p>
      {a.empty ? (
        <p className="text-muted-foreground">Not enough traffic on both sides of this release to compare.</p>
      ) : (
        <>
          <p className="text-muted-foreground">{spanLabel(range)} after vs before</p>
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

function Timeline({ points, releases, range }: { points: Point[]; releases: SiteRelease[]; range: Range }) {
  const meta = useReleaseMeta();
  const people = usePeople();
  const time = (ms: number) => fmt.time(ms, range);
  const flags = releases.map((r) => flagOf(r, releaseMetaOf(meta, r.release), time, people));
  return <TimelineChart points={points} flags={flags} spanMs={SPAN[range]} time={time} fmtN={fmt.n} fmtMs={fmt.ms} card={(f) => <ReleaseCard flag={f} points={points} range={range} />} />;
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

function ErrorsBlock({ state, limit, className, onViewAll }: { state: Load<ErrorRow[]>; limit?: number; className?: string; onViewAll?: () => void }) {
  return (
    <Block
      title={ERRORS_TITLE}
      state={state}
      className={className}
      skeleton={<ErrorsSkeleton rows={limit ?? 5} />}
      skeletonAction={<Skeleton className="h-4 w-10 rounded-full" />}
      empty={(d) => list(d).length === 0}
      action={(d) => (
        <span className="flex items-center gap-2">
          <Badge size="sm" variant="destructive">{fmt.n(list(d).reduce((n, e) => n + e.count, 0))}</Badge>
          {onViewAll && (
            <Button variant="ghost" size="xs" onClick={onViewAll}>
              View all
            </Button>
          )}
        </span>
      )}
    >
      {(d) => (
        <ul className={ERRORS_LIST}>
          {[...list(d)]
            .sort((a, b) => b.count - a.count)
            .slice(0, limit)
            .map((r, i) => (
              <ErrorItem key={i} r={r} />
            ))}
        </ul>
      )}
    </Block>
  );
}

const ERRORS_TITLE = "Errors by section / loader";
/** The errors list's layout, shared by its skeleton. */
export const ERROR_ROW = { list: "divide-y divide-border", item: "flex items-center gap-3 py-2", count: "min-w-16 text-2xl font-semibold text-foreground", head: "flex min-w-0 items-center gap-1.5" } as const;
const ERRORS_LIST = ERROR_ROW.list;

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

function ErrorItem({ r }: { r: ErrorRow }) {
  const kind = sourceKind(r.source);
  return (
    <li className={ERROR_ROW.item}>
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
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmt.ago(r.lastSeenMs)}</span>
    </li>
  );
}

/** The tone of a cell by thresholds (lower is better). */
const heat = (v: number, ok: number, bad: number) => (v <= ok ? "bg-success/10 text-success" : v <= bad ? "bg-warning/10 text-warning" : "bg-destructive/10 text-destructive");

function RoutesBlock({ state, className }: { state: Load<RouteRow[]>; className?: string }) {
  const pages = usePages();
  return (
    <Block title="Routes × CMS pages" state={state} className={className} empty={(d) => list(d).length === 0} skeleton={<RoutesSkeleton />}>
      {(d) => {
        const rows = list(d);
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
                { label: "Requests", right: true, cell: (r) => <span className="font-medium">{fmt.n(r.requests)}</span> },
                { label: "p95", right: true, cell: (r) => <span className={cn("rounded px-1.5 py-0.5 font-medium", heat(r.p95Ms, 1000, 2500))}>{fmt.ms(r.p95Ms)}</span> },
                { label: "Errors", right: true, cell: (r) => <span className={cn("rounded px-1.5 py-0.5 font-medium", heat(r.errorRate, 0.005, 0.015))}>{fmt.pct(r.errorRate)}</span> },
              ]}
            />
            <p className={ROUTES_NOTE.className}>{ROUTES_NOTE.text}</p>
          </>
        );
      }}
    </Block>
  );
}

const ROUTES_NOTE = { className: "mt-2 text-xs text-muted-foreground", text: "A route matches a page when the route is exactly the page's path." };
const ROUTE_SKELETON_COLS: Array<Col<number>> = [
  { label: "Route", cell: (i) => <Skeleton className="h-3.5 w-16" style={{ width: `${3 + ((i * 3) % 5)}rem` }} /> },
  { label: "CMS page", grow: true, cell: () => <Skeleton className="h-3.5 w-28" /> },
  { label: "Requests", right: true, cell: () => <Skeleton className="ml-auto h-3.5 w-10" /> },
  { label: "p95", right: true, cell: () => <Skeleton className="ml-auto h-5 w-14 rounded" /> },
  { label: "Errors", right: true, cell: () => <Skeleton className="ml-auto h-5 w-12 rounded" /> },
];

/** The routes table while it loads: its header, five rows at the row height, and its note. */
export function RoutesSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div data-skeleton="routes">
      <Table rows={Array.from({ length: rows }, (_, i) => i)} cols={ROUTE_SKELETON_COLS.map((c) => ({ ...c, cell: (i: number) => <span className="flex h-[18px] items-center">{c.cell(i)}</span> }))} empty="" />
      <p className={ROUTES_NOTE.className}>{ROUTES_NOTE.text}</p>
    </div>
  );
}

function AudienceBlock({ range, nonce }: { range: AudienceRange; nonce: number }) {
  const pages = useMonitor<Ranks>("audience", { view: "pages", range }, nonce);
  const sources = useMonitor<Ranks>("audience", { view: "sources", range }, nonce);
  const pageRows = pages.kind === "ok" && !pages.reason ? list(pages.data?.rows) : [];
  const sourceRows = sources.kind === "ok" && !sources.reason ? list(sources.data?.rows) : [];
  const loading = pages.kind === "loading" || sources.kind === "loading";
  // Not null: Block hides a block whose data is null.
  const state: Load<true> = loading ? LOADING : { kind: "ok", data: true };
  if (!loading && pageRows.length === 0 && sourceRows.length === 0) return null;
  return (
    <Block title="Top pages & sources" state={state} empty={() => false} skeleton={<AudienceSkeleton />}>
      {() => (
        <div className={cn(RANKS.grid, pageRows.length > 0 && sourceRows.length > 0 && RANKS.two)}>
          {pageRows.length > 0 && (
            <div>
              <p className={RANKS.caption}>Pages · pageviews</p>
              <Ranked rows={pageRows} mono />
            </div>
          )}
          {sourceRows.length > 0 && (
            <div>
              <p className={RANKS.caption}>Sources · visitors</p>
              <Ranked rows={sourceRows} />
            </div>
          )}
        </div>
      )}
    </Block>
  );
}

/** The ranked bars' layout, shared by their skeleton. */
export const RANKS = { grid: "grid gap-6", two: "lg:grid-cols-2", caption: "mb-1 text-xs text-muted-foreground", list: "flex flex-col gap-2", row: "grid grid-cols-[minmax(0,10rem)_1fr_4rem] items-center gap-3 text-sm" } as const;

/** Top pages and sources while they load: both columns, captions and five bars each. */
export function AudienceSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className={cn(RANKS.grid, RANKS.two)} data-skeleton="audience">
      {["Pages · pageviews", "Sources · visitors"].map((caption) => (
        <div key={caption}>
          <p className={RANKS.caption}>{caption}</p>
          <ul className={RANKS.list}>
            {Array.from({ length: rows }, (_, i) => (
              <li key={i} className={cn(RANKS.row, "h-[18px]")}>
                <Skeleton className="h-3.5" style={{ width: `${90 - i * 12}%` }} />
                <Skeleton className="h-3.5 rounded" style={{ width: `${100 - i * 18}%` }} />
                <Skeleton className="ml-auto h-3.5 w-10" />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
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
const vitalFmt = (unit: string) => (v: number) => (unit ? fmt.ms(v) : v.toFixed(2));
const vitalTick = (unit: string) => (v: number) => (!unit ? String(v) : v >= 1000 ? `${v / 1000}s` : `${v}`);

function VitalsBlock({ range, nonce, className }: { range: Range; nonce: number; className?: string }) {
  const status = useMonitor<{ registered?: boolean }>("analytics/status", {}, nonce);
  const registered = status.kind === "ok" && status.data?.registered === true;
  const vitals = useVitals(registered, range === "1h" ? "24h" : range, nonce);
  if (status.kind !== "loading" && !registered) return null;
  const state: Load<VitalsData> = status.kind === "loading" ? LOADING : vitals;
  return (
    <Block title="Core Web Vitals (p75)" state={state} className={className} empty={(d) => !VITALS.some((m) => d.vitals?.[0]?.[m.key] != null)} skeleton={<VitalsSkeleton />}>
      {(d) => {
        const v = d.vitals![0]!;
        const prev = Array.isArray(d.previous) ? d.previous[0] : d.previous;
        return (
          <div className={VITALS_GRID}>
            {VITALS.filter((m) => v[m.key] != null).map((m) => (
              <Gauge key={m.key} label={m.label} value={v[m.key]!} good={m.good} poor={m.poor} format={vitalFmt(m.unit)} tick={vitalTick(m.unit)}>
                {prev && <DeltaChip now={v[m.key]!} before={prev[m.key] ?? null} kind="rel" invert />}
              </Gauge>
            ))}
            {typeof v.samples === "number" && <p className={VITALS_SAMPLES}>{fmt.n(v.samples)} samples</p>}
          </div>
        );
      }}
    </Block>
  );
}

export const VITALS_GRID = "grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3";
const VITALS_SAMPLES = "col-span-full text-xs text-muted-foreground";

/** The vitals while they load: a gauge placeholder of the gauge's size for each vital, and the samples line. */
export function VitalsSkeleton() {
  return (
    <div className={VITALS_GRID} data-skeleton="vitals">
      {VITALS.map((m) => (
        <GaugeSkeleton key={m.key} />
      ))}
      <p className={cn(VITALS_SAMPLES, "flex h-4 items-center")}>
        <Skeleton className="h-3 w-24" />
      </p>
    </div>
  );
}

type Tile = { label: string; value: number; format(v: number): string; delta: ReactNode; spark?: Array<number | null> };

function SummaryBlock({ range, nonce, timeline }: { range: Range; nonce: number; timeline: Point[] }) {
  const site = useMonitor<{ current: Period; previous: Period }>("site/data", { view: "summary", range }, nonce);
  const raw = useMonitor<{ summary?: Aud; previous?: Aud } & Partial<Aud>>("audience", { view: "summary", range: audienceRange(range) }, nonce);
  const tiles: Tile[] = [];
  if (site.kind === "ok" && !site.reason && site.data?.current) {
    const c = site.data.current,
      p = site.data.previous;
    tiles.push({ label: "Requests", value: c.requests, format: fmt.n, delta: p && <DeltaChip now={c.requests} before={p.requests} kind="rel" />, spark: timeline.map((t) => t.requests) });
    tiles.push({ label: "5xx error rate", value: c.errorRate, format: (v) => fmt.pct(v, 2), delta: p && <DeltaChip now={c.errorRate} before={p.errorRate} kind="pts" invert />, spark: timeline.map((t) => (t.requests ? t["5xx"] / t.requests : null)) });
    if (c.p95Ms != null) tiles.push({ label: "Latency p95", value: c.p95Ms, format: fmt.ms, delta: p && <DeltaChip now={c.p95Ms} before={p.p95Ms} kind="rel" invert />, spark: timeline.map((t) => t.p95Ms) });
  }
  if (raw.kind === "ok" && !raw.reason && raw.data) {
    // Studio answers { summary, previous } (older builds: the summary itself with `previous`).
    const c = (raw.data.summary ?? raw.data) as Aud,
      p = raw.data.previous;
    if (typeof c.visitors === "number") tiles.push({ label: "Visitors", value: c.visitors, format: fmt.n, delta: p && <DeltaChip now={c.visitors} before={p.visitors} kind="rel" /> });
    if (typeof c.pageviews === "number") tiles.push({ label: "Pageviews", value: c.pageviews, format: fmt.n, delta: p && <DeltaChip now={c.pageviews} before={p.pageviews} kind="rel" /> });
    if (c.bounceRate != null) tiles.push({ label: "Bounce rate", value: c.bounceRate, format: (v) => fmt.pct(v, 0), delta: p && <DeltaChip now={c.bounceRate} before={p.bounceRate} kind="pts" invert /> });
  }
  const loading = site.kind === "loading" || raw.kind === "loading";
  if (!loading && tiles.length === 0) return null;
  return <Kpis tiles={tiles} loading={loading} />;
}

/** The tiles while loading: the site's three (with a sparkline) and the audience's three (without), as loaded. */
const KPI_SKELETON: Array<[string, boolean]> = [
  ["Requests", true],
  ["5xx error rate", true],
  ["Latency p95", true],
  ["Visitors", false],
  ["Pageviews", false],
  ["Bounce rate", false],
];

/** A KPI tile's layout, shared by the loaded tile and its skeleton. `value` is text-4xl leading-none with its smaller unit: 2.5rem tall. */
export const KPI = {
  grid: "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3",
  tile: "flex flex-col rounded-xl border border-border bg-card p-4",
  label: "text-sm text-muted-foreground",
  value: "mt-1 text-4xl leading-none font-semibold tracking-tight text-foreground",
  delta: "mt-2 flex h-5 items-center gap-1.5",
  spark: "mt-2",
} as const;

export function KpiSkeleton({ label, spark }: { label: string; spark: boolean }) {
  return (
    <div className={KPI.tile} data-skeleton="kpi">
      <p className={KPI.label}>{label}</p>
      <span className={cn(KPI.value, "flex h-10 items-center")}>
        <Skeleton className="h-8 w-32" />
      </span>
      <div className={KPI.delta}>
        <Skeleton className="h-4 w-14 rounded-full" />
        <Skeleton className="h-3 w-16" />
      </div>
      {spark && <Skeleton className={cn(KPI.spark, "h-9 w-full")} />}
    </div>
  );
}

function Kpis({ tiles, loading }: { tiles: Tile[]; loading: boolean }) {
  return (
    <div className={KPI.grid} aria-busy={loading || undefined}>
      {loading
        ? KPI_SKELETON.map(([l, spark]) => <KpiSkeleton key={l} label={l} spark={spark} />)
        : tiles.map((t) => (
            <div key={t.label} className={KPI.tile}>
              <p className={KPI.label}>{t.label}</p>
              <CountUp value={t.value} format={t.format} className={KPI.value} />
              <div className={KPI.delta}>
                {t.delta}
                {t.delta && <span className="text-xs text-muted-foreground">vs previous</span>}
              </div>
              {t.spark && <Sparkline values={t.spark} className={KPI.spark} />}
            </div>
          ))}
    </div>
  );
}

const audienceRange = (r: Range): AudienceRange => (r === "1h" ? "24h" : r);

function TimelineBlock({ timeline, range, nonce }: { timeline: Load<Point[]>; range: Range; nonce: number }) {
  const releases = useMonitor<SiteRelease[]>("site/data", { view: "releases", range }, nonce);
  const rels = releases.kind === "ok" ? list(releases.data) : [];
  return (
    <Block title="Traffic & releases" state={timeline} empty={(d) => !list(d).some((p) => p.requests > 0)} skeleton={<TimelineSkeleton />}>
      {(pts) => <Timeline points={list(pts)} releases={rels} range={range} />}
    </Block>
  );
}

/** Two blocks side by side on wide screens; one alone (the other hidden) takes the whole row. */
const PAIR = "grid gap-4 lg:grid-cols-2 [&>*:only-child]:col-span-full empty:hidden";

function Overview({ range, nonce, onViewErrors }: { range: Range; nonce: number; onViewErrors: () => void }) {
  const timeline = useMonitor<Point[]>("site/data", { view: "timeline", range }, nonce);
  const errors = useMonitor<ErrorRow[]>("site/data", { view: "errors", range }, nonce);
  const routes = useMonitor<RouteRow[]>("site/data", { view: "routes", range }, nonce);
  const points = timeline.kind === "ok" ? list(timeline.data) : [];
  return (
    <>
      <SummaryBlock range={range} nonce={nonce} timeline={points} />
      <TimelineBlock timeline={timeline} range={range} nonce={nonce} />
      <div className={PAIR}>
        <VitalsBlock range={range} nonce={nonce} />
        <ErrorsBlock state={errors} limit={5} onViewAll={onViewErrors} />
      </div>
      <RoutesBlock state={routes} />
      <RuntimeBlock range={range} nonce={nonce} />
      <PathsBlocks range={range} nonce={nonce} />
      <AudienceBlock range={audienceRange(range)} nonce={nonce} />
    </>
  );
}

/** One sparkline tile of the runtime card, shared by the loaded tile and its skeleton. */
export const RUNTIME = {
  grid: "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4",
  tile: "flex flex-col",
  label: "text-xs text-muted-foreground",
  value: "mt-1 h-7 text-2xl leading-7 font-semibold tabular-nums text-foreground",
  spark: "mt-2 h-9",
  hints: "mt-4 flex flex-col gap-1.5 text-sm",
} as const;

function RuntimeTile({ label, value, spark, color }: { label: string; value: string; spark: Array<number | null>; color?: string }) {
  return (
    <div className={RUNTIME.tile}>
      <p className={RUNTIME.label}>{label}</p>
      <p className={RUNTIME.value}>{value}</p>
      <div className={RUNTIME.spark}>
        <Sparkline values={spark} color={color} />
      </div>
    </div>
  );
}

export function RuntimeSkeleton() {
  return (
    <div data-skeleton="runtime">
      <div className={RUNTIME.grid}>
        {["Loop delay p99", "Loop delay max", "Loop utilization"].map((l) => (
          <div key={l} className={RUNTIME.tile}>
            <p className={RUNTIME.label}>{l}</p>
            <span className={cn(RUNTIME.value, "flex items-center")}>
              <Skeleton className="h-6 w-20" />
            </span>
            <Skeleton className={cn(RUNTIME.spark, "w-full")} />
          </div>
        ))}
        <GaugeSkeleton />
      </div>
      <div className={RUNTIME.hints}>
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}

const HINT_TONE = { warn: "text-warning", info: "text-foreground", ok: "text-muted-foreground" } as const;

/** Event loop and heap of a Node.js site (blocks 8.28+ on Next.js). Hidden when the site sends none (Workers, older blocks). */
function RuntimeBlock({ range, nonce }: { range: Range; nonce: number }) {
  const state = useMonitor<RuntimeData>("site/runtime", { range }, nonce);
  return (
    <Block title="Runtime health" state={state} empty={(d) => !hasRuntimeData(d)} skeleton={<RuntimeSkeleton />}>
      {(d) => {
        const s = d.summary;
        const peak = s.heapPeak;
        return (
          <>
            <div className={RUNTIME.grid}>
              <RuntimeTile label="Loop delay p99" value={fmt.ms(s.p99Ms)} spark={list(d.loop).map((p) => p.p99Ms)} />
              <RuntimeTile label="Loop delay max" value={fmt.ms(s.maxDelayMs)} spark={list(d.loop).map((p) => p.maxMs)} color={s.maxDelayMs != null && s.maxDelayMs >= 1000 ? "var(--warning)" : undefined} />
              <RuntimeTile label="Loop utilization" value={fmt.pct(s.utilization, 0)} spark={list(d.loop).map((p) => p.utilization)} />
              {peak ? (
                <Gauge label="Heap used (peak)" value={peak.ratio} good={0.7} poor={HEAP_WARN} format={(v) => fmt.pct(v, 0)} tick={(v) => `${Math.round(v * 100)}%`}>
                  <span className="text-xs text-muted-foreground">
                    {fmtBytes(peak.usedBytes)} of {fmtBytes(peak.limitBytes)}
                  </span>
                </Gauge>
              ) : null}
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

type PageRow = { page: string; requests: number; p95Ms: number | null; errors5xx: number; errorRate: number | null };
type PathRow = { path: string; template: string; page: string; count: number; p95Ms: number | null; errors5xx: number };
type TailRow = { timeMs: number; reason: string; path: string; route: string; page: string; method: string; status: number | null; durationMs: number | null };
type PathsData = { pages: PageRow[]; top: PathRow[]; tails: TailRow[] };

/** `deco.page` as people read it: the CMS page's name, or the route template the request matched. */
const pageLabel = (p: string) => (p.startsWith("route:") ? <code className="font-mono text-xs">{p.slice(6)}</code> : <span className="font-medium">{p}</span>);
const PATHS_EMPTY = "No page data yet. Sites send it from @decocms/blocks 8.24 or newer.";

/** A card that keeps its place: skeleton while loading, an empty state when there is no data, hidden when the read
 * failed (a toast says so). `children` must not call hooks. */
function PathsCard<T>({ title, state, rows, skeleton, children }: { title: string; state: Load<PathsData>; rows(d: PathsData): T[]; skeleton: ReactNode; children(rows: T[]): ReactNode }) {
  if (state.kind === "loading")
    return (
      <Card title={title}>
        <div aria-busy="true" className="contents">
          {skeleton}
        </div>
      </Card>
    );
  if (state.kind !== "ok") return null;
  const r = state.data ? list(rows(state.data)) : [];
  return <Card title={title}>{r.length === 0 ? <Empty size="inline" kind="results" title={PATHS_EMPTY} /> : children(r)}</Card>;
}

const PathsSkeleton = ({ cols }: { cols: number }) => (
  <div className="flex flex-col gap-2.5 pt-1">
    {Array.from({ length: 5 }, (_, i) => (
      <div key={i} className="flex items-center gap-3">
        <Skeleton className="h-3.5" style={{ width: `${55 - i * 6}%` }} />
        {Array.from({ length: cols }, (_, j) => (
          <Skeleton key={j} className="ml-auto h-3.5 w-10" />
        ))}
      </div>
    ))}
  </div>
);

function TopPagesBlock({ state }: { state: Load<PathsData> }) {
  return (
    <PathsCard title="Top pages" state={state} rows={(d) => d.pages} skeleton={<PathsSkeleton cols={3} />}>
      {(rows: PageRow[]) => (
        <Table
          rows={rows.slice(0, 10)}
          empty=""
          cols={[
            { label: "Page", grow: true, cell: (r) => pageLabel(r.page) },
            { label: "Requests", right: true, cell: (r) => <span className="font-medium">{fmt.n(r.requests)}</span> },
            { label: "p95", right: true, cell: (r) => <span className={cn("rounded px-1.5 py-0.5 font-medium", r.p95Ms != null && heat(r.p95Ms, 1000, 2500))}>{fmt.ms(r.p95Ms)}</span> },
            { label: "5xx", right: true, cell: (r) => <span className={cn("rounded px-1.5 py-0.5 font-medium", r.errorRate != null && heat(r.errorRate, 0.005, 0.015))}>{fmt.n(r.errors5xx)}</span> },
          ]}
        />
      )}
    </PathsCard>
  );
}

function TopPathsBlock({ state }: { state: Load<PathsData> }) {
  return (
    <PathsCard title="Top paths (last 15 min)" state={state} rows={(d) => d.top} skeleton={<PathsSkeleton cols={2} />}>
      {(rows: PathRow[]) => (
        <Table
          rows={rows.slice(0, 10)}
          empty=""
          cols={[
            { label: "Path", grow: true, cell: (r) => <code className="font-mono text-xs" title={r.page ? `${r.path} · ${r.page}` : r.path}>{r.path}</code> },
            { label: "Requests", right: true, cell: (r) => <span className="font-medium">{fmt.n(r.count)}</span> },
            { label: "p95", right: true, cell: (r) => <span className={cn("rounded px-1.5 py-0.5 font-medium", r.p95Ms != null && heat(r.p95Ms, 1000, 2500))}>{fmt.ms(r.p95Ms)}</span> },
          ]}
        />
      )}
    </PathsCard>
  );
}

function TailsBlock({ state }: { state: Load<PathsData> }) {
  return (
    <PathsCard title="Slow / errors" state={state} rows={(d) => d.tails} skeleton={<ErrorsSkeleton rows={5} />}>
      {(rows: TailRow[]) => (
        <ul className={ERROR_ROW.list}>
          {rows.slice(0, 20).map((r, i) => (
            <li key={`${r.timeMs}-${i}`} className={ERROR_ROW.item}>
              <span className="min-w-16 text-sm font-semibold text-foreground tabular-nums">{fmt.ms(r.durationMs)}</span>
              <div className="min-w-0 flex-1">
                <div className={ERROR_ROW.head}>
                  <Badge size="sm" variant={r.status != null && r.status >= 500 ? "destructive" : "secondary"}>
                    {r.status ?? r.reason}
                  </Badge>
                  <code className="truncate font-mono text-xs" title={r.path}>
                    {r.method} {r.path}
                  </code>
                </div>
                <p className="truncate text-xs text-muted-foreground">{r.page ? pageLabel(r.page) : r.route}</p>
              </div>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmt.ago(r.timeMs)}</span>
            </li>
          ))}
        </ul>
      )}
    </PathsCard>
  );
}

function PathsBlocks({ range, nonce }: { range: Range; nonce: number }) {
  const paths = useMonitor<PathsData>("site/paths", { range }, nonce);
  return (
    <>
      <div className={PAIR}>
        <TopPagesBlock state={paths} />
        <TopPathsBlock state={paths} />
      </div>
      <TailsBlock state={paths} />
    </>
  );
}

function PagesTab({ range, nonce }: { range: Range; nonce: number }) {
  const routes = useMonitor<RouteRow[]>("site/data", { view: "routes", range }, nonce);
  return (
    <>
      <RoutesBlock state={routes} />
      <PathsBlocks range={range} nonce={nonce} />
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
          {!pending && tab === "overview" && <Overview range={range} nonce={nonce} onViewErrors={() => setTab("errors")} />}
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
      <Block title="Traffic & releases" state={LOADING} empty={() => true} skeleton={<TimelineSkeleton />}>
        {() => null}
      </Block>
      <div className={PAIR}>
        <Block title="Core Web Vitals (p75)" state={LOADING} empty={() => true} skeleton={<VitalsSkeleton />}>
          {() => null}
        </Block>
        <ErrorsBlock state={LOADING} limit={5} />
      </div>
      <RoutesBlock state={LOADING} />
      <Block title="Top pages & sources" state={LOADING} empty={() => true} skeleton={<AudienceSkeleton />}>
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

function Logs({ range, nonce }: { range: Range; nonce: number }) {
  const call = useContext(Ctx)!;
  const [levels, setLevels] = useState<string[]>(["error", "warn", "info"]);
  const [kinds, setKinds] = useState<string[]>(["log"]);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [state, setState] = useState<{ page: EventsPage | null; loading: boolean; error: string | null }>({ page: null, loading: true, error: null });
  const [open, setOpen] = useState<string | null>(null);
  // Studio sends 100 events a page; the list shows them 25 at a time (see revealMore).
  const [shown, setShown] = useState(LOGS_VISIBLE_STEP);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 400);
    return () => clearTimeout(t);
  }, [q]);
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
      const params: Record<string, string> = { range, levels: levels.join(","), kinds: kinds.join(",") };
      if (query) params.q = query;
      if (cursor) params.cursor = cursor;
      try {
        const { status, body } = await call("site/events", params);
        if (id !== seq.current) return;
        const off = why(status, body);
        if (off && cursor) {
          toast.error(`Could not load more events: ${off.why}`);
          return setState((s) => ({ ...s, loading: false }));
        }
        if (off) return setState({ page: null, loading: false, error: off.why });
        const p = body as EventsPage;
        setState((s) => ({ loading: false, error: null, page: cursor && s.page ? { ...s.page, events: [...s.page.events, ...p.events], nextCursor: p.nextCursor } : p }));
      } catch (e) {
        if (id !== seq.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (cursor) {
          toast.error(`Could not load more events: ${msg}`);
          return setState((s) => ({ ...s, loading: false }));
        }
        setState((s) => ({ ...s, loading: false, error: msg }));
      }
    },
    [call, range, levels.join(), kinds.join(), query],
  );
  useEffect(() => {
    void load(null);
  }, [load, nonce]);
  // Spans are only "error" or "ok": turning Spans on also selects "ok", or only failed spans would ever show.
  const toggleKind = (k: string) => {
    if (k === "span" && !kinds.includes("span") && !levels.includes("ok")) setLevels([...levels, "ok"]);
    toggle(kinds, k, setKinds);
  };
  const stamp = (ts: number | string) => (range === "1h" ? new Date(ts).toLocaleTimeString() : new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  const received = Object.values(state.page?.facets?.levels ?? { x: 1 }).reduce<number>((n, v) => n + (v ?? 0), 0);
  const toggle = (list: string[], v: string, set: (l: string[]) => void) => set(list.includes(v) ? (list.length > 1 ? list.filter((x) => x !== v) : list) : [...list, v]);
  const hist = state.page?.histogram ?? [];
  const events = filterEvents(state.page?.events ?? [], levels, kinds);
  const visible = events.slice(0, shown);
  const more = () => {
    const r = revealMore(shown, events.length, !!state.page?.nextCursor);
    setShown(r.shown);
    if (r.fetch) void load(state.page!.nextCursor);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <SearchMd size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-8" placeholder="Search messages" maxLength={200} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {(["log", "span"] as const).map((k) => (
          <Button key={k} size="xs" variant={kinds.includes(k) ? "secondary" : "ghost"} onClick={() => toggleKind(k)}>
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
      {hist.length > 0 && <LogsHistogram hist={hist} levels={levels} fmtN={fmt.n} />}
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
        ) : state.page && events.length === 0 ? (
          <Empty size="inline" kind="results" title={!query && received === 0 ? "No logs received in this range." : "No events match."} />
        ) : (
          <ul className="divide-y divide-border font-mono text-xs">
            {visible.map((e, i) => {
              const key = `${e.id}:${i}`;
              const isOpen = open === key;
              return (
                <li key={key}>
                  <button
                    className="flex w-full items-start gap-3 px-4 py-1.5 text-left hover:bg-accent/50"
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
                    <span className={cn("w-10 shrink-0 uppercase", LEVEL_TONE[e.level])}>{e.level}</span>
                    <span className={cn("min-w-0 flex-1", isOpen ? "break-all whitespace-pre-wrap select-text" : "truncate")}>{e.message}</span>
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
            <Button variant="outline" size="sm" disabled={state.loading} onClick={more}>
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
    <ul className="flex flex-col gap-2">
      {rows.slice(0, 10).map((r, i) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,10rem)_1fr_4rem] items-center gap-3 text-sm">
          <span className={cn("min-w-0 truncate", mono && "font-mono text-xs")} title={r.key}>
            {r.key || "(direct)"}
          </span>
          <GrowBar pct={(r.count / max) * 100} delay={i * 70} />
          <span className="text-right font-medium tabular-nums">{fmt.n(r.count)}</span>
        </li>
      ))}
    </ul>
  );
}
