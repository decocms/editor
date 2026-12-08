// editor.decocms.com: sign in with deco Studio. The layout: one sidebar (an org + site switcher on top, the site's
// sections, account and theme below; collapsible to icons) and the main panel. URL: /:org/:site/:section.
import { Empty } from "./editor/empty";
import { ContentSkeleton } from "./editor/content";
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
import { Check, ChevronSelectorVertical, Globe01, LayoutLeft, LogOut01, Menu01, Moon01, SearchSm, Sun } from "@untitledui/icons";
import { useEffect, useState, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { sectionOf, SECTIONS, SectionView, SiteEditor, type Host, type Section, type SiteAccess, type SiteSettings } from "./editor";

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
  site: string;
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
  // "/" opens the first organization.
  useEffect(() => {
    if (me && !route.org && me.organizations[0]) go(`/${me.organizations[0].slug}`);
  }, [me, route.org]);
  if (me === undefined) return <div className="h-dvh bg-sidebar" />;
  if (me === null) return <SignIn />;
  return (
    <TooltipProvider delayDuration={300}>
      <Shell me={me} route={route} go={go} />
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

const COLLAPSED_KEY = "editor.sidebar.collapsed";
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

function Shell({ me, route, go }: { me: Me; route: Route; go(path: string): void }) {
  const [menuOpen, setMenuOpen] = useState(false); // the sidebar drawer on narrow screens
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const sites = useSites(route.org);
  const nav = (path: string) => {
    setMenuOpen(false);
    go(path);
  };
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      return !c;
    });
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcherOpen((o) => !o);
        return;
      }
      // [ and ⌘B are left to text fields (⌘B is bold in rich text).
      if (isTyping(e.target)) return;
      if ((e.key === "[" && !mod && !e.altKey) || (mod && e.key.toLowerCase() === "b")) {
        e.preventDefault();
        toggleCollapsed();
      }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
  // The drawer on narrow screens always shows labels.
  const iconOnly = collapsed && !menuOpen;
  return (
    <div className="flex h-dvh overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className={cn("fixed inset-0 z-40 bg-black/30 md:hidden", menuOpen ? "block" : "hidden")} onClick={() => setMenuOpen(false)} />
      <div
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex bg-sidebar transition-transform md:static md:translate-x-0",
          menuOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <Sidebar
          me={me}
          route={route}
          sites={sites}
          go={nav}
          collapsed={iconOnly}
          onToggle={toggleCollapsed}
          switcherOpen={switcherOpen}
          onSwitcherOpen={setSwitcherOpen}
        />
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
            <Empty kind="none" title="No organizations" body="You are not in any organization in deco Studio yet." />
          ) : (
            <OrgHome me={me} org={route.org} sites={sites} go={go} onSwitch={() => setSwitcherOpen(true)} />
          )}
        </div>
      </main>
    </div>
  );
}

/** The organization's home: its sites, when no site is open. */
function OrgHome({ me, org, sites, go, onSwitch }: { me: Me; org: string | null; sites: Sites; go(path: string): void; onSwitch(): void }) {
  const name = me.organizations.find((o) => o.slug === org)?.name ?? org;
  if (sites.items?.length === 0)
    return (
      <Empty
        kind="none"
        title="No sites here"
        body="This organization has no site yet. Pick another organization."
        actions={[{ label: "Switch organization", primary: true, onClick: onSwitch }]}
      />
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold text-foreground">{name}</h1>
        <p className="text-sm text-muted-foreground">Pick a site to preview and edit it.</p>
      </div>
      {sites.error ? (
        <p className="text-sm text-muted-foreground">{sites.error}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
          {sites.items
            ? sites.items.map((s) => (
                <a
                  key={s.id}
                  href={`/${org}/${s.site}/editor`}
                  onClick={(e) => {
                    e.preventDefault();
                    go(`/${org}/${s.site}/editor`);
                  }}
                  className="flex items-center gap-3 rounded-xl border border-border bg-background p-3 text-sm transition-colors hover:bg-accent"
                >
                  <Avatar url={s.icon ?? undefined} fallback={s.title} size="sm" className="shrink-0" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium text-foreground">{s.title}</span>
                    <span className="truncate text-xs text-muted-foreground">{s.site}</span>
                  </span>
                </a>
              ))
            : [0, 1, 2].map((i) => <Skeleton key={i} className="h-[58px] rounded-xl" />)}
        </div>
      )}
    </div>
  );
}

