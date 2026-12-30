// The editor of one site, shared by the standalone app and the MCP app. Only the transport differs (see Host).
// Built with deco Studio's design system (web/ui, imported as @decocms/ui like in Studio).
import { tr } from "@/i18n/use-t.ts";
import { Empty, NoSchema, PromptSiteProvider } from "./editor/empty";
import { Button } from "@decocms/ui/components/button.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Label } from "@decocms/ui/components/label.tsx";
import { Switch } from "@decocms/ui/components/switch.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Beaker02, Calendar, Edit05, File06, Image01, LayoutAlt01, Rocket01, Settings01, Activity, Server01 } from "@untitledui/icons";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { cmsClient, type CmsTransport } from "./editor/cms";
import { ContentSkeleton as EditorSkeleton, ContentView } from "./editor/content";
import { ContentBrowser, ContentSkeleton as ContentBrowserSkeleton } from "./editor/content-browser";
import { Releases, ReleasesSkeleton } from "./editor/releases";
import { usePill } from "./editor/pill";
import { SectionHeader, type PhoneHeader } from "./editor/ui/section";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { EditorProvider, lockedByLink, useEditor } from "./editor/store";
import { watchOf } from "./editor/watch";
import { OneToaster } from "./editor/toaster";
import { ConflictDialog } from "./editor/conflict-dialog";
import { RulesSkeleton, RulesView } from "./editor/rules";
import { BlogSkeleton, BlogView } from "./editor/blog";
import { MonitorProvider, MonitorTabs, MonitorView, type MonitorTransport } from "./editor/monitor";
import { AssetsProvider, AssetsSkeleton, AssetsView, type AssetsApi } from "./editor/assets";
import { withOptimizedUploads } from "./editor/optimized-assets";
import { CmsSettings } from "./editor/cms-settings-page";
import { DraftBar, WasInNotice, DraftBarSkeleton } from "./editor/draft-bar";
import { previewFromSettings } from "./editor/publish-dialog";
import { LinkSiteProvider } from "./editor/content-link";
import { opensSiteData, PREVIEW_URL_FIELD, ReleasesLinkProvider, SettingsLinkProvider, siteDataSearch, takeSettingsFocus } from "./editor/settings-link";
import { SettingsCard as StudioCard, SettingsSection } from "@/components/settings/settings-section";
import { HostingSkeleton, HostingView, type HostingTransport } from "./editor/hosting";
import { SiteData, SiteDataSkeleton, type SiteDataApi } from "./editor/site-data";
import { Segmented } from "./editor/ui/segmented";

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
  /** The site's keys and the hosts that may send its browser data. */
  siteData(org: string, site: string): Omit<SiteDataApi, "keys">;
  /** Open an http(s) address outside the editor (a new browser tab; inside Studio, through the host). */
  openLink(url: string): void;
}

/**
 * The editing state (draft, schema, content) shared by every section of one site. `hostDraft`: the draft that an MCP
 * host names (web/host-draft.ts); the editor opens it, and opens the next one when it changes. `linkDraft`: the one that
 * the page's address names (./editor/place.ts).
 */
