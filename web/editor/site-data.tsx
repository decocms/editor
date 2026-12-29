// Settings › Site data: a person turns on their site's data. The two keys (one button), the code to paste, and the hosts
// that may send browser data. The calls are the Worker's (src/site-keys-hosts.ts); each one asks deco Studio for a permission
// in the person's name.
//
// The private key lives in this component's state from the answer that made it until the person closes its box or leaves
// the screen. Do not put it in the store, the browser's storage, a URL, a prompt, an event or a log.
import { useCopy } from "@decocms/ui/hooks/use-copy.ts";
import { Alert, AlertDescription, AlertTitle } from "@decocms/ui/components/alert.tsx";
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { AlertCircle, AlertTriangle, Check, Copy01, Trash01 } from "@untitledui/icons";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { SettingsCard, SettingsCardItem, SettingsCardRow, SettingsSection } from "@/components/settings/settings-section";
import { localeTag, tr, trn } from "@/i18n/use-t.ts";
import { dataHostOf, hostListed, isDataHost, isSharedDomain, MAX_DATA_HOSTS } from "../../src/data-hosts";
import { agentPrompt, DOCS, Empty, EmptyWithPrompt } from "./empty";
import { dataError, type DataError } from "./site-data-errors";

type Answer = { status: number; body: unknown };

/** The calls of the screen, as the entry point makes them. */
export interface SiteDataApi {
  /** The site's keys, as the tool `list_site_tokens` answers them (never a private key). */
  keys(): Promise<Answer>;
  /** Creates the two keys. Null where the answer would pass through an MCP host: the person creates them in the
   * standalone editor (`openEditor`), so the private key is never in a tool's answer. */
  createKeys: (() => Promise<Answer>) | null;
  hosts(): Promise<Answer>;
  saveHosts(change: { hosts: string[]; enforce: boolean; seen: string | null }): Promise<Answer>;
  /** Opens this screen in the standalone editor. Null: this is it. */
  openEditor: (() => void) | null;
}

/** A call that throws (no network) reads as an answer without one. */
const ask = (p: Promise<Answer>): Promise<Answer> => p.catch(() => ({ status: 0, body: null }));

const DOCS_PAGES = [DOCS.telemetry, DOCS.analytics];
const TASK =
  "Send data from {site} to deco: `createCMS({ site, privateKey })` on the server, with the key from the secret DECO_PRIVATE_KEY (never in the code or in the browser), and `createAnalytics({ publicKey })` from `@decocms/blocks/analytics/client` in the browser, with `@decocms/blocks` 8.38 or later";

interface KeyPair {
  kid: string;
  iat: number;
  publicKey: string;
}

/** The pairs of the list, newest first, and how many older server keys there are (they have no public key). */
export function keyPairs(body: unknown): { pairs: KeyPair[]; serverOnly: number } {
  const raw = (body as { tokens?: unknown } | null)?.tokens;
  const all = (Array.isArray(raw) ? raw : []).filter((t): t is KeyPair => !!t && typeof t === "object" && typeof t.kid === "string" && typeof t.iat === "number");
  const pairs = all.filter((t) => typeof t.publicKey === "string").sort((a, b) => b.iat - a.iat);
  return { pairs, serverOnly: all.length - pairs.length };
}

export const serverCode = (site: string) => `import { createCMS } from "@decocms/blocks";
import { blocks } from "./blocks"; // ${tr("siteData.code.yourBlocks")}

export const cms = createCMS({
  blocks,
  site: ${JSON.stringify(site)},
  privateKey: process.env.DECO_PRIVATE_KEY,
});`;

export const browserCode = (publicKey: string) => `import { createAnalytics } from "@decocms/blocks/analytics/client";

export const analytics = createAnalytics({
  publicKey: ${JSON.stringify(publicKey)},
});

// ${tr("siteData.code.yourEvents")}
analytics.track("banner_click", { banner: "summer" });`;