/** A sidebar row; icon-only with a tooltip when the sidebar is collapsed. */
function NavRow({
  collapsed,
  label,
  icon,
  active,
  href,
  onClick,
  trailing,
}: {
  collapsed: boolean;
  label: string;
  icon: ReactNode;
  active?: boolean;
  href?: string;
  onClick(): void;
  trailing?: ReactNode;
}) {
  const cls = cn(
    "flex h-8 shrink-0 items-center gap-2 rounded-lg px-2 text-sm transition-colors",
    collapsed && "w-8 justify-center px-0",
    active ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground",
  );
  const body = (
    <>
      {icon}
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{label}</span>}
      {!collapsed && trailing}
    </>
  );
  const el = href ? (
    <a
      href={href}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? label : undefined}
      className={cls}
      onClick={(e) => {
        e.preventDefault();
        onClick();
      }}
    >
      {body}
    </a>
  ) : (
    <button type="button" aria-label={collapsed ? label : undefined} className={cls} onClick={onClick}>
      {body}
    </button>
  );
  if (!collapsed) return el;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{el}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/** One-level sidebar: the org + site switcher on top, the site's sections, and account, theme and collapse below. */
function Sidebar({
  me,
  route,
  sites,
  go,
  collapsed,
  onToggle,
  switcherOpen,
  onSwitcherOpen,
}: {
  me: Me;
  route: Route;
  sites: Sites;
  go(path: string): void;
  collapsed: boolean;
  onToggle(): void;
  switcherOpen: boolean;
  onSwitcherOpen(open: boolean): void;
}) {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"));
  const flipTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setThemeChoice(next);
    setTheme(next);
  };
  return (
    <aside className={cn("flex shrink-0 flex-col transition-[width] duration-150 motion-reduce:transition-none", collapsed ? "w-[52px]" : "w-60")}>
      <div className={cn("flex shrink-0 items-center gap-1 py-2", collapsed ? "flex-col px-1.5" : "px-2")}>
        <Switcher me={me} route={route} sites={sites} go={go} collapsed={collapsed} open={switcherOpen} onOpen={onSwitcherOpen} />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="shrink-0 text-sidebar-foreground/70" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={onToggle}>
              <LayoutLeft size={16} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side={collapsed ? "right" : "bottom"}>{collapsed ? "Expand sidebar" : "Collapse sidebar"} ([ or ⌘B)</TooltipContent>
        </Tooltip>
      </div>
      <nav
        aria-label={route.site ? "Site" : "Sites"}
        className={cn("flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto pt-2 pb-2", collapsed ? "items-center px-1.5" : "px-2")}
      >
        {route.site ? (
          SECTIONS.map((s) => (
            <Fragment key={s.id}>
              {s.id === "monitoring" && <div role="separator" className={cn("my-1.5 h-px shrink-0 bg-border", collapsed ? "w-6" : "mx-2")} />}
              <NavRow
                collapsed={collapsed}
                label={s.label}
                active={s.id === route.section}
                href={`/${route.org}/${route.site}/${s.id}`}
                onClick={() => go(`/${route.org}/${route.site}/${s.id}`)}
                icon={<s.icon size={16} className={cn("shrink-0", s.id === route.section ? "text-foreground" : "text-sidebar-foreground/70")} />}
                trailing={!s.ready && <span className="text-2xs text-muted-foreground">soon</span>}
              />
            </Fragment>
          ))
        ) : sites.items ? (
          sites.items.map((s) => (
            <NavRow
              key={s.id}
              collapsed={collapsed}
              label={s.title}
              href={`/${route.org}/${s.site}/editor`}
              onClick={() => go(`/${route.org}/${s.site}/editor`)}
              icon={<SiteIcon site={s} />}
            />
          ))
        ) : sites.error ? (
          !collapsed && <p className="px-2 text-xs text-muted-foreground">{sites.error}</p>
        ) : route.org ? (
          [0, 1, 2].map((i) => <Skeleton key={i} className={cn("my-1 h-6", collapsed ? "w-6" : "mx-2")} />)
        ) : null}
      </nav>
      <div className={cn("flex shrink-0 flex-col gap-0.5 pt-2 pb-3", collapsed ? "items-center px-1.5" : "px-2")}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className={cn(
                "flex h-9 shrink-0 items-center gap-2 rounded-lg text-left text-sm transition-colors hover:bg-sidebar-accent focus-ring",
                collapsed ? "w-9 justify-center" : "px-1.5",
              )}
              aria-label="Account"
            >
              <Avatar shape="circle" fallback={me.name || me.email} size="xs" className="shrink-0" />
              {!collapsed && <span className="min-w-0 flex-1 truncate text-sidebar-foreground/80">{me.name || me.email}</span>}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side={collapsed ? "right" : "top"} align={collapsed ? "end" : "start"} className="w-56">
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
      </div>
    </aside>
  );
}

