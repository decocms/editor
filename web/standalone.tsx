// editor.decocms.com: sign in with deco Studio. The layout: a nav rail (the org + site switcher on top, the site's
// sections as icons with small labels, the account menu below) and the main panel. URL: /:org/:site/:section.
import { Empty } from "./editor/empty";
import { cmsClient, toolAnswer, type CmsToolName } from "./editor/cms";
import { storedDraft } from "./editor/store";
import { applyTheme, followSystemTheme, type Theme } from "./theme";
// The theme picked in the sidebar, else the system's.
const THEME_KEY = "editor.theme";
let stopSystemTheme: (() => void) | null = null;
{
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "light" || saved === "dark") applyTheme(saved);
  else stopSystemTheme = followSystemTheme();
}
function setThemeChoice(theme: Theme) {
  stopSystemTheme?.();
  stopSystemTheme = null;
  localStorage.setItem(THEME_KEY, theme);
  applyTheme(theme);
}
import { Avatar } from "@decocms/ui/components/avatar.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@decocms/ui/components/dropdown-menu.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Popover, PopoverContent, PopoverTrigger } from "@decocms/ui/components/popover.tsx";
import { Calendar, Check, Edit03, Globe01, Plus, UploadCloud01, LogOut01, Menu01, Moon01, SearchSm, Sun } from "@untitledui/icons";
import { toast } from "sonner";
import { CreateDialog, type CreateKind } from "./create-dialog";
import { OneToaster } from "./editor/toaster";
import { useEffect, useState, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { pageTitle } from "./title";
import { Home } from "./landing/home";
import { Wizard } from "./landing/wizard";
import { readOnboarding, rememberRecent } from "./landing/logic";
import { sectionOf, SECTIONS, SectionSkeleton, SectionView, SiteEditor, type Host, type Section, type SiteAccess, type SiteSettings } from "./editor";

interface Org {
  id: string;
  slug: string;
  name: string;
  logo?: string | null;
}

interface Me {
  email: string;
  name: string | null;
  organizations: Org[];
}

interface SiteItem {
  id: string;
  title: string;
  icon: string | null;
  /** The site slug; null for a project that has none yet (known by `id`: it gets one when opened, `openSite`). */
  site: string | null;
  /** The production address, when the project's settings name one. */
  url?: string | null;
  /** When Studio last changed the project. */
  updatedAt?: string | null;
}

/**
 * Opens `s` in the editor at `section`. A project with no site slug gets one first (saved in Studio, then the URL uses
 * it); when Studio refuses (e.g. no permission to update the project), a toast says so and nothing opens.
 */
async function openSite(org: string, s: SiteItem, go: (path: string) => void, section: string = "editor") {
  if (s.site) return go(`/${org}/${s.site}/${section}`);
  try {
    const { site } = await postJson<{ site: SiteItem }>(`/api/${encodeURIComponent(org)}/projects/${encodeURIComponent(s.id)}/site`, {}, "open this site");
    addSite(org, site);
    go(`/${org}/${site.site}/${section}`);
  } catch (e) {
    toast.error(`Couldn't open ${s.title}`, { description: e instanceof Error ? e.message : String(e) });
  }
}

/** POST JSON to this app's API; the answer, or an Error with Studio's message. */
async function postJson<T>(path: string, body: unknown, what: string): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (r.status === 401) {
    login();
    throw new Error("Your session expired.");
  }
  if (!r.ok) {
    const b = (await r.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message || (r.status === 403 ? `You do not have permission to ${what}.` : `Could not ${what} (HTTP ${r.status}).`));
  }
  return (await r.json()) as T;
}

/** A fetch answer as an Error with a person-readable message. */
async function failure(r: Response, what: string): Promise<Error> {
  if (r.status === 401) return new Error("unauthenticated");
  if (r.status === 403) return new Error(`You do not have permission to ${what}.`);
  if (r.status === 404) return new Error("Site not found in this organization.");
  const body = (await r.json().catch(() => null)) as {
    message?: string;
    /** A tool's error (`POST /api/:org/:site/tools/:name`). */
    structuredContent?: { error?: string };
  } | null;
  return new Error(body?.message || body?.structuredContent?.error || `Could not ${what} (HTTP ${r.status}).`);
}

const base = (org: string, site: string) => `/api/${encodeURIComponent(org)}/${encodeURIComponent(site)}`;

