// Hosting on a phone (web/editor/hosting.tsx has its data and the wide screens): whole names in a list, and one drawer for
// what is open, with its facts, its actions and its forms. What changes the live site, or deletes, asks first.
import { localeTag, tr, trn } from "@/i18n/use-t.ts";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { useCopy } from "@decocms/ui/hooks/use-copy.ts";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Check, ChevronRight, Copy01, Edit02, Eye, EyeOff, File02, LinkExternal01, Plus, RefreshCw01, Trash01 } from "@untitledui/icons";
import { useEffect, useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";
import { useBuildLogs, type HostingGet } from "./build-logs";
import {
  DOMAIN_STATUS,
  EVENT_STATUS,
  deploymentStatus,
  deploysNext,
  fmtDuration,
  hostError,
  productionDeployment,
  sameVar,
  removeVar,
  timeAgo,
  toEnv,
  upsertVar,
  varError,
  type Deployment,
  type DeployEvent,
  type Domain,
  type EnvScope,
  type EnvVar,
  type Secret,
  type Tone,
} from "./hosting-data";
import { BigButton, Chips, Facts, Group, Label, PillOver, Row, Tile, useFocusBack } from "./pill";
import { Ask, type Question } from "./ui/ask";
import { Settled } from "./ui/settled";
import { ValueInput } from "./ui/value-input";

/** History rows before "Show more". */
const HISTORY_PAGE = 8;

/** The variable is not what the person saw. `ask` puts the question. */
class Changed extends Error {
  constructor(readonly ask: () => void) {
    super(tr("hosting.notSavedSomeoneChangedIt"));
  }
}

type Part<T> = { data: T; error: string | null };
export interface HostingData {
  canWrite: boolean;
  domains: Part<Domain[]>;
  deployments: Part<Deployment[]>;
  history: Part<DeployEvent[]>;
  env: Part<{ vars: EnvVar[]; codeVars: EnvVar[] }>;
  secrets: Part<Secret[]>;
}
/** What the drawer shows. */
export type HostingOpen =
  | { kind: "domain"; host: string }
  | { kind: "deployment"; id: string }
  | { kind: "event"; id: string }
  | { kind: "var"; name: string; scope: EnvScope; code: boolean }
  | { kind: "add-domain" }
  | { kind: "add-var" };

const scopeText = (s: EnvScope) => tr(s === "runtime" ? "hosting.runTime" : "hosting.buildTime");
const envText = (e: string) => (e === "production" ? tr("common.production") : e === "preview" ? tr("common.preview") : e);
const line = (...parts: Array<string | null | undefined | false>) => parts.filter(Boolean).join(" · ");
const varOf = (data: HostingData, o: Extract<HostingOpen, { kind: "var" }>) => data.env.data[o.code ? "codeVars" : "vars"].find((v) => v.name === o.name && v.scope === o.scope);

const chevron = <ChevronRight size={18} className="shrink-0 text-muted-foreground" />;
const TONES: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", destructive: "bg-destructive", secondary: "bg-muted-foreground" };
/** The colour of a state. The line under the name says it in words. */
const dot = (tone: Tone) => <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full", TONES[tone])} />;
const mono = (text: string) => <span className="font-mono text-[15px]">{text}</span>;
const NOTE = "px-1 text-[15px] leading-[21px] text-muted-foreground";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="not-first:pt-3">
      <Label>{title}</Label>
      {children}
    </section>
  );
}
/** A text in the place of the rows: nothing yet, or a read that failed. */
const Said = ({ title, body }: { title: string; body?: string | null }) => (
  <div className="px-3.5 py-3 text-base leading-[21px]">
    <p>{title}</p>
    {body && <p className="pt-0.5 text-[15px] text-muted-foreground [overflow-wrap:anywhere]">{body}</p>}
  </div>
);