export function SiteEditor({ access, host, person, hostDraft = null, linkDraft = null, children }: { access: SiteAccess; host: Host; person?: string | null; hostDraft?: string | null; linkDraft?: string | null; children: ReactNode }) {
  const client = useMemo(() => cmsClient(host.cms(access.org.slug, access.site), `${access.org.slug}/${access.site}`), [host, access.org.slug, access.site]);
  const watch = useMemo(() => watchOf(location.origin, access.org.slug, access.site, client.watchTicket), [client, access.org.slug, access.site]);
  const assets = useMemo(() => withOptimizedUploads(host.assets(access.org.slug, access.site)), [host, access.org.slug, access.site]);
  const monitor = useMemo(() => host.monitor(access.org.slug, access.site), [host, access.org.slug, access.site]);
  const promptSite = useMemo(() => ({ org: access.org.slug, site: access.site, openLink: host.openLink }), [host, access.org.slug, access.site]);
  const linkSite = useMemo(() => ({ org: access.org.slug, site: access.site }), [access.org.slug, access.site]);
  return (
    <PromptSiteProvider value={promptSite}>
      <LinkSiteProvider value={linkSite}>
      <EditorProvider org={access.org.slug} site={access.site} client={client} person={person} userId={access.userId} previewFromSettings={previewFromSettings(access.settings)} productionUrl={access.settings?.productionUrl} canWrite={access.canWrite} watch={watch} hostDraft={hostDraft} linkDraft={linkDraft}>
        <AssetsProvider api={assets}>
          <MonitorProvider call={monitor}>
            {children}
            <ConflictDialog />
            <WasInNotice />
          </MonitorProvider>
          <OneToaster />
        </AssetsProvider>
      </EditorProvider>
      </LinkSiteProvider>
    </PromptSiteProvider>
  );
}

type Icon = ComponentType<{ size?: number; className?: string }>;

// The sections of a site: CMS (editor, content, assets, releases, experiments, calendar, blog), Monitoring, Hosting, Settings.
export const SECTIONS: ReadonlyArray<{ id: string; label: string; icon: Icon; ready?: boolean }> = [
  { id: "editor", get label() {
      return tr("common.preview");
    }, icon: LayoutAlt01, ready: true },
  { id: "content", get label() {
      return tr("common.content");
    }, icon: File06, ready: true },
  { id: "assets", get label() {
      return tr("editor.assets");
    }, icon: Image01, ready: true },
  { id: "releases", get label() {
      return tr("editor.releases");
    }, icon: Rocket01, ready: true },
  { id: "experiments", get label() {
      return tr("common.experiments");
    }, icon: Beaker02, ready: true },
  { id: "calendar", get label() {
      return tr("common.calendar");
    }, icon: Calendar, ready: true },
  { id: "blog", get label() {
      return tr("editor.blog");
    }, icon: Edit05, ready: true },
  { id: "monitoring", get label() {
      return tr("common.monitoring");
    }, icon: Activity, ready: true },
  { id: "hosting", get label() {
      return tr("editor.hosting");
    }, icon: Server01, ready: true },
  { id: "settings", get label() {
      return tr("common.settings");
    }, icon: Settings01, ready: true },
] as const;
export type Section = "editor" | "content" | "releases" | "experiments" | "calendar" | "blog" | "assets" | "monitoring" | "hosting" | "settings";
export const isSection = (s: string | undefined): s is Section => SECTIONS.some((x) => x.id === s);
/** A section from the URL; `/preview` was the old name of the Editor. */
export const sectionOf = (s: string | undefined): Section => (s === "preview" ? "editor" : isSection(s) ? s : "editor");

/** The sections that read the site's schema: without one they show NoSchema instead of their body. */
export const SCHEMA_SECTIONS: ReadonlySet<Section> = new Set<Section>(["editor", "content", "experiments", "calendar", "blog"]);

type SectionViewProps = {
  access: SiteAccess;
  host: Host;
  section: Section;
  onSection(s: Section): void;
  onAccess(a: SiteAccess): void;
  /** The caller shows no section navigation (the editor inside Studio): Releases offers a way back. */
  navHidden?: boolean;
};

/** One section of a site. The caller draws the navigation (sidebar in the standalone app, tabs in the MCP app). Any
 * section can open Releases (the draft bar's menu does); without a navigation, Releases goes back to that section. */
export function SectionView(props: SectionViewProps) {
  const { section, onSection, navHidden } = props;
  const from = useRef<Section>("editor");
  const link = useMemo(
    () => ({
      open: () => {
        if (section !== "releases") from.current = section;
        onSection("releases");
      },
      back: navHidden && section === "releases" ? () => onSection(from.current) : null,
    }),
    [section, onSection, navHidden],
  );
  return (
    <ReleasesLinkProvider value={link}>
      <OneSection {...props} />
    </ReleasesLinkProvider>
  );
}

