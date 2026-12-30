// The data of the Hosting section: Studio's Hosting routes (a BFF over the deco control-plane) answer loose JSON; these
// functions turn it into what the rows show. Pure, so they are tested without a browser (test/hosting.test.ts).
import { decimal, localeTag, tr } from "@/i18n/use-t.ts";

export type Tone = "success" | "warning" | "destructive" | "secondary";

export interface DnsRecord {
  type: string;
  name: string;
  value: string;
}

export interface Domain {
  host: string;
  canonical: boolean;
  status: "active" | "pending" | "action-required" | "unknown";
  /** A stable code with more context (e.g. `zone-not-onboarded`). */
  detail: string | null;
  /** The records to create at the registrar (the domain's own, else the site's template). */
  dns: DnsRecord[];
}

export interface Deployment {
  id: string;
  env: string;
  framework: string | null;
  commit: string | null;
  shortCommit: string | null;
  phase: string | null;
  up: boolean;
  production: boolean;
  url: string | null;
  at: string | null;
  durationMs: number | null;
}

export type EventStatus = "live" | "ready" | "failed" | "pending" | "unknown";

export interface DeployEvent {
  id: string;
  env: string;
  commit: string | null;
  label: string;
  /** Only content went live: the code did not change. */
  contentOnly: boolean;
  status: EventStatus;
  actor: string | null;
  at: string | null;
}

export type EnvScope = "runtime" | "build";

export interface EnvVar {
  name: string;
  value: string;
  scope: EnvScope;
}

