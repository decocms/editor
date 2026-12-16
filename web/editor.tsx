// The editor of one site, shared by the standalone app and the MCP app. Only the transport differs (see Host).
// Built with deco Studio's design system (web/ui, imported as @decocms/ui like in Studio).
import { Empty, NoSchema, PromptSiteProvider } from "./editor/empty";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Beaker02, Calendar, Edit05, File06, Image01, LayoutAlt01, Rocket01, Save01, Settings01, Activity, Server01 } from "@untitledui/icons";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { cmsClient, type CmsTransport } from "./editor/cms";
import { ContentSkeleton as EditorSkeleton, ContentView } from "./editor/content";
import { ContentBrowser, ContentSkeleton as ContentBrowserSkeleton } from "./editor/content-browser";
import { Releases, ReleasesSkeleton } from "./editor/releases";
import { SectionHeader } from "./editor/ui/section";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { EditorProvider, useEditor } from "./editor/store";
import { OneToaster } from "./editor/toaster";
import { RulesSkeleton, RulesView } from "./editor/rules";
import { BlogSkeleton, BlogView } from "./editor/blog";
import { MonitorProvider, MonitorTabs, MonitorView, type MonitorTransport } from "./editor/monitor";
import { AssetsProvider, AssetsSkeleton, AssetsView, type AssetsApi } from "./editor/assets";
import { CmsSettings } from "./editor/cms-settings-page";
import { DraftBar, DraftBarSkeleton } from "./editor/draft-bar";
import { previewFromSettings } from "./editor/publish-dialog";
import { PREVIEW_URL_FIELD, SettingsLinkProvider, takeSettingsFocus } from "./editor/settings-link";
import { SettingsCard as StudioCard, SettingsSection } from "@/components/settings/settings-section";
import { HostingSkeleton, HostingView, type HostingTransport } from "./editor/hosting";
import { useFocusAction } from "./editor/focus";

