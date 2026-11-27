// The editor of one site, shared by the standalone app and the MCP app. Only the transport differs (see Host).
// Built with deco Studio's design system (web/ui, imported as @decocms/ui like in Studio).
import { Badge } from "@decocms/ui/components/badge.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Beaker02, Calendar, Edit05, Eye, File06, Image01, LinkExternal01, RefreshCw01, Rocket01, Settings01, Activity } from "@untitledui/icons";
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { CmsClient, type CmsTransport } from "./editor/cms";
import { ContentView } from "./editor/content";
import { DraftBar } from "./editor/draft-bar";
import { EditorProvider, useEditor } from "./editor/store";
import { RulesView } from "./editor/rules";
import { BlogView } from "./editor/blog";
import { MonitorProvider, MonitorView, type MonitorTransport } from "./editor/monitor";
import { AssetsProvider, AssetsView, type AssetsApi } from "./editor/assets";

export type { Release, SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";
import type { Release, SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";

/** How the editor reaches the backend: fetch with the session cookie (standalone) or Studio-proxied tool calls (MCP). */
export interface Host {
  kind: "standalone" | "mcp";
  access(org: string, site: string): Promise<SiteAccess>;
  releases(org: string, site: string, cursor?: string | null): Promise<{ live: string | null; revisions: Release[]; nextCursor: string | null }>;
  saveSettings(org: string, site: string, patch: SiteSettingsPatch): Promise<SiteSettings>;
  /** Calls to Studio's hosted CMS for this site (drafts, content RPC, publish, rollback). */
  cms(org: string, site: string): CmsTransport;
  /** The site's files in Studio's storage. */
  assets(org: string, site: string): AssetsApi;
  /** The site's monitoring reads. */
  monitor(org: string, site: string): MonitorTransport;
}

/** The editing state (draft, schema, content) shared by every section of one site. */
export function SiteEditor({ access, host, person, children }: { access: SiteAccess; host: Host; person?: string | null; children: ReactNode }) {
  const client = useMemo(() => new CmsClient(host.cms(access.org.slug, access.site)), [host, access.org.slug, access.site]);
  const assets = useMemo(() => host.assets(access.org.slug, access.site), [host, access.org.slug, access.site]);
  const monitor = useMemo(() => host.monitor(access.org.slug, access.site), [host, access.org.slug, access.site]);
  return (
    <EditorProvider org={access.org.slug} site={access.site} client={client} person={person}>
      <AssetsProvider api={assets}>
        <MonitorProvider call={monitor}>{children}</MonitorProvider>
      </AssetsProvider>
    </EditorProvider>
  );
}

type Icon = ComponentType<{ size?: number; className?: string }>;

// The sections of a site: CMS (preview, content, releases, experiments, calendar, blog, assets), Monitoring, Settings.
export const SECTIONS: ReadonlyArray<{ id: string; label: string; icon: Icon; ready?: boolean }> = [
  { id: "preview", label: "Preview", icon: Eye, ready: true },
  { id: "content", label: "Content", icon: File06, ready: true },
  { id: "releases", label: "Releases", icon: Rocket01, ready: true },
  { id: "experiments", label: "Experiments", icon: Beaker02, ready: true },
  { id: "calendar", label: "Calendar", icon: Calendar, ready: true },
  { id: "blog", label: "Blog", icon: Edit05, ready: true },
  { id: "assets", label: "Assets", icon: Image01, ready: true },
  { id: "monitoring", label: "Monitoring", icon: Activity, ready: true },
  { id: "settings", label: "Settings", icon: Settings01, ready: true },
] as const;
export type Section = "preview" | "content" | "releases" | "experiments" | "calendar" | "blog" | "assets" | "monitoring" | "settings";
export const isSection = (s: string | undefined): s is Section => SECTIONS.some((x) => x.id === s);

/** The page header of the main panel: title on the left, actions on the right (Studio's route page header). */
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 className="truncate text-sm font-medium text-foreground">{title}</h1>
        {subtitle && <span className="truncate text-xs text-muted-foreground">{subtitle}</span>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

/** One section of a site. The caller draws the navigation (sidebar in the standalone app, tabs in the MCP app). */
export function SectionView({
  access,
  host,
  section,
  onSection,
  onAccess,
}: {
  access: SiteAccess;
  host: Host;
  section: Section;
  onSection(s: Section): void;
  onAccess(a: SiteAccess): void;
}) {
  const meta = SECTIONS.find((s) => s.id === section)!;
  if (section === "preview") return <Preview access={access} onSettings={() => onSection("settings")} />;
  if (section === "content")
    return (
      <>
        <PageHeader title="Content" actions={<DraftBar />} />
        <ContentView />
      </>
    );
  if (section === "experiments" || section === "calendar")
    return (
      <>
        <PageHeader
          title={section === "experiments" ? "Experiments" : "Calendar"}
          subtitle={section === "experiments" ? "A/B tests: share of visitors per test" : "Campaigns: time windows for scheduled content"}
          actions={<DraftBar />}
        />
        <RulesView kind={section === "experiments" ? "experiments" : "campaigns"} />
      </>
    );
  if (section === "monitoring")
    return (
      <>
        <PageHeader title="Monitoring" subtitle="Requests, latency, errors and logs of the live site" />
        <MonitorView />
      </>
    );
  if (section === "blog")
    return (
      <>
        <PageHeader title="Blog" subtitle="Posts, authors and categories" actions={<DraftBar />} />
        <BlogView />
      </>
    );
  if (section === "assets")
    return (
      <>
        <PageHeader title="Assets" subtitle="Images, videos and files of the site" />
        <AssetsView />
      </>
    );
  if (section === "releases") return <Releases access={access} host={host} />;
  if (section === "settings")
    return (
      <Settings
        access={access}
        host={host}
        onSaved={(settings) => onAccess({ ...access, settings, previewUrl: settings.previewServerUrl || settings.productionUrl || access.previewUrl })}
      />
    );
  return (
    <>
      <PageHeader title={meta.label} />
      <EmptyState icon={meta.icon} title={`${meta.label} is coming`} body="This part of the editor is being brought over from deco Studio." />
    </>
  );
}

export function EmptyState({ icon: I, title, body, action }: { icon: Icon; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <I size={20} />
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {body && <p className="max-w-sm text-sm text-muted-foreground">{body}</p>}
      </div>
      {action}
    </div>
  );
}

function Preview({ access, onSettings }: { access: SiteAccess; onSettings(): void }) {
  const ed = useEditor();
  const [path, setPath] = useState("/");
  const [draft, setDraft] = useState("/");
  const [nonce, setNonce] = useState(0);
  if (!access.previewUrl)
    return (
      <>
        <PageHeader title="Preview" />
        <EmptyState
          icon={Eye}
          title="No preview address"
          body="Add your site's address in Settings to preview it here."
          action={
            <Button variant="outline" size="sm" onClick={onSettings}>
              Open settings
            </Button>
          }
        />
      </>
    );
  // On the current draft when the draft has a preview link, else the live site.
  const src = ed.previewOf(path) ?? new URL(path, access.previewUrl).toString();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <form
          className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-lg border border-border bg-background pl-3 pr-1 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            setPath(draft.startsWith("/") ? draft : `/${draft}`);
          }}
        >
          <span className="shrink-0 text-muted-foreground">{new URL(access.previewUrl).host}</span>
          <input
            className="h-full min-w-0 flex-1 bg-transparent text-foreground outline-none"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Path"
          />
        </form>
        <Button variant="ghost" size="icon-sm" aria-label="Reload" onClick={() => setNonce(nonce + 1)}>
          <RefreshCw01 size={16} />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Open in a new tab" asChild>
          <a href={src} target="_blank" rel="noreferrer">
            <LinkExternal01 size={16} />
          </a>
        </Button>
        <DraftBar />
      </header>
      <div className="min-h-0 flex-1 bg-muted/40 p-2">
        <iframe key={`${src}#${nonce}`} src={src} title="Site preview" className="size-full rounded-lg border border-border bg-white" />
      </div>
    </div>
  );
}