export function PhoneHosting({ data, onOpen, onRetry, onDeploy }: { data: HostingData; onOpen(o: HostingOpen): void; onRetry(): void; onDeploy(): void }) {
  const [all, setAll] = useState(false);
  const { canWrite } = data;
  const failed = (title: string, error: string) => (
    <Group>
      <Said title={title} body={error} />
      <Row onClick={onRetry} lead={<RefreshCw01 size={20} className="shrink-0" />}>
        {tr("common.retry")}
      </Row>
    </Group>
  );
  const plus = <Plus size={20} className="shrink-0" />;
  const history = data.history.data;
  const { vars, codeVars } = data.env.data;
  return (
    // Safari gives no focus to a button that is tapped, and the drawer gives the focus back to what had it.
    <div className="px-4 pt-1 pb-4" onClickCapture={(e) => (e.target as Element).closest("button")?.focus({ preventScroll: true })}>
      <Part title={tr("hosting.domains")}>
        {data.domains.error ? (
          failed(tr("hosting.couldntLoadDomains"), data.domains.error)
        ) : (
          <Group>
            {data.domains.data.map((d) => (
              <Row
                key={d.host}
                whole
                onClick={() => onOpen({ kind: "domain", host: d.host })}
                lead={dot(DOMAIN_STATUS[d.status].tone)}
                sub={line(DOMAIN_STATUS[d.status].label, d.canonical && tr("hosting.canonical"), d.status !== "active" && d.dns.length > 0 && trn("hosting.dnsToSet", d.dns.length))}
                end={chevron}
              >
                {d.host}
              </Row>
            ))}
            {data.domains.data.length === 0 && <Said title={tr("hosting.noCustomDomains")} body={canWrite ? null : tr("hosting.anOrgAdminCanAddOne")} />}
          </Group>
        )}
      </Part>

      <Part title={tr("hosting.deployments")}>
        {data.deployments.error ? (
          failed(tr("hosting.couldntLoadDeployments"), data.deployments.error)
        ) : (
          <Group>
            {data.deployments.data.map((d) => {
              const s = deploymentStatus(d);
              return (
                <Row key={d.id} whole onClick={() => onOpen({ kind: "deployment", id: d.id })} lead={dot(s.tone)} sub={line(s.label, envText(d.env), timeAgo(d.at))} end={chevron}>
                  {mono(d.shortCommit ?? d.id)}
                </Row>
              );
            })}
            {data.deployments.data.length === 0 && <Said title={tr("hosting.nothingLive")} body={tr("hosting.theSiteHasNoDeploymentServing")} />}
            {!productionDeployment(data.deployments.data) && canWrite && (
              <Row onClick={onDeploy} lead={<RefreshCw01 size={20} className="shrink-0" />}>
                {tr("hosting.deploy")}
              </Row>
            )}
          </Group>
        )}
      </Part>

      {(data.history.error || history.length > 0) && (
        <Part title={tr("hosting.deployHistory")}>
          {data.history.error ? (
            failed(tr("hosting.couldntLoadTheHistory"), data.history.error)
          ) : (
            <Group>
              {(all ? history : history.slice(0, HISTORY_PAGE)).map((e) => {
                const s = EVENT_STATUS[e.status];
                return (
                  <Row key={e.id} whole onClick={() => onOpen({ kind: "event", id: e.id })} lead={dot(s?.tone ?? "secondary")} sub={line(s?.label, envText(e.env), timeAgo(e.at))} end={chevron}>
                    {e.label} {e.commit && <span className="font-mono text-[13px] text-muted-foreground">{e.commit.slice(0, 7)}</span>}
                  </Row>
                );
              })}
              {!all && history.length > HISTORY_PAGE && <ShowMore count={history.length - HISTORY_PAGE} onClick={() => setAll(true)} />}
            </Group>
          )}
        </Part>
      )}

      <Part title={tr("hosting.environmentVariables")}>
        {data.env.error ? (
          failed(tr("hosting.couldntLoadVariables"), data.env.error)
        ) : (
          <Group>
            {[...vars.map((v) => ({ v, code: false })), ...codeVars.map((v) => ({ v, code: true }))].map(({ v, code }) => (
              <Row key={`${code}:${v.scope}:${v.name}`} whole onClick={() => onOpen({ kind: "var", name: v.name, scope: v.scope, code })} sub={line(scopeText(v.scope), code && tr("hosting.fromCode"))} end={chevron}>
                {mono(v.name)}
              </Row>
            ))}
            {vars.length + codeVars.length === 0 && <Said title={tr("hosting.noVariables")} body={tr("hosting.variablesReachTheSiteAtBuild")} />}
            {canWrite && (
              <Row onClick={() => onOpen({ kind: "add-var" })} lead={plus}>
                {tr("hosting.addVariable")}
              </Row>
            )}
          </Group>
        )}
      </Part>

      {(data.secrets.error || data.secrets.data.length > 0) && (
        <Part title={tr("hosting.secrets")}>
          {data.secrets.error ? (
            failed(tr("hosting.couldntLoadSecrets"), data.secrets.error)
          ) : (
            <Group>
              {/* Nothing more is known about a secret, and nothing can be done here: it does not open. */}
              {data.secrets.data.map((s) => (
                <div key={`${s.scope}:${s.name}`} className="flex min-h-13 flex-col justify-center px-3.5 py-1.5 leading-[21px] [overflow-wrap:anywhere]">
                  {mono(s.name)}
                  <span className="text-[13px] leading-[17px] text-muted-foreground">{line(scopeText(s.scope), tr("hosting.valueHidden"), s.origin === "worker" && tr("hosting.setOnTheWorker"), s.missing && tr("hosting.notOnTheSiteYet"))}</span>
                </div>
              ))}
            </Group>
          )}
        </Part>
      )}
    </div>
  );
}