export type { Release, SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";
import type { SiteAccess, SiteSettings, SiteSettingsPatch } from "../src/studio";

/** How the editor reaches the backend: fetch with the session cookie (standalone) or Studio-proxied tool calls (MCP). */
export interface Host {
  kind: "standalone" | "mcp";
  access(org: string, site: string): Promise<SiteAccess>;
  saveSettings(org: string, site: string, patch: SiteSettingsPatch): Promise<SiteSettings>;
  /** Calls to the site's hosted CMS (drafts and their labels, content RPC, publish, releases, rollback). */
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
  const client = useMemo(() => cmsClient(host.cms(access.org.slug, access.site), `${access.org.slug}/${access.site}`), [host, access.org.slug, access.site]);
  const assets = useMemo(() => host.assets(access.org.slug, access.site), [host, access.org.slug, access.site]);
  const monitor = useMemo(() => host.monitor(access.org.slug, access.site), [host, access.org.slug, access.site]);
  const promptSite = useMemo(() => ({ org: access.org.slug, site: access.site, openLink: host.openLink }), [host, access.org.slug, access.site]);
  return (
    <PromptSiteProvider value={promptSite}>
      <EditorProvider org={access.org.slug} site={access.site} client={client} person={person} previewFromSettings={previewFromSettings(access.settings)} productionUrl={access.settings?.productionUrl} canWrite={access.canWrite}>
        <AssetsProvider api={assets}>
          <MonitorProvider call={monitor}>{children}</MonitorProvider>
          <OneToaster />
        </AssetsProvider>
      </EditorProvider>
    </PromptSiteProvider>
  );
}

type Icon = ComponentType<{ size?: number; className?: string }>;

// The sections of a site: CMS (editor, content, assets, releases, experiments, calendar, blog), Monitoring, Hosting, Settings.
export const SECTIONS: ReadonlyArray<{ id: string; label: string; icon: Icon; ready?: boolean }> = [
  { id: "editor", label: "Preview", icon: LayoutAlt01, ready: true },
  { id: "content", label: "Content", icon: File06, ready: true },
  { id: "assets", label: "Assets", icon: Image01, ready: true },
  { id: "releases", label: "Releases", icon: Rocket01, ready: true },
  { id: "experiments", label: "Experiments", icon: Beaker02, ready: true },
  { id: "calendar", label: "Calendar", icon: Calendar, ready: true },
  { id: "blog", label: "Blog", icon: Edit05, ready: true },
  { id: "monitoring", label: "Monitoring", icon: Activity, ready: true },
  { id: "hosting", label: "Hosting", icon: Server01, ready: true },
  { id: "settings", label: "Settings", icon: Settings01, ready: true },
] as const;
export type Section = "editor" | "content" | "releases" | "experiments" | "calendar" | "blog" | "assets" | "monitoring" | "hosting" | "settings";
export const isSection = (s: string | undefined): s is Section => SECTIONS.some((x) => x.id === s);
/** A section from the URL; `/preview` was the old name of the Editor. */
export const sectionOf = (s: string | undefined): Section => (s === "preview" ? "editor" : isSection(s) ? s : "editor");

/** The sections that read the site's schema: without one they show NoSchema instead of their body. */
export const SCHEMA_SECTIONS: ReadonlySet<Section> = new Set<Section>(["editor", "content", "experiments", "calendar", "blog"]);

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
  const { schemaStatus } = useEditor();
  if (schemaStatus === "missing" && SCHEMA_SECTIONS.has(section)) return <NoSchema />;
  if (section === "editor")
    return (
      <SettingsLinkProvider onSection={onSection}>
        <ContentView mode="editor" />
      </SettingsLinkProvider>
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
    return <MonitorView />;
  if (section === "blog")
    return (
      <BlogView />
    );
  if (section === "assets")
    return (
      <AssetsView />
    );
  if (section === "hosting") return <SiteHosting access={access} host={host} />;
  if (section === "releases") return <SiteReleases />;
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

function SiteReleases() {
  const { client } = useEditor();
  const load = useCallback((cursor: string | null) => client.releases(cursor), [client]);
  return <Releases load={load} />;
}

function Settings({ access, host, onSaved }: { access: SiteAccess; host: Host; onSaved(s: SiteSettings): void }) {
  const initial = access.settings;
  const [url, setUrl] = useState(initial?.previewServerUrl ?? "");
  const [production, setProduction] = useState(initial?.productionUrl ?? "");
  const [inPlace, setInPlace] = useState(initial?.fastPreviewInPlace ?? false);
  const canEdit = access.perms?.includes("editor:settings.write") ?? true;
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" | "error"; message?: string }>({ kind: "idle" });
  // Focus mode's action item is Save; `save` and `dirty` are defined below, after the early return.
  const saveNow = useRef<(() => void) | null>(null);
  useFocusAction(initial ? { label: "Save", icon: Save01, run: () => saveNow.current?.(), disabled: !canEdit || status.kind === "saving" } : null);
  // Opened from a link to one field (the canvas's "No preview URL set"): scroll to it and focus it.
  useEffect(() => {
    const field = takeSettingsFocus();
    if (!field) return;
    const el = document.getElementById(field);
    el?.scrollIntoView({ block: "center" });
    el?.focus();
  }, []);
  if (!initial)
    return (
      <>
        <SectionHeader title="Settings" description="Preview server and facts of the site" />
        <Empty kind="error" title="Couldn't load settings" body="The settings of this site could not be read." actions={[{ label: "Retry", primary: true, onClick: () => location.reload() }]} />
      </>
    );
  const dirty = url.trim() !== (initial.previewServerUrl ?? "") || production.trim() !== (initial.productionUrl ?? "") || inPlace !== initial.fastPreviewInPlace;
  const save = () => {
    const patch: SiteSettingsPatch = {};
    if (url.trim() !== (initial.previewServerUrl ?? "")) patch.previewServerUrl = url.trim() || null;
    if (production.trim() !== (initial.productionUrl ?? "")) patch.productionUrl = production.trim() || null;
    if (inPlace !== initial.fastPreviewInPlace) patch.fastPreviewInPlace = inPlace;
    setStatus({ kind: "saving" });
    host.saveSettings(access.org.slug, access.site, patch).then(
      (s) => {
        setUrl(s.previewServerUrl ?? "");
        setProduction(s.productionUrl ?? "");
        setInPlace(s.fastPreviewInPlace);
        setStatus({ kind: "saved" });
        onSaved(s);
      },
      (e: Error) => setStatus({ kind: "error", message: e.message }),
    );
  };
  saveNow.current = dirty ? save : null;
  const saveActions = (
    <>
      {status.kind === "saved" && !dirty && <span className="text-xs text-muted-foreground">Saved</span>}
      {status.kind === "error" && <span className="max-w-xs truncate text-xs text-destructive">{status.message}</span>}
      <Button size="sm" disabled={!canEdit || !dirty || status.kind === "saving"} onClick={save}>
        {status.kind === "saving" ? "Saving…" : "Save"}
      </Button>
    </>
  );
  return (
    <>
      <SectionHeader title="Settings" description={SETTINGS_DESCRIPTION} actions={<DraftBar />} />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-6">
          <SettingsSection
            title="Preview"
            description="Kept by deco Editor for this site (first copied from its deco Studio project)."
            actions={<div className="flex items-center gap-2">{saveActions}</div>}
          >
            <StudioCard>
              <div className="flex flex-col gap-2 p-4">
                <Label htmlFor={PREVIEW_URL_FIELD}>Preview server</Label>
                <Input
                  id={PREVIEW_URL_FIELD}
                  inputMode="url"
                  autoComplete="url"
                  placeholder="https://example.com"
                  value={url}
                  disabled={!canEdit}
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
                <Switch id="in-place" checked={inPlace} disabled={!canEdit} onCheckedChange={setInPlace} />
              </div>
              <div className="flex flex-col gap-2 p-4">
                <Label htmlFor="production-url">Production address</Label>
                <Input
                  id="production-url"
                  inputMode="url"
                  autoComplete="url"
                  placeholder="https://www.example.com"
                  value={production}
                  disabled={!canEdit}
                  onChange={(e) => setProduction(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">Where drafts preview when no preview server is set.</p>
              </div>
            </StudioCard>
          </SettingsSection>
          <CmsSettings />
          <SettingsSection title="Site">
            <StudioCard>
              <Fact label="Site">
                <code className="font-mono text-xs">{access.site}</code>
              </Fact>
              {access.studioSettingsUrl && (
                <div className="flex items-start justify-between gap-4 p-4">
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">Project settings in deco Studio</span>
                    <p className="text-xs text-muted-foreground">Other settings can be changed in deco Studio.</p>
                  </div>
                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => host.openLink(access.studioSettingsUrl!)}>
                    Open
                  </Button>
                </div>
              )}
            </StudioCard>
          </SettingsSection>
        </div>
      </div>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("min-w-0 truncate text-right text-foreground")}>{children}</span>
    </div>
  );
}

const SETTINGS_DESCRIPTION = "Preview, telemetry and analytics of the site";

/**
 * A section before the site opens (its access is read first): the section's own loading layout, with the header,
 * draft pill and panes the loaded section shows, so nothing moves when it arrives. No editor context is needed.
 */
export function SectionSkeleton({ section }: { section: Section }) {
  switch (section) {
    case "editor":
      return <EditorSkeleton mode="editor" />;
    case "content":
      return <ContentBrowserSkeleton />;
    case "releases":
      return <ReleasesSkeleton />;
    case "experiments":
      return <RulesSkeleton kind="experiments" />;
    case "calendar":
      return <RulesSkeleton kind="campaigns" />;
    case "blog":
      return <BlogSkeleton />;
    case "assets":
      return <AssetsSkeleton />;
    case "monitoring":
      return <MonitorTabs pending />;
    case "hosting":
      return <HostingSkeleton />;
    case "settings":
      return <SettingsSkeleton />;
  }
}

/** Settings while the site opens: the same cards, with bars where the site's values go. */
function SettingsSkeleton() {
  const field = (label: string, hint: string) => (
    <div className="flex flex-col gap-2 p-4">
      <Label>{label}</Label>
      <Skeleton className="h-9 rounded-[var(--studio-control-radius,var(--radius-md))]" />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
  return (
    <>
      <SectionHeader title="Settings" description={SETTINGS_DESCRIPTION} actions={<DraftBarSkeleton />} />
      <div className="min-h-0 flex-1 overflow-auto" aria-busy>
        <div className="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-6">
          <SettingsSection
            title="Preview"
            description="Kept by deco Editor for this site (first copied from its deco Studio project)."
            actions={
              <Button size="sm" disabled>
                Save
              </Button>
            }
          >
            <StudioCard>
              {field("Preview server", "Your site's address, where the editor previews drafts. A new address shows drafts after the next publish.")}
              <div className="flex items-start justify-between gap-4 p-4">
                <div className="flex flex-col gap-1">
                  <Label>Instant preview (experimental)</Label>
                  <p className="text-xs text-muted-foreground">Refresh edits in place, without waiting for a save. Needs the site's /live/previews route.</p>
                </div>
                <Switch disabled />
              </div>
              {field("Production address", "Where drafts preview when no preview server is set.")}
            </StudioCard>
          </SettingsSection>
          <SettingsSection title="Site">
            <StudioCard>
              <Fact label="Site">
                <Skeleton className="inline-block h-3 w-16 align-middle" />
              </Fact>
              <div className="flex items-start justify-between gap-4 p-4">
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium">Project settings in deco Studio</span>
                  <p className="text-xs text-muted-foreground">Other settings can be changed in deco Studio.</p>
                </div>
                <Button size="sm" variant="outline" className="shrink-0" disabled>
                  Open
                </Button>
              </div>
            </StudioCard>
          </SettingsSection>
        </div>
      </div>
    </>
  );
}