function Releases({ access, host }: { access: SiteAccess; host: Host }) {
  const ed = useEditor();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const rollback = async (id: string) => {
    setBusy(id);
    setNote(null);
    try {
      const r = await ed.client.rollback(id, `Rolled back to ${id.slice(0, 10)}`);
      setNote(r.result === "published" ? `Release ${id.slice(0, 10)} is live again.` : "That release is already live.");
      load(null);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const [state, setState] = useState<{ live: string | null; rows: Release[]; next: string | null; error?: string; loading: boolean }>({
    live: null,
    rows: [],
    next: null,
    loading: true,
  });
  const load = (cursor: string | null) => {
    setState((s) => ({ ...s, loading: true }));
    host.releases(access.org.slug, access.site, cursor).then(
      (page) => setState((s) => ({ live: page.live, rows: cursor ? [...s.rows, ...page.revisions] : page.revisions, next: page.nextCursor, loading: false })),
      (e: Error) => setState((s) => ({ ...s, loading: false, error: e.message })),
    );
  };
  useEffect(() => load(null), [access.org.slug, access.site]);
  return (
    <>
      <PageHeader
        title="Releases"
        subtitle={state.rows.length ? `${state.rows.length}${state.next ? "+" : ""}` : undefined}
        actions={note && <span className="max-w-sm truncate text-xs text-muted-foreground">{note}</span>}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {state.error ? (
          <EmptyState icon={Rocket01} title="Could not load the releases" body={state.error} />
        ) : state.loading && state.rows.length === 0 ? (
          <div className="flex flex-col gap-2 p-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : state.rows.length === 0 ? (
          <EmptyState icon={Rocket01} title="No releases yet" body="Publish a draft to make the first release." />
        ) : (
          <ul className="divide-y divide-border">
            {state.rows.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-3 hover:bg-accent/50">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {r.meta?.message || (r.status === "unreadable" ? "Unreadable release" : "No message")}
                    </span>
                    {r.id === state.live && <Badge variant="success">Live</Badge>}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.meta ? `${new Date(r.meta.publishedAt).toLocaleString()} · via ${r.meta.via}` : r.id}
                  </p>
                </div>
                <code className="shrink-0 font-mono text-xs text-muted-foreground">{r.id.slice(0, 10)}</code>
                {r.id !== state.live && r.status !== "unreadable" && (
                  <Button variant="outline" size="xs" disabled={busy !== null} onClick={() => void rollback(r.id)}>
                    {busy === r.id ? "Rolling back…" : "Roll back"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {state.next && !state.error && (
          <div className="p-4">
            <Button variant="outline" size="sm" disabled={state.loading} onClick={() => load(state.next)}>
              {state.loading ? "Loading…" : "Load more"}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

function Settings({ access, host, onSaved }: { access: SiteAccess; host: Host; onSaved(s: SiteSettings): void }) {
  const initial = access.settings;
  const [url, setUrl] = useState(initial?.previewServerUrl ?? "");
  const [inPlace, setInPlace] = useState(initial?.fastPreviewInPlace ?? false);
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" | "error"; message?: string }>({ kind: "idle" });
  if (!initial)
    return (
      <>
        <PageHeader title="Settings" />
        <EmptyState icon={Settings01} title="Settings unavailable" body="The settings of this site could not be read from deco Studio." />
      </>
    );
  const dirty = url.trim() !== (initial.previewServerUrl ?? "") || inPlace !== initial.fastPreviewInPlace;
  const save = () => {
    const patch: SiteSettingsPatch = {};
    if (url.trim() !== (initial.previewServerUrl ?? "")) patch.previewServerUrl = url.trim() || null;
    if (inPlace !== initial.fastPreviewInPlace) patch.fastPreviewInPlace = inPlace;
    setStatus({ kind: "saving" });
    host.saveSettings(access.org.slug, access.site, patch).then(
      (s) => {
        setUrl(s.previewServerUrl ?? "");
        setInPlace(s.fastPreviewInPlace);
        setStatus({ kind: "saved" });
        onSaved(s);
      },
      (e: Error) => setStatus({ kind: "error", message: e.message }),
    );
  };
  return (
    <>
      <PageHeader
        title="Settings"
        actions={
          <>
            {status.kind === "saved" && !dirty && <span className="text-xs text-muted-foreground">Saved</span>}
            {status.kind === "error" && <span className="max-w-xs truncate text-xs text-destructive">{status.message}</span>}
            <Button size="sm" disabled={!dirty || status.kind === "saving"} onClick={save}>
              {status.kind === "saving" ? "Saving…" : "Save"}
            </Button>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-2xl flex-col gap-6 p-6">
          <p className="text-sm text-muted-foreground">Saved in the deco Studio project of this site, so Studio and deco Sites use the same values.</p>
          <SettingsCard>
            <div className="flex flex-col gap-2 p-4">
              <Label htmlFor="preview-server">Preview server</Label>
              <Input
                id="preview-server"
                inputMode="url"
                autoComplete="url"
                placeholder="https://example.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Your site's address, where the editor previews drafts. A new address shows drafts after the next publish.
              </p>
            </div>
            <div className="flex items-start justify-between gap-4 p-4">
              <div className="flex flex-col gap-1">
                <Label htmlFor="in-place">Instant preview (experimental)</Label>
                <p className="text-xs text-muted-foreground">Refresh edits in place, without waiting for a save. Needs the site's /live/previews route.</p>
              </div>
              <Switch id="in-place" checked={inPlace} onCheckedChange={setInPlace} />
            </div>
          </SettingsCard>
          <SettingsCard>
            <Fact label="Site">
              <code className="font-mono text-xs">{access.site}</code>
            </Fact>
            <Fact label="Production address">
              {initial.productionUrl ? (
                <a className="underline-offset-2 hover:underline" href={initial.productionUrl} target="_blank" rel="noreferrer">
                  {initial.productionUrl}
                </a>
              ) : (
                <span className="text-muted-foreground">None</span>
              )}
            </Fact>
            <Fact label="Project">
              <code className="font-mono text-xs">{access.project?.id ?? "unknown"}</code>
            </Fact>
          </SettingsCard>
        </div>
      </div>
    </>
  );
}

function SettingsCard({ children }: { children: ReactNode }) {
  return <section className="divide-y divide-border rounded-xl border border-border bg-card">{children}</section>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("min-w-0 truncate text-right text-foreground")}>{children}</span>
    </div>
  );
}
