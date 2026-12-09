// The home at `/` (direction B, "command center"): a greeting, a ⌘K search over every org and site, two big "New
// site" / "New organization" cards, the recent sites and the orgs. And the first-run wizard for a person without an
// organization (see wizard.tsx).
import { Avatar } from "@decocms/ui/components/avatar.tsx";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@decocms/ui/components/command.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Building02, ChevronRight, Globe01, Plus, SearchSm } from "@untitledui/icons";
import { useEffect, useState, type ReactNode } from "react";
import { eachLimited, greeting, readRecent, searchHits, SEARCH_PARALLEL, type LandingOrg, type LandingSite, type RecentSite } from "./logic";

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
      <a href="/" className="flex items-center gap-2 rounded-md focus-ring">
        <span className="flex size-7 items-center justify-center rounded-lg bg-brand text-brand-foreground">
          <Globe01 size={15} />
        </span>
        <span className="text-sm font-semibold text-foreground">deco Editor</span>
      </a>
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2">{children}</div>
      {account}
    </header>
  );
}

const Kbd = ({ children }: { children: ReactNode }) => (
  <kbd className="hidden h-5 items-center rounded border border-border bg-muted px-1.5 font-sans text-2xs text-muted-foreground sm:inline-flex">{children}</kbd>
);

export function Home({
  me,
  api,
  account,
  onCreate,
}: {
  me: { name: string | null; email: string; organizations: HomeOrg[] };
  api: LandingApi;
  account: ReactNode;
  /** Opens the existing create dialog: a new org, or a new site in `org`. */
  onCreate(kind: "org" | "site", org?: string): void;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [recent] = useState<RecentSite[]>(() => readRecent());
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
  const orgs = me.organizations;
  const orgName = (slug: string) => orgs.find((o) => o.slug === slug)?.name ?? slug;
  const shown = recent.filter((r) => orgs.some((o) => o.slug === r.org)).slice(0, 5);
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <TopBar account={account}>
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="flex h-8 items-center gap-2 rounded-lg border border-border px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent focus-ring"
          aria-label="Search sites and organizations"
        >
          <SearchSm size={15} />
          <span className="hidden sm:inline">Search</span>
          <Kbd>⌘K</Kbd>
        </button>
      </TopBar>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-10 md:py-20">
          <div className="flex flex-col gap-1.5 text-center">
            <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">What do you want to work on{me.name ? `, ${me.name.trim().split(/\s+/)[0]}` : ""}?</h1>
            <p className="text-sm text-muted-foreground">{greeting(null)}. Jump to a site or organization, or create something new.</p>
          </div>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex h-12 w-full items-center gap-3 rounded-xl border border-border bg-background px-4 text-left text-sm text-muted-foreground shadow-xs transition-colors hover:border-foreground/20 focus-ring"
          >
            <SearchSm size={18} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">Search sites and organizations…</span>
            <Kbd>⌘K</Kbd>
          </button>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <NewSiteCard orgs={orgs} onPick={(org) => onCreate("site", org)} />
            <BigCard icon={<Building02 size={20} />} title="New organization" body="For a new client or team" onClick={() => onCreate("org")} />
          </div>
          <section className="flex flex-col gap-2" aria-labelledby="recent-h">
            <h2 id="recent-h" className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Recent
            </h2>
            {shown.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">Sites you open show up here.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border">
                {shown.map((r) => (
                  <li key={`${r.org}/${r.site}`}>
                    <a
                      href={`/${r.org}/${r.site}/editor`}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        api.go(`/${r.org}/${r.site}/editor`);
                      }}
                      className="flex h-12 items-center gap-3 px-4 text-sm transition-colors hover:bg-accent/60 focus-ring"
                    >
                      <Avatar fallback={r.title} size="xs" className="shrink-0 rounded-md" />
                      <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                      <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:block">{orgName(r.org)}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{ago(r.at)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="flex flex-col gap-2" aria-labelledby="orgs-h">
            <h2 id="orgs-h" className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Organizations
            </h2>
            <div className="flex flex-wrap gap-2">
              {orgs.map((o) => (
                <a
                  key={o.id}
                  href={`/${o.slug}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    api.go(`/${o.slug}`);
                  }}
                  className="flex h-9 max-w-full items-center gap-2 rounded-lg border border-border px-2.5 text-sm transition-colors hover:bg-accent focus-ring"
                >
                  <Avatar url={o.logo ?? undefined} fallback={o.name} size="2xs" className="shrink-0 rounded" />
                  <span className="truncate">{o.name}</span>
                </a>
              ))}
              <button
                type="button"
                onClick={() => onCreate("org")}
                className="flex h-9 items-center gap-1.5 rounded-lg border border-dashed border-border px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent focus-ring"
              >
                <Plus size={14} /> New org
              </button>
            </div>
          </section>
        </div>
      </main>
      {searchOpen && <SearchDialog orgs={orgs} api={api} onOpenChange={setSearchOpen} />}
    </div>
  );
}

const ago = (t: number) => {
  const d = (t - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [u, s] of [["day", 86400], ["hour", 3600], ["minute", 60]] as const) if (Math.abs(d) >= s) return rtf.format(Math.round(d / s), u);
  return "just now";
};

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
  const card = <BigCard icon={<Plus size={20} />} title="New site" body={orgs.length === 1 ? `In ${orgs[0]!.name}` : "Pick an organization, connect a repo next"} />;
  if (orgs.length === 1) return <div onClick={() => onPick(orgs[0]!.slug)}>{card}</div>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <div>{card}</div>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Create the site in…</DropdownMenuLabel>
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
    <CommandDialog open onOpenChange={onOpenChange} shouldFilter={false} title="Search" description="Find a site or an organization" className="top-[15%] translate-y-0 sm:max-w-xl">
      <CommandInput value={query} onValueChange={setQuery} placeholder="Search sites and organizations…" />
      <CommandList className="max-h-[min(420px,60dvh)]">
        {!loading && <CommandEmpty>Nothing matches “{query}”.</CommandEmpty>}
        {siteHits.length > 0 && (
          <CommandGroup heading="Sites">
            {siteHits.map((h) => (
              <CommandItem key={`${h.org.slug}/${h.site.id}`} value={`site:${h.org.slug}/${h.site.id}`} onSelect={() => pick(() => api.openSite(h.org.slug, h.site))}>
                <Avatar url={(h.site as HomeSite).icon ?? undefined} fallback={h.site.title} size="xs" className="shrink-0 rounded-md" />
                <span className="min-w-0 flex-1 truncate">{h.site.title}</span>
                <span className="shrink-0 truncate text-xs text-muted-foreground">{h.org.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {orgHits.length > 0 && (
          <CommandGroup heading="Organizations">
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
          <div className={cn("flex flex-col gap-2 px-4 py-3", hits.length > 0 && "border-t border-border")} aria-label="Loading sites">
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-4 w-2/5" />
          </div>
        )}
      </CommandList>
    </CommandDialog>
  );
}