export interface Secret {
  name: string;
  scope: EnvScope;
  origin: "control-plane" | "worker";
  /** A runtime secret stored but not on the site's worker yet: the site does not see it. */
  missing: boolean;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** An array answer, or the array under one of `keys` (Studio's routes answer `{ items }`, `{ vars }`, `{ secrets }`...). */
export function listOf(data: unknown, ...keys: string[]): Record<string, unknown>[] {
  const arr = Array.isArray(data) ? data : (keys.map((k) => obj(data)[k]).find(Array.isArray) as unknown[] | undefined);
  return (arr ?? []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

function dnsOf(v: unknown): DnsRecord[] {
  return listOf(v).flatMap((r) => (str(r.type) && str(r.name) && typeof r.value === "string" ? [{ type: r.type as string, name: r.name as string, value: r.value }] : []));
}

/** GET domains → the site's domains, the canonical one first. */
export function toDomains(data: unknown): Domain[] {
  const template = dnsOf(obj(data).dnsTemplate);
  const out = listOf(data, "items").flatMap((d): Domain[] => {
    const host = str(d.host);
    if (!host) return [];
    const status = d.status === "active" || d.status === "pending" || d.status === "action-required" ? d.status : "unknown";
    const dns = dnsOf(d.dns);
    return [{ host, canonical: d.canonical === true, status, detail: str(d.detail), dns: dns.length ? dns : template }];
  });
  return out.sort((a, b) => Number(b.canonical) - Number(a.canonical));
}

export const DOMAIN_STATUS: Record<Domain["status"], { label: string; tone: Tone }> = {
  active: { get label() {
      return tr("hosting.active");
    }, tone: "success" },
  pending: { get label() {
      return tr("hosting.pending");
    }, tone: "warning" },
  "action-required": { get label() {
      return tr("hosting.actionRequired");
    }, tone: "destructive" },
  unknown: { get label() {
      return tr("hosting.unknown");
    }, tone: "secondary" },
};

/** Studio never shows the substrate, only the framework. */
export function frameworkLabel(slug: string | null | undefined): string | null {
  if (slug === "deco-deno") return "Deco Deno";
  if (slug === "deco-tanstack") return "Deco TanStack";
  return slug || null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** GET deployments → the deployments, the one serving production first, then newest first. */
export function toDeployments(data: unknown): Deployment[] {
  const out = listOf(data, "items").flatMap((d): Deployment[] => {
    const id = str(d.id);
    if (!id) return [];
    const commit = str(d.commitSha);
    return [
      {
        id,
        env: (str(d.env) ?? "production").toLowerCase(),
        framework: frameworkLabel(str(d.framework)),
        commit,
        shortCommit: str(d.shortCommit) ?? (commit ? commit.slice(0, 7) : null),
        phase: str(d.phase),
        up: d.up === true,
        production: d.production === true,
        url: str(d.servingUrl),
        at: str(d.finishedAt) ?? str(d.startedAt) ?? str(d.createdAt),
        durationMs: num(d.durationMs),
      },
    ];
  });
  const rank = (d: Deployment) => (d.up ? 2 : 0) + (d.production ? 1 : 0);
  return out.sort((a, b) => rank(b) - rank(a) || (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0));
}

const isProduction = (d: Deployment) => d.env !== "preview" && (d.production || d.env === "production");
/** The production deployment: the one that serves, else the newest. A preview never is. */
export const productionDeployment = (ds: Deployment[]) => ds.find(isProduction) ?? null;

/** What a deploy of the "current" code publishes: the code of the newest production build. It is not always the code that
 * is live: the build may have failed, or still run. `live`: the code that is live, when it is another one. */
export function deploysNext(ds: Deployment[], history: DeployEvent[]): { commit: string; build: "failed" | "running" | null; live: string | null } | null {
  const production = productionDeployment(ds);
  if (!production) return null;
  const tones: Partial<Record<Tone, "failed" | "running">> = { destructive: "failed", warning: "running" };
  const time = (at: string | null) => Date.parse(at ?? "") || 0;
  const newest = [
    ...history.filter((e) => e.env === "production").map((e) => ({ commit: e.commit, at: e.at, contentOnly: e.contentOnly && e.status !== "failed" && e.status !== "pending", build: tones[EVENT_STATUS[e.status]?.tone ?? "secondary"] ?? null })),
    // The one that is live counts when its own build failed or still runs: its date can be after a newer build's start.
    ...ds.filter(isProduction).map((d) => ({ commit: d.commit ?? d.shortCommit, at: d.at, contentOnly: false, up: d.up, build: tones[phaseStatus(d).tone] ?? null })).filter((b) => !b.up || b.build),
  ]
    .filter((b) => b.commit)
    .sort((a, b) => time(b.at) - time(a.at))[0];
  const live = production.up ? (production.shortCommit ?? production.id) : null;
  const commit = newest?.commit?.slice(0, 7) ?? production.shortCommit ?? production.id;
  return { commit, build: newest?.build ?? null, live: live === commit || newest?.contentOnly ? null : live };
}

/** The deployment serving the site (Studio's "Live in production"), if any. */
export const liveDeployment = (ds: Deployment[]) => ds.find((d) => d.up) ?? null;

/** A deployment's state as a pill. */
export function deploymentStatus(d: Deployment): { label: string; tone: Tone } {
  return d.up ? { label: tr("common.live"), tone: "success" } : phaseStatus(d);
}
function phaseStatus(d: Deployment): { label: string; tone: Tone } {
  const p = (d.phase ?? "").toLowerCase();
  if (/fail|error/.test(p)) return { label: tr("hosting.failed"), tone: "destructive" };
  if (/build|pend|progress|queue/.test(p)) return { label: tr("hosting.building"), tone: "warning" };
  if (/ready|success|active/.test(p)) return { label: tr("hosting.ready"), tone: "secondary" };
  return { label: d.phase ?? tr("hosting.unknown"), tone: "secondary" };
}

function eventLabel(e: Record<string, unknown>): string {
  const type = (str(e.type) ?? "").toLowerCase();
  if (type === "build") return tr("hosting.build");
  if (type === "fast-deploy") return tr("hosting.fastDeploy");
  if (type === "deploy") return tr("hosting.deploy");
  const action = (str(e.action) ?? "").toLowerCase();
  if (action.includes("rollback")) return tr("hosting.rollback");
  if (action.includes("redeploy")) return tr("hosting.redeploy");
  return tr("hosting.deploy");
}

/** GET deployments/history → the deploy timeline as Studio reads it: an event of the serving commit is "live". */
export function toDeployEvents(data: unknown, servingCommit: string | null): DeployEvent[] {
  return listOf(data, "items").flatMap((e): DeployEvent[] => {
    const id = str(e.id);
    if (!id) return [];
    const commit = str(e.commitSha);
    const outcome = (str(e.outcome) ?? "").toLowerCase();
    const status: EventStatus =
      outcome === "failure" ? "failed" : outcome === "pending" ? "pending" : servingCommit && commit === servingCommit ? "live" : outcome === "success" ? "ready" : "unknown";
    return [{ id, env: (str(e.env) ?? "production").toLowerCase(), commit, label: eventLabel(e), contentOnly: (str(e.type) ?? "").toLowerCase() === "fast-deploy", status, actor: str(e.actor), at: str(e.createdAt) }];
  });
}

export const EVENT_STATUS: Record<EventStatus, { label: string; tone: Tone } | null> = {
  live: { get label() {
      return tr("common.live");
    }, tone: "success" },
  ready: { get label() {
      return tr("hosting.ready");
    }, tone: "secondary" },
  failed: { get label() {
      return tr("hosting.failed");
    }, tone: "destructive" },
  pending: { get label() {
      return tr("hosting.inProgress");
    }, tone: "warning" },
  unknown: null,
};

const scopeOf = (v: unknown): EnvScope => (v === "build" ? "build" : "runtime");

/** GET env → the variables set in Studio (`vars`, editable) and the ones the site's code declares (`codeVars`). `vars` is
 * saved whole, so what is not understood here would be deleted, or saved as empty: it throws. A number or a boolean is an old value
 * that nobody checked: the site gets it as a text. */
export function toEnv(data: unknown): { vars: EnvVar[]; codeVars: EnvVar[] } {
  const saved = obj(data).vars;
  const known = (v: unknown) => !!str(obj(v).name) && ["string", "number", "boolean"].includes(typeof obj(v).value) && [undefined, null, "runtime", "build"].includes(obj(v).scope as string);
  if (!Array.isArray(saved) || !saved.every(known)) throw new Error(tr("hosting.theVariablesCouldNotBeRead"));
  const map = (rows: Record<string, unknown>[]) => rows.flatMap((v) => (str(v.name) ? [{ name: v.name as string, value: v.value === undefined || v.value === null || typeof v.value === "object" ? "" : String(v.value), scope: scopeOf(v.scope) }] : []));
  return { vars: map(listOf(obj(data).vars)), codeVars: map(listOf(obj(data).codeVars)) };
}

/** GET secrets → secret names (values are write-only and never come back). */
export function toSecrets(data: unknown): Secret[] {
  return listOf(data, "secrets", "items").flatMap((s) =>
    str(s.name) ? [{ name: s.name as string, scope: scopeOf(s.scope), origin: s.origin === "worker" ? "worker" : "control-plane", missing: s.workerSync === "missing" }] : [],
  );
}

/** A variable is one name in one scope: the same name may exist once as runtime and once as build. */
export const sameVar = (a: { name: string; scope: EnvScope }, b: { name: string; scope: EnvScope }) => a.name === b.name && a.scope === b.scope;

/** PUT env replaces the whole list: the list with `next` added or changed (the slot of `was`, else appended). */
export function upsertVar(vars: EnvVar[], next: EnvVar, was?: { name: string; scope: EnvScope }): EnvVar[] {
  const key = was ?? next;
  return vars.some((v) => sameVar(v, key)) ? vars.map((v) => (sameVar(v, key) ? next : v)) : [...vars, next];
}

export const removeVar = (vars: EnvVar[], target: { name: string; scope: EnvScope }) => vars.filter((v) => !sameVar(v, target));

/** Why a variable can't be saved, or null. */
export function varError(vars: EnvVar[], next: EnvVar, was?: { name: string; scope: EnvScope }): string | null {
  if (!next.name.trim()) return tr("hosting.giveTheVariableAName");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(next.name.trim())) return tr("hosting.useLettersDigitsAndNotStarting");
  if (vars.some((v) => sameVar(v, next) && !(was && sameVar(v, was)))) return tr("hosting.alreadyExistsIn", { name: next.name, scope: next.scope });
  return null;
}

/** Why a host can't be attached, or null (Studio's own check; Studio verifies DNS and the rest). */
export function hostError(input: string): string | null {
  const host = input.trim().toLowerCase();
  if (!host) return tr("hosting.typeADomainLikeWwwExample");
  const labels = (host.endsWith(".") ? host.slice(0, -1) : host).split(".");
  if (labels.length < 2) return tr("hosting.theDomainNeedsATldLike");
  if (host.length > 253) return tr("hosting.theDomainIsTooLong253");
  for (const l of labels) {
    if (l.length > 63) return tr("hosting.isTooLong63CharactersAt", { label: l });
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l)) return tr("hosting.hasCharactersADomainCantHave", { label: l });
  }
  if (/^[0-9]+$/.test(labels.at(-1)!)) return tr("hosting.theTldCantBeANumber");
  return null;
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(ms)) return "—";
  const secs = Math.round((now - ms) / 1000);
  const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: "auto" });
  for (const [unit, size] of [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]] as const)
    if (Math.abs(secs) >= size) return rtf.format(-Math.round(secs / size), unit);
  return rtf.format(-secs, "second");
}

export function fmtDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${decimal(secs, secs >= 10 ? 0 : 1)}s`;
  const total = Math.round(secs);
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

/** Studio's answer as a message: its `{ error }`, else the status. 403 on a write means owners and admins only. */
export function failureText(status: number, body: unknown, write = false): string {
  if (write && status === 403) return tr("hosting.onlyOrgOwnersAndAdminsCan");
  const e = obj(body).error ?? obj(body).message;
  if (status === 503) return tr("hosting.hostingIsntSetUpOnThis");
  return typeof e === "string" && e && e !== "studio" ? e : tr("hosting.requestFailedHttp", { status });
}
