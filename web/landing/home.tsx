// The home at `/`: the org / site bar (⌘K), a greeting, a search over every org and site, two big "New site" / "New
// organization" cards, then the recent sites and the orgs as cards (web/selector.tsx). And the first-run wizard for a person without an
// organization (see wizard.tsx).
import { tr } from "@/i18n/use-t.ts";
import { Avatar } from "@decocms/ui/components/avatar.tsx";
import { SiteAvatar } from "@decocms/ui/components/site-avatar.tsx";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@decocms/ui/components/command.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Building02, ChevronRight, Globe01, Plus, SearchSm } from "@untitledui/icons";
import { useEffect, useState, type ReactNode } from "react";
import { SelectorHome, type SelectorApi } from "../selector";
import { eachLimited, greeting, searchHits, SEARCH_PARALLEL, type LandingOrg, type LandingSite } from "./logic";

export interface HomeOrg extends LandingOrg {
  id: string;
  logo?: string | null;
}

export interface HomeSite extends LandingSite {
  icon?: string | null;
}

export interface LandingApi {
  /** The org's sites (cached for the page's life). Throws when they cannot be read. */
  loadSites(org: string): Promise<HomeSite[]>;
  openSite(org: string, site: HomeSite): void;
  go(path: string): void;
}

/** The bar on top of the home and the wizard: the product, then whatever `children` adds, then the account menu. */
export function TopBar({ account, children }: { account: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4 md:px-6">
      <a href="/" aria-label={tr("home.home")} className="flex items-center gap-2 rounded-md focus-ring">
        <span className="flex size-7 items-center justify-center rounded-lg bg-brand text-brand-foreground">
          <Globe01 size={15} />
        </span>
      </a>
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2">{children}</div>
      {account}
    </header>
  );
}

export function Home({
  me,
  api,
  selector,
  onCreate,
}: {
  me: { name: string | null; email: string; organizations: HomeOrg[] };
  api: LandingApi;
  /** The org / site cards (web/selector.tsx). */
  selector: SelectorApi;
  /** Opens the existing create dialog: a new org, or a new site in `org`. */
  onCreate(kind: "org" | "site", org?: string): void;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const orgs = me.organizations;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background text-foreground">
      <main className="min-h-0 flex-1 overflow-y-auto">
        <SelectorHome
          api={selector}
          before={
            <>
              <div className="flex flex-col gap-1.5 text-center">
                <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{me.name?.trim() ? tr("home.whatToWorkOnName", { name: me.name.trim().split(/\s+/)[0]! }) : tr("home.whatToWorkOn")}</h1>
                <p className="text-sm text-muted-foreground">{tr("home.jumpTo", { greeting: greeting(null) })}</p>
              </div>
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="mx-auto flex h-12 w-full max-w-2xl items-center gap-3 rounded-xl border border-border bg-background px-4 text-left text-sm text-muted-foreground shadow-xs transition-colors hover:border-foreground/20 focus-ring"
              >
                <SearchSm size={18} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{tr("home.searchEvery")}</span>
              </button>
              <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2">
                <NewSiteCard orgs={orgs} onPick={(org) => onCreate("site", org)} />
                <BigCard icon={<Building02 size={20} />} title={tr("common.newOrganization")} body={tr("home.forANewClient")} onClick={() => onCreate("org")} />
              </div>
            </>
          }
        />
      </main>
      {searchOpen && <SearchDialog orgs={orgs} api={api} onOpenChange={setSearchOpen} />}
    </div>
  );
}

