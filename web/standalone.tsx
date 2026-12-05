// editor.decocms.com: sign in with deco Studio. The layout follows Studio: an org rail, a site sidebar with the section
// navigation, and the main panel. URL: /:org/:site/:section.
import { Empty } from "./editor/empty";
import { ContentSkeleton } from "./editor/content";
import { cmsClient, toolAnswer, type CmsToolName } from "./editor/cms";
import { storedDraft } from "./editor/store";
import { followSystemTheme } from "./theme";
followSystemTheme();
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
import { Check, ChevronSelectorVertical, Globe01, LogOut01, Menu01 } from "@untitledui/icons";
import { useEffect, useState, Fragment } from "react";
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

function Shell({ me, route, go }: { me: Me; route: Route; go(path: string): void }) {
  const [menuOpen, setMenuOpen] = useState(false); // the sidebar on narrow screens
  const sites = useSites(route.org);
  const nav = (path: string) => {
    setMenuOpen(false);
    go(path);
  };
  return (
    <div className="flex h-dvh overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className={cn("fixed inset-0 z-40 bg-black/30 md:hidden", menuOpen ? "block" : "hidden")} onClick={() => setMenuOpen(false)} />
      <div
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex bg-sidebar transition-transform md:static md:translate-x-0",
          menuOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <OrgRail me={me} current={route.org} go={nav} />
        <SiteSidebar me={me} route={route} sites={sites} go={nav} />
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
          ) : sites.items?.length === 0 ? (
            <Empty kind="none" title="No v8 sites here" body="This organization has no v8 site yet. Pick another organization on the left." />
          ) : (
            <Empty kind="pick" title="Pick a site" body="Choose a site on the left to preview and edit it." />
          )}
        </div>
      </main>
    </div>
  );
}