// The first reads of a site page start with the page's script, beside /api/me, instead of after it answers (each is a
// Studio round trip). Each one is used once, by the first caller of that URL (or tool call).
const ahead = new Map<string, Promise<Response>>();
const getOnce = (url: string) => {
  const p = ahead.get(url);
  ahead.delete(url);
  return p ?? fetch(url);
};
/** A CMS tool (src/cms/tools.ts), the same as inside an MCP host: `POST /api/:org/:site/tools/:name`. */
const postTool = (org: string, site: string, tool: CmsToolName, args: Record<string, unknown>) =>
  fetch(`${base(org, site)}/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
const toolKey = (org: string, site: string, tool: CmsToolName, args: Record<string, unknown>) => `tool:${org}/${site}:${tool}:${JSON.stringify(args)}`;
/** Read tools started ahead are taken once; writes always go out. */
const toolOnce = (org: string, site: string, tool: CmsToolName, args: Record<string, unknown>) => {
  const key = toolKey(org, site, tool, args);
  const p = ahead.get(key);
  ahead.delete(key);
  return p ?? postTool(org, site, tool, args);
};
/** The site of this page (`/:org/:site/...`), when the path names one. */
const pageSite = (() => {
  const [, org, site] = location.pathname.split("/");
  const slug = /^[a-z0-9][a-z0-9-]{0,62}$/i;
  return org && site && slug.test(org) && slug.test(site) ? { org, site } : null;
})();
// The draft used last on the site: it is read too (the draft, and its boot batch below, once `host` exists), so the
// editor does not wait for access before it starts them.
const pageDraft = pageSite ? storedDraft(pageSite.org, pageSite.site) : null;
if (pageSite) {
  const { org, site } = pageSite;
  const access = fetch(`${base(org, site)}/access`);
  ahead.set(`${base(org, site)}/access`, access);
  const reads: Array<[CmsToolName, Record<string, unknown>]> = [["list_drafts", {}]];
  if (pageDraft) reads.push(["get_draft", { draft: pageDraft }]);
  for (const [tool, args] of reads) ahead.set(toolKey(org, site, tool, args), postTool(org, site, tool, args));
  for (const p of ahead.values()) p.catch(() => {});
}

const host: Host = {
  kind: "standalone",
  async access(org, site) {
    const r = await getOnce(`${base(org, site)}/access`);
    if (!r.ok) throw await failure(r, "open this site");
    return r.json();
  },
  async saveSettings(org, site, patch) {
    const r = await postTool(org, site, "update_site_settings", patch);
    if (!r.ok) throw await failure(r, "change the settings of this site");
    return ((await r.json()) as { structuredContent: { settings: SiteSettings } }).structuredContent.settings;
  },
  cms: (org, site) => async (tool, args) => {
    const r = await toolOnce(org, site, tool, args);
    if (r.status === 401) login();
    return toolAnswer((await r.json().catch(() => null)) ?? { isError: true, structuredContent: { status: r.status, error: `HTTP ${r.status}` } });
  },
  monitor: (org, site) => async (path, query) => {
    const r = await fetch(`${base(org, site)}/monitor/${path}?${new URLSearchParams(query)}`);
    if (r.status === 401) login();
    return { status: r.status, body: await r.json().catch(() => null) };
  },
  openLink: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
  hosting: (org, site) => async (method, path, body, query) => {
    const q = query ? new URLSearchParams(query) : null;
    const r = await fetch(`${base(org, site)}/hosting/${path}${q?.size ? `?${q}` : ""}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401) login();
    return { status: r.status, body: await r.json().catch(() => null) };
  },
  assets: (org, site) => {
    const url = (q: Record<string, string | null | undefined>) => {
      const p = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1]));
      return `${base(org, site)}/assets${p.size ? `?${p}` : ""}`;
    };
    const json = async <T,>(r: Response): Promise<T> => {
      if (r.status === 401) login();
      const b = (await r.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      if (!r.ok) throw new Error(b.message || b.error || `HTTP ${r.status}`);
      return b as T;
    };
    return {
      list: async ({ cursor, search }) => json(await fetch(url({ cursor, search }))),
      upload: async (file, replace) =>
        json(
          await fetch(url({ filename: file.name, replace }), {
            method: "POST",
            headers: {
              "content-type": file.type || "application/octet-stream",
            },
            body: file,
          }),
        ),
      remove: async (key) => void (await json(await fetch(url({ key }), { method: "DELETE" }))),
    };
  },
};

const login = () => location.assign(`/auth/studio/start?next=${encodeURIComponent(location.pathname)}`);
const logout = () => fetch("/auth/logout", { method: "POST" }).then(() => location.assign("/"));

interface Route {
  org: string | null;
  site: string | null;
  section: Section;
}

function readRoute(): Route {
  const [org, site, section] = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  return {
    org: org ?? null,
    site: site ?? null,
    section: sectionOf(section),
  };
}

function useRoute(): [Route, (path: string) => void] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  const go = (path: string) => {
    if (path !== location.pathname) history.pushState(null, "", path);
    setRoute(readRoute());
  };
  return [route, go];
}

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [route, go] = useRoute();
  useEffect(() => {
    fetch("/api/me").then(
      async (r) => setMe(r.ok ? await r.json() : null),
      () => setMe(null),
    );
  }, []);
  if (me === undefined) return <div className="h-dvh bg-sidebar" />;
  if (me === null) return <SignIn />;
  return (
    <TooltipProvider delayDuration={300}>
      <Shell me={me} route={route} go={go} onOrg={(org) => setMe({ ...me, organizations: [...me.organizations.filter((o) => o.id !== org.id), org] })} />
      <OneToaster />
    </TooltipProvider>
  );
}