function OneSection({ access, host, section, onSection, onAccess }: SectionViewProps) {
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
  if (section === "releases") return <SiteReleases canRollback={access.perms?.includes("editor:release.rollback") ?? true} />;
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
      <SectionHeader title={meta.label} description={tr("editor.thisPartIsStillInDeco")} />
      <Empty kind="soon" title={tr("editor.isComing", { label: meta.label })} body={tr("editor.thisPartIsStillInDeco")} />
    </>
  );
}


function SiteHosting({ access, host }: { access: SiteAccess; host: Host }) {
  const call = useMemo(() => host.hosting(access.org.slug, access.site), [host, access.org.slug, access.site]);
  return <HostingView call={call} />;
}

function SiteReleases({ canRollback }: { canRollback: boolean }) {
  const { client } = useEditor();
  const load = useCallback((cursor: string | null) => client.releases(cursor), [client]);
  return <Releases load={load} canRollback={canRollback} />;
}

type SettingsView = "general" | "data";

const SettingsViews = ({ value, onChange }: { value: SettingsView; onChange?(v: SettingsView): void }) => (
  <Segmented<SettingsView> label={tr("siteData.views")} value={value} onChange={onChange ?? (() => {})} disabled={!onChange} options={[["general", tr("siteData.viewGeneral")], ["data", tr("siteData.title")]]} />
);

/** Settings: the site's settings, and its data (keys and hosts) in a view of its own. */
function Settings(props: { access: SiteAccess; host: Host; onSaved(s: SiteSettings): void }) {
  const { access, host } = props;
  const [view, setView] = useState<SettingsView>(() => (opensSiteData() ? "data" : "general"));
  const pick = (v: SettingsView) => {
    setView(v);
    // The standalone page keeps the view in its address; inside an MCP host the page has none.
    if (host.kind === "standalone") history.replaceState(history.state, "", location.pathname + siteDataSearch(v === "data", location.search));
  };
  const views = <SettingsViews value={view} onChange={pick} />;
  const general = useGeneralSettings(props);
  const api = useMemo<SiteDataApi>(() => ({ ...host.siteData(access.org.slug, access.site), keys: () => host.cms(access.org.slug, access.site)("list_site_tokens", {}) }), [host, access.org.slug, access.site]);
  if (view === "general") return <GeneralSettings access={access} host={host} general={general} views={views} />;
  return (
    <>
      <SectionHeader title={tr("common.settings")} description={null} views={views} phone={general.phone} />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-2xl px-4 py-6">
          <SiteData key={`${access.org.slug}/${access.site}`} site={access.site} api={api} canManage={access.perms?.includes("editor:settings.write") ?? true} />
        </div>
      </div>
    </>
  );
}

/** The fields of the general settings. They are in `Settings`, over its two views: a change that is not saved stays while
 * the other view is open. */