/**
 * The org + site switcher: org (small) over site (bold); collapsed, the site's avatar. Opens a popover with a search,
 * the organizations on the left and the sites of the highlighted one on the right. Keys: ↑/↓ move, ←/→/Tab switch
 * columns, Enter picks, Esc closes; ⌘K opens it from anywhere.
 */
function Switcher({
  me,
  route,
  sites,
  go,
  collapsed,
  open,
  onOpen,
}: {
  me: Me;
  route: Route;
  sites: Sites;
  go(path: string): void;
  collapsed: boolean;
  open: boolean;
  onOpen(open: boolean): void;
}) {
  const org = me.organizations.find((o) => o.slug === route.org);
  const current = sites.items?.find((s) => s.site === route.site);
  const orgName = org?.name ?? route.org ?? "Organization";
  const siteName = current?.title ?? (route.site || "Select a site");
  const trigger = (
    <button
      type="button"
      aria-label={collapsed ? `${orgName} / ${siteName}` : undefined}
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg text-left transition-colors hover:bg-sidebar-accent focus-ring data-[state=open]:bg-sidebar-accent",
        collapsed ? "size-9 justify-center" : "h-11 flex-1 pr-1.5 pl-1.5",
      )}
    >
      {current ? (
        <Avatar url={current.icon ?? undefined} fallback={current.title} size="xs" className="shrink-0 rounded-md" />
      ) : (
        <Avatar url={org?.logo ?? undefined} fallback={orgName} size="xs" className="shrink-0 rounded-md" />
      )}
      {!collapsed && (
        <>
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="truncate text-xs text-muted-foreground">{orgName}</span>
            <span className="truncate text-sm font-semibold text-foreground">{siteName}</span>
          </span>
          <ChevronSelectorVertical size={14} className="shrink-0 text-muted-foreground" />
        </>
      )}
    </button>
  );
  return (
    <Popover open={open} onOpenChange={onOpen}>
      {collapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="right">
            {orgName} / {siteName}
          </TooltipContent>
        </Tooltip>
      ) : (
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      )}
      <PopoverContent align="start" side={collapsed ? "right" : "bottom"} className="w-[min(560px,calc(100vw-1rem))] p-0">
        {open && <SwitcherPanel me={me} route={route} go={go} close={() => onOpen(false)} />}
      </PopoverContent>
    </Popover>
  );
}

function SwitcherPanel({ me, route, go, close }: { me: Me; route: Route; go(path: string): void; close(): void }) {
  const [query, setQuery] = useState("");
  const [col, setCol] = useState<"org" | "site">(route.site ? "site" : "org");
  const [hoverOrg, setHoverOrg] = useState(route.org ?? me.organizations[0]?.slug ?? null);
  const [siteIdx, setSiteIdx] = useState(-1);
  const q = query.trim().toLowerCase();
  const orgs = me.organizations.filter((o) => !q || o.name.toLowerCase().includes(q) || o.slug.includes(q) || o.slug === hoverOrg);
  const activeOrg = orgs.some((o) => o.slug === hoverOrg) ? hoverOrg : (orgs[0]?.slug ?? null);
  const orgSites = useSites(activeOrg);
  const orgMatches = !!q && !!me.organizations.find((o) => o.slug === activeOrg)?.name.toLowerCase().includes(q);
  const list = (orgSites.items ?? []).filter((s) => !q || orgMatches || s.title.toLowerCase().includes(q) || s.site.includes(q));
  // The current site starts highlighted.
  const si = siteIdx >= 0 ? Math.min(siteIdx, list.length - 1) : Math.max(0, list.findIndex((s) => activeOrg === route.org && s.site === route.site));
  const oi = Math.max(0, orgs.findIndex((o) => o.slug === activeOrg));
  const pick = (orgSlug: string, site: string | null) => {
    close();
    go(site ? `/${orgSlug}/${site}/${route.site ? route.section : "editor"}` : `/${orgSlug}`);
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
      } else if (list[si]) pick(activeOrg, list[si]!.site);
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
                onClick={() => pick(activeOrg!, s.site)}
              >
                <SiteIcon site={s} />
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                {activeOrg === route.org && s.site === route.site && <Check size={14} className="shrink-0" />}
              </button>
            ))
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

function useSites(org: string | null): Sites {
  const [state, setState] = useState<Sites>(() => (org && sitesCache.get(org)) || { org: null });
  useEffect(() => {
    if (!org) return;
    const cached = sitesCache.get(org);
    if (cached) return setState(cached);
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
        done({ org, items: ((await r.json()) as { sites: SiteItem[] }).sites });
      },
      () => done({ org, error: "Could not load the sites." }),
    );
    return () => {
      live = false;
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
    return section === "editor" ? (
      <ContentSkeleton mode="editor" />
    ) : (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-full min-h-64 w-full" />
      </div>
    );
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