function BigCard({ icon, title, body, onClick }: { icon: ReactNode; title: string; body: ReactNode; onClick?(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-4 rounded-xl border border-border bg-background p-4 text-left shadow-xs transition-all hover:-translate-y-px hover:border-foreground/20 hover:shadow-sm focus-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0 md:p-5"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium text-foreground">{title}</span>
        <span className="truncate text-sm text-muted-foreground">{body}</span>
      </span>
      <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
    </button>
  );
}

/** "New site": with one org it goes straight to the create dialog; with more it asks which org first. */
function NewSiteCard({ orgs, onPick }: { orgs: HomeOrg[]; onPick(org: string): void }) {
  const card = <BigCard icon={<Plus size={20} />} title={tr("common.newSite")} body={orgs.length === 1 ? tr("home.inOrg", { name: orgs[0]!.name }) : tr("home.pickAnOrganization")} />;
  if (orgs.length === 1) return <div onClick={() => onPick(orgs[0]!.slug)}>{card}</div>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <div>{card}</div>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{tr("home.createTheSiteIn")}</DropdownMenuLabel>
        {orgs.map((o) => (
          <DropdownMenuItem key={o.id} onSelect={() => onPick(o.slug)}>
            <Avatar url={o.logo ?? undefined} fallback={o.name} size="2xs" className="shrink-0 rounded" />
            <span className="truncate">{o.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** ⌘K: every org, and the sites of each (read a few orgs at a time, as the dialog opens), filtered by searchHits. */
function SearchDialog({ orgs, api, onOpenChange }: { orgs: HomeOrg[]; api: LandingApi; onOpenChange(open: boolean): void }) {
  const [query, setQuery] = useState("");
  const [sites, setSites] = useState<ReadonlyMap<string, HomeSite[]>>(new Map());
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    void eachLimited(orgs, SEARCH_PARALLEL, async (o) => {
      const list = await api.loadSites(o.slug);
      if (live) setSites((m) => new Map(m).set(o.slug, list));
    }).then(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [orgs]);
  const hits = searchHits(query, orgs, sites);
  const orgHits = hits.filter((h) => h.kind === "org");
  const siteHits = hits.filter((h) => h.kind === "site");
  const pick = (path: () => void) => {
    onOpenChange(false);
    path();
  };
  return (
    <CommandDialog open onOpenChange={onOpenChange} shouldFilter={false} title={tr("common.search")} description={tr("home.findASite")} className="top-[15%] translate-y-0 sm:max-w-xl">
      <CommandInput value={query} onValueChange={setQuery} placeholder={tr("home.searchSitesAndOrganizations")} />
      <CommandList className="max-h-[min(420px,60dvh)]">
        {!loading && <CommandEmpty>{tr("selector.nothingMatches", { query })}</CommandEmpty>}
        {siteHits.length > 0 && (
          <CommandGroup heading={tr("common.sites")}>
            {siteHits.map((h) => (
              <CommandItem key={`${h.org.slug}/${h.site.id}`} value={`site:${h.org.slug}/${h.site.id}`} onSelect={() => pick(() => api.openSite(h.org.slug, h.site))}>
                <SiteAvatar icon={(h.site as HomeSite).icon} title={h.site.title} org={h.org as HomeOrg} size="xs" surface="popover" className="rounded-md" />
                <span className="min-w-0 flex-1 truncate">{h.site.title}</span>
                <span className="shrink-0 truncate text-xs text-muted-foreground">{h.org.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {orgHits.length > 0 && (
          <CommandGroup heading={tr("selector.organizations")}>
            {orgHits.map((h) => (
              <CommandItem key={h.org.slug} value={`org:${h.org.slug}`} onSelect={() => pick(() => api.go(`/${h.org.slug}`))}>
                <Avatar url={(h.org as HomeOrg).logo ?? undefined} fallback={h.org.name} size="xs" className="shrink-0 rounded-md" />
                <span className="min-w-0 flex-1 truncate">{h.org.name}</span>
                {!sites.has(h.org.slug) && loading && <Spinner className="size-3 text-muted-foreground" />}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {loading && (
          <div className={cn("flex flex-col gap-2 px-4 py-3", hits.length > 0 && "border-t border-border")} aria-label={tr("common.loadingSites")}>
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-4 w-2/5" />
          </div>
        )}
      </CommandList>
    </CommandDialog>
  );
}
