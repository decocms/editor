// editor.decocms.com: sign in with deco Studio. The layout: a nav rail (the org + site switcher on top, with the
// popover of web/selector.tsx; the site's sections as icons with small labels; the account menu below) and the main
// panel. URL: /:org/:site/:section.
import { decimal, localeTag, tr, trn } from "@/i18n/use-t.ts";
import { Empty } from "./editor/empty";
import { cmsClient, httpAnswer, type CmsToolName } from "./editor/cms";
import { pathParts } from "./route";
import { AddressProvider, browserAddress } from "./editor/address";
import { LinkedDraftStrip } from "./editor/linked-draft";
import { parsePlace } from "./editor/place";
import { storedDraft } from "./editor/store";
import { chooseLocale, startBrowserLocale, useLocale } from "./i18n/locale-store";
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
import { OrgAvatar, PersonAvatar, SiteMark } from "./avatars.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@decocms/ui/components/dropdown-menu.tsx";
import { Sheet, SheetContent, SheetTitle } from "@decocms/ui/components/sheet.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@decocms/ui/components/tooltip.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Building02, Calendar, ChevronSelectorVertical, Edit03, Globe01, Plus, UploadCloud01, LogOut01, Menu01, Moon01, SearchSm, Sun } from "@untitledui/icons";
import { toast } from "sonner";
import { CreateDialog, type CreateKind } from "./create-dialog";
import { OneToaster } from "./editor/toaster";
import { watchFileDrags } from "./editor/ui/file-drop";
import { useEffect, useState, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { startEditorRum } from "./editor/rum";
import { startEditorAnalytics } from "./analytics";
import { setEditorFlowHost } from "./editor/perf";
import { pageTitle } from "./title";
import { Group, Label, Row } from "./editor/pill";
import { FocusFrame, FocusFrameSkeleton, FocusProvider, useNarrow, type PhoneSite } from "./editor/focus";
import { NO_RAIL_QUERY } from "./editor/focus-slots";
import { ASSET_MAX_BYTES } from "../src/asset-limits";
import { checkSize } from "./editor/asset-utils";
import { Home } from "./landing/home";
import { Wizard } from "./landing/wizard";
import { readOnboarding, readRecent, rememberRecent } from "./landing/logic";
import { LOADING_SELECTOR, SiteGrid, SiteSwitcher, SwitcherPopover, type SelectorApi } from "./selector";
import { Popover, PopoverContent, PopoverTrigger } from "@decocms/ui/components/popover.tsx";
import { SCHEMA_SECTIONS, sectionOf, SECTIONS, SectionSkeleton, SectionView, SiteEditor, type Host, type Section, type SiteAccess, type SiteSettings } from "./editor";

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
async function openSite(org: string, s: Pick<SiteItem, "id" | "title" | "site">, go: (path: string) => void, section: string = "editor") {
  if (s.site) return go(`/${org}/${s.site}/${section}`);
  try {
    const { site } = await postJson<{ site: SiteItem }>(`/api/${encodeURIComponent(org)}/projects/${encodeURIComponent(s.id)}/site`, {}, tr("standalone.openThisSite"));
    addSite(org, site);
    go(`/${org}/${site.site}/${section}`);
  } catch (e) {
    toast.error(tr("standalone.couldntOpen", { title: s.title }), { description: e instanceof Error ? e.message : String(e) });
  }
}

/** POST JSON to this app's API; the answer, or an Error with Studio's message. */
async function postJson<T>(path: string, body: unknown, what: string): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (r.status === 401) {
    login();
    throw new Error(tr("standalone.yourSessionExpired"));
  }
  if (!r.ok) {
    const b = (await r.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message || (r.status === 403 ? tr("standalone.youDoNotHavePermissionTo", { what }) : tr("standalone.couldNotHttp", { what, status: r.status })));
  }
  return (await r.json()) as T;
}

/** The site is not there for this account: it has no access, or there is no such site (Studio does not say which). */
class Refused extends Error {}