const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(localeTag(), { day: "numeric", month: "short", year: "numeric" });

export function SiteData({ site, api, canManage }: { site: string; api: SiteDataApi; /** Owners and admins, as far as the editor knows; Studio decides. */ canManage: boolean }) {
  const [keys, setKeys] = useState<{ pairs: KeyPair[]; serverOnly: number } | null>(null);
  const [error, setError] = useState<DataError | null>(null);
  /** Studio's own answer on who may write (the permission that creates keys too). Undefined: not here yet. Null: that read failed. */
  const [canWrite, setCanWrite] = useState<boolean | null | undefined>(undefined);
  const load = useCallback(async () => {
    setError(null);
    const a = await ask(api.keys());
    if (a.status === 200) setKeys(keyPairs(a.body));
    else setError(dataError(a, site));
  }, [api, site]);
  useEffect(() => void load(), [load]);
  const publicKey = keys?.pairs[0]?.publicKey;
  return (
    <div className="flex flex-col gap-8" data-testid="site-data">
      <p className="px-4 text-sm text-muted-foreground">{tr("siteData.intro")}</p>
      <Keys site={site} api={api} canManage={canWrite ?? canManage} checking={canWrite === undefined} keys={keys} error={error} reload={load} />
      {publicKey && <CodeToPaste site={site} publicKey={publicKey} />}
      <Hosts site={site} api={api} onAccess={setCanWrite} />
    </div>
  );
}

// --- The keys ---