/** The rest of a list. The focus goes to the first row that comes. */
function ShowMore({ count, onClick }: { count: number; onClick(): void }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box}>
      <Row
        onClick={() => {
          const list = box.current?.parentElement;
          onClick();
          setTimeout(() => list?.querySelectorAll<HTMLElement>(":scope > button")[HISTORY_PAGE]?.focus({ preventScroll: true }));
        }}
      >
        {tr("hosting.showMore", { count })}
      </Row>
    </div>
  );
}

export interface PhoneHostingDrawerProps {
  data: HostingData | null;
  open: HostingOpen | null;
  onOpen(o: HostingOpen | null): void;
  /** The question about a deploy of the whole site, asked from here or from an empty page. */
  asksDeploy: boolean;
  onAskDeploy(on: boolean): void;
  get: HostingGet;
  /** Changes something, says `ok` at the top of the page and reads the page again. It throws what went wrong. */
  write(method: "PUT" | "POST" | "DELETE", path: string, body: unknown, ok: string): Promise<void>;
  /** Says it at the top of the page. */
  onNote(text: string): void;
}

export function PhoneHostingDrawer({ data, open, onOpen, asksDeploy, onAskDeploy, get, write, onNote }: PhoneHostingDrawerProps) {
  const [page, setPage] = useState<"logs" | "edit" | null>(null);
  const [doing, setDoing] = useState<{ of: HostingOpen | null; text: string } | null>(null);
  const [failed, setFailed] = useState<{ of: HostingOpen; text: string } | null>(null);
  const [asks, setAsks] = useState<(Question & { yes(): void }) | null>(null);
  /** The form has a text that is not saved. */
  const typed = useRef(false);
  const now = useRef(open);
  now.current = open;
  useEffect(() => {
    setPage(null);
    setFailed(null);
  }, [open]);

  const canWrite = data?.canWrite ?? false;
  const domain = open?.kind === "domain" ? data?.domains.data.find((d) => d.host === open.host) : undefined;
  const deployment = open?.kind === "deployment" ? data?.deployments.data.find((d) => d.id === open.id) : undefined;
  const event = open?.kind === "event" ? data?.history.data.find((e) => e.id === open.id) : undefined;
  const variable = open?.kind === "var" && data ? varOf(data, open) : undefined;
  const on = !!open && !!data && (open.kind.startsWith("add-") ? canWrite : !!(domain ?? deployment ?? event ?? variable));
  // It closes when what it shows is gone.
  useEffect(() => {
    if (open && data && !on) onOpen(null);
  }, [open, data, on]); // eslint-disable-line react-hooks/exhaustive-deps
  useFocusBack(on);
  // A row that is gone cannot take the focus back: the title of the page takes it.
  useLayoutEffect(() => {
    if (!on) return;
    const row = document.activeElement;
    return () => void setTimeout(() => !row?.isConnected && document.querySelector<HTMLElement>("h1[tabindex]")?.focus({ preventScroll: true }), 50);
  }, [on]);

  const production = data ? productionDeployment(data.deployments.data) : null;
  const next = data ? deploysNext(data.deployments.data, data.history.data) : null;
  const busy = !!doing;
  const asking = !!asks || asksDeploy;

  /** Does one thing at a time. The drawer that asked says what goes on, and closes or goes `next` when it is done. If it
   * was closed meanwhile, the page says what went wrong. */
  const act = async (text: string, change: () => Promise<void>, next: HostingOpen | null = null) => {
    if (doing) return;
    const of = now.current;
    setDoing({ of, text });
    setFailed(null);
    try {
      await change();
      if (now.current === of) onOpen(next);
    } catch (e) {
      const said = e instanceof Error ? e.message : String(e);
      if (e instanceof Changed && now.current === of) e.ask();
      else if (of && now.current === of) setFailed({ of, text: said });
      else onNote(said);
    } finally {
      setDoing(null);
    }
  };
  /** The list of the variables is saved whole. It is read again first: the page can be hours old, and an old list would
   * take away what a colleague added. */
  const changeVars = async (change: (vars: EnvVar[]) => EnvVar[], ok: string) => write("PUT", "env", { vars: change(toEnv(await get("env")).vars) }, ok);

  const addDomain = (host: string) => act(tr("hosting.adding"), () => write("PUT", "domains", { host }, tr("hosting.addedSetItsDnsRecordsTo", { host })), { kind: "domain", host });
  /** `was`: the variable as the form, or the drawer, showed it. When the list says another thing now, a colleague changed
   * it: the person says whose value stays. A yes goes the same way, from what the list said. */
  const saveVar = (next: EnvVar, was?: EnvVar) =>
    act(tr("common.saving"), () =>
      changeVars(
        (vars) => {
          const theirs = was && vars.find((v) => sameVar(v, was));
          if (was && theirs?.value !== was.value && theirs?.value !== next.value)
            throw new Changed(() =>
              setAsks({
                title: tr(theirs ? "hosting.changedMeanwhile" : "hosting.deletedMeanwhile", { name: was.name }),
                text: theirs ? (
                  <>
                    {tr("hosting.someoneChangedIt")}
                    <span className="mt-2 line-clamp-4 font-mono whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{theirs.value || tr("hosting.empty")}</span>
                  </>
                ) : (
                  tr("hosting.someoneDeletedIt")
                ),
                action: tr(theirs ? "hosting.saveMine" : "hosting.addItAgain"),
                yes: () => void saveVar(next, theirs),
              }),
            );
          const invalid = varError(vars, next, was);
          if (invalid) throw new Error(invalid);
          return upsertVar(vars, next, was);
        },
        tr("hosting.savedItAppliesOnTheNext", { name: next.name }),
      ),
    );
  const removeDomain = (d: Domain) =>
    setAsks({
      title: tr("hosting.remove2", { host: d.host }),
      text: [d.canonical && tr("hosting.itIsTheCanonical"), tr("hosting.theSiteStopsAnsweringOnThis")].filter(Boolean).join(" "),
      action: tr("hosting.remove"),
      destructive: true,
      yes: () => void act(tr("hosting.removing"), () => write("DELETE", `domains/${encodeURIComponent(d.host)}`, undefined, tr("hosting.removed", { host: d.host }))),
    });
  const deleteVar = (v: EnvVar, changed = false) =>
    setAsks({
      title: tr(changed ? "hosting.changedMeanwhile" : "hosting.delete", { name: v.name }),
      text: [changed && tr("hosting.someoneChangedItDelete"), tr("hosting.theVariableIsRemovedFromThe", { scope: v.scope })].filter(Boolean).join(" "),
      action: tr("common.delete"),
      destructive: true,
      yes: () =>
        void act(tr("hosting.deleting"), () =>
          changeVars(
            (vars) => {
              const theirs = vars.find((x) => sameVar(x, v));
              if (theirs && theirs.value !== v.value) throw new Changed(() => deleteVar(theirs, true));
              return removeVar(vars, v);
            },
            tr("hosting.deleted", { name: v.name }),
          ),
        ),
    });
  /** Leaves a form. What was typed goes only after a yes; while it is saved, the page says how it ends. */
  const leaveForm = (to: () => void) => {
    const go = () => {
      setFailed(null);
      to();
    };
    if (!typed.current || busy) return go();
    setAsks({ title: tr("hosting.discardWhatYouTyped"), text: tr("hosting.itIsNotSaved"), action: tr("publishDialog.discard"), destructive: true, yes: go });
  };

  const error = failed && failed.of === open && (
    <p role="alert" className="px-1 pb-3 text-[15px] leading-[21px] text-destructive-text [overflow-wrap:anywhere]">
      {failed.text}
    </p>
  );
  const status = (text: string) => <span role="status">{doing && doing.of === open ? doing.text : text}</span>;
  const logs = deployment ?? event;
  const name = domain?.host ?? (deployment ? (deployment.shortCommit ?? deployment.id) : (event?.label ?? variable?.name ?? ""));

  let title = name;
  let subtitle: ReactNode = null;
  let body: ReactNode = null;
  if (open?.kind === "add-domain") {
    title = tr("hosting.addDomain");
    body = <DomainForm busy={busy} error={error} typed={typed} onSave={addDomain} />;
  } else if (open?.kind === "add-var") {
    title = tr("hosting.addVariable");
    body = <VarForm vars={data?.env.data.vars ?? []} busy={busy} error={error} typed={typed} onSave={saveVar} />;
  } else if (page === "logs" && logs?.commit) {
    title = tr("hosting.buildLogs");
    subtitle = `${logs.commit.slice(0, 7)} · ${envText(logs.env)}`;
    body = <Logs get={get} commit={logs.commit} env={logs.env} />;
  } else if (page === "edit" && variable) {
    title = tr("common.edit");
    body = <VarForm vars={data?.env.data.vars ?? []} was={variable} busy={busy} error={error} typed={typed} onSave={saveVar} />;
  } else if (domain) {
    subtitle = status(line(DOMAIN_STATUS[domain.status].label, domain.canonical && tr("hosting.canonical")));
    body = (
      <>
        {error}
        <Whole text={domain.host} />
        <Tiles of={`${domain.host}:${asking}`}>
          <Tile icon={LinkExternal01} label={tr("common.open")} href={`https://${domain.host}`} />
          {canWrite && <Tile icon={Trash01} label={tr("hosting.remove")} destructive disabled={busy} onClick={() => removeDomain(domain)} />}
        </Tiles>
        {domain.detail && <p className={cn(NOTE, "pt-3")}>{domain.detail.replace(/-/g, " ")}</p>}
        {domain.dns.length > 0 && (
          <Part title={tr("hosting.dnsRecords")}>
            {domain.status !== "active" && <p className={cn(NOTE, "pb-3")}>{tr("hosting.createTheseRecordsAtYourDomains")}</p>}
            {domain.dns.map((r, i) => (
              <Group key={i}>
                <CopyRow name={line(r.type, tr("common.name"))} value={r.name} />
                <CopyRow name={line(r.type, tr("hosting.value"))} value={r.value} />
              </Group>
            ))}
          </Part>
        )}
      </>
    );
  } else if (deployment) {
    const d = deployment;
    const built = fmtDuration(d.durationMs);
    // A deploy is always of the newest production code, so only one has it, and never a preview.
    const again = canWrite && d.id === production?.id;
    subtitle = status(deploymentStatus(d).label);
    body = (
      <>
        {error}
        {(d.url || d.commit || again) && (
          <Tiles of={`${d.id}:${asking}`}>
            {d.url && <Tile icon={LinkExternal01} label={tr("common.open")} href={d.url} />}
            {d.commit && <Tile icon={File02} label={tr("hosting.buildLogs")} onClick={() => setPage("logs")} />}
            {again && <Tile icon={RefreshCw01} label={tr("hosting.redeploy")} disabled={busy} onClick={() => onAskDeploy(true)} />}
          </Tiles>
        )}
        <Facts
          items={[
            [tr("hosting.environment"), envText(d.env)],
            ...(d.framework ? [[tr("hosting.framework"), d.framework] as [string, string]] : []),
            [tr("hosting.when"), whenText(d.at)],
            ...(built ? [[tr("hosting.buildTook"), built] as [string, string]] : []),
          ]}
        />
      </>
    );
  } else if (event) {
    subtitle = EVENT_STATUS[event.status]?.label ?? tr("hosting.unknown");
    body = (
      <>
        {event.commit && (
          <Tiles of={event.id}>
            <Tile icon={File02} label={tr("hosting.buildLogs")} onClick={() => setPage("logs")} />
          </Tiles>
        )}
        <Facts
          items={[
            [tr("hosting.environment"), envText(event.env)],
            [tr("hosting.when"), whenText(event.at)],
            ...(event.commit ? [["Commit", <span className="font-mono text-[15px]">{event.commit.slice(0, 7)}</span>] as [string, ReactNode]] : []),
            ...(event.actor ? [[tr("hosting.by"), event.actor] as [string, string]] : []),
          ]}
        />
      </>
    );
  } else if (variable && open?.kind === "var") {
    subtitle = status(scopeText(variable.scope));
    body = <Variable key={`${variable.scope}:${variable.name}`} v={variable} code={open.code} asking={asking} canWrite={canWrite} busy={busy} error={error} onEdit={() => setPage("edit")} onDelete={() => deleteVar(variable)} />;
  }

  return (
    <>
      <PillOver
        open={on}
        onClose={() => leaveForm(() => onOpen(null))}
        title={title}
        subtitle={subtitle}
        back={page && on ? { label: page === "edit" ? name : tr("common.back"), go: () => leaveForm(() => setPage(null)) } : null}
        size={page === "logs" ? "tall" : "fit"}
        view={`${open ? JSON.stringify(open) : ""}:${page}:${busy}`}
      >
        {body}
      </PillOver>
      <Ask question={asks} onClose={() => setAsks(null)} onYes={() => asks?.yes()} />
      <Ask
        question={asksDeploy ? { title: tr(next ? "hosting.redeployTheSite" : "hosting.deployTheSite"), text: next ? deployText(next) : tr("hosting.theCodeOfTheSiteGoesLive"), action: tr(next ? "hosting.redeploy" : "hosting.deploy") } : null}
        onClose={() => onAskDeploy(false)}
        onYes={() => void act(tr("hosting.startingTheDeploy"), () => write("POST", "deploy", { mode: "current" }, tr("hosting.redeployStarted")))}
      />
    </>
  );
}