/** A fetch answer as an Error with a person-readable message. */
async function failure(r: Response, what: string): Promise<Error> {
  if (r.status === 401) return new Error("unauthenticated");
  if (r.status === 403) return new Refused(tr("standalone.youDoNotHavePermissionTo", { what }));
  if (r.status === 404) return new Refused(tr("standalone.siteNotFoundInThisOrganization"));
  const body = (await r.json().catch(() => null)) as {
    message?: string;
    /** A tool's error (`POST /api/:org/:site/tools/:name`). */
    structuredContent?: { error?: string };
  } | null;
  return new Error(body?.message || body?.structuredContent?.error || tr("standalone.couldNotHttp", { what, status: r.status }));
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
// A link's draft comes first: the other one would load only to be replaced.
const linkDraft = pageSite ? (parsePlace(location.search).draft ?? null) : null;
const pageDraft = linkDraft ?? (pageSite ? storedDraft(pageSite.org, pageSite.site) : null);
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
    if (!r.ok) throw await failure(r, tr("standalone.openThisSite"));
    return r.json();
  },
  async saveSettings(org, site, patch) {
    const r = await postTool(org, site, "update_site_settings", patch);
    if (!r.ok) throw await failure(r, tr("standalone.changeTheSettingsOfThisSite"));
    return ((await r.json()) as { structuredContent: { settings: SiteSettings } }).structuredContent.settings;
  },
  cms: (org, site) => async (tool, args) => {
    const r = await toolOnce(org, site, tool, args);
    if (r.status === 401) login();
    const answer = httpAnswer(r.status, await r.json().catch(() => null));
    return { ...answer, timing: r.headers.get("server-timing") ?? answer.timing };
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
  siteData: (org, site) => {
    const call = async (path: string, method = "GET", body?: unknown) => {
      const r = await fetch(`${base(org, site)}/site-data/${path}`, { method, cache: "no-store", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    return { createKeys: () => call("keys", "POST"), hosts: () => call("hosts"), saveHosts: (change) => call("hosts", "PUT", change), openEditor: null };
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
      maxBytes: ASSET_MAX_BYTES,
      list: async ({ cursor, search }) => json(await fetch(url({ cursor, search }))),
      upload: async (file, replace, signal) => {
        checkSize(file, ASSET_MAX_BYTES);
        return json(
          await fetch(url({ filename: file.name, replace }), {
            method: "POST",
            headers: {
              "content-type": file.type || "application/octet-stream",
            },
            body: file,
            signal,
          }),
        );
      },
      remove: async (key) => void (await json(await fetch(url({ key }), { method: "DELETE" }))),
    };
  },
};

/** The sign-in, and then this same address. `other`: Studio asks which account. */
const login = (other = false) => location.assign(`/auth/studio/start?${other ? "switch=1&" : ""}next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
const logout = () => fetch("/auth/logout", { method: "POST" }).then(() => location.assign("/"));

interface Route {
  org: string | null;
  site: string | null;
  section: Section;
}

function readRoute(pathname = location.pathname): Route {
  const [org, site, section] = pathParts(pathname);
  return {
    org: org ?? null,
    site: site ?? null,
    section: sectionOf(section),
  };
}

/** The page's address, for the tab that is open (editor/address.ts). */
const tabOf = (at: Route) => `${at.org}/${at.site}/${at.section}`;
const address = browserAddress(() => tabOf(readRoute()));

function useRoute(): [Route, (path: string) => void] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  const go = (path: string) => {
    // The tab that is open (`/:org/:site` is the Preview too): what is open in it stays, with its address.
    if (readRoute(path).site && tabOf(readRoute(path)) === address.tab()) return;
    if (path !== location.pathname) history.pushState(null, "", path);
    setRoute(readRoute());
  };
  return [route, go];
}

function App() {
  useLocale();
  const [me, setMe] = useState<Me | null | undefined | "unavailable">(undefined);
  const [route, go] = useRoute();
  const noRail = useNarrow(NO_RAIL_QUERY);
  useEffect(() => {
    fetch("/api/me").then(
      // Only a 401 is a signed-out person: when Studio (or the network) does not answer, the session is still there.
      async (r) => setMe(r.ok ? await r.json() : r.status === 401 ? null : "unavailable"),
      () => setMe("unavailable"),
    );
  }, []);
  if (me === undefined)
    return noRail ? (
      <TooltipProvider>
        <PhoneShellSkeleton route={route} />
      </TooltipProvider>
    ) : (
      <div className="h-dvh bg-sidebar" />
    );
  if (me === null) return <SignIn />;
  if (me === "unavailable")
    return (
      <div className="flex h-dvh items-center justify-center bg-sidebar p-4">
        <Empty kind="error" title={tr("standalone.studioDidNotAnswer")} body={tr("standalone.studioDidNotAnswerBody")} actions={[{ label: tr("common.retry"), primary: true, onClick: () => location.reload() }]} />
      </div>
    );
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
          <p className="text-sm text-muted-foreground">Crie e edite sites na deco.</p>
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">CMS + {tr("common.monitoring")}</p>
        </div>
        <Button className="w-full" onClick={() => login()}>
          {tr("standalone.signInWithDecoStudio")}
        </Button>
      </div>
    </div>
  );
}

/** Opens the "New organization" dialog, or "New site" in an org. */
type OnCreate = (kind: CreateKind, org?: string | null) => void;

function Shell({ me, route, go, onOrg }: { me: Me; route: Route; go(path: string): void; onOrg(org: Org): void }) {
  const [menuOpen, setMenuOpen] = useState(false); // the rail drawer on narrow screens
  const phone = useNarrow(); // an open site has the pill (web/editor/focus.tsx), not the top bar
  const noRail = useNarrow(NO_RAIL_QUERY); // the switcher is a drawer from the top bar, not the rail's popover
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [creating, setCreating] = useState<{ kind: CreateKind; org: string | null } | null>(null);
  const onCreate: OnCreate = (kind, org = route.org) => {
    setSwitcherOpen(false);
    setCreating({ kind, org: org ?? null });
  };
  const createOrg = async (name: string) => {
    const { organization } = await postJson<{ organization: Org }>("/api/orgs", { name }, tr("standalone.createAnOrganization"));
    onOrg(organization);
    toast.success(tr("standalone.created", { name: organization.name }));
    return organization;
  };
  const createSite = async (org: string, name: string) => {
    const { site } = await postJson<{ site: SiteItem }>(`/api/${encodeURIComponent(org)}/sites`, { name }, tr("standalone.createASite"));
    addSite(org, site);
    toast.success(tr("common.created", { title: site.title }));
    return site;
  };
  const createIt = async (name: string) => {
    if (creating?.kind === "org") {
      const organization = await createOrg(name);
      go(`/${organization.slug}`);
      return;
    }
    const org = creating?.org;
    if (!org) throw new Error(tr("standalone.pickAnOrganizationFirst"));
    const site = await createSite(org, name);
    go(`/${org}/${site.site}/editor`);
  };
  const sites = useSites(route.org);
  const orgName = me.organizations.find((o) => o.slug === route.org)?.name;
  // Not `s.site === route.site` alone: on an org page both can be null (a project with no site slug yet).
  const current = route.site ? sites.items?.find((s) => s.site === route.site) : undefined;
  const siteName = current?.title;
  const locale = useLocale();
  useEffect(() => {
    document.title = pageTitle(route, { org: orgName, site: siteName });
  }, [route.org, route.site, route.section, orgName, siteName, locale]);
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
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcherOpen((o) => !o);
      }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
  // The switcher's data and navigation (web/selector.tsx): the rail's popover and the home's cards.
  const selector: SelectorApi = {
    orgs: me.organizations,
    loadSites,
    recent: () => readRecent(),
    goHome: () => nav("/"),
    openOrg: (org) => nav(`/${org}`),
    openSite: (org, s) => void openSite(org, s, nav, route.site ? route.section : "editor"),
    onCreate: (kind, org) => onCreate(kind, org ?? null),
  };
  const dialog = (
    <CreateDialog
      kind={creating?.kind ?? "site"}
      open={creating !== null}
      onOpenChange={(o) => !o && setCreating(null)}
      where={me.organizations.find((o) => o.slug === creating?.org)?.name ?? creating?.org ?? undefined}
      create={createIt}
    />
  );
  // "/": the first-run wizard (no organization yet, or one in progress), else the home, in the same shell as org pages.
  if (!route.org) {
    const onboarding = readOnboarding();
    if (me.organizations.length === 0 || (onboarding && me.organizations.some((o) => o.slug === onboarding.org)))
      return <Wizard orgs={me.organizations} account={<AccountMenu me={me} side="bottom" />} loadSites={loadSites} createOrg={createOrg} createSite={createSite} go={go} />;
  }
  const topBar = (
    <PhoneBar onMenu={() => setMenuOpen(true)}>
      <SiteSwitcher api={selector} org={route.org} site={route.site} siteTitle={siteName} siteIcon={current?.icon} open={switcherOpen && noRail} onOpenChange={setSwitcherOpen} />
    </PhoneBar>
  );
  return (
    <div className="flex h-dvh overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className="hidden md:flex">
        <Rail me={me} route={route} sites={sites} go={nav} selector={selector} switcherOpen={switcherOpen && !noRail} onSwitcherOpen={setSwitcherOpen} />
      </div>
      <MobileNav
        open={menuOpen}
        onOpenChange={setMenuOpen}
        me={me}
        route={route}
        sites={sites}
        go={nav}
        onSwitch={() => {
          setMenuOpen(false);
          setSwitcherOpen(true);
        }}
      />
      <main className="flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">
        {!(phone && route.site) && topBar}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background md:rounded-xl md:border md:border-border md:shadow-xs">
          {!route.org ? (
            <Home
              me={me}
              selector={selector}
              onCreate={(kind, org) => onCreate(kind, org ?? null)}
              api={{ go, loadSites, openSite: (org, s) => void openSite(org, s as SiteItem, go) }}
            />
          ) : route.org && route.site ? (
            <SitePage key={`${route.org}/${route.site}`} org={route.org} site={route.site} section={route.section} go={go} person={me.email}
              name={{ title: siteName ?? route.site, org: orgName, icon: current?.icon }}
              topBar={topBar}
              sites={(close) => <SwitcherPopover api={selector} org={route.org} site={route.site} scope="site" close={close} sheet />}
              account={<AccountPanel me={me} />}
            />
          ) : me.organizations.length === 0 ? (
            <Empty
              kind="none"
              title={tr("standalone.noOrganizations")}
              body={tr("standalone.youAreNotInAnyOrganization")}
              actions={[{ label: tr("common.newOrganization"), primary: true, onClick: () => onCreate("org") }]}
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

/** The top bar with no nav rail: the menu and the switcher (`children`). */
function PhoneBar({ onMenu, children }: { onMenu?(): void; children: ReactNode }) {
  return (
    <div className="flex h-12 shrink-0 items-center border-b border-border px-1 md:hidden">
      <Button variant="ghost" size="icon" className="size-10" aria-label={tr("standalone.openTheMenu")} onClick={onMenu}>
        <Menu01 size={18} />
      </Button>
      {children}
    </div>
  );
}

/** The shell on a phone until /api/me answers: the page's own layout with its loading states, inert. It takes over from
 * the static frame of web/index.html, and the shell takes over from it, with nothing blank in between. */
function PhoneShellSkeleton({ route: { org, site, section } }: { route: Route }) {
  const phone = useNarrow();
  const nobody = { email: "", name: null, organizations: [] };
  return (
    <div inert aria-busy className="flex h-dvh flex-col overflow-hidden bg-sidebar text-sidebar-foreground md:hidden">
      {!(phone && site) && (
        <PhoneBar>
          <SiteSwitcher api={LOADING_SELECTOR} org={org} site={site} open={false} onOpenChange={() => {}} />
        </PhoneBar>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        {!org ? (
          <Home me={nobody} selector={{ ...LOADING_SELECTOR, recent: readRecent }} onCreate={() => {}} api={{ go() {}, loadSites: LOADING_SELECTOR.loadSites, openSite() {} }} />
        ) : site ? (
          <SiteSkeleton section={section} />
        ) : (
          <OrgHome pending me={nobody} org={org} sites={{ org }} go={() => {}} onSwitch={() => {}} onCreate={() => {}} />
        )}
      </div>
    </div>
  );
}

const host_ = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const ago = (iso: string): string | null => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31536e6], ["month", 2592e6], ["day", 864e5], ["hour", 36e5], ["minute", 6e4]];
  const d = t - Date.now();
  const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: "auto" });
  for (const [u, ms] of units) if (Math.abs(d) >= ms) return rtf.format(Math.round(d / ms), u);
  return tr("standalone.justNow");
};

/** The organization's home, when no site is open: its sites as cards, with a search when there are many. */
/** `pending`: the person's orgs are not known yet, so the org's name is a bar. On a phone the search is there from the start,
 * not from the 7th site: the page does not move when the sites arrive. */
function OrgHome({ pending, me, org, sites, go, onSwitch, onCreate }: { pending?: boolean; me: Me; org: string | null; sites: Sites; go(path: string): void; onSwitch(): void; onCreate: OnCreate }) {
  const [query, setQuery] = useState("");
  const phone = useNarrow();
  const statuses = useStatuses(org, sites.items);
  const o = me.organizations.find((x) => x.slug === org);
  const name = o?.name ?? org;
  if (sites.items?.length === 0)
    return (
      <Empty
        kind="none"
        title={tr("standalone.noSitesIn", { name: name ?? "" })}
        body={tr("standalone.thisOrganizationHasNoSiteYet")}
        actions={[
          { label: tr("common.newSite"), primary: true, onClick: () => onCreate("site", org) },
          { label: tr("standalone.switchOrganization"), onClick: onSwitch },
        ]}
      />
    );
  if (sites.error) return <Empty kind="error" title={tr("standalone.couldntLoadTheSites")} body={sites.error} actions={[{ label: tr("common.retry"), primary: true, onClick: () => location.reload() }]} />;
  const q = query.trim().toLowerCase();
  const siteCount = (sites.items ?? []).filter((s) => !!s.site).length;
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
            {pending ? <Skeleton className="size-9 shrink-0 rounded-lg" /> : <OrgAvatar logo={o?.logo} name={name ?? "?"} size="md" className="shrink-0" />}
            <div className="flex flex-col">
              <h1 className="flex items-center text-xl font-semibold text-foreground">{pending ? <>&#8203;<Skeleton className="h-4 w-32" /></> : name}</h1>
              <p className="text-sm text-muted-foreground">
                {sites.items ? trn("standalone.sitesPickOne", siteCount) : tr("common.loadingSites")}
              </p>
            </div>
          </div>
          {(phone || (sites.items?.length ?? 0) > 6) && (
            <label className="flex h-9 w-full items-center gap-2 rounded-lg border border-border bg-background px-3 focus-within:ring-2 focus-within:ring-ring/30 sm:w-64">
              <SearchSm size={16} className="shrink-0 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr("common.searchSites")}
                aria-label={tr("common.searchSites")}
                className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </label>
          )}
        </div>
        <NewProjectBar orgName={pending ? null : (name ?? "")} onClick={() => onCreate("site", org)} />
        {sites.items && list.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">{tr("common.noSitesMatch", { query })}</p>
        ) : !sites.items ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <SiteCardSkeleton key={i} />
            ))}
          </div>
        ) : (
          <SiteGrid
            items={list}
            showAll={!!q}
            render={(x) => <SiteCard org={org!} site={x} status={x.site ? statuses?.get(x.site) : undefined} loading={!statuses && !!x.site} go={go} />}
          />
        )}
      </div>
    </div>
  );
}

/** The org page's "New project": the existing create-site dialog, in this org. */
function NewProjectBar({ orgName, onClick }: { orgName: string | null; onClick(): void }) {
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
        <span className="text-sm font-medium text-foreground">{tr("standalone.newProject")}</span>
        <span className="truncate text-xs text-muted-foreground">{orgName === null ? <Skeleton className="my-0.5 h-3 w-40" /> : tr("standalone.aNewSiteInNameIt", { orgName })}</span>
      </span>
      <span className="hidden shrink-0 sm:block">
        <Button size="sm" asChild>
          <span>{tr("common.create")}</span>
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
  const time = d.toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return tr("standalone.today", { time });
  if (days === 1) return tr("standalone.tomorrow", { time });
  return d.toLocaleString(localeTag(), { weekday: days < 7 ? "short" : undefined, day: days < 7 ? undefined : "numeric", month: days < 7 ? undefined : "short", hour: "2-digit", minute: "2-digit" });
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
          {["w-4/5", "w-3/5", "w-1/2"].map((w, i) => (
            <div key={w} className={cn("flex h-5 items-center", i === 2 && "max-sm:hidden")}>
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
  /** The org's name and logo, for the badge on the site's avatar. */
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
          <SiteMark icon={s.icon} title={s.title} size="base" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2">
              <span className="truncate font-medium text-foreground">{s.title}</span>
              {h && (
                <span
                  className={cn("size-2 shrink-0 rounded-full", HEALTH_DOT[h.level])}
                  title={`${tr("standalone.without5xx", { percent: decimal(h.availability * 100, 2) })}${h.p95Ms != null ? ` · p95 ${Math.round(h.p95Ms)} ms` : ""} (24 h)`}
                />
              )}
            </span>
            <span className="truncate text-xs text-muted-foreground">{s.url ? host_(s.url) : (s.site ?? "")}</span>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          {loading ? (
            <>
              <Skeleton className="h-3.5 w-4/5 max-sm:my-0.75" />
              <Skeleton className="h-3.5 w-3/5 max-sm:my-0.75" />
            </>
          ) : (
            <>
              {status?.draft && status.draft.changes > 0 && (
                <Chip icon={<Edit03 size={13} />} className="text-foreground">
                  <span className="shrink-0 rounded bg-warning/15 px-1.5 py-1 font-medium text-warning-foreground dark:text-warning">
                    {trn("standalone.unpublishedChanges", status.draft.changes)}
                  </span>
                  {status.draft.by.length > 0 && <span className="min-w-0 truncate text-muted-foreground">· {status.draft.by.map(who).join(", ")}</span>}
                </Chip>
              )}
              {status?.published?.at ? (
                <Chip icon={<UploadCloud01 size={13} />}>
                  <span className="shrink-0">{tr("standalone.published", { when: ago(status.published.at) ?? "" })}</span>
                  {status.published.by && (
                    <>
                      <span className="shrink-0">{tr("standalone.by")}</span>
                      <PersonAvatar image={status.published.by.image} name={who(status.published.by)} size="2xs" className="shrink-0" />
                      <span className="min-w-0 truncate">{who(status.published.by)}</span>
                    </>
                  )}
                </Chip>
              ) : (
                status && <Chip icon={<UploadCloud01 size={13} />}>{tr("standalone.notPublishedYet")}</Chip>
              )}
              {h && (
                <Chip icon={<span className={cn("size-2 rounded-full", HEALTH_DOT[h.level])} />}>
                  <span className="truncate">
                    {decimal(h.availability * 100, h.availability >= 0.9995 ? 2 : 1)}% ok{h.p95Ms != null && ` · p95 ${Math.round(h.p95Ms)} ms`} · 24 h
                  </span>
                </Chip>
              )}
              {status?.next && (
                <Chip icon={<Calendar size={13} />}>
                  <span className="truncate">
                    {tr("standalone.next", { when: when(status.next.at), name: status.next.name })}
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

/** A rail item: an 18px icon, its name in a tooltip (thread 8ea9258c: icons only, picked over names under the icons). */
function RailItem({ label, icon, active, href, onClick }: { label: string; icon: ReactNode; active?: boolean; href: string; onClick(): void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
          aria-current={active ? "page" : undefined}
          aria-label={label}
          onClick={(e) => {
            e.preventDefault();
            onClick();
          }}
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors focus-ring",
            active ? "bg-sidebar-accent text-foreground" : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground",
          )}
        >
          {icon}
        </a>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The site's sections on a phone: a drawer from the left with the site on top, one row per section, and the account. */
function MobileNav({ open, onOpenChange, me, route, sites, go, onSwitch }: { open: boolean; onOpenChange(open: boolean): void; me: Me; route: Route; sites: Sites; go(path: string): void; onSwitch(): void }) {
  const org = me.organizations.find((o) => o.slug === route.org);
  const current = route.site ? sites.items?.find((s) => s.site === route.site) : undefined;
  const orgName = org?.name ?? route.org ?? tr("common.organization");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" hideCloseButton className="w-[min(300px,85vw)] gap-0 bg-sidebar p-0 md:hidden">
        <SheetTitle className="sr-only">{tr("standalone.openTheMenu")}</SheetTitle>
        <button type="button" onClick={onSwitch} className="flex min-w-0 items-center gap-3 border-b border-border px-4 py-3 text-left focus-ring">
          {current ? <SiteMark icon={current.icon} title={current.title} size="sm" /> : route.org ? <OrgAvatar logo={org?.logo} name={orgName} size="sm" /> : <span className="flex size-8 items-center justify-center rounded-[0.625rem] bg-muted text-muted-foreground"><Building02 size={16} /></span>}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{current?.title ?? (route.org ? orgName : tr("common.organizationsAndSites"))}</span>
            {route.org && <span className="truncate text-xs text-muted-foreground">{orgName}</span>}
          </span>
          <ChevronSelectorVertical size={16} className="shrink-0 text-muted-foreground" />
        </button>
        <nav aria-label={route.site ? tr("common.site") : tr("common.sites")} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          {route.site &&
            SECTIONS.map((s) => {
              const href = `/${route.org}/${route.site}/${s.id}`;
              const active = s.id === route.section;
              return (
                <Fragment key={s.id}>
                  {s.id === "monitoring" && <div role="separator" className="mx-2 my-1.5 h-px shrink-0 bg-border" />}
                  <a
                    href={href}
                    aria-current={active ? "page" : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      go(href);
                    }}
                    className={cn("flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors focus-ring", active ? "bg-sidebar-accent font-medium text-foreground" : "text-sidebar-foreground/80 hover:bg-sidebar-accent")}
                  >
                    <s.icon size={18} className={active ? "text-foreground" : "text-muted-foreground"} />
                    {s.label}
                  </a>
                </Fragment>
              );
            })}
        </nav>
        <div className="flex items-center gap-3 border-t border-border px-4 py-3">
          <AccountMenu me={me} side="top" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium">{me.name || me.email}</span>
            <span className="truncate text-xs text-muted-foreground">{me.email}</span>
          </span>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The nav rail: the site avatar (org + site switcher) on top, the site's sections, and the account menu below. */
function Rail({
  me,
  route,
  sites,
  go,
  selector,
  switcherOpen,
  onSwitcherOpen,
}: {
  me: Me;
  route: Route;
  sites: Sites;
  go(path: string): void;
  selector: SelectorApi;
  switcherOpen: boolean;
  onSwitcherOpen(open: boolean): void;
}) {
  return (
    <aside className="flex w-14 shrink-0 flex-col items-center" data-fs-editor-nav="">
      <div className="flex shrink-0 justify-center pt-3 pb-2">
        <Switcher me={me} route={route} sites={sites} selector={selector} open={switcherOpen} onOpen={onSwitcherOpen} />
      </div>
      <nav
        aria-label={route.site ? tr("common.site") : tr("common.sites")}
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-x-hidden overflow-y-auto px-1 pt-1 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {route.site
          ? SECTIONS.map((s) => (
              <Fragment key={s.id}>
                {s.id === "monitoring" && <div role="separator" className="my-1.5 h-px w-6 shrink-0 bg-border" />}
                <RailItem
                  label={s.label}
                  active={s.id === route.section}
                  href={`/${route.org}/${route.site}/${s.id}`}
                  onClick={() => go(`/${route.org}/${route.site}/${s.id}`)}
                  icon={<s.icon size={18} />}
                />
              </Fragment>
            ))
          : null}
      </nav>
      <div className="flex shrink-0 justify-center pt-2 pb-3">
        <AccountMenu me={me} side="right" />
      </div>
    </aside>
  );
}

function useThemeFlip(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"));
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    setThemeChoice(next);
    setTheme(next);
  };
  return [theme, flip];
}

/** The account menu in a phone's pill (web/editor/focus.tsx). */
function AccountPanel({ me }: { me: Me }) {
  const locale = useLocale();
  const [theme, flipTheme] = useThemeFlip();
  return (
    <>
      <div className="mb-3 flex items-center gap-3">
        <PersonAvatar name={me.name || me.email} size="sm" />
        <span className="flex min-w-0 flex-col">
          <b className="truncate text-base font-semibold">{me.name || me.email}</b>
          <span className="truncate text-[13px] text-muted-foreground">{me.email}</span>
        </span>
      </div>
      <Group>
        <Row onClick={flipTheme} lead={theme === "dark" ? <Sun size={20} className="shrink-0" /> : <Moon01 size={20} className="shrink-0" />}>
          {theme === "dark" ? tr("standalone.lightTheme") : tr("standalone.darkTheme")}
        </Row>
      </Group>
      <Label>{tr("standalone.language")}</Label>
      <Group>
        <Row onClick={() => chooseLocale("en")} selected={locale === "en"}>
          English
        </Row>
        <Row onClick={() => chooseLocale("pt-BR")} selected={locale === "pt-BR"}>
          Português (Brasil)
        </Row>
      </Group>
      <Group>
        <Row onClick={logout} lead={<LogOut01 size={20} className="shrink-0" />}>
          {tr("standalone.signOut")}
        </Row>
      </Group>
    </>
  );
}

/** The account menu: who is signed in, the theme, the language, sign out. */
function AccountMenu({ me, side }: { me: Me; side: "right" | "bottom" | "top" }) {
  const locale = useLocale();
  const [theme, flipTheme] = useThemeFlip();
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button className="flex size-9 items-center justify-center rounded-full focus-ring" aria-label={tr("standalone.account")}>
              <PersonAvatar name={me.name || me.email} size="sm" />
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
          {theme === "dark" ? <Sun size={16} /> : <Moon01 size={16} />} {theme === "dark" ? tr("standalone.lightTheme") : tr("standalone.darkTheme")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{tr("standalone.language")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={locale} onValueChange={(v) => chooseLocale(v === "pt-BR" ? "pt-BR" : "en")}>
          <DropdownMenuRadioItem value="en">English</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="pt-BR">Português (Brasil)</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={logout}>
          <LogOut01 size={16} /> {tr("standalone.signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The org + site switcher: the site's avatar (the org's when no site is open), with org / site in a tooltip. Opens the
 * popover of web/selector.tsx (search, recent sites, the org's sites, the orgs); ⌘K opens it from anywhere.
 */
function Switcher({ me, route, sites, selector, open, onOpen }: { me: Me; route: Route; sites: Sites; selector: SelectorApi; open: boolean; onOpen(open: boolean): void }) {
  const org = me.organizations.find((o) => o.slug === route.org);
  const current = route.site ? sites.items?.find((s) => s.site === route.site) : undefined;
  const orgName = org?.name ?? route.org ?? tr("common.organization");
  const siteName = current?.title ?? (route.site || tr("common.selectASite"));
  // On "/" no org is open: a neutral icon, and the popover lists the recent sites and the orgs.
  const label = route.org ? `${orgName} / ${siteName}` : tr("common.organizationsAndSites");
  return (
    <Popover open={open} onOpenChange={onOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={tr("standalone.switchOrganizationOrSite", { label })}
              className="flex size-10 items-center justify-center rounded-xl transition-colors hover:bg-sidebar-accent focus-ring data-[state=open]:bg-sidebar-accent"
            >
              {current ? (
                <SiteMark icon={current.icon} title={current.title} size="sm" />
              ) : !route.org ? (
                <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Building02 size={16} />
                </span>
              ) : (
                <OrgAvatar logo={org?.logo} name={orgName} size="sm" />
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" side="right" className="w-[min(400px,calc(100vw-1rem))] p-0">
        {open && <SwitcherPopover api={selector} org={route.org} site={route.site} scope="site" close={() => onOpen(false)} />}
      </PopoverContent>
    </Popover>
  );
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
    throw new Error(tr("standalone.yourSessionExpired"));
  }
  if (!r.ok) throw new Error(r.status === 403 ? tr("standalone.youCannotListTheProjectsOf") : tr("standalone.couldNotLoadTheSitesHttp", { status: r.status }));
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
            error: r.status === 403 ? tr("standalone.youCannotListTheProjectsOf") : tr("standalone.couldNotLoadTheSitesHttp", { status: r.status }),
          });
        const out = (await r.json()) as { sites: SiteItem[] };
        done({ org, items: out.sites });
      },
      () => done({ org, error: tr("standalone.couldNotLoadTheSites") }),
    );
    return () => {
      live = false;
      sitesListeners.delete(on);
    };
  }, [org]);
  return state.org === org ? state : (org && sitesCache.get(org)) || { org };
}

/** A section while its site opens. */
function SiteSkeleton({ section }: { section: Section }) {
  return (
    <FocusProvider on={useNarrow()}>
      <FocusFrameSkeleton section={section}>
        <SectionSkeleton section={section} />
      </FocusFrameSkeleton>
    </FocusProvider>
  );
}

/** `topBar`: the way out when the site does not open, on a phone; else the pill has it (`sites`, `account`). */
function SitePage({ org, site, section, go, person, name, topBar, sites, account }: { org: string; site: string; section: Section; go(path: string): void; person: string; name: PhoneSite; topBar: ReactNode; sites(close: () => void): ReactNode; account: ReactNode }) {
  const [state, setState] = useState<{ access?: SiteAccess; error?: string; refused?: boolean }>({});
  // The draft of the address, as it was when the site opened: afterwards the open draft writes the address.
  const [linkDraft] = useState(() => address.read().draft ?? null);
  const narrow = useNarrow();
  useEffect(() => {
    host.access(org, site).then(
      (access) => setState({ access }),
      (e: Error) => (e.message === "unauthenticated" ? login() : setState({ error: e.message, refused: e instanceof Refused })),
    );
  }, [org, site]);
  if (state.refused)
    return (
      <>
        {narrow && topBar}
        <Empty kind="error" title={tr("linked.noAccess")} body={tr("linked.noAccessBody", { email: person, org: name.org ?? org })} actions={[{ label: tr("linked.switchAccount"), primary: true, onClick: () => login(true) }, { label: tr("common.retry"), onClick: () => location.reload() }]} />
      </>
    );
  if (state.error)
    return (
      <>
        {narrow && topBar}
        <Empty kind="error" title={tr("standalone.couldntOpenThisSite")} body={state.error} actions={[{ label: tr("common.retry"), primary: true, onClick: () => location.reload() }]} />
      </>
    );
  if (!state.access) return <SiteSkeleton section={section} />;
  return (
    <AddressProvider value={address}>
    <SiteEditor access={state.access} host={host} person={person} linkDraft={linkDraft}>
      {/* 640px or less: focus mode, as in the MCP app. */}
      <FocusProvider on={narrow}>
        <FocusFrame sections={SECTIONS} section={section} onSection={(s) => go(`/${org}/${site}/${s}`)} site={name} sites={sites} account={account}>
          <LinkedDraftStrip show={SCHEMA_SECTIONS.has(section)} />
          <SectionView
            access={state.access}
            host={host}
            section={section}
            onSection={(s) => go(`/${org}/${site}/${s}`)}
            onAccess={(access) => setState({ access })}
          />
        </FocusFrame>
      </FocusProvider>
    </SiteEditor>
    </AddressProvider>
  );
}

if (pageSite && pageDraft) cmsClient(host.cms(pageSite.org, pageSite.site), `${pageSite.org}/${pageSite.site}`).prefetchBoot(pageDraft);

startBrowserLocale();
watchFileDrags();
// The flow timings (editor/perf.ts) go to this Worker's POST /rum (editor/rum.ts).
startEditorRum(location.origin);
setEditorFlowHost("standalone");
createRoot(document.getElementById("root")!).render(<App />);
// The editor's own heatmap and errors (Deco Analytics), when the build has its key (analytics.ts).
startEditorAnalytics();