function Keys({ site, api, canManage, checking, keys, error, reload }: { site: string; api: SiteDataApi; canManage: boolean; /** `canManage` can still change: the button waits. */ checking: boolean; keys: ReturnType<typeof keyPairs> | null; error: DataError | null; reload(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<DataError | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [privateKey, setPrivateKey] = useState<string | null>(null);
  const copyPrivateKey = useRef<HTMLButtonElement>(null);
  const create = async () => {
    if (!api.createKeys || busy) return;
    setBusy(true);
    setFailed(null);
    const a = await ask(api.createKeys());
    const made = (a.body as { privateKey?: unknown } | null)?.privateKey;
    if (a.status === 200 && typeof made === "string") setPrivateKey(made);
    // No answer after the request went out: the keys may exist, so the list below tells.
    else setFailed(dataError(a.status === 0 || a.status === 200 ? { status: 502, body: { code: "keys_unknown" } } : a, site));
    setConfirm(false);
    setBusy(false);
    await reload();
  };
  const first = !!keys && keys.pairs.length === 0;
  const start = !canManage ? null : api.createKeys ? { label: busy ? tr("siteData.creatingKeys") : first ? tr("siteData.createKeys") : tr("siteData.createNewKeys"), run: () => (first ? void create() : setConfirm(true)) } : { label: tr("siteData.createInEditor"), run: () => api.openEditor?.() };
  return (
    <SettingsSection
      title={tr("siteData.keys")}
      description={tr("siteData.keysDescription")}
    >
      {privateKey && <PrivateKey value={privateKey} copyRef={copyPrivateKey} onDone={() => setPrivateKey(null)} />}
      {failed && <ErrorNote error={failed} openEditor={api.openEditor} />}
      <SettingsCard>
        {error ? (
          <LoadError error={error} retry={reload} openEditor={api.openEditor} />
        ) : !keys ? (
          <LoadingRows />
        ) : first ? (
          <EmptyWithPrompt
            title={tr("siteData.noKeysYet")}
            body={canManage ? (api.createKeys ? tr("siteData.noKeysBody") : tr("siteData.keysElsewhere")) : tr("siteData.askAnAdmin")}
            docs={DOCS_PAGES}
            task={TASK}
            actions={start ? [{ label: start.label, primary: true, disabled: busy || checking, onClick: start.run }] : []}
          />
        ) : (
          keys.pairs.map((k, i) => (
            <SettingsCardRow key={k.kid} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {tr("siteData.publicKey")}
                {i === 0 && keys.pairs.length > 1 && <Badge size="sm" variant="muted">{tr("siteData.newest")}</Badge>}
                <span className="text-xs font-normal text-muted-foreground">{tr("siteData.createdOn", { date: date(k.iat) })}</span>
              </div>
              <KeyValue value={k.publicKey} label={tr("siteData.copyPublicKey")} />
              {i === 0 && <p className="text-xs text-muted-foreground">{tr("siteData.publicKeyHelp")}</p>}
            </SettingsCardRow>
          ))
        )}
        {keys && keys.serverOnly > 0 && !error ? <SettingsCardRow className="text-xs text-muted-foreground">{trn("siteData.serverOnly", keys.serverOnly)}</SettingsCardRow> : null}
        {keys && !first && !error && start ? (
          <SettingsCardRow>
            <Button size="sm" variant="outline" disabled={busy || checking} onClick={start.run}>
              {start.label}
            </Button>
          </SettingsCardRow>
        ) : null}
      </SettingsCard>
      {keys && !first && !canManage && <p className="px-4 text-xs text-muted-foreground">{tr("siteData.askAnAdmin")}</p>}
      {confirm && (
        <Dialog open onOpenChange={(v) => !v && !busy && setConfirm(false)}>
          <DialogContent
            className="sm:max-w-md"
            onCloseAutoFocus={(e) => {
              // The dialog gives the focus back to its button; the new private key needs it more.
              if (!copyPrivateKey.current) return;
              e.preventDefault();
              copyPrivateKey.current.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>{tr("siteData.createNewKeysTitle")}</DialogTitle>
              <DialogDescription className="text-sm">{tr("siteData.createNewKeysBody")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setConfirm(false)}>
                {tr("common.cancel")}
              </Button>
              <Button disabled={busy} onClick={() => void create()}>
                {busy ? tr("siteData.creatingKeys") : tr("siteData.createNewKeys")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </SettingsSection>
  );
}

/** The private key, shown once. A region and not an alert: a screen reader reads a whole alert aloud, key included. The
 * focus goes to the copy button, so the person hears the region's title and what to do. */
function PrivateKey({ value, copyRef, onDone }: { value: string; copyRef: Ref<HTMLButtonElement>; onDone(): void }) {
  const title = useId();
  return (
    <Alert variant="warning" role="region" aria-labelledby={title} data-testid="private-key">
      <AlertTriangle />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <AlertTitle id={title} className="line-clamp-none">{tr("siteData.privateKeyTitle")}</AlertTitle>
          <AlertDescription>{tr("siteData.privateKeyBody")}</AlertDescription>
        </div>
        <KeyValue value={value} label={tr("siteData.copyPrivateKey")} focusRef={copyRef} />
        <div>
          <Button size="sm" variant="outline" onClick={onDone}>
            {tr("siteData.savedIt")}
          </Button>
        </div>
      </div>
    </Alert>
  );
}

const BOX = "min-w-0 rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground";

function KeyValue({ value, label, focusRef }: { value: string; label: string; focusRef?: Ref<HTMLButtonElement> }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <code translate="no" className={`${BOX} w-full break-all select-all`}>
        {value}
      </code>
      <CopyButton value={value} label={label} focusRef={focusRef} />
    </div>
  );
}

function CopyButton({ value, label, focusRef }: { value: string; label: string; /** Takes the focus when it appears. */ focusRef?: Ref<HTMLButtonElement> }) {
  const { handleCopy, copied } = useCopy();
  const [failed, setFailed] = useState(false);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button ref={focusRef} autoFocus={!!focusRef} size="sm" variant="outline" onClick={() => void handleCopy(value).then(() => setFailed(false), () => setFailed(true))}>
        {copied ? <Check size={14} /> : <Copy01 size={14} />}
        {copied ? tr("common.copied") : label}
      </Button>
      {failed && (
        <span role="alert" className="text-xs text-destructive">
          {tr("siteData.copyFailed")}
        </span>
      )}
    </span>
  );
}

// --- The code ---

function CodeToPaste({ site, publicKey }: { site: string; publicKey: string }) {
  const step = (title: string, help: string, code: string, label: string) => (
    <SettingsCardRow className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="text-xs text-muted-foreground">{help}</p>
      <pre translate="no" tabIndex={0} aria-label={title} className={`${BOX} overflow-x-auto focus-ring`}>
        {code}
      </pre>
      <CopyButton value={code} label={label} />
    </SettingsCardRow>
  );
  return (
    <SettingsSection
      title={tr("siteData.code")}
      description={tr("siteData.codeDescription")}
    >
      <SettingsCard>
        {step(tr("siteData.serverTitle"), tr("siteData.serverHelp"), serverCode(site), tr("siteData.copyServerCode"))}
        {step(tr("siteData.browserTitle"), tr("siteData.browserHelp"), browserCode(publicKey), tr("siteData.copyBrowserCode"))}
        <SettingsCardRow className="flex flex-col items-start gap-2">
          <p className="text-xs text-muted-foreground">{tr("siteData.promptHelp")}</p>
          <CopyButton value={agentPrompt({ task: TASK, docs: DOCS_PAGES, site })} label={tr("empty.copyPrompt")} />
        </SettingsCardRow>
      </SettingsCard>
    </SettingsSection>
  );
}

// --- The allowed hosts ---

interface Policy {
  canWrite: boolean;
  source: "saved" | "registration" | "none";
  hosts: string[];
  enforce: boolean | null;
  updatedAt: string | null;
}
type Refused = { state: "unavailable" } | { state: "error" } | { state: "ok"; days: number; hosts: Array<{ host: string; events: number; lastHour: string | null }> };
type Change = { hosts: string[]; enforce: boolean | null };

function Hosts({ site, api, onAccess }: { site: string; api: SiteDataApi; /** Whether the person may write, or null when it could not be read. */ onAccess(canWrite: boolean | null): void }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [error, setError] = useState<DataError | null>(null);
  const [failed, setFailed] = useState<DataError | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  /** A change that waits for the person: refuse the other hosts, or take a host away while they are refused. */
  const [asking, setAsking] = useState<{ kind: "refuse" | "choose"; hosts: string[] } | { kind: "remove"; host: string } | null>(null);
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const a = await ask(api.hosts());
    if (a.status !== 200) {
      onAccess(null);
      return setError(dataError(a, site));
    }
    const { refused: r, ...p } = a.body as Policy & { refused: Refused };
    onAccess(p.canWrite);
    setPolicy(p);
    setRefused(r);
  }, [api, site, onAccess]);
  useEffect(() => void load(), [load]);

  /** Saves the list; true when it is saved. With no choice about the other hosts yet, the person makes it first. */
  const save = async (change: Change): Promise<boolean> => {
    if (!policy || saving) return false;
    if (change.enforce === null) {
      setAsking({ kind: "choose", hosts: change.hosts });
      return false;
    }
    setSaving(true);
    setFailed(null);
    setSaved(false);
    const a = await ask(api.saveHosts({ hosts: change.hosts, enforce: change.enforce, seen: policy.updatedAt }));
    if (a.status === 200) {
      setPolicy(a.body as Policy);
      setSaved(true);
      setText("");
    } else {
      const e = dataError(a, site);
      setFailed(e);
      if (e.text === "hostsChanged") await load();
    }
    setAsking(null);
    setSaving(false);
    return a.status === 200;
  };

  const add = () => {
    if (!policy) return;
    const host = dataHostOf(text);
    const problem = !host ? tr("siteData.invalidHost") : isSharedDomain(host) ? tr("siteData.sharedDomain", { host }) : hostListed(host, policy.hosts) ? tr("siteData.alreadyListed", { host }) : policy.hosts.length >= MAX_DATA_HOSTS ? tr("siteData.tooManyHosts", { max: MAX_DATA_HOSTS }) : null;
    setInvalid(problem);
    if (host && !problem) void save({ hosts: [...policy.hosts, host], enforce: policy.enforce });
  };
  const remove = (host: string) => {
    if (!policy) return;
    if (policy.enforce === false) void save({ hosts: policy.hosts.filter((h) => h !== host), enforce: false });
    else setAsking({ kind: "remove", host });
  };

  const header = { title: tr("siteData.hosts"), description: tr("siteData.hostsDescription") };
  if (error)
    return (
      <SettingsSection {...header}>
        <SettingsCard>
          <LoadError error={error} retry={load} openEditor={api.openEditor} />
        </SettingsCard>
      </SettingsSection>
    );
  if (!policy || !refused)
    return (
      <SettingsSection {...header}>
        <SettingsCard>
          <LoadingRows />
        </SettingsCard>
      </SettingsSection>
    );
  const can = policy.canWrite;
  return (
    <>
      <SettingsSection {...header}>
        <SettingsCard>
          <SettingsCardItem
            title={<Label htmlFor="refuse-hosts">{tr("siteData.refuseOthers")}</Label>}
            description={<span id="refuse-hosts-help">{tr(policy.enforce === null ? "siteData.refuse.unset" : policy.enforce ? "siteData.refuse.on" : "siteData.refuse.off")}</span>}
            action={
              policy.enforce === null ? (
                can && (
                  <Button id="refuse-hosts" size="sm" variant="outline" disabled={saving} onClick={() => setAsking({ kind: "choose", hosts: policy.hosts })}>
                    {tr("siteData.choose")}
                  </Button>
                )
              ) : (
                <Switch
                  id="refuse-hosts"
                  aria-describedby="refuse-hosts-help"
                  checked={policy.enforce}
                  disabled={!can || saving}
                  onCheckedChange={(on) => (on ? setAsking({ kind: "refuse", hosts: policy.hosts }) : void save({ hosts: policy.hosts, enforce: false }))}
                />
              )
            }
          />
          {policy.hosts.length === 0 ? (
            <Empty kind="none" size="inline" title={tr("siteData.noHosts")} body={policy.enforce === false ? undefined : tr("siteData.noHostsRefused")} />
          ) : (
            <ul aria-label={tr("siteData.hosts")} className="divide-y divide-border">
              {policy.hosts.map((h) => (
                <li key={h} className="flex min-h-12 items-center gap-3 px-4 py-1.5">
                  <span className="min-w-0 flex-1 text-sm break-all">{h}</span>
                  {can && (
                    <Button size="icon-sm" variant="ghost" aria-label={tr("siteData.removeHost", { host: h })} disabled={saving} onClick={() => remove(h)}>
                      <Trash01 size={16} />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {can ? (
            <SettingsCardRow>
              <form
                className="flex flex-col gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  add();
                }}
              >
                <Label htmlFor="data-host">{tr("siteData.addHost")}</Label>
                <div className="flex gap-2">
                  <Input
                    id="data-host"
                    className="min-w-0 flex-1"
                    inputMode="url"
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="www.example.com"
                    value={text}
                    aria-invalid={!!invalid || undefined}
                    aria-describedby="data-host-help"
                    onChange={(e) => {
                      setText(e.target.value);
                      setInvalid(null);
                    }}
                  />
                  <Button type="submit" variant="outline" disabled={saving || !text.trim()}>
                    {saving ? tr("common.saving") : tr("siteData.add")}
                  </Button>
                </div>
                <p id="data-host-help" role={invalid ? "alert" : undefined} className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                  {invalid ?? tr("siteData.hostHelp")}
                </p>
              </form>
            </SettingsCardRow>
          ) : (
            <SettingsCardRow className="text-xs text-muted-foreground">{tr("siteData.onlyAdminsChangeHosts")}</SettingsCardRow>
          )}
        </SettingsCard>
        {failed && <ErrorNote error={failed} openEditor={api.openEditor} />}
        <p role="status" className="px-4 text-xs text-muted-foreground">
          {saved ? tr("siteData.savedApplies") : tr("siteData.changesTake")}
        </p>
      </SettingsSection>

      <SettingsSection title={tr("siteData.refusedHosts")} description={tr("siteData.refusedDescription")}>
        <SettingsCard>
          {refused.state === "unavailable" ? (
            <Empty kind="soon" size="inline" title={tr("siteData.refusedNotYet")} body={tr("siteData.refusedNotYetBody")} />
          ) : refused.state === "error" ? (
            <Empty kind="error" size="inline" title={tr("siteData.refusedFailed")} actions={[{ label: tr("common.retry"), onClick: () => void load() }]} />
          ) : refused.hosts.length === 0 ? (
            <Empty kind="none" size="inline" title={tr("siteData.noneRefused")} />
          ) : (
            <ul aria-label={tr("siteData.refusedHosts")} className="divide-y divide-border">
              {refused.hosts.map((h) => {
                const allowable = isDataHost(h.host) && !isSharedDomain(h.host);
                const listed = allowable && hostListed(h.host, policy.hosts);
                return (
                  <li key={h.host} className="flex min-h-14 items-center gap-3 px-4 py-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-sm break-all">{refusedName(h.host)}</span>
                      <span className="text-xs text-muted-foreground">
                        {trn("siteData.events", h.events, { n: h.events.toLocaleString(localeTag()) })}
                        {h.lastHour && !Number.isNaN(Date.parse(h.lastHour)) && ` · ${new Date(h.lastHour).toLocaleString(localeTag(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`}
                      </span>
                    </span>
                    {listed ? (
                      <Badge size="sm" variant="success">
                        {tr("siteData.allowed")}
                      </Badge>
                    ) : (
                      can &&
                      allowable && (
                        <Button size="sm" variant="outline" aria-label={tr("siteData.allowHost", { host: h.host })} disabled={saving || policy.hosts.length >= MAX_DATA_HOSTS} onClick={() => void save({ hosts: [...policy.hosts, h.host], enforce: policy.enforce })}>
                          {tr("siteData.allow")}
                        </Button>
                      )
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </SettingsCard>
      </SettingsSection>

      {asking && (
        <HostsDialog
          title={asking.kind === "remove" ? tr("siteData.removeTitle", { host: asking.host }) : tr(asking.kind === "choose" ? "siteData.chooseTitle" : "siteData.refuseTitle")}
          busy={saving}
          onClose={() => setAsking(null)}
          actions={
            asking.kind === "remove" ? (
              <Button variant="destructive" disabled={saving} onClick={() => void save({ hosts: policy.hosts.filter((h) => h !== asking.host), enforce: policy.enforce })}>
                {tr("siteData.remove")}
              </Button>
            ) : (
              <>
                {asking.kind === "choose" && (
                  <Button variant="outline" disabled={saving} onClick={() => void save({ hosts: asking.hosts, enforce: false })}>
                    {tr("siteData.recordOthers")}
                  </Button>
                )}
                <Button disabled={saving} onClick={() => void save({ hosts: asking.hosts, enforce: true })}>
                  {tr("siteData.refuseOthers")}
                </Button>
              </>
            )
          }
        >
          {asking.kind === "remove" ? (
            <>
              <p>{tr("siteData.removeBody", { host: asking.host })}</p>
              {policy.enforce && policy.hosts.length === 1 && <AllRefused text={tr("siteData.removeLast", { host: asking.host })} />}
            </>
          ) : (
            <RefusingMeans hosts={asking.hosts} choose={asking.kind === "choose"} />
          )}
        </HostsDialog>
      )}
    </>
  );
}

const AllRefused = ({ text }: { text: string }) => (
  <Alert variant="destructive">
    <AlertCircle />
    <AlertDescription>{text}</AlertDescription>
  </Alert>
);

/** What refusing the other hosts does, before it is turned on. */
function RefusingMeans({ hosts, choose }: { hosts: string[]; choose: boolean }) {
  return (
    <>
      <ul className="flex list-disc flex-col gap-1.5 pl-5">
        <li>{tr("siteData.means.lost")}</li>
        <li>{tr("siteData.means.every")}</li>
        {choose && <li>{tr("siteData.means.record")}</li>}
        <li>{tr("siteData.means.time")}</li>
      </ul>
      {hosts.length === 0 ? (
        <AllRefused text={tr("siteData.means.empty")} />
      ) : (
        <div className="flex flex-col gap-1">
          <p className="font-medium">{tr("siteData.means.only")}</p>
          <p className="max-h-32 overflow-auto break-words text-muted-foreground">{hosts.join(", ")}</p>
        </div>
      )}
    </>
  );
}

function HostsDialog({ title, busy, onClose, actions, children }: { title: string; busy: boolean; onClose(): void; actions: ReactNode; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogDescription asChild>
          <div className="flex flex-col gap-4 text-sm text-foreground">{children}</div>
        </DialogDescription>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {tr("common.cancel")}
          </Button>
          {actions}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The collector's fixed words for a request with no usable host (decocms/analytics worker/src/origin.ts). */
function refusedName(host: string): string {
  if (host === "(none)") return tr("siteData.refusedNone");
  if (host === "(opaque)") return tr("siteData.refusedOpaque");
  if (host === "(other)") return tr("siteData.refusedOther");
  if (host === "(invalid)") return tr("siteData.refusedInvalid");
  return host;
}

// --- Shared ---

/** What a person can do about an error besides trying again: these need the standalone editor. */
const inEditor = (error: DataError, openEditor: (() => void) | null) => (error.text === "openEditor" ? openEditor : null);

function LoadError({ error, retry, openEditor }: { error: DataError; retry(): Promise<void>; openEditor: (() => void) | null }) {
  const open = inEditor(error, openEditor);
  return (
    <Empty
      kind={error.text === "notEnabled" ? "soon" : error.text === "openEditor" ? "setup" : "error"}
      title={error.title}
      body={error.body}
      className="min-h-48"
      actions={open ? [{ label: tr("siteData.openEditor"), primary: true, onClick: open }] : [{ label: tr("common.retry"), onClick: () => void retry() }]}
    />
  );
}

function ErrorNote({ error, openEditor }: { error: DataError; openEditor: (() => void) | null }) {
  const open = inEditor(error, openEditor);
  return (
    <Alert variant="destructive">
      <AlertCircle />
      <div className="flex min-w-0 flex-col items-start gap-1">
        <AlertTitle className="line-clamp-none">{error.title}</AlertTitle>
        <AlertDescription>{error.body}</AlertDescription>
        {open && (
          <Button size="sm" variant="outline" className="mt-2" onClick={open}>
            {tr("siteData.openEditor")}
          </Button>
        )}
      </div>
    </Alert>
  );
}

const LoadingRows = () => (
  <div aria-busy className="flex flex-col gap-2 p-4">
    <Skeleton className="h-4 w-32" />
    <Skeleton className="h-14" />
  </div>
);

/** The screen while the site opens: the same sections, with bars where the keys and the hosts go. */
export const SiteDataSkeleton = () => (
  <div className="flex flex-col gap-8" aria-busy>
    <p className="px-4 text-sm text-muted-foreground">{tr("siteData.intro")}</p>
    <SettingsSection title={tr("siteData.keys")} description={tr("siteData.keysDescription")}>
      <SettingsCard>
        <LoadingRows />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title={tr("siteData.hosts")} description={tr("siteData.hostsDescription")}>
      <SettingsCard>
        <LoadingRows />
      </SettingsCard>
    </SettingsSection>
  </div>
);
