// The editor of one site, shared by the standalone app and the MCP app. Only the transport differs (see Host).
// Built with deco Studio's design system (web/ui, imported as @decocms/ui like in Studio).
import { Empty } from "./editor/empty";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Beaker02, Calendar, Edit05, File06, Image01, LayoutAlt01, Rocket01, Settings01, Activity, Server01 } from "@untitledui/icons";
import { useCallback, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { CmsClient, type CmsTransport } from "./editor/cms";
import { ContentView } from "./editor/content";
import { ContentBrowser } from "./editor/content-browser";
import { Releases } from "./editor/releases";
import { SectionHeader } from "./editor/ui/section";
import { EditorProvider, type DraftLabelsApi } from "./editor/store";
import { RulesView } from "./editor/rules";
import { BlogView } from "./editor/blog";
import { MonitorProvider, MonitorView, type MonitorTransport } from "./editor/monitor";
import { AssetsProvider, AssetsView, type AssetsApi } from "./editor/assets";
import { HostingView, type HostingTransport } from "./editor/hosting";
import { SiteTokens } from "./editor/site-tokens";

export type { Release, SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";
import type { Release, SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";

/** How the editor reaches the backend: fetch with the session cookie (standalone) or Studio-proxied tool calls (MCP). */
export interface Host {
  kind: "standalone" | "mcp";
  access(org: string, site: string): Promise<SiteAccess>;
  releases(org: string, site: string, cursor?: string | null): Promise<{ live: string | null; revisions: Release[]; nextCursor: string | null }>;
  saveSettings(org: string, site: string, patch: SiteSettingsPatch): Promise<SiteSettings>;
  /** The drafts' display names and colors (the Studio project's `metadata.releases`). */
  draftLabels(org: string, site: string): DraftLabelsApi;
  /** Calls to Studio's hosted CMS for this site (drafts, content RPC, publish, rollback). */
  cms(org: string, site: string): CmsTransport;
  /** The site's files in Studio's storage. */
  assets(org: string, site: string): AssetsApi;
  /** The site's monitoring reads. */
  monitor(org: string, site: string): MonitorTransport;
  /** The site's hosting (Studio's Hosting routes). */
  hosting(org: string, site: string): HostingTransport;
  /** Open an http(s) address outside the editor (a new browser tab; inside Studio, through the host). */
  openLink(url: string): void;
}

/** The editing state (draft, schema, content) shared by every section of one site. */
export function SiteEditor({ access, host, person, children }: { access: SiteAccess; host: Host; person?: string | null; children: ReactNode }) {
  const client = useMemo(() => new CmsClient(host.cms(access.org.slug, access.site), `${access.org.slug}/${access.site}`), [host, access.org.slug, access.site]);
  const assets = useMemo(() => host.assets(access.org.slug, access.site), [host, access.org.slug, access.site]);
  const monitor = useMemo(() => host.monitor(access.org.slug, access.site), [host, access.org.slug, access.site]);
  const labels = useMemo(() => host.draftLabels(access.org.slug, access.site), [host, access.org.slug, access.site]);
  return (
    <EditorProvider org={access.org.slug} site={access.site} client={client} person={person} labelsApi={labels} blocksV8={access.blocksV8}>
      <AssetsProvider api={assets}>
        <MonitorProvider call={monitor}>{children}</MonitorProvider>
      </AssetsProvider>
    </EditorProvider>
  );
}

type Icon = ComponentType<{ size?: number; className?: string }>;

// The sections of a site: CMS (editor, content, releases, experiments, calendar, blog, assets), Monitoring, Hosting, Settings.
export const SECTIONS: ReadonlyArray<{ id: string; label: string; icon: Icon; ready?: boolean }> = [
  { id: "editor", label: "Editor", icon: LayoutAlt01, ready: true },
  { id: "content", label: "Content", icon: File06, ready: true },
  { id: "releases", label: "Releases", icon: Rocket01, ready: true },
  { id: "experiments", label: "Experiments", icon: Beaker02, ready: true },
  { id: "calendar", label: "Calendar", icon: Calendar, ready: true },
  { id: "blog", label: "Blog", icon: Edit05, ready: true },
  { id: "assets", label: "Assets", icon: Image01, ready: true },
  { id: "monitoring", label: "Monitoring", icon: Activity, ready: true },
  { id: "hosting", label: "Hosting", icon: Server01, ready: true },
  { id: "settings", label: "Settings", icon: Settings01, ready: true },
] as const;
export type Section = "editor" | "content" | "releases" | "experiments" | "calendar" | "blog" | "assets" | "monitoring" | "hosting" | "settings";
export const isSection = (s: string | undefined): s is Section => SECTIONS.some((x) => x.id === s);
/** A section from the URL; `/preview` was the old name of the Editor. */
export const sectionOf = (s: string | undefined): Section => (s === "preview" ? "editor" : isSection(s) ? s : "editor");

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
  if (section === "editor")
    return (
<ContentView mode="editor" />
    );
  if (section === "content")
    return (
<ContentBrowser />
    );
  if (section === "experiments" || section === "calendar")
    return (
      <RulesView kind={section === "experiments" ? "experiments" : "campaigns"} />
    );
  if (section === "monitoring")
    return (
      <MonitorView />
    );
  if (section === "blog")
    return (
      <BlogView />
    );
  if (section === "assets")
    return (
      <AssetsView />
    );
  if (section === "hosting") return <SiteHosting access={access} host={host} />;
  if (section === "releases") return <SiteReleases access={access} host={host} />;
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
      <SectionHeader title={meta.label} description="This part is still in deco Studio for now." />
      <Empty kind="soon" title={`${meta.label} is coming`} body="This part is still in deco Studio for now." />
    </>
  );
}


function SiteHosting({ access, host }: { access: SiteAccess; host: Host }) {
  const call = useMemo(() => host.hosting(access.org.slug, access.site), [host, access.org.slug, access.site]);
  return <HostingView call={call} />;
}

function SiteReleases({ access, host }: { access: SiteAccess; host: Host }) {
  const load = useCallback((cursor: string | null) => host.releases(access.org.slug, access.site, cursor), [host, access.org.slug, access.site]);
  return <Releases load={load} />;
}

function Settings({ access, host, onSaved }: { access: SiteAccess; host: Host; onSaved(s: SiteSettings): void }) {
  const initial = access.settings;
  const cms = useMemo(() => host.cms(access.org.slug, access.site), [host, access.org.slug, access.site]);
  const [url, setUrl] = useState(initial?.previewServerUrl ?? "");
  const [inPlace, setInPlace] = useState(initial?.fastPreviewInPlace ?? false);
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" | "error"; message?: string }>({ kind: "idle" });
  if (!initial)
    return (
      <>
        <SectionHeader title="Settings" description="Preview server and facts of the site" />
        <Empty kind="error" title="Couldn't load settings" body="The settings of this site could not be read from deco Studio." actions={[{ label: "Retry", primary: true, onClick: () => location.reload() }]} />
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
      <SectionHeader
        title="Settings"
        description="Saved in the deco Studio project of this site, so Studio and deco Editor use the same values."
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
            {access.project && (
              <Fact label="Blocks v8 site switch">
                {access.blocksV8 ? <span>On</span> : <span className="text-muted-foreground">Off in deco Studio: edit and publish work here; deco schema push is refused</span>}
              </Fact>
            )}
          </SettingsCard>
          <SiteTokens cms={cms} />
          {access.studioSettingsUrl && (
            <SettingsCard>
              <div className="flex items-start justify-between gap-4 p-4">
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium">Project settings in deco Studio</span>
                  <p className="text-xs text-muted-foreground">Name and icon, sidebar views, repository, the Blocks v8 switch, content editing and issuing site tokens stay in deco Studio.</p>
                </div>
                <Button size="sm" variant="outline" className="shrink-0" onClick={() => host.openLink(access.studioSettingsUrl!)}>
                  Open
                </Button>
              </div>
            </SettingsCard>
          )}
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