const deployText = (n: NonNullable<ReturnType<typeof deploysNext>>) =>
  [tr("hosting.theLiveCodeIsPublishedAgain", { commit: n.commit }), n.build && tr(n.build === "failed" ? "hosting.theLastBuildFailed" : "hosting.aBuildIsRunning"), n.live && tr("hosting.liveNow", { commit: n.live })].filter(Boolean).join(" ");

/** They come under the finger that opened the drawer, or that answered a question over it (`of` changes): the second tap
 * of a double tap is not for them. */
const Tiles = ({ of, children }: { of: string; children: ReactNode }) => (
  <Settled at={of}>
    <div className="flex gap-2">{children}</div>
  </Settled>
);
/** The header cuts a long name: here it is whole. */
const Whole = ({ text }: { text: string }) => (text.length > 40 ? <p className={cn(NOTE, "pb-3 [overflow-wrap:anywhere]")}>{text}</p> : null);

function whenText(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" }) : "—";
}

/** One part of a DNS record. A tap copies it: it is typed in another site. */
function CopyRow({ name, value }: { name: string; value: string }) {
  const { copied, handleCopy } = useCopy();
  return (
    <>
      <Row
        whole
        label={tr("hosting.copyThe", { name, value })}
        onClick={() => void handleCopy(value).catch(() => toast.error(tr("hosting.couldntCopy")))}
        sub={copied ? tr("common.copied") : name}
        end={copied ? <Check size={20} className="shrink-0" /> : <Copy01 size={20} className="shrink-0 text-muted-foreground" />}
      >
        {mono(value)}
      </Row>
      <span role="status" className="sr-only">
        {copied && tr("common.copied")}
      </span>
    </>
  );
}

