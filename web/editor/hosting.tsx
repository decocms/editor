// Hosting: the site's domains, deployments and environment, from the same Studio routes as Studio's Hosting tab (a BFF
// over the deco control-plane). Every member reads; Studio lets only org owners and admins change anything, and the
// write actions are shown only to them (GET access → canWrite).
import { useLocale } from "../i18n/locale-store";
import { tr, trn } from "@/i18n/use-t.ts";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { Input, inputVariants } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { DotsHorizontal, LinkExternal01, Plus } from "@untitledui/icons";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { DOCS, Empty, EmptyWithPrompt } from "./empty";

const HOSTING_DOCS = [DOCS.hosting, DOCS.deployment];
const HOSTING_TASK = "Set up deco hosting and the first deployment for {site}";
import {
  DOMAIN_STATUS,
  EVENT_STATUS,
  deploymentStatus,
  failureText,
  fmtDuration,
  hostError,
  liveDeployment,
  productionDeployment,
  timeAgo,
  toDeployEvents,
  toDeployments,
  toDomains,
  toEnv,
  toSecrets,
  varError,
  type Domain,
  type EnvScope,
  type EnvVar,
  type Tone,
} from "./hosting-data";
import { useBuildLogs } from "./build-logs";
import { AskDeploy, Changed, deploy, discardQuestion, varActions, type HostingQuestion } from "./hosting-actions";
import { useFocus } from "./focus";
import { PhoneHosting, PhoneHostingDrawer, PhoneHostingSkeleton, type HostingData, type HostingOpen } from "./phone-hosting";
import { usePill } from "./pill";
import { Ask } from "./ui/ask";
import { List, ListSkeleton, Row } from "./ui/list";
import { useOpener } from "./ui/opener";
import { SectionBody, SectionHeader } from "./ui/section";
import { ValueInput } from "./ui/value-input";

/** One call to the site's hosting routes (`path` after /hosting/<site>/), answered with Studio's status and JSON. */
export type HostingTransport = (method: "GET" | "PUT" | "POST" | "DELETE", path: string, body?: unknown, query?: Record<string, string>) => Promise<{ status: number; body: unknown }>;

/** Deploy history rows before "Show more". */
const HISTORY_PAGE = 8;

type Part<T> = { data: T; error: string | null };

const Pill = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <Badge size="sm" variant={tone}>
    {children}
  </Badge>
);

const meta = (...parts: Array<ReactNode | null | undefined | false>) => {
  const kept = parts.filter((p) => p !== null && p !== undefined && p !== false && p !== "");
  return kept.map((p, i) => (
    <span key={i}>
      {i > 0 && " · "}
      {p}
    </span>
  ));
};