function useGeneralSettings({ access, host, onSaved }: { access: SiteAccess; host: Host; onSaved(s: SiteSettings): void }) {
  const initial = access.settings;
  const [url, setUrl] = useState(initial?.previewServerUrl ?? "");
  const [production, setProduction] = useState(initial?.productionUrl ?? "");
  const [inPlace, setInPlace] = useState(initial?.fastPreviewInPlace ?? false);
  const canEdit = access.perms?.includes("editor:settings.write") ?? true;
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" | "error"; message?: string }>({ kind: "idle" });
  const dirty = !!initial && (url.trim() !== (initial.previewServerUrl ?? "") || production.trim() !== (initial.productionUrl ?? "") || inPlace !== initial.fastPreviewInPlace);
  const save = () => {
    if (!initial) return;
    const patch: SiteSettingsPatch = {};
    if (url.trim() !== (initial.previewServerUrl ?? "")) patch.previewServerUrl = url.trim() || null;
    if (production.trim() !== (initial.productionUrl ?? "")) patch.productionUrl = production.trim() || null;
    if (inPlace !== initial.fastPreviewInPlace) patch.fastPreviewInPlace = inPlace;
    setStatus({ kind: "saving" });
    host.saveSettings(access.org.slug, access.site, patch).then(
      (s) => {
        // What was typed while it ran stays, as a change that is not saved.
        setUrl((now) => (now === url ? (s.previewServerUrl ?? "") : now));
        setProduction((now) => (now === production ? (s.productionUrl ?? "") : now));
        setInPlace((now) => (now === inPlace ? s.fastPreviewInPlace : now));
        setStatus({ kind: "saved" });
        onSaved(s);
      },
      (e: Error) => setStatus({ kind: "error", message: e.message }),
    );
  };
  /** On a phone: "Save" is in the bar and the answer is under the title, in sight from every field and from both views. */
  const phone: PhoneHeader = {
    bar: dirty && canEdit ? { line: tr("draftBar.notSaved"), action: { label: tr("common.save"), busy: status.kind === "saving", onClick: save } } : null,
    note: status.kind === "error" ? <span className="text-destructive-text">{tr("draftBar.couldNotSave")}: {status.message}</span> : status.kind === "saved" && !dirty ? tr("editor.saved") : null,
  };
  return { initial, url, setUrl, production, setProduction, inPlace, setInPlace, canEdit, status, dirty, save, phone };
}