function Variable({ v, code, asking, canWrite, busy, error, onEdit, onDelete }: { v: EnvVar; code: boolean; asking: boolean; canWrite: boolean; busy: boolean; error: ReactNode; onEdit(): void; onDelete(): void }) {
  const [shown, setShown] = useState(code);
  return (
    <>
      {error}
      <Whole text={v.name} />
      <p className="px-1 text-[13px] leading-[18px] text-muted-foreground">{tr("hosting.value")}</p>
      <p className="px-1 pb-3 font-mono text-[15px] leading-[21px] select-text whitespace-pre-wrap [overflow-wrap:anywhere]">{shown ? v.value || tr("hosting.empty") : <span role="img" aria-label={tr("hosting.valueHidden")}>••••••••</span>}</p>
      {code ? (
        <p className={NOTE}>{tr("hosting.itIsSetInTheCode")}</p>
      ) : (
        <Tiles of={String(asking)}>
          <Tile icon={shown ? EyeOff : Eye} label={shown ? tr("hosting.hideValue") : tr("hosting.showValue")} onClick={() => setShown(!shown)} />
          {canWrite && <Tile icon={Edit02} label={tr("common.edit")} disabled={busy} onClick={onEdit} />}
          {canWrite && <Tile icon={Trash01} label={tr("common.delete")} destructive disabled={busy} onClick={onDelete} />}
        </Tiles>
      )}
    </>
  );
}