function SignIn() {
  return (
    <div className="flex h-dvh items-center justify-center bg-sidebar p-4">
      <div className="flex w-full max-w-sm flex-col items-center gap-6 rounded-2xl border border-border bg-background p-8 text-center shadow-sm">
        <div className="flex size-12 items-center justify-center rounded-xl bg-brand text-brand-foreground">
          <Globe01 size={24} />
        </div>
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold text-foreground">deco Editor</h1>
          <p className="text-sm text-muted-foreground">O cara que te ajuda a fazer sites na deco.</p>
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">CMS + Monitoring</p>
        </div>
        <Button className="w-full" onClick={login}>
          Sign in with deco Studio
        </Button>
      </div>
    </div>
  );
}

/** Opens the "New organization" dialog, or "New site" in an org. */
type OnCreate = (kind: CreateKind, org?: string | null) => void;

function Shell({ me, route, go, onOrg }: { me: Me; route: Route; go(path: string): void; onOrg(org: Org): void }) {
  const [menuOpen, setMenuOpen] = useState(false); // the rail drawer on narrow screens
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [creating, setCreating] = useState<{ kind: CreateKind; org: string | null } | null>(null);
  const onCreate: OnCreate = (kind, org = route.org) => {
    setSwitcherOpen(false);
    setCreating({ kind, org: org ?? null });
  };
  const createOrg = async (name: string) => {
    const { organization } = await postJson<{ organization: Org }>("/api/orgs", { name }, "create an organization");
    onOrg(organization);
    toast.success(`Created ${organization.name}`);
    return organization;
  };
  const createSite = async (org: string, name: string) => {
    const { site } = await postJson<{ site: SiteItem }>(`/api/${encodeURIComponent(org)}/sites`, { name }, "create a site");
    addSite(org, site);
    toast.success(`Created ${site.title}`);
    return site;
  };
  const createIt = async (name: string) => {
    if (creating?.kind === "org") {
      const organization = await createOrg(name);
      go(`/${organization.slug}`);
      return;
    }
    const org = creating?.org;
    if (!org) throw new Error("Pick an organization first.");
    const site = await createSite(org, name);
    go(`/${org}/${site.site}/editor`);
  };
  const sites = useSites(route.org);
  const orgName = me.organizations.find((o) => o.slug === route.org)?.name;
  const siteName = sites.items?.find((s) => s.site === route.site)?.title;
  useEffect(() => {
    document.title = pageTitle(route, { org: orgName, site: siteName });
  }, [route.org, route.site, route.section, orgName, siteName]);
  // The home's "Recent": the sites opened in this browser.
  useEffect(() => {
    if (route.org && route.site) rememberRecent({ org: route.org, site: route.site, title: siteName ?? route.site, at: Date.now() });
  }, [route.org, route.site, siteName]);
  const nav = (path: string) => {
    setMenuOpen(false);
    go(path);
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // At "/" the home's own search takes ⌘K.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && location.pathname !== "/") {
        e.preventDefault();
        setSwitcherOpen((o) => !o);
      }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
  const dialog = (
    <CreateDialog
      kind={creating?.kind ?? "site"}
      open={creating !== null}
      onOpenChange={(o) => !o && setCreating(null)}
      where={me.organizations.find((o) => o.slug === creating?.org)?.name ?? creating?.org ?? undefined}
      create={createIt}
    />
  );
  // "/": the first-run wizard (no organization yet, or one in progress), else the home.
  if (!route.org) {
    const onboarding = readOnboarding();
    const account = <AccountMenu me={me} side="bottom" />;
    if (me.organizations.length === 0 || (onboarding && me.organizations.some((o) => o.slug === onboarding.org)))
      return <Wizard orgs={me.organizations} account={account} loadSites={loadSites} createOrg={createOrg} createSite={createSite} go={go} />;
    return (
      <>
        <Home
          me={me}
          account={account}
          onCreate={(kind, org) => onCreate(kind, org ?? null)}
          api={{ go, loadSites, openSite: (org, s) => void openSite(org, s as SiteItem, go) }}
        />
        {dialog}
      </>
    );
  }
  return (
    <div className="flex h-dvh overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className={cn("fixed inset-0 z-40 bg-black/30 md:hidden", menuOpen ? "block" : "hidden")} onClick={() => setMenuOpen(false)} />
      <div
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex bg-sidebar transition-transform md:static md:translate-x-0",
          menuOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <Rail me={me} route={route} sites={sites} go={nav} switcherOpen={switcherOpen} onSwitcherOpen={setSwitcherOpen} onCreate={onCreate} />
      </div>
      <main className="flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:hidden">
          <Button variant="ghost" size="icon-sm" aria-label="Open the menu" onClick={() => setMenuOpen(true)}>
            <Menu01 size={18} />
          </Button>
          <span className="truncate text-sm font-medium">{sites.items?.find((s) => s.site === route.site)?.title ?? "deco Editor"}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background md:rounded-xl md:border md:border-border md:shadow-xs">
          {route.org && route.site ? (
            <SitePage key={`${route.org}/${route.site}`} org={route.org} site={route.site} section={route.section} go={go} person={me.email} />
          ) : me.organizations.length === 0 ? (
            <Empty
              kind="none"
              title="No organizations"
              body="You are not in any organization in deco Studio yet. Create one to start a site."
              actions={[{ label: "New organization", primary: true, onClick: () => onCreate("org") }]}
            />
          ) : (
            <OrgHome me={me} org={route.org} sites={sites} go={go} onSwitch={() => setSwitcherOpen(true)} onCreate={onCreate} />
          )}
        </div>
      </main>
      {dialog}
    </div>
  );
}