/** Studio's org rail: one tile per organization, the current one marked. */
function OrgRail({ me, current, go }: { me: Me; current: string | null; go(path: string): void }) {
  return (
    <nav aria-label="Organizations" className="flex w-[60px] shrink-0 flex-col items-center">
      <div className="flex min-h-0 flex-1 flex-col items-center gap-2.5 overflow-y-auto px-2.5 pt-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {me.organizations.map((o) => {
          const active = o.slug === current;
          return (
            <Tooltip key={o.id}>
              <TooltipTrigger asChild>
                <button
                  className="group/rail relative flex w-full shrink-0 justify-center"
                  aria-label={o.name}
                  aria-current={active ? "page" : undefined}
                  onClick={() => go(`/${o.slug}`)}
                >
                  <span className="absolute top-0 -left-2.5 flex h-9 items-center">
                    <span
                      className={cn(
                        "w-1 rounded-r-full bg-foreground transition-[height,opacity] duration-200 motion-reduce:transition-none",
                        active ? "h-7 opacity-100" : "h-2 opacity-0 group-hover/rail:opacity-60",
                      )}
                    />
                  </span>
                  <Avatar url={o.logo ?? undefined} fallback={o.name} size="sm" selected={active} className="rounded-lg" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">{o.name}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1 px-2.5 pt-2 pb-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex size-9 items-center justify-center rounded-full focus-ring" aria-label="Account">
              <Avatar shape="circle" fallback={me.name || me.email} size="sm" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="end" className="w-56">
            <DropdownMenuLabel className="flex flex-col">
              <span className="truncate text-sm font-medium">{me.name || me.email}</span>
              <span className="truncate text-xs font-normal text-muted-foreground">{me.email}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={logout}>
              <LogOut01 size={16} /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </nav>
  );
}

/** Studio's project sidebar: the site switcher on top, the sections below. */
function SiteSidebar({ me, route, sites, go }: { me: Me; route: Route; sites: Sites; go(path: string): void }) {
  const org = me.organizations.find((o) => o.slug === route.org);
  const current = sites.items?.find((s) => s.site === route.site);
  return (
    <aside className="flex w-60 shrink-0 flex-col">
      <div className="flex h-12 shrink-0 items-center px-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-lg pr-1.5 pl-2 text-left transition-colors hover:bg-sidebar-accent">
              {current ? <SiteIcon site={current} /> : <Globe01 size={16} className="shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{current?.title ?? (route.site || "Pick a site")}</span>
              <ChevronSelectorVertical size={14} className="shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{org?.name ?? route.org} · v8 sites</DropdownMenuLabel>
            {sites.error ? (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">{sites.error}</p>
            ) : !sites.items ? (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading…</p>
            ) : sites.items.length === 0 ? (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">No v8 sites in this organization yet.</p>
            ) : (
              sites.items.map((s) => (
                <DropdownMenuItem key={s.id} onSelect={() => go(`/${route.org}/${s.site}/${route.site ? route.section : "editor"}`)}>
                  <SiteIcon site={s} />
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  {s.site === route.site && <Check size={14} />}
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pt-3 pb-2">
        {route.site ? (
          SECTIONS.map((s) => {
            const active = s.id === route.section;
            const group = s.id === "editor" ? "CMS" : s.id === "monitoring" ? "Monitoring" : s.id === "hosting" ? "Site" : null;
            return (
              <Fragment key={s.id}>
                {group && <p className="px-2 pt-3 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase first:pt-0">{group}</p>}
                <a
                  key={s.id}
                  href={`/${route.org}/${route.site}/${s.id}`}
                  aria-current={active ? "page" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    go(`/${route.org}/${route.site}/${s.id}`);
                  }}
                  className={cn(
                    "flex h-8 items-center gap-2 rounded-lg px-2 text-sm transition-colors",
                    active
                      ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                      : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground",
                  )}
                >
                  <s.icon size={16} className={active ? "text-foreground" : "text-sidebar-foreground/70"} />
                  <span className="flex-1 truncate">{s.label}</span>
                  {!s.ready && <span className="text-2xs text-muted-foreground">soon</span>}
                </a>
              </Fragment>
            );
          })
        ) : sites.items ? (
          sites.items.map((s) => (
            <a
              key={s.id}
              href={`/${route.org}/${s.site}/editor`}
              onClick={(e) => {
                e.preventDefault();
                go(`/${route.org}/${s.site}/editor`);
              }}
              className="flex h-8 items-center gap-2 rounded-lg px-2 text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
            >
              <SiteIcon site={s} />
              <span className="truncate">{s.title}</span>
            </a>
          ))
        ) : sites.error ? (
          <p className="px-2 text-xs text-muted-foreground">{sites.error}</p>
        ) : route.org ? (
          [0, 1, 2].map((i) => <Skeleton key={i} className="mx-2 my-1 h-6" />)
        ) : null}
      </div>
    </aside>
  );
}

function SiteIcon({ site }: { site: SiteItem }) {
  return <Avatar url={site.icon ?? undefined} fallback={site.title} size="xs" className="shrink-0 rounded-md" />;
}

type Sites = { org: string | null; items?: SiteItem[]; error?: string };

function useSites(org: string | null): Sites {
  const [state, setState] = useState<Sites>({ org: null });
  useEffect(() => {
    if (!org) return;
    let live = true;
    setState({ org });
    fetch(`/api/${encodeURIComponent(org)}/sites`).then(
      async (r) => {
        if (!live) return;
        if (r.status === 401) return login();
        if (!r.ok)
          return setState({
            org,
            error: r.status === 403 ? "You cannot list the projects of this organization." : `Could not load the sites (HTTP ${r.status}).`,
          });
        setState({
          org,
          items: ((await r.json()) as { sites: SiteItem[] }).sites,
        });
      },
      () => live && setState({ org, error: "Could not load the sites." }),
    );
    return () => {
      live = false;
    };
  }, [org]);
  return state.org === org ? state : { org };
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