function Logs({ get, commit, env }: { get: HostingGet; commit: string; env: string }) {
  const s = useBuildLogs(get, commit, env);
  if (s.loading)
    return (
      <div aria-busy="true" aria-label={tr("common.loading")} className="flex flex-col gap-2.5 px-1 pt-2">
        {[70, 90, 55, 80, 40].map((w) => (
          <Skeleton key={w} className="h-3.5" style={{ width: `${w}%` }} />
        ))}
      </div>
    );
  if (!s.text)
    return (
      <Group>
        <Said title={tr(s.error ? "hosting.couldntLoadTheLogs" : "hosting.noBuildLogs")} body={s.error ?? s.reason ?? tr("hosting.noLogsForThisDeployment")} />
        {s.error && (
          <Row onClick={s.retry} lead={<RefreshCw01 size={20} className="shrink-0" />}>
            {tr("common.retry")}
          </Row>
        )}
      </Group>
    );
  return (
    <div className="flex flex-col gap-3">
      {s.truncated && <p className={NOTE}>{tr("hosting.showingTheEndOfTheLog")}</p>}
      <pre className="rounded-[18px] bg-foreground/6 p-3.5 font-mono text-[13px] leading-[19px] whitespace-pre-wrap select-text [overflow-wrap:anywhere]">{s.text}</pre>
      {s.url && (
        <BigButton quiet href={s.url}>
          {tr("hosting.downloadTheFullLog")}
        </BigButton>
      )}
    </div>
  );
}