const host_ = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const ago = (iso: string): string | null => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31536e6], ["month", 2592e6], ["day", 864e5], ["hour", 36e5], ["minute", 6e4]];
  const d = t - Date.now();
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [u, ms] of units) if (Math.abs(d) >= ms) return rtf.format(Math.round(d / ms), u);
  return "just now";
};

/** The organization's home, when no site is open: its sites as cards, with a search when there are many. */
function OrgHome({ me, org, sites, go, onSwitch, onCreate }: { me: Me; org: string | null; sites: Sites; go(path: string): void; onSwitch(): void; onCreate: OnCreate }) {
  const [query, setQuery] = useState("");
  const statuses = useStatuses(org, sites.items);
  const o = me.organizations.find((x) => x.slug === org);
  const name = o?.name ?? org;
  if (sites.items?.length === 0)
    return (
      <Empty
        kind="none"
        title={`No sites in ${name}`}
        body="This organization has no site yet. Create one, or pick another organization."
        actions={[
          { label: "New site", primary: true, onClick: () => onCreate("site", org) },
          { label: "Switch organization", onClick: onSwitch },
        ]}
      />
    );
  if (sites.error) return <Empty kind="error" title="Couldn't load the sites" body={sites.error} actions={[{ label: "Retry", primary: true, onClick: () => location.reload() }]} />;
  const q = query.trim().toLowerCase();
  // Most recent activity first (the publish or the newest draft; Studio's update time until the status answers).
  const activity = (x: SiteItem) => Date.parse((x.site && statuses?.get(x.site)?.activityAt) ?? x.updatedAt ?? "") || 0;
  const list = (sites.items ?? [])
    .filter((s) => !q || s.title.toLowerCase().includes(q) || !!s.site?.includes(q) || !!s.url?.toLowerCase().includes(q))
    .sort((a, b) => activity(b) - activity(a));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-10 md:py-16">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex items-center gap-3">
            <Avatar url={o?.logo ?? undefined} fallback={name ?? "?"} size="md" className="shrink-0" />
            <div className="flex flex-col">
              <h1 className="text-xl font-semibold text-foreground">{name}</h1>
              <p className="text-sm text-muted-foreground">
                {sites.items ? `${sites.items.length} ${sites.items.length === 1 ? "site" : "sites"} · pick one to preview and edit` : "Loading sites…"}
              </p>
            </div>
          </div>
          {(sites.items?.length ?? 0) > 6 && (
            <label className="flex h-9 w-full items-center gap-2 rounded-lg border border-border bg-background px-3 focus-within:ring-2 focus-within:ring-ring/30 sm:w-64">
              <SearchSm size={16} className="shrink-0 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search sites"
                aria-label="Search sites"
                className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </label>
          )}
        </div>
        <NewProjectBar orgName={name ?? ""} onClick={() => onCreate("site", org)} />
        {sites.items && list.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">No sites match “{query}”.</p>
        ) : !sites.items ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <SiteCardSkeleton key={i} />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((x) => (
              <SiteCard key={x.id} org={org!} site={x} status={x.site ? statuses?.get(x.site) : undefined} loading={!statuses && !!x.site} go={go} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The org page's "New project": the existing create-site dialog, in this org. */
function NewProjectBar({ orgName, onClick }: { orgName: string; onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border bg-background px-4 py-3 text-left transition-colors hover:border-foreground/25 hover:bg-accent/40 focus-ring"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
        <Plus size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium text-foreground">New project</span>
        <span className="truncate text-xs text-muted-foreground">A new site in {orgName}: name it, then connect its repository.</span>
      </span>
      <span className="hidden shrink-0 sm:block">
        <Button size="sm" asChild>
          <span>Create</span>
        </Button>
      </span>
    </button>
  );
}

/** A site's state on the org home (src/site-status.ts). */
/** An author, named from the org's members (never a raw user id). */
interface Person {
  name: string | null;
  email: string | null;
  image: string | null;
}

interface SiteStatus {
  site: string;
  draft: { changes: number; by: Person[] } | null;
  published: { at: string | null; by: Person | null } | null;
  health: { level: "ok" | "warn" | "bad"; availability: number; p95Ms: number | null; requests: number } | null;
  next: { name: string; at: string } | null;
  activityAt: string | null;
}

const statusCache = new Map<string, Map<string, SiteStatus>>();
/** The sites' state, read after the cards show (null until it answers; empty when it fails: the cards stay plain). */
function useStatuses(org: string | null, items: SiteItem[] | undefined): Map<string, SiteStatus> | null {
  // Only projects with a site slug have a state; the rest stay plain until opened.
  const slugs = items?.flatMap((s) => (s.site ? [s.site] : []));
  const key = org && slugs?.length ? `${org}:${slugs.join(",")}` : null;
  const [state, setState] = useState<{ key: string; map: Map<string, SiteStatus> } | null>(null);
  useEffect(() => {
    if (!key || !org || !slugs) return;
    const cached = statusCache.get(key);
    if (cached) return setState({ key, map: cached });
    let live = true;
    const chunks: string[][] = [];
    for (let i = 0; i < slugs.length; i += 60) chunks.push(slugs.slice(i, i + 60));
    Promise.all(
      chunks.map((c) =>
        fetch(`/api/${encodeURIComponent(org)}/sites/status?sites=${c.join(",")}`)
          .then((r) => (r.ok ? (r.json() as Promise<{ statuses: SiteStatus[] }>) : { statuses: [] }))
          .catch(() => ({ statuses: [] as SiteStatus[] })),
      ),
    ).then((answers) => {
      const map = new Map(answers.flatMap((a) => a.statuses.map((s) => [s.site, s] as const)));
      statusCache.set(key, map);
      if (live) setState({ key, map });
    });
    return () => {
      live = false;
    };
  }, [key]);
  return state?.key === key ? state.map : null;
}

/** A person's name, else their email. */
const who = (p: Person) => p.name ?? p.email ?? "";
const when = (iso: string) => {
  const d = new Date(iso);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  return d.toLocaleString(undefined, { weekday: days < 7 ? "short" : undefined, day: days < 7 ? undefined : "numeric", month: days < 7 ? undefined : "short", hour: "2-digit", minute: "2-digit" });
};
const HEALTH_DOT = { ok: "bg-success", warn: "bg-warning", bad: "bg-destructive animate-pulse" } as const;

function Chip({ icon, children, className }: { icon: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex h-5 min-w-0 items-center gap-2 text-xs leading-none text-muted-foreground", className)}>
      <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
      <span className="flex min-w-0 flex-1 items-center gap-1 whitespace-nowrap">{children}</span>
    </div>
  );
}

const SITE_CARD = "rounded-xl border border-border bg-background shadow-xs";
const SITE_CARD_BODY = "flex flex-col gap-3.5 p-4";

/** A site card while the sites load: the avatar, name and address, and the state lines, in the card's own box. */
function SiteCardSkeleton() {
  return (
    <div className={SITE_CARD} aria-hidden>
      <div className={SITE_CARD_BODY}>
        <div className="flex min-w-0 items-center gap-3">
          <Skeleton className="size-10 shrink-0 rounded-xl" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-20" />
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          {["w-4/5", "w-3/5", "w-1/2"].map((w) => (
            <div key={w} className="flex h-5 items-center">
              <Skeleton className={cn("h-3", w)} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A site on the org home: name and address, then its state (draft, last publish, health, next campaign). */
function SiteCard({
  org,
  site: s,
  status,
  loading,
  go,
}: {
  org: string;
  site: SiteItem;
  status: SiteStatus | undefined;
  loading: boolean;
  go(path: string): void;
}) {
  const h = status?.health;
  return (
    <div className={cn(SITE_CARD, "group relative transition-all focus-within:border-foreground/20 hover:-translate-y-px hover:border-foreground/20 hover:shadow-sm motion-reduce:transition-none motion-reduce:hover:translate-y-0")}>
      <a
        href={s.site ? `/${org}/${s.site}/editor` : `/${org}`}
        onClick={(e) => {
          if (s.site && (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0)) return;
          e.preventDefault();
          void openSite(org, s, go);
        }}
        className={cn(SITE_CARD_BODY, "rounded-xl focus-ring")}
      >
        <div className="flex min-w-0 items-center gap-3">
          <Avatar url={s.icon ?? undefined} fallback={s.title} size="base" className="shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2">
              <span className="truncate font-medium text-foreground">{s.title}</span>
              {h && (
                <span
                  className={cn("size-2 shrink-0 rounded-full", HEALTH_DOT[h.level])}
                  title={`${(h.availability * 100).toFixed(2)}% without 5xx${h.p95Ms != null ? ` · p95 ${Math.round(h.p95Ms)} ms` : ""} (24 h)`}
                />
              )}
            </span>
            <span className="truncate text-xs text-muted-foreground">{s.url ? host_(s.url) : (s.site ?? "")}</span>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          {loading ? (
            <>
              <Skeleton className="h-3.5 w-4/5" />
              <Skeleton className="h-3.5 w-3/5" />
            </>
          ) : (
            <>
              {status?.draft && status.draft.changes > 0 && (
                <Chip icon={<Edit03 size={13} />} className="text-foreground">
                  <span className="shrink-0 rounded bg-warning/15 px-1.5 py-1 font-medium text-warning-foreground dark:text-warning">
                    {status.draft.changes} unpublished {status.draft.changes === 1 ? "change" : "changes"}
                  </span>
                  {status.draft.by.length > 0 && <span className="min-w-0 truncate text-muted-foreground">· {status.draft.by.map(who).join(", ")}</span>}
                </Chip>
              )}
              {status?.published?.at ? (
                <Chip icon={<UploadCloud01 size={13} />}>
                  <span className="shrink-0">Published {ago(status.published.at)}</span>
                  {status.published.by && (
                    <>
                      <span className="shrink-0">by</span>
                      <Avatar shape="circle" url={status.published.by.image ?? undefined} fallback={who(status.published.by)} size="2xs" className="shrink-0" />
                      <span className="min-w-0 truncate">{who(status.published.by)}</span>
                    </>
                  )}
                </Chip>
              ) : (
                status && <Chip icon={<UploadCloud01 size={13} />}>Not published yet</Chip>
              )}
              {h && (
                <Chip icon={<span className={cn("size-2 rounded-full", HEALTH_DOT[h.level])} />}>
                  <span className="truncate">
                    {(h.availability * 100).toFixed(h.availability >= 0.9995 ? 2 : 1)}% ok{h.p95Ms != null && ` · p95 ${Math.round(h.p95Ms)} ms`} · 24 h
                  </span>
                </Chip>
              )}
              {status?.next && (
                <Chip icon={<Calendar size={13} />}>
                  <span className="truncate">
                    Next: {when(status.next.at)} · {status.next.name}
                  </span>
                </Chip>
              )}
            </>
          )}
        </div>
      </a>
    </div>
  );
}

/** A rail item: a big icon with a small label under it. */
function RailItem({ label, icon, active, href, onClick, tooltip }: { label: string; icon: ReactNode; active?: boolean; href: string; onClick(): void; tooltip?: string }) {
  const el = (
    <a
      href={href}
      aria-current={active ? "page" : undefined}
      onClick={(e) => {
        e.preventDefault();
        onClick();
      }}
      className={cn(
        "flex w-full shrink-0 flex-col items-center gap-1 rounded-lg px-0.5 py-1.5 transition-colors",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground",
      )}
    >
      <span className={cn("flex h-8 w-10 items-center justify-center", active && "text-foreground")}>
        {icon}
      </span>
      <span className={cn("w-full truncate text-center text-[10px] leading-tight", active && "font-medium")}>{label}</span>
    </a>
  );
  if (!tooltip) return el;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{el}</TooltipTrigger>
      <TooltipContent side="right">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

/** The nav rail: the site avatar (org + site switcher) on top, the site's sections, and the account menu below. */
function Rail({
  me,
  route,
  sites,
  go,
  switcherOpen,
  onSwitcherOpen,
  onCreate,
}: {
  me: Me;
  route: Route;
  sites: Sites;
  go(path: string): void;
  switcherOpen: boolean;
  onSwitcherOpen(open: boolean): void;
  onCreate: OnCreate;
}) {
  return (
    <aside className="flex w-[72px] shrink-0 flex-col items-center">
      <div className="flex shrink-0 justify-center pt-3 pb-2">
        <Switcher me={me} route={route} sites={sites} go={go} open={switcherOpen} onOpen={onSwitcherOpen} onCreate={onCreate} />
      </div>
      <nav
        aria-label={route.site ? "Site" : "Sites"}
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-x-hidden overflow-y-auto px-1 pt-1 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {route.site ? (
          SECTIONS.map((s) => (
            <Fragment key={s.id}>
              {s.id === "monitoring" && <div role="separator" className="my-1.5 h-px w-8 shrink-0 bg-border" />}
              <RailItem
                label={s.label}
                active={s.id === route.section}
                href={`/${route.org}/${route.site}/${s.id}`}
                onClick={() => go(`/${route.org}/${route.site}/${s.id}`)}
                icon={<s.icon size={20} />}
              />
            </Fragment>
          ))
        ) : null}
      </nav>
      <div className="flex shrink-0 justify-center pt-2 pb-3">
        <AccountMenu me={me} side="right" />
      </div>
    </aside>
  );
}

/** The account menu: who is signed in, the theme, sign out. */
function AccountMenu({ me, side }: { me: Me; side: "right" | "bottom" }) {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"));
  const flipTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setThemeChoice(next);
    setTheme(next);
  };
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button className="flex size-9 items-center justify-center rounded-full focus-ring" aria-label="Account">
              <Avatar shape="circle" fallback={me.name || me.email} size="sm" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side={side}>{me.name || me.email}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side={side} align="end" className="w-56">
        <DropdownMenuLabel className="flex flex-col">
          <span className="truncate text-sm font-medium">{me.name || me.email}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">{me.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={(e) => {
            e.preventDefault();
            flipTheme();
          }}
        >
          {theme === "dark" ? <Sun size={16} /> : <Moon01 size={16} />} {theme === "dark" ? "Light theme" : "Dark theme"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={logout}>
          <LogOut01 size={16} /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The org + site switcher: the site's avatar (the org's when no site is open), with org / site in a tooltip. Opens a
 * popover with a search, the organizations on the left and the sites of the highlighted one on the right. Keys: ↑/↓
 * move, ←/→/Tab switch columns, Enter picks, Esc closes; ⌘K opens it from anywhere.
 */
function Switcher({ me, route, sites, go, open, onOpen, onCreate }: { me: Me; route: Route; sites: Sites; go(path: string): void; open: boolean; onOpen(open: boolean): void; onCreate: OnCreate }) {
  const org = me.organizations.find((o) => o.slug === route.org);
  const current = sites.items?.find((s) => s.site === route.site);
  const orgName = org?.name ?? route.org ?? "Organization";
  const siteName = current?.title ?? (route.site || "Select a site");
  return (
    <Popover open={open} onOpenChange={onOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`${orgName} / ${siteName}, switch organization or site`}
              className="flex size-11 items-center justify-center rounded-xl transition-colors hover:bg-sidebar-accent focus-ring data-[state=open]:bg-sidebar-accent"
            >
              {current ? (
                <Avatar url={current.icon ?? undefined} fallback={current.title} size="sm" className="rounded-lg" />
              ) : (
                <Avatar url={org?.logo ?? undefined} fallback={orgName} size="sm" className="rounded-lg" />
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">
          {orgName} / {siteName}
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="start" side="right" className="w-[min(560px,calc(100vw-1rem))] p-0">
        {open && <SwitcherPanel me={me} route={route} go={go} close={() => onOpen(false)} onCreate={onCreate} />}
      </PopoverContent>
    </Popover>
  );
}

function SwitcherPanel({ me, route, go, close, onCreate }: { me: Me; route: Route; go(path: string): void; close(): void; onCreate: OnCreate }) {
  const [query, setQuery] = useState("");
  const [col, setCol] = useState<"org" | "site">(route.site ? "site" : "org");
  const [hoverOrg, setHoverOrg] = useState(route.org ?? me.organizations[0]?.slug ?? null);
  const [siteIdx, setSiteIdx] = useState(-1);
  const q = query.trim().toLowerCase();
  const orgs = me.organizations.filter((o) => !q || o.name.toLowerCase().includes(q) || o.slug.includes(q) || o.slug === hoverOrg);
  const activeOrg = orgs.some((o) => o.slug === hoverOrg) ? hoverOrg : (orgs[0]?.slug ?? null);
  const orgSites = useSites(activeOrg);
  const orgMatches = !!q && !!me.organizations.find((o) => o.slug === activeOrg)?.name.toLowerCase().includes(q);
  const list = (orgSites.items ?? []).filter((s) => !q || orgMatches || s.title.toLowerCase().includes(q) || !!s.site?.includes(q));
  // The current site starts highlighted.
  const si = siteIdx >= 0 ? Math.min(siteIdx, list.length - 1) : Math.max(0, list.findIndex((s) => activeOrg === route.org && s.site === route.site));
  const oi = Math.max(0, orgs.findIndex((o) => o.slug === activeOrg));
  const pick = (orgSlug: string, site: SiteItem | null) => {
    close();
    if (site) void openSite(orgSlug, site, go, route.site ? route.section : "editor");
    else go(`/${orgSlug}`);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      if (col === "org" && orgs.length) {
        setHoverOrg(orgs[(oi + d + orgs.length) % orgs.length]!.slug);
        setSiteIdx(-1);
      } else if (list.length) setSiteIdx((si + d + list.length) % list.length);
    } else if (e.key === "ArrowRight" && col === "org") {
      e.preventDefault();
      setCol("site");
    } else if (e.key === "ArrowLeft" && col === "site") {
      e.preventDefault();
      setCol("org");
    } else if (e.key === "Tab") {
      e.preventDefault();
      setCol((c) => (c === "org" ? "site" : "org"));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!activeOrg) return;
      if (col === "org") {
        if (list.length) setCol("site");
        else pick(activeOrg, null);
      } else if (list[si]) pick(activeOrg, list[si]!);
    }
  };
  const opt = (hl: boolean, cur: boolean) =>
    cn(
      "flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors",
      hl ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/60",
      cur && "font-medium",
    );
  return (
    <div className="flex flex-col" onKeyDown={onKey}>
      <div className="flex items-center gap-2 border-b border-border px-3">
        <SearchSm size={16} className="shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSiteIdx(-1);
          }}
          placeholder="Find an organization or site…"
          aria-label="Find an organization or site"
          className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <kbd className="text-2xs text-muted-foreground">Esc</kbd>
      </div>
      <div className="grid h-72 grid-cols-2">
        <div role="listbox" aria-label="Organizations" className={cn("flex flex-col gap-0.5 overflow-y-auto border-r border-border p-1.5", col === "org" && "bg-muted/30")}>
          <p className="px-2 pt-1 pb-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">Organizations</p>
          {orgs.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">No matches</p>
          ) : (
            orgs.map((o) => (
              <button
                key={o.id}
                role="option"
                aria-selected={o.slug === activeOrg}
                className={opt(o.slug === activeOrg, o.slug === route.org)}
                onMouseEnter={() => {
                  setHoverOrg(o.slug);
                  setSiteIdx(-1);
                }}
                onClick={() => pick(o.slug, null)}
              >
                <Avatar url={o.logo ?? undefined} fallback={o.name} size="xs" className="shrink-0 rounded-md" />
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                {o.slug === route.org && <Check size={14} className="shrink-0" />}
              </button>
            ))
          )}
          <button className={cn(opt(false, false), "mt-auto text-muted-foreground")} onClick={() => onCreate("org")}>
            <Plus size={14} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">New organization</span>
          </button>
        </div>
        <div role="listbox" aria-label="Sites" className={cn("flex flex-col gap-0.5 overflow-y-auto p-1.5", col === "site" && "bg-muted/30")}>
          <p className="truncate px-2 pt-1 pb-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            Sites{activeOrg ? ` in ${me.organizations.find((o) => o.slug === activeOrg)?.name ?? activeOrg}` : ""}
          </p>
          {orgSites.error ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">{orgSites.error}</p>
          ) : !orgSites.items && activeOrg ? (
            [0, 1, 2].map((i) => <Skeleton key={i} className="mx-2 my-1 h-6" />)
          ) : list.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">{orgSites.items?.length ? "No matching sites" : "No sites in this organization yet."}</p>
          ) : (
            list.map((s, i) => (
              <button
                key={s.id}
                role="option"
                aria-selected={col === "site" && i === si}
                className={opt(col === "site" && i === si, activeOrg === route.org && s.site === route.site)}
                onMouseEnter={() => {
                  setCol("site");
                  setSiteIdx(i);
                }}
                onClick={() => pick(activeOrg!, s)}
              >
                <SiteIcon site={s} />
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                {activeOrg === route.org && s.site === route.site && <Check size={14} className="shrink-0" />}
              </button>
            ))
          )}
          {activeOrg && (
            <button className={cn(opt(false, false), "mt-auto text-muted-foreground")} onClick={() => onCreate("site", activeOrg)}>
              <Plus size={14} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">New site</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SiteIcon({ site }: { site: SiteItem }) {
  return <Avatar url={site.icon ?? undefined} fallback={site.title} size="xs" className="shrink-0 rounded-md" />;
}

type Sites = { org: string | null; items?: SiteItem[]; error?: string };

// Sites of each organization, kept for the page's life (the switcher reads several organizations).
const sitesCache = new Map<string, Sites>();
const sitesListeners = new Set<(org: string, s: Sites) => void>();

/** A site just created, or a project that just got its site slug: into the org's cached list, for every reader. */
function addSite(org: string, site: SiteItem) {
  const was = sitesCache.get(org);
  const next: Sites = {
    org,
    // In place when it is listed (a project that just got its site slug), else at the end.
    items: was?.items?.some((s) => s.id === site.id) ? was.items.map((s) => (s.id === site.id ? site : s)) : [...(was?.items ?? []), site],
  };
  sitesCache.set(org, next);
  for (const f of sitesListeners) f(org, next);
}

/** The org's sites, from the cache or Studio (then cached); throws with a readable message. For the home's search and the wizard. */
async function loadSites(org: string): Promise<SiteItem[]> {
  const cached = sitesCache.get(org)?.items;
  if (cached) return cached;
  const r = await fetch(`/api/${encodeURIComponent(org)}/sites`);
  if (r.status === 401) {
    login();
    throw new Error("Your session expired.");
  }
  if (!r.ok) throw new Error(r.status === 403 ? "You cannot list the projects of this organization." : `Could not load the sites (HTTP ${r.status}).`);
  const { sites } = (await r.json()) as { sites: SiteItem[] };
  if (!sitesCache.get(org)?.items) sitesCache.set(org, { org, items: sites });
  return sitesCache.get(org)!.items!;
}

function useSites(org: string | null): Sites {
  const [state, setState] = useState<Sites>(() => (org && sitesCache.get(org)) || { org: null });
  useEffect(() => {
    if (!org) return;
    const on = (o: string, s: Sites) => o === org && setState(s);
    sitesListeners.add(on);
    const cached = sitesCache.get(org);
    if (cached) {
      setState(cached);
      return () => void sitesListeners.delete(on);
    }
    let live = true;
    setState({ org });
    const done = (s: Sites) => {
      if (s.items) sitesCache.set(org, s);
      if (live) setState(s);
    };
    fetch(`/api/${encodeURIComponent(org)}/sites`).then(
      async (r) => {
        if (r.status === 401) return login();
        if (!r.ok)
          return done({
            org,
            error: r.status === 403 ? "You cannot list the projects of this organization." : `Could not load the sites (HTTP ${r.status}).`,
          });
        const out = (await r.json()) as { sites: SiteItem[] };
        done({ org, items: out.sites });
      },
      () => done({ org, error: "Could not load the sites." }),
    );
    return () => {
      live = false;
      sitesListeners.delete(on);
    };
  }, [org]);
  return state.org === org ? state : (org && sitesCache.get(org)) || { org };
}

function SitePage({ org, site, section, go, person }: { org: string; site: string; section: Section; go(path: string): void; person: string }) {
  const [state, setState] = useState<{ access?: SiteAccess; error?: string }>({});
  useEffect(() => {
    host.access(org, site).then(
      (access) => setState({ access }),
      (e: Error) => (e.message === "unauthenticated" ? login() : setState({ error: e.message })),
    );
  }, [org, site]);
  if (state.error) return <Empty kind="error" title="Couldn't open this site" body={state.error} actions={[{ label: "Retry", primary: true, onClick: () => location.reload() }]} />;
  if (!state.access)
    return <SectionSkeleton section={section} />;
  return (
    <SiteEditor access={state.access} host={host} person={person}>
      <SectionView
        access={state.access}
        host={host}
        section={section}
        onSection={(s) => go(`/${org}/${site}/${s}`)}
        onAccess={(access) => setState({ access })}
      />
    </SiteEditor>
  );
}

if (pageSite && pageDraft) cmsClient(host.cms(pageSite.org, pageSite.site), `${pageSite.org}/${pageSite.site}`).prefetchBoot(pageDraft);

createRoot(document.getElementById("root")!).render(<App />);