function Group({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label} className="pt-4">
      <div className="flex min-h-7 items-center justify-between px-4 pb-1">
        <h2 className="text-xs font-medium text-muted-foreground">{label}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function More({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7" aria-label={label}>
          <DotsHorizontal size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The button of the menu that is open now. */
const openMenu = () => document.querySelector<HTMLElement>("[aria-haspopup=menu][aria-expanded=true]");

export function HostingView({ call }: { call: HostingTransport }) {
  const [data, setData] = useState<HostingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [dialog, setDialog] = useState<
    | { kind: "add-domain" }
    | { kind: "remove-domain"; host: string }
    | { kind: "dns"; domain: Domain }
    | { kind: "var"; was?: EnvVar }
    | { kind: "logs"; commit: string; env: string }
    | null
  >(null);
  /** The menu that opened the dialog; null when a button did. */
  const from = useRef<HTMLElement | null>(null);
  const openDialog = (d: NonNullable<typeof dialog>) => {
    from.current = openMenu();
    setDialog(d);
  };
  const focusOpener = useOpener(!!dialog, from.current);
  useEffect(() => {
    if (!dialog) return;
    // After the dialog, which gives the focus to a menu that is gone.
    return () => void setTimeout(focusOpener, 50);
  }, [!!dialog]); // eslint-disable-line react-hooks/exhaustive-deps
  const phone = usePill() !== null;
  const [open, setOpen] = useState<HostingOpen | null>(null);
  const [asksDeploy, setAsksDeploy] = useState(false);
  const [historyAll, setHistoryAll] = useState(false);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());

  const get = useCallback(
    async (path: string, query?: Record<string, string>) => {
      const r = await call("GET", path, undefined, query);
      if (r.status >= 400) throw new Error(failureText(r.status, r.body));
      return r.body;
    },
    [call],
  );

  const load = useCallback(async () => {
    setLoading(true);
    const [access, domains, deployments, history, env, secrets] = await Promise.allSettled([
      get("access"),
      get("domains"),
      get("deployments"),
      get("deployments/history", { limit: "50" }),
      get("env"),
      get("secrets"),
    ]);
    const part = <T,>(r: PromiseSettledResult<unknown>, map: (v: unknown) => T, empty: T): Part<T> => {
      try {
        if (r.status === "rejected") throw r.reason;
        return { data: map(r.value), error: null };
      } catch (e) {
        return { data: empty, error: e instanceof Error ? e.message : String(e) };
      }
    };
    const deps = part(deployments, toDeployments, []);
    const serving = liveDeployment(deps.data)?.commit ?? null;
    setData({
      canWrite: access.status === "fulfilled" && (access.value as { canWrite?: unknown } | null)?.canWrite === true,
      domains: part(domains, toDomains, []),
      deployments: deps,
      history: part(history, (v) => toDeployEvents(v, serving), []),
      env: part(env, toEnv, { vars: [], codeVars: [] }),
      secrets: part(secrets, toSecrets, []),
    });
    setLoading(false);
  }, [get]);

  // The labels of the history are made from the language of the moment: read again when it changes.
  const locale = useLocale();
  useEffect(() => void load(), [load, locale]);

  /** A write; on success the section reloads and `done` closes what asked for it. */
  const write = async (method: "PUT" | "POST" | "DELETE", path: string, body: unknown, ok: string) => {
    setNote(null);
    const r = await call(method, path, body);
    if (r.status >= 400) throw new Error(failureText(r.status, r.body, true));
    setNote(ok);
    await load();
  };

  const canWrite = data?.canWrite ?? false;
  const live = data ? liveDeployment(data.deployments.data) : null;
  const firstError = data && [data.domains, data.deployments, data.env].every((p) => p.error) ? data.deployments.error : null;
  const nothing =
    data &&
    !data.domains.error &&
    !data.deployments.error &&
    !data.env.error &&
    data.domains.data.length === 0 &&
    data.deployments.data.length === 0 &&
    data.history.data.length === 0 &&
    data.env.data.vars.length === 0 &&
    data.env.data.codeVars.length === 0 &&
    data.secrets.data.length === 0;

  const production = data ? productionDeployment(data.deployments.data) : null;
  const [asks, setAsks] = useState<HostingQuestion | null>(null);
  // A menu is gone when what it opened closes, and a form is off while it saves: neither can take the focus back by itself.
  /** The last field of the open form that had the focus. */
  const field = useRef<HTMLElement | null>(null);
  /** What takes the focus after a "no". */
  const asker = useRef<HTMLElement | null>(null);
  const rememberAsker = () => void (asker.current = field.current?.isConnected ? field.current : openMenu());
  const askDeploy = () => {
    rememberAsker();
    setAsksDeploy(true);
  };
  /** The form of a variable: it stays open, with what went wrong, until its save is done. */
  const form = useSubmit();
  const shown = useRef(dialog);
  shown.current = dialog;
  const act = async (_doing: string, change: () => Promise<void>) => {
    const of = shown.current;
    await form.run(async () => {
      try {
        await change();
        if (shown.current === of) setDialog(null);
      } catch (e) {
        if (e instanceof Changed && shown.current === of) return e.ask();
        // No form to say it in, or it was closed meanwhile.
        if (!of || shown.current !== of) return void toast.error(e instanceof Error ? e.message : String(e));
        throw e;
      }
    });
  };
  const openVar = (was?: EnvVar) => {
    form.setError(null);
    openDialog({ kind: "var", was });
  };
  const ask = (q: HostingQuestion) => {
    rememberAsker();
    setAsks(q);
  };
  /** `typed`: the form has a text that is not saved. While it is saved it closes with no question: a toast says how it ends. */
  const closeForm = (typed: boolean) => (typed ? ask(discardQuestion(() => setDialog(null))) : setDialog(null));
  const { saveVar, deleteVar } = varActions({
    get,
    write,
    act,
    ask,
  });
  const addDomainButton = canWrite && (
    <Button size="sm" onClick={() => openDialog({ kind: "add-domain" })}>
      <Plus size={14} />
      {tr("hosting.addDomain")}
    </Button>
  );

  return (
    <>
      <SectionHeader
        title={tr("editor.hosting")}
        description={tr("hosting.description")}
        actions={
          <>
            {note && <span className="max-w-xs truncate text-xs text-muted-foreground">{note}</span>}
            {live?.url && (
              <a href={live.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
                {live.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                <LinkExternal01 size={12} />
              </a>
            )}
            {addDomainButton}
          </>
        }
        phone={{ note, bar: !data || canWrite ? { action: { label: tr("rules.add"), name: tr("hosting.addDomain"), icon: Plus, disabled: !data, onClick: () => setOpen({ kind: "add-domain" }) } } : null }}
      />
      <SectionBody
        error={firstError}
        errorTitle={tr("hosting.couldntLoadHosting")}
        onRetry={() => void load()}
        loading={loading && !data}
        skeleton={<BodySkeleton />}
        empty={
          nothing && (
            <EmptyWithPrompt
              title={tr("hosting.nothingHostedYet")}
              body={tr("hosting.thisSiteHasNoDeploymentsDomains")}
              docs={HOSTING_DOCS}
              task={HOSTING_TASK}
              actions={canWrite ? [{ label: tr("hosting.deploy"), primary: true, onClick: askDeploy }] : []}
            />
          )
        }
      >
        {data && phone && <PhoneHosting data={data} onOpen={setOpen} onRetry={() => void load()} onDeploy={askDeploy} />}
        {data && !phone && (
          <div className="pb-6">
            <Group label={tr("hosting.domains")}>
              {data.domains.error ? (
                <Empty kind="error" size="inline" title={tr("hosting.couldntLoadDomains")} body={data.domains.error} />
              ) : data.domains.data.length === 0 ? (
                <Empty
                  kind="none"
                  size="inline"
                  title={tr("hosting.noCustomDomains")}
                  body={canWrite ? undefined : tr("hosting.anOrgAdminCanAddOne")}
                  actions={canWrite ? [{ label: tr("hosting.addDomain"), onClick: () => openDialog({ kind: "add-domain" }) }] : []}
                />
              ) : (
                <List label={tr("hosting.domains")}>
                  {data.domains.data.map((d) => (
                    <Row
                      key={d.host}
                      title={d.host}
                      pill={<Pill tone={DOMAIN_STATUS[d.status].tone}>{DOMAIN_STATUS[d.status].label}</Pill>}
                      meta={meta(d.canonical && tr("hosting.canonical"), d.detail && d.detail.replace(/-/g, " "), d.status !== "active" && d.dns.length > 0 && trn("hosting.dnsToSet", d.dns.length))}
                      end={
                        <More label={tr("hosting.actionsFor", { host: d.host })}>
                          <DropdownMenuItem asChild>
                            <a href={`https://${d.host}`} target="_blank" rel="noreferrer">
                              {tr("common.open")}
                            </a>
                          </DropdownMenuItem>
                          {d.dns.length > 0 && <DropdownMenuItem onSelect={() => openDialog({ kind: "dns", domain: d })}>{tr("hosting.dnsRecords")}</DropdownMenuItem>}
                          {canWrite && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem variant="destructive" onSelect={() => openDialog({ kind: "remove-domain", host: d.host })}>
                                {tr("hosting.remove")}
                              </DropdownMenuItem>
                            </>
                          )}
                        </More>
                      }
                    />
                  ))}
                </List>
              )}
            </Group>

            <Group
              label={tr("hosting.deployments")}
              action={
                canWrite &&
                !data.deployments.error &&
                data.deployments.data.length > 0 &&
                !production && (
                  <Button variant="ghost" size="sm" className="h-7" onClick={askDeploy}>
                    {tr("hosting.deploy")}
                  </Button>
                )
              }
            >
              {data.deployments.error ? (
                <Empty kind="error" size="inline" title={tr("hosting.couldntLoadDeployments")} body={data.deployments.error} />
              ) : data.deployments.data.length === 0 ? (
                <EmptyWithPrompt
                  size="inline"
                  title={tr("hosting.nothingLive")}
                  body={tr("hosting.theSiteHasNoDeploymentServing")}
                  docs={HOSTING_DOCS}
                  task={HOSTING_TASK}
                  actions={canWrite ? [{ label: tr("hosting.deploy"), onClick: askDeploy }] : []}
                />
              ) : (
                <List label={tr("hosting.deployments")}>
                  {data.deployments.data.map((d) => {
                    const s = deploymentStatus(d);
                    return (
                      <Row
                        key={d.id}
                        title={<span className="font-mono text-[13px]">{d.shortCommit ?? d.id}</span>}
                        pill={
                          <>
                            <Pill tone={s.tone}>{s.label}</Pill>
                            {d.production && <Pill tone="secondary">{tr("common.production")}</Pill>}
                          </>
                        }
                        meta={meta(d.env !== "production" && d.env, d.framework, fmtDuration(d.durationMs) && tr("hosting.builtIn", { duration: fmtDuration(d.durationMs)! }), timeAgo(d.at))}
                        end={
                          (d.url || d.commit || (d.id === production?.id && canWrite)) && (
                            <More label={tr("hosting.actionsForDeployment", { deployment: d.shortCommit ?? d.id })}>
                              {d.url && (
                                <DropdownMenuItem asChild>
                                  <a href={d.url} target="_blank" rel="noreferrer">
                                    {tr("common.open")}
                                  </a>
                                </DropdownMenuItem>
                              )}
                              {d.commit && <DropdownMenuItem onSelect={() => openDialog({ kind: "logs", commit: d.commit!, env: d.env })}>{tr("hosting.buildLogs")}</DropdownMenuItem>}
                              {d.id === production?.id && canWrite && <DropdownMenuItem onSelect={askDeploy}>{tr("hosting.redeploy")}</DropdownMenuItem>}
                            </More>
                          )
                        }
                      />
                    );
                  })}
                </List>
              )}
            </Group>

            {(data.history.error || data.history.data.length > 0) && (
              <Group label={tr("hosting.deployHistory")}>
                {data.history.error ? (
                  <Empty kind="error" size="inline" title={tr("hosting.couldntLoadTheHistory")} body={data.history.error} />
                ) : (
                  <List label={tr("hosting.deployHistory")}>
                    {(historyAll ? data.history.data : data.history.data.slice(0, HISTORY_PAGE)).map((e) => {
                      const s = EVENT_STATUS[e.status];
                      return (
                        <Row
                          key={e.id}
                          title={
                            <>
                              {e.label} <span className="font-mono text-xs text-muted-foreground">{e.commit?.slice(0, 7) ?? "—"}</span>
                            </>
                          }
                          pill={
                            <>
                              {s && <Pill tone={s.tone}>{s.label}</Pill>}
                              {e.env !== "production" && <Pill tone="secondary">{e.env === "preview" ? tr("common.preview") : e.env}</Pill>}
                            </>
                          }
                          meta={meta(e.actor, timeAgo(e.at))}
                          end={
                            e.commit && (
                              <More label={tr("hosting.actionsFor2", { label: e.label, commit: e.commit.slice(0, 7) })}>
                                <DropdownMenuItem onSelect={() => openDialog({ kind: "logs", commit: e.commit!, env: e.env })}>{tr("hosting.buildLogs")}</DropdownMenuItem>
                              </More>
                            )
                          }
                        />
                      );
                    })}
                  </List>
                )}
                {!historyAll && data.history.data.length > HISTORY_PAGE && (
                  <div className="px-4 pt-2">
                    <Button variant="ghost" size="sm" onClick={() => setHistoryAll(true)}>
                      {tr("hosting.showMore", { count: data.history.data.length - HISTORY_PAGE })}
                    </Button>
                  </div>
                )}
              </Group>
            )}

            <Group
              label={tr("hosting.environmentVariables")}
              action={
                canWrite &&
                !data.env.error && (
                  <Button variant="ghost" size="sm" className="h-7" onClick={() => openVar()}>
                    <Plus size={14} />
                    {tr("hosting.addVariable")}
                  </Button>
                )
              }
            >
              {data.env.error ? (
                <Empty kind="error" size="inline" title={tr("hosting.couldntLoadVariables")} body={data.env.error} />
              ) : data.env.data.vars.length === 0 && data.env.data.codeVars.length === 0 ? (
                <Empty kind="none" size="inline" title={tr("hosting.noVariables")} body={tr("hosting.variablesReachTheSiteAtBuild")} />
              ) : (
                <List label={tr("hosting.environmentVariables")}>
                  {data.env.data.vars.map((v) => {
                    const key = `${v.scope}:${v.name}`;
                    const shown = revealed.has(key);
                    return (
                      <Row
                        key={key}
                        title={<span className="font-mono text-[13px]">{v.name}</span>}
                        pill={v.scope === "build" && <Pill tone="secondary">{tr("hosting.build")}</Pill>}
                        meta={<span className="font-mono">{shown ? v.value || tr("hosting.empty") : "••••••••"}</span>}
                        end={
                          <More label={tr("hosting.actionsFor3", { name: v.name })}>
                            <DropdownMenuItem
                              onSelect={() =>
                                setRevealed((r) => {
                                  const n = new Set(r);
                                  if (shown) n.delete(key);
                                  else n.add(key);
                                  return n;
                                })
                              }
                            >
                              {shown ? tr("hosting.hideValue") : tr("hosting.showValue")}
                            </DropdownMenuItem>
                            {canWrite && (
                              <>
                                <DropdownMenuItem disabled={form.busy} onSelect={() => openVar(v)}>{tr("common.edit")}</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem variant="destructive" disabled={form.busy} onSelect={() => deleteVar(v)}>
                                  {tr("common.delete")}
                                </DropdownMenuItem>
                              </>
                            )}
                          </More>
                        }
                      />
                    );
                  })}
                  {data.env.data.codeVars.map((v) => (
                    <Row
                      key={`code:${v.scope}:${v.name}`}
                      title={<span className="font-mono text-[13px]">{v.name}</span>}
                      pill={
                        <>
                          <Pill tone="secondary">{tr("hosting.fromCode")}</Pill>
                          {v.scope === "build" && <Pill tone="secondary">{tr("hosting.build")}</Pill>}
                        </>
                      }
                      meta={<span className="font-mono">{v.value || tr("hosting.empty")}</span>}
                    />
                  ))}
                </List>
              )}
            </Group>

            {(data.secrets.error || data.secrets.data.length > 0) && (
              <Group label={tr("hosting.secrets")}>
                {data.secrets.error ? (
                  <Empty kind="error" size="inline" title={tr("hosting.couldntLoadSecrets")} body={data.secrets.error} />
                ) : (
                  <List label={tr("hosting.secrets")}>
                    {data.secrets.data.map((s) => (
                      <Row
                        key={`${s.scope}:${s.name}`}
                        title={<span className="font-mono text-[13px]">{s.name}</span>}
                        pill={
                          <>
                            {s.missing && <Pill tone="warning">{tr("hosting.notOnTheSiteYet")}</Pill>}
                            {s.scope === "build" && <Pill tone="secondary">{tr("hosting.build")}</Pill>}
                          </>
                        }
                        meta={meta(tr("hosting.valueHidden"), s.origin === "worker" && tr("hosting.setOnTheWorker"))}
                      />
                    ))}
                  </List>
                )}
              </Group>
            )}
          </div>
        )}
      </SectionBody>

      {phone && <PhoneHostingDrawer data={data} open={open} onOpen={setOpen} asksDeploy={asksDeploy} onAskDeploy={setAsksDeploy} get={get} write={write} onNote={setNote} />}
      {dialog?.kind === "remove-domain" && (
        <ConfirmDialog
          title={tr("hosting.remove2", { host: dialog.host })}
          body={tr("hosting.theSiteStopsAnsweringOnThis")}
          action={tr("hosting.remove")}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await write("DELETE", `domains/${encodeURIComponent(dialog.host)}`, undefined, tr("hosting.removed", { host: dialog.host }));
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "dns" && <DnsDialog domain={dialog.domain} onClose={() => setDialog(null)} />}
      <div className="contents" onFocusCapture={(e) => (e.target as Element).matches("input, textarea") && (field.current = e.target as HTMLElement)}>
      {dialog?.kind === "add-domain" && (
        <AddDomainDialog
          onClose={closeForm}
          onSave={async (host) => {
            await write("PUT", "domains", { host }, tr("hosting.addedSetItsDnsRecordsTo", { host }));
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "var" && data && (
        <VarDialog
          vars={data.env.data.vars}
          was={dialog.was}
          onClose={closeForm}
          submit={form}
          onSave={(next, was) => void saveVar(next, was)}
        />
      )}
      </div>
      {!phone && <Ask question={asks && { ...asks, backTo: asker.current }} onClose={() => setAsks(null)} onYes={() => asks?.yes()} />}
      {!phone && <AskDeploy open={asksDeploy} deployments={data?.deployments.data ?? []} history={data?.history.data ?? []} backTo={asker.current} onClose={() => setAsksDeploy(false)} onYes={() => void deploy(write).catch((e: Error) => toast.error(e.message))} />}
      {dialog?.kind === "logs" && <LogsDialog get={get} commit={dialog.commit} env={dialog.env} onClose={() => setDialog(null)} />}
    </>
  );
}

/** Runs `fn`, keeping its error on screen and the button busy meanwhile. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Three quick Enters come before the button is drawn as busy.
  const running = useRef(false);
  const run = async (fn: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function AddDomainDialog({ onClose, onSave }: { onClose(typed: boolean): void; onSave(host: string): Promise<void> }) {
  const [host, setHost] = useState("");
  const s = useSubmit();
  const close = () => onClose(!!host.trim() && !s.busy);
  const submit = () => {
    const invalid = hostError(host);
    if (invalid) return s.setError(invalid);
    void s.run(() => onSave(host.trim().toLowerCase()));
  };
  return (
    <Dialog open onOpenChange={(v) => !v && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tr("hosting.addDomain")}</DialogTitle>
          <DialogDescription>{tr("hosting.pointADomainYouOwnAt")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Label htmlFor="hosting-domain">{tr("hosting.domain")}</Label>
          <Input id="hosting-domain" autoFocus readOnly={s.busy} placeholder="www.example.com" value={host} onChange={(e) => setHost(e.target.value)} />
          {s.error && <p className="text-xs text-destructive">{s.error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {tr("common.cancel")}
          </Button>
          <Button disabled={s.busy} onClick={submit}>
            {s.busy ? tr("hosting.adding") : tr("hosting.addDomain")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDialog({ title, body, action, onClose, onConfirm }: { title: string; body: string; action: string; onClose(): void; onConfirm(): Promise<void> }) {
  const s = useSubmit();
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        {s.error && <p className="text-xs text-destructive">{s.error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr("common.cancel")}
          </Button>
          <Button variant="destructive" disabled={s.busy} onClick={() => void s.run(onConfirm)}>
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VarDialog({ vars, was: opened, submit: s, onClose, onSave }: { vars: EnvVar[]; was?: EnvVar; submit: ReturnType<typeof useSubmit>; onClose(typed: boolean): void; onSave(next: EnvVar, was?: EnvVar): void }) {
  // As it was when the form opened: the page can read the list again under it.
  const [was] = useState(opened);
  const [name, setName] = useState(was?.name ?? "");
  const [value, setValue] = useState(was?.value ?? "");
  const [scope, setScope] = useState<EnvScope>(was?.scope ?? "runtime");
  const close = () => onClose(!s.busy && (value !== (was?.value ?? "") || (!was && !!name.trim())));
  const submit = () => {
    if (s.busy) return;
    const next = { name: name.trim(), value, scope };
    const invalid = varError(vars, next, was);
    if (invalid) return s.setError(invalid);
    onSave(next, was);
  };
  return (
    <Dialog open onOpenChange={(v) => !v && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{was ? tr("hosting.edit", { name: was.name }) : tr("hosting.addVariable")}</DialogTitle>
          <DialogDescription>{tr("hosting.savedInStudioTheSiteGets")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hosting-var-name">{tr("common.name")}</Label>
            <Input id="hosting-var-name" className="font-mono" autoFocus={!was} readOnly={s.busy} disabled={!!was} placeholder="API_URL" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hosting-var-value">{tr("hosting.value")}</Label>
            <ValueInput
              id="hosting-var-value"
              selects={!!was}
              className={cn(inputVariants(), "block resize-none font-mono whitespace-pre py-[calc((var(--studio-control-height,2.25rem)-1.25rem)/2)] leading-5 data-[lines=many]:h-auto data-[lines=one]:overflow-hidden")}
              autoFocus={!!was}
              // What is typed while it saves would be lost.
              readOnly={s.busy}
              value={value}
              onChange={setValue}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>{tr("hosting.usedAt")}</Label>
            <div role="radiogroup" className="flex gap-1">
              {(["runtime", "build"] as const).map((sc) => (
                <Button
                  key={sc}
                  type="button"
                  role="radio"
                  aria-checked={scope === sc}
                  size="sm"
                  variant={scope === sc ? "secondary" : "ghost"}
                  disabled={!!was || s.busy}
                  onClick={() => setScope(sc)}
                  className={cn(scope === sc && "font-medium")}
                >
                  {sc === "runtime" ? tr("hosting.runTime") : tr("hosting.buildTime")}
                </Button>
              ))}
            </div>
          </div>
          {s.error && <p className="text-xs text-destructive">{s.error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {tr("common.cancel")}
          </Button>
          <Button disabled={s.busy} onClick={submit}>
            {s.busy ? tr("common.saving") : tr("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DnsDialog({ domain, onClose }: { domain: Domain; onClose(): void }) {
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tr("hosting.dnsRecordsFor", { host: domain.host })}</DialogTitle>
          <DialogDescription>{tr("hosting.createTheseRecordsAtYourDomains")}</DialogDescription>
        </DialogHeader>
        <List label={tr("hosting.dnsRecords")} className="-mx-6 border-y border-border">
          {domain.dns.map((r, i) => (
            <Row key={i} title={<span className="font-mono text-[13px]">{r.name}</span>} pill={<Pill tone="secondary">{r.type}</Pill>} meta={<span className="font-mono break-all">{r.value}</span>} />
          ))}
        </List>
      </DialogContent>
    </Dialog>
  );
}

function LogsDialog({ get, commit, env, onClose }: { get(path: string, q?: Record<string, string>): Promise<unknown>; commit: string; env: string; onClose(): void }) {
  const state = useBuildLogs(get, commit, env);
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{tr("hosting.buildLogs")}</DialogTitle>
          <DialogDescription className="font-mono">
            {commit.slice(0, 7)} · {env}
          </DialogDescription>
        </DialogHeader>
        {state.loading ? (
          <ListSkeleton rows={3} />
        ) : state.error ? (
          <Empty kind="error" size="inline" title={tr("hosting.couldntLoadTheLogs")} body={state.error} />
        ) : state.text ? (
          <div className="flex flex-col gap-2">
            <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted/40 p-3 font-mono text-2xs leading-relaxed break-words whitespace-pre-wrap">{state.text}</pre>
            {state.truncated && <p className="text-xs text-warning">{tr("hosting.showingTheEndOfTheLog")}</p>}
            {state.url && (
              <a href={state.url} target="_blank" rel="noreferrer" className="text-xs text-foreground underline-offset-2 hover:underline">
                {tr("hosting.downloadTheFullLog")}
              </a>
            )}
          </div>
        ) : (
          <Empty kind="none" size="inline" title={tr("hosting.noBuildLogs")} body={state.reason ?? tr("hosting.noLogsForThisDeployment")} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Hosting before the site opens: its header over the loading list. */
export function HostingSkeleton() {
  return (
    <>
      <SectionHeader title={tr("editor.hosting")} description={tr("hosting.description")} phone={{ bar: { action: { label: tr("rules.add"), name: tr("hosting.addDomain"), icon: Plus, disabled: true } } }} />
      <SectionBody loading skeleton={<BodySkeleton />} />
    </>
  );
}

/** The body while it loads: a list; on a phone, a list under the title of each group. */
const BodySkeleton = () => (useFocus().on ? <PhoneHostingSkeleton /> : <ListSkeleton />);