/** 16px text: iOS zooms the page into a smaller one. */
const BOX = "w-full min-w-0 appearance-none rounded-xl bg-background px-3.5 text-base font-normal shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--foreground)_18%,transparent)] placeholder:text-muted-foreground focus-ring";
const PLAIN = { autoComplete: "off", autoCorrect: "off", autoCapitalize: "none", spellCheck: false } as const;
/** Tells the drawer that the form has a text, for as long as the form is there. */
function useTyped(typed: RefObject<boolean>, on: boolean) {
  useEffect(() => {
    typed.current = on;
    return () => void (typed.current = false);
  }, [typed, on]);
}

/** A field of a form, with its name. */
function Field({ label, invalid, value, onChange, first, describedBy, ...p }: { label: string; invalid?: boolean; value: string; onChange(v: string): void; first?: boolean; describedBy?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value">) {
  return (
    <label className="flex flex-col gap-1.5 text-[15px] font-medium">
      {label}
      <input
        {...p}
        data-autofocus={first || undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        {...PLAIN}
        className={cn(BOX, "h-12", invalid && "shadow-[inset_0_0_0_1.5px_var(--destructive)]")}
      />
    </label>
  );
}
/** `wrong`: what the form found; `error`: what the server said. */
function Form({ intro, wrong, wrongId, error, busy, action, onSubmit, children }: { intro: string; wrong: string | null; wrongId: string; error: ReactNode; busy: boolean; action: string; onSubmit(): void; children: ReactNode }) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (wrong) form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus();
  }, [wrong]);
  return (
    <form
      ref={form}
      noValidate
      className="flex flex-col gap-4 px-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onSubmit();
      }}
    >
      <p className="text-[15px] leading-[21px] text-muted-foreground">{intro}</p>
      {children}
      {wrong && (
        <p id={wrongId} role="alert" className="text-[15px] leading-[21px] text-destructive-text [overflow-wrap:anywhere]">
          {wrong}
        </p>
      )}
      {!wrong && error && <div className="-mx-1 -mb-3">{error}</div>}
      <Settled at="form">
        <BigButton type="submit" disabled={busy}>
          {action}
        </BigButton>
      </Settled>
    </form>
  );
}