function GeneralSettings({ access, host, general, views }: { access: SiteAccess; host: Host; general: ReturnType<typeof useGeneralSettings>; views: ReactNode }) {
  const { initial, url, setUrl, production, setProduction, inPlace, setInPlace, canEdit, status, dirty, save } = general;
  const phone = usePill() !== null;
  // Most settings are the site's, not the draft's: the card that is the draft's says it (CmsSettings).
  const locked = lockedByLink(useEditor());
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
        <SectionHeader title={tr("common.settings")} description={tr("editor.previewServerAndFactsOfThe")} views={views} />
        <Empty kind="error" title={tr("editor.couldntLoadSettings")} body={tr("editor.theSettingsOfThisSiteCould")} actions={[{ label: tr("common.retry"), primary: true, onClick: () => location.reload() }]} />
      </>
    );
  const saveActions = (
    <>
      {status.kind === "saved" && !dirty && !phone && <span className="text-xs text-muted-foreground">{tr("editor.saved")}</span>}
      {status.kind === "error" && !phone && <span className="max-w-xs truncate text-xs text-destructive">{status.message}</span>}
      {/* On a phone it is in the bar, in sight from every field. */}
      <Button size="sm" className={cn(phone && "hidden")} disabled={!canEdit || !dirty || status.kind === "saving"} onClick={save}>
        {status.kind === "saving" ? tr("common.saving") : tr("common.save")}
      </Button>
    </>
  );
  return (
    <>
      <SectionHeader title={tr("common.settings")} description={<span className="max-sm:hidden">{tr("editor.settingsDescription")}</span>} views={views} actions={locked ? undefined : <DraftBar />} phone={general.phone} />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-6">
          <SettingsSection
            title={tr("common.preview")}
            description={tr("editor.keptByDecoEditorForThis")}
            actions={<div className="flex items-center gap-2">{saveActions}</div>}
          >
            <StudioCard>
              <div className="flex flex-col gap-2 p-4">
                <Label htmlFor={PREVIEW_URL_FIELD}>{tr("editor.previewServer")}</Label>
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
                  {tr("editor.yourSitesAddressWhereTheEditor")}
                </p>
              </div>
              <div className="flex items-start justify-between gap-4 p-4">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="in-place">{tr("editor.instantPreviewExperimental")}</Label>
                  <p className="text-xs text-muted-foreground">{tr("editor.refreshEditsInPlaceWithoutWaiting")}</p>
                </div>
                <Switch id="in-place" checked={inPlace} disabled={!canEdit} onCheckedChange={setInPlace} />
              </div>
              <div className="flex flex-col gap-2 p-4">
                <Label htmlFor="production-url">{tr("editor.productionAddress")}</Label>
                <Input
                  id="production-url"
                  inputMode="url"
                  autoComplete="url"
                  placeholder="https://www.example.com"
                  value={production}
                  disabled={!canEdit}
                  onChange={(e) => setProduction(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{tr("editor.whereDraftsPreviewWhenNoPreview")}</p>
              </div>
            </StudioCard>
          </SettingsSection>
          <CmsSettings />
          <SettingsSection title={tr("common.site")}>
            <StudioCard>
              <Fact label={tr("common.site")}>
                <code className="font-mono text-xs">{access.site}</code>
              </Fact>
              {access.studioSettingsUrl && (
                <div className="flex items-start justify-between gap-4 p-4">
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">{tr("editor.projectSettingsInDecoStudio")}</span>
                    <p className="text-xs text-muted-foreground">{tr("editor.otherSettingsCanBeChangedIn")}</p>
                  </div>
                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => host.openLink(access.studioSettingsUrl!)}>
                    {tr("common.open")}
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
  const phone = usePill() !== null;
  if (opensSiteData())
    return (
      <>
        <SectionHeader title={tr("common.settings")} description={null} views={<SettingsViews value="data" />} />
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-2xl px-4 py-6">
            <SiteDataSkeleton />
          </div>
        </div>
      </>
    );
  const field = (label: string, hint: string) => (
    <div className="flex flex-col gap-2 p-4">
      <Label>{label}</Label>
      <Skeleton className="h-9 rounded-[var(--studio-control-radius,var(--radius-md))]" />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
  return (
    <>
      <SectionHeader title={tr("common.settings")} description={<span className="max-sm:hidden">{tr("editor.settingsDescription")}</span>} views={<SettingsViews value="general" />} actions={<DraftBarSkeleton />} />
      <div className="min-h-0 flex-1 overflow-auto" aria-busy>
        <div className="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-6">
          <SettingsSection
            title={tr("common.preview")}
            description={tr("editor.keptByDecoEditorForThis")}
            actions={
              <Button size="sm" className={cn(phone && "hidden")} disabled>
                {tr("common.save")}
              </Button>
            }
          >
            <StudioCard>
              {field(tr("editor.previewServer"), tr("editor.yourSitesAddressWhereTheEditor"))}
              <div className="flex items-start justify-between gap-4 p-4">
                <div className="flex flex-col gap-1">
                  <Label>{tr("editor.instantPreviewExperimental")}</Label>
                  <p className="text-xs text-muted-foreground">{tr("editor.refreshEditsInPlaceWithoutWaiting")}</p>
                </div>
                <Switch disabled />
              </div>
              {field(tr("editor.productionAddress"), tr("editor.whereDraftsPreviewWhenNoPreview"))}
            </StudioCard>
          </SettingsSection>
          <SettingsSection title={tr("common.site")}>
            <StudioCard>
              <Fact label={tr("common.site")}>
                <Skeleton className="inline-block h-3 w-16 align-middle" />
              </Fact>
              <div className="flex items-start justify-between gap-4 p-4">
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium">{tr("editor.projectSettingsInDecoStudio")}</span>
                  <p className="text-xs text-muted-foreground">{tr("editor.otherSettingsCanBeChangedIn")}</p>
                </div>
                <Button size="sm" variant="outline" className="shrink-0" disabled>
                  {tr("common.open")}
                </Button>
              </div>
            </StudioCard>
          </SettingsSection>
        </div>
      </div>
    </>
  );
}