function DomainForm({ busy, error, typed, onSave }: { busy: boolean; error: ReactNode; typed: RefObject<boolean>; onSave(host: string): void }) {
  const [host, setHost] = useState("");
  useTyped(typed, !!host.trim());
  const [wrong, setWrong] = useState<string | null>(null);
  const id = useId();
  const submit = () => {
    const invalid = hostError(host);
    setWrong(invalid);
    if (!invalid) onSave(host.trim().toLowerCase());
  };
  return (
    <Form intro={tr("hosting.pointADomainYouOwnAt")} wrong={wrong} wrongId={id} error={error} busy={busy} action={tr(busy ? "hosting.adding" : "hosting.addDomain")} onSubmit={submit}>
      <Field
        label={tr("hosting.domain")}
        first
        inputMode="url"
        enterKeyHint="done"
        placeholder="www.example.com"
        value={host}
        onChange={(v) => {
          setHost(v);
          setWrong(null);
        }}
        invalid={!!wrong}
        describedBy={wrong ? id : undefined}
      />
    </Form>
  );
}

function VarForm({ vars, was: opened, busy, error, typed, onSave }: { vars: EnvVar[]; was?: EnvVar; busy: boolean; error: ReactNode; typed: RefObject<boolean>; onSave(next: EnvVar, was?: EnvVar): void }) {
  // As it was when the form opened: the page can read the list again under it.
  const [was] = useState(opened);
  const [name, setName] = useState(was?.name ?? "");
  const [value, setValue] = useState(was?.value ?? "");
  const [scope, setScope] = useState<EnvScope>(was?.scope ?? "runtime");
  const [wrong, setWrong] = useState<string | null>(null);
  const id = useId();
  useTyped(typed, value !== (was?.value ?? "") || (!was && !!name.trim()));
  const submit = () => {
    const next = { name: name.trim(), value, scope };
    const invalid = varError(vars, next, was);
    setWrong(invalid);
    if (!invalid) onSave(next, was);
  };
  return (
    <Form intro={tr("hosting.savedInStudioTheSiteGets")} wrong={wrong} wrongId={id} error={error} busy={busy} action={tr(busy ? "common.saving" : "common.save")} onSubmit={submit}>
      {!was && (
        <Field
          label={tr("common.name")}
          first
          enterKeyHint="next"
          placeholder="API_URL"
          value={name}
          onChange={(v) => {
            setName(v);
            setWrong(null);
          }}
          invalid={!!wrong}
          describedBy={wrong ? id : undefined}
        />
      )}
      <label className="flex flex-col gap-1.5 text-[15px] font-medium">
        {tr("hosting.value")}
        <ValueInput {...PLAIN} autoFocus={!!was} enterKeyHint={value.includes("\n") ? "enter" : "done"} value={value} onChange={setValue} className={cn(BOX, "block field-sizing-content max-h-56 min-h-12 resize-none py-3 [overflow-wrap:anywhere]")} />
      </label>
      {!was && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[15px] font-medium">{tr("hosting.usedAt")}</p>
          <Chips
            label={tr("hosting.usedAt")}
            value={scope}
            options={(["runtime", "build"] as const).map((s) => [s, scopeText(s)] as const)}
            onChange={(s) => {
              setScope(s);
              setWrong(null);
            }}
          />
        </div>
      )}
    </Form>
  );
}

/** The list while it loads, in the boxes of what comes. */
export function PhoneHostingSkeleton() {
  const rows = (n: number, dots: boolean) => (
    <Group>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="flex h-13 items-center gap-3 px-3.5">
          {dots && <Skeleton className="size-2.5 rounded-full" />}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-24" />
          </div>
        </div>
      ))}
    </Group>
  );
  return (
    <div inert aria-busy="true" className="px-4 pt-1 pb-4">
      <Part title={tr("hosting.domains")}>{rows(2, true)}</Part>
      <Part title={tr("hosting.deployments")}>{rows(1, true)}</Part>
      <Part title={tr("hosting.environmentVariables")}>{rows(2, false)}</Part>
    </div>
  );
}
