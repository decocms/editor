// The org / site selector, shared by the standalone app and the MCP app: the breadcrumb bar on top (org ▾ / site ▾)
// with its popover (search, recent sites, the org's sites, the orgs; ↑/↓, Enter, Esc; ⌘K opens it), the home with no
// org (recent sites and orgs as cards) and the org page (its sites as cards, the projects with no site slug behind
// "Show more"). On a phone the org and the site are one button that opens the same list as a drawer from the bottom
// (`SiteSwitcher`). Navigation and data come from a `SelectorApi`: fetch and the router in standalone, MCP calls in the app.
import { tr, trn } from "@/i18n/use-t.ts";
import { OrgAvatar, SiteMark } from "./avatars.tsx";
import { Popover, PopoverAnchor, PopoverContent } from "@decocms/ui/components/popover.tsx";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Building02, Check, ChevronDown, ChevronSelectorVertical, Plus, SearchSm } from "@untitledui/icons";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@decocms/ui/components/drawer.tsx";
import { useNarrow } from "./editor/focus";
import { splitSites, switcherOptions, type RecentSite, type SwitcherOption } from "./landing/logic";

export interface SelectorOrg {
  slug: string;
  name: string;
  logo?: string | null;
}

export interface SelectorSite {
  id: string;
  title: string;
  /** The site slug; null for a project that has none yet (it gets one when opened). */
  site: string | null;
  icon?: string | null;
  url?: string | null;
}

export interface SelectorApi {
  /** The person's orgs; undefined while they load. */
  orgs: SelectorOrg[] | undefined;
  /** The org's sites (cached by the caller). Throws with a readable message. */
  loadSites(org: string): Promise<SelectorSite[]>;
  /** The recent sites of this browser, newest first. */
  recent(): RecentSite[];
  goHome(): void;
  openOrg(org: string): void;
  /** Opens a site; a project with no site slug gets one first. */
  openSite(org: string, site: SelectorSite): void;
  /** "New organization" / "New site in org", when the host can create them. */
  onCreate?(kind: "org" | "site", org?: string): void;
}

/** The selector before the person's orgs are known: everything loads, nothing answers. */
export const LOADING_SELECTOR: SelectorApi = { orgs: undefined, loadSites: () => new Promise(() => {}), recent: () => [], goHome() {}, openOrg() {}, openSite() {} };

const host_ = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const recentSite = (r: RecentSite): SelectorSite => ({ id: r.site, title: r.title, site: r.site });
/** A plain click opens in place; a modified click keeps the browser's own link behavior. */
const plainClick = (e: React.MouseEvent, f: () => void) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  f();
};

/** The org's sites through `api.loadSites`: undefined while loading. */
export function useSiteList(api: SelectorApi, org: string | null): { items?: SelectorSite[]; error?: string } {
  const [state, setState] = useState<{ org: string; items?: SelectorSite[]; error?: string } | null>(null);
  useEffect(() => {
    if (!org) return;
    let live = true;
    setState({ org });
    api.loadSites(org).then(
      (items) => live && setState({ org, items }),
      (e: unknown) => live && setState({ org, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [org]);
  return state?.org === org ? state : {};
}

// ---- The bar ----

/**
 * The breadcrumb bar: the org and the site, each a button that opens the switcher. `leading`
 * goes first (e.g. a menu button), `children` on the right. `compact` fits a narrow panel (the MCP app). On a phone both
 * are one button (`SiteSwitcher`).
 */
export function OrgSiteBar({
  api,
  org,
  site,
  siteTitle,
  siteIcon,
  compact,
  leading,
  children,
  className,
}: {
  api: SelectorApi;
  org: string | null;
  site: string | null;
  siteTitle?: string;
  /** The open site's favicon, for its avatar in the crumb. */
  siteIcon?: string | null;
  compact?: boolean;
  leading?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState<null | "org" | "site">(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => (o ? null : "site"));
      }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
  const narrow = useNarrow();
  const o = api.orgs?.find((x) => x.slug === org);
  const orgName = o?.name ?? org ?? tr("common.organization");
  if (narrow)
    return (
      <header className={cn("flex h-12 shrink-0 items-center border-b border-border bg-background px-1", className)} data-fs-editor-topbar="">
        {leading}
        <SiteSwitcher api={api} org={org} site={site} siteTitle={siteTitle} siteIcon={siteIcon} open={open !== null} onOpenChange={(v) => setOpen(v ? "site" : null)} />
        {children}
      </header>
    );
  const crumb = "flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-sm text-foreground transition-colors hover:bg-accent focus-ring";
  return (
    <Popover open={open !== null} onOpenChange={(v) => !v && setOpen(null)}>
      <PopoverAnchor asChild>
        <header className={cn("flex h-12 shrink-0 items-center gap-1 border-b border-border bg-background px-2", className)} data-fs-editor-topbar="">
          {leading}
          <button type="button" className={cn(crumb, open === "org" && "bg-accent", compact ? "max-w-[45%]" : "max-w-60")} onClick={() => setOpen("org")} aria-label={tr("selector.switchOrganization", { name: org ? orgName : tr("selector.pickAnOrganization") })}>
            {org ? <OrgAvatar logo={o?.logo} name={orgName} size="2xs" className="shrink-0" /> : null}
            <span className={cn("truncate", !org && "text-muted-foreground")}>{org ? orgName : tr("selector.organizations")}</span>
            <ChevronSelectorVertical size={12} className="shrink-0 text-muted-foreground" />
          </button>
          {org && (
            <>
              <span className="shrink-0 text-muted-foreground/50">/</span>
              <button type="button" className={cn(crumb, open === "site" && "bg-accent", compact ? "max-w-[45%]" : "max-w-72")} onClick={() => setOpen("site")} aria-label={tr("selector.switchSite", { name: site ? (siteTitle ?? site) : tr("selector.pickASite") })}>
                {site && <SiteMark icon={siteIcon} title={siteTitle ?? site} size="xs" />}
                <span className={cn("truncate", !site && "text-muted-foreground")}>{site ? (siteTitle ?? site) : tr("common.selectASite")}</span>
                <ChevronSelectorVertical size={12} className="shrink-0 text-muted-foreground" />
              </button>
            </>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {!compact && (
              <button type="button" onClick={() => setOpen("site")} className="hidden items-center sm:flex" aria-label={tr("selector.openTheSwitcher")}>
                <Kbd>⌘K</Kbd>
              </button>
            )}
            {children}
          </div>
        </header>
      </PopoverAnchor>
      <PopoverContent align="start" sideOffset={-4} className={cn("p-0", compact ? "ml-2 w-[calc(100vw-1rem)]" : "ml-2 w-[min(400px,calc(100vw-1rem))]")}>
        {open && <SwitcherPopover api={api} org={org} site={site} scope={open} close={() => setOpen(null)} />}
      </PopoverContent>
    </Popover>
  );
}

export const Kbd = ({ children }: { children: ReactNode }) => (
  <kbd className="inline-flex h-5 items-center rounded border border-b-2 border-border bg-background px-1.5 font-mono text-2xs text-muted-foreground">{children}</kbd>
);

const GROUP_LABEL: Record<SwitcherOption<SelectorOrg, SelectorSite>["kind"], string> = { get recent() {
      return tr("selector.recent");
    }, get site() {
      return tr("common.sites");
    }, get org() {
      return tr("selector.organizations");
    } };

/**
 * The org and the site as one button, for a phone's top bar: the site over its org. It opens the switcher as a drawer
 * from the bottom. It fills the room the bar leaves, and long names are cut. While the orgs load, a name that is not known
 * is a bar, not its slug: the bar has the size of the name, so nothing moves.
 */
export function SiteSwitcher({
  api,
  org,
  site,
  siteTitle,
  siteIcon,
  open,
  onOpenChange,
}: {
  api: SelectorApi;
  org: string | null;
  site: string | null;
  siteTitle?: string;
  siteIcon?: string | null;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const o = api.orgs?.find((x) => x.slug === org);
  const orgName = o?.name ?? org;
  const siteName = site ? (siteTitle ?? site) : null;
  const loading = !!org && !api.orgs;
  const noSite = loading && !siteTitle;
  const bar = (w: string) => (
    <span className={cn("flex items-center", w === "w-14" ? "h-4" : "h-[1.09375rem]")}>
      <Skeleton className={cn("h-3", w)} />
    </span>
  );
  const label = orgName ? `${orgName} / ${siteName ?? tr("common.selectASite")}` : tr("common.organizationsAndSites");
  return (
    <div className="flex min-w-19 flex-1">
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        aria-label={tr("standalone.switchOrganizationOrSite", { label })}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex h-11 max-w-full min-w-11 items-center gap-1.5 rounded-lg px-1.5 text-left focus-ring active:bg-accent"
      >
        {/* The narrowest phones keep the room for the name. */}
        <span className="flex shrink-0 max-[374px]:hidden">
          {noSite ? <Skeleton className="size-6 rounded-md" /> : siteName ? <SiteMark icon={siteIcon} title={siteName} size="xs" /> : orgName ? <OrgAvatar logo={o?.logo} name={orgName} size="xs" /> : <Building02 size={18} className="text-muted-foreground" />}
        </span>
        <span className="flex min-w-0 flex-col">
          {noSite ? bar("w-20") : <span className="truncate text-sm leading-tight font-medium">{siteName ?? orgName ?? tr("common.organizationsAndSites")}</span>}
          {siteName && (loading ? bar("w-14") : <span className="truncate text-xs leading-tight text-muted-foreground">{orgName}</span>)}
        </span>
        <ChevronSelectorVertical size={12} className="shrink-0 text-muted-foreground" />
      </button>
      <Drawer open={open} onOpenChange={(v) => !v && onOpenChange(false)} repositionInputs={false}>
        <DrawerContent className="h-[88dvh] bg-background pb-[env(safe-area-inset-bottom)]">
          <DrawerHeader className="relative py-3">
            <DrawerTitle className="truncate px-14 text-center text-[17px]">{tr("common.organizationsAndSites")}</DrawerTitle>
            <button type="button" onClick={() => onOpenChange(false)} className="absolute top-1/2 right-4 -translate-y-1/2 text-[17px] font-semibold text-primary">
              {tr("common.done")}
            </button>
          </DrawerHeader>
          {open && <SwitcherPopover api={api} org={org} site={site} scope="site" close={() => onOpenChange(false)} sheet />}
        </DrawerContent>
      </Drawer>
    </div>
  );
}

/**
 * The switcher: one list with a search. From the org crumb (`scope` "org") only the orgs; else the recent sites, the
 * current org's sites, then the orgs. Keys: ↑/↓ move, Enter opens, Esc closes. `sheet`: in a drawer or in a phone's pill, with rows for a
 * finger, no key hints, and the search focused only where that does not open an on-screen keyboard over the list.
 */
export function SwitcherPopover({ api, org, site, scope, close, sheet }: { api: SelectorApi; org: string | null; site: string | null; scope: "org" | "site"; close(): void; sheet?: boolean }) {
  const [query, setQuery] = useState("");
  const [hl, setHl] = useState(0);
  const sites = useSiteList(api, scope === "site" ? org : null);
  const [recent] = useState(() => api.recent());
  const listRef = useRef<HTMLDivElement>(null);
  const all = switcherOptions(query, { orgs: api.orgs ?? [], org: scope === "site" ? org : null, sites: sites.items, recent: scope === "site" ? recent : [] });
  // The current one starts highlighted.
  useEffect(() => {
    const i = all.findIndex((x) => (x.kind === "site" ? x.org === org && x.site.site === site && !!site : x.kind === "org" && scope === "org" && x.org.slug === org));
    setHl(i >= 0 ? i : 0);
  }, [query, !!sites.items, !!api.orgs]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${hl}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hl]);
  const orgName = (slug: string) => api.orgs?.find((o) => o.slug === slug)?.name ?? slug;
  const orgOf = (slug: string) => api.orgs?.find((o) => o.slug === slug) ?? { name: slug };
  const pick = (x: SwitcherOption<SelectorOrg, SelectorSite>) => {
    close();
    if (x.kind === "org") api.openOrg(x.org.slug);
    else if (x.kind === "site") api.openSite(x.org, x.site);
    else api.openSite(x.recent.org, recentSite(x.recent));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (all.length) setHl((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (all[hl]) pick(all[hl]!);
    }
  };
  const row = sheet ? "h-11 gap-3 rounded-lg px-2 text-[15px]" : "h-8 gap-2 rounded-md px-2 text-sm";
  const [focusSearch] = useState(() => !sheet || !globalThis.matchMedia?.("(pointer: coarse)").matches);
  const loadingSites = scope === "site" && !!org && !sites.items && !sites.error;
  // In the drawer the sites load in their own place, before the orgs, so the orgs move as little as they can.
  const firstOrg = all.findIndex((x) => x.kind === "org");
  const sitesLoading = <SheetLoading title={tr("selector.sitesIn", { org: org ? orgName(org) : "" })} />;
  return (
    <div className={cn("flex flex-col", sheet && "min-h-0 flex-1")} onKeyDown={onKey}>
      <div className={cn("flex shrink-0 items-center gap-2", sheet ? "mx-4 mb-2 rounded-xl bg-muted px-3" : "border-b border-border px-3")}>
        <SearchSm size={16} className="shrink-0 text-muted-foreground" />
        <input
          autoFocus={focusSearch}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={scope === "org" ? tr("selector.findAnOrganization") : tr("selector.findASiteOrOrganization")}
          aria-label={tr("selector.findAnOrganizationOrSite")}
          role="combobox"
          aria-expanded
          aria-controls="switcher-list"
          aria-activedescendant={all[hl] ? `switcher-${hl}` : undefined}
          enterKeyHint="go"
          // 16px in the drawer: iOS zooms the page into a smaller field.
          className={cn("min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground", sheet ? "h-11 text-base" : "h-10 text-sm")}
        />
      </div>
      <div ref={listRef} id="switcher-list" role="listbox" aria-label={tr("common.organizationsAndSites")} className={cn("flex flex-col overflow-y-auto", sheet ? "min-h-0 flex-1 overscroll-contain px-3 pb-3" : "max-h-[min(360px,60dvh)] p-1.5")}>
        {all.map((x, i) => {
          const head = i === 0 || all[i - 1]!.kind !== x.kind;
          const before = sheet && loadingSites && i === firstOrg;
          const current = x.kind === "org" ? x.org.slug === org : x.kind === "site" ? x.org === org && !!site && x.site.site === site : false;
          return (
            <Fragment key={x.key}>
              {before && sitesLoading}
              {head && (
                <p className="shrink-0 truncate px-2 pt-1.5 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  {x.kind === "site" ? tr("selector.sitesIn", { org: orgName(x.org) }) : GROUP_LABEL[x.kind]}
                </p>
              )}
              <button
                id={`switcher-${i}`}
                data-i={i}
                role="option"
                aria-selected={i === hl}
                onMouseMove={() => setHl(i)}
                onClick={() => pick(x)}
                className={cn("flex w-full shrink-0 items-center text-left", row, i === hl ? "bg-accent text-accent-foreground" : "text-foreground", current && "font-medium")}
              >
                {x.kind === "org" ? (
                  <OrgAvatar logo={x.org.logo} name={x.org.name} size="xs" className="shrink-0" />
                ) : x.kind === "site" ? (
                  <SiteMark icon={x.site.icon} title={x.site.title} org={org ? null : orgOf(x.org)} size="xs" surface="popover" />
                ) : (
                  <SiteMark title={x.recent.title} org={org ? null : orgOf(x.recent.org)} size="xs" surface="popover" />
                )}
                <span className="min-w-0 flex-1 truncate">{x.kind === "org" ? x.org.name : x.kind === "site" ? x.site.title : x.recent.title}</span>
                {x.kind === "recent" && <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{orgName(x.recent.org)}</span>}
                {x.kind === "site" && !x.site.site && <span className="shrink-0 text-xs text-muted-foreground">{tr("selector.noSiteYet")}</span>}
                {current && <Check size={14} className="shrink-0" />}
              </button>
            </Fragment>
          );
        })}
        {sheet && loadingSites && firstOrg < 0 && sitesLoading}
        {!sheet && loadingSites && [0, 1].map((i) => <Skeleton key={i} className="mx-2 my-1.5 h-5" />)}
        {!sheet && !api.orgs && [0, 1].map((i) => <Skeleton key={`o${i}`} className="mx-2 my-1.5 h-5" />)}
        {sheet && !api.orgs && <SheetLoading title={tr("selector.organizations")} />}
        {sites.error && <p className="px-2 py-1.5 text-sm text-muted-foreground">{sites.error}</p>}
        {!loadingSites && api.orgs && all.length === 0 && <p className="px-2 py-6 text-center text-sm text-muted-foreground">{tr("selector.nothingMatches", { query })}</p>}
      </div>
      {api.onCreate && (
        <div className={cn("flex shrink-0 gap-1 border-t border-border", sheet ? "flex-wrap px-3 py-1.5" : "p-1.5")}>
          {scope === "site" && org && (
            <button type="button" onClick={() => (close(), api.onCreate!("site", org))} className={cn("flex flex-1 items-center whitespace-nowrap text-muted-foreground hover:bg-accent", row)}>
              <Plus size={14} /> {tr("common.newSite")}
            </button>
          )}
          <button type="button" onClick={() => (close(), api.onCreate!("org"))} className={cn("flex flex-1 items-center whitespace-nowrap text-muted-foreground hover:bg-accent", row)}>
            <Plus size={14} /> {tr("common.newOrganization")}
          </button>
        </div>
      )}
      {!sheet && (
        <div className="flex gap-3 border-t border-border bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
          <span>{tr("selector.move")}</span>
          <span>{tr("selector.enterOpen")}</span>
          <span>{tr("selector.escClose")}</span>
        </div>
      )}
    </div>
  );
}

/** A group of the drawer while it loads: its title and three rows, at the size of the loaded ones. */
function SheetLoading({ title }: { title: string }) {
  return (
    <>
      <p className="shrink-0 truncate px-2 pt-1.5 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">{title}</p>
      {["w-32", "w-24", "w-28"].map((w) => (
        <div key={w} className="flex h-11 shrink-0 items-center gap-3 px-2" aria-hidden>
          <Skeleton className="size-6 shrink-0 rounded-md" />
          <Skeleton className={cn("h-3.5", w)} />
        </div>
      ))}
    </>
  );
}

// ---- Cards ----

const CARD =
  "flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-background text-left shadow-xs transition-all hover:-translate-y-px hover:border-foreground/20 hover:shadow-sm focus-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0";

export function OrgCard({ org, href, onOpen, compact }: { org: SelectorOrg; href?: string; onOpen(): void; compact?: boolean }) {
  return (
    <a href={href ?? `/${org.slug}`} onClick={(e) => plainClick(e, onOpen)} className={cn(CARD, compact ? "px-3 py-2.5" : "p-4")}>
      <span className="flex min-w-0 items-center gap-3">
        <OrgAvatar logo={org.logo} name={org.name} size={compact ? "sm" : "base"} className="shrink-0" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium text-foreground">{org.name}</span>
          <span className="truncate text-xs text-muted-foreground">{org.slug}</span>
        </span>
      </span>
    </a>
  );
}

/** A plain site card: icon, name, address (or "no site yet" for a project with no site slug). */
export function SiteCard({ site: s, org, sub, href, onOpen, compact }: { site: SelectorSite; org?: SelectorOrg | { name: string }; sub?: string; href?: string; onOpen(): void; compact?: boolean }) {
  return (
    <a href={href ?? "#"} onClick={(e) => plainClick(e, onOpen)} className={cn(CARD, compact ? "px-3 py-2.5" : "p-4", !s.site && "bg-muted/30")}>
      <span className="flex min-w-0 items-center gap-3">
        <SiteMark icon={s.icon} title={s.title} org={org} size={compact ? "sm" : "base"} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-foreground">{s.title}</span>
          <span className="truncate text-xs text-muted-foreground">{sub ?? (s.url ? host_(s.url) : (s.site ?? ""))}</span>
        </span>
        {!s.site && <span className="shrink-0 rounded-md border border-warning/40 bg-warning/10 px-1.5 text-2xs text-warning-foreground dark:text-warning">{tr("selector.noSiteYet")}</span>}
      </span>
    </a>
  );
}

/** The grid for cards: one column when `compact`, else up to three. */
export const cardGrid = (compact?: boolean) => cn("grid gap-3", compact ? "grid-cols-1 gap-2" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3");

/**
 * An org's projects as cards: the sites first; the projects with no site slug behind "Show more (N)" (open at once
 * when there is no site at all, or when `showAll`, e.g. while searching).
 */
export function SiteGrid<T extends { id: string; site: string | null }>({ items, render, compact, showAll }: { items: T[]; render(item: T): ReactNode; compact?: boolean; showAll?: boolean }) {
  const [more, setMore] = useState(false);
  const { sites, more: rest } = splitSites(items);
  const open = more || showAll || sites.length === 0;
  return (
    <div className="flex flex-col gap-3">
      <div className={cardGrid(compact)}>
        {sites.map((s) => (
          <Fragment key={s.id}>{render(s)}</Fragment>
        ))}
        {open &&
          rest.map((s) => (
            <Fragment key={s.id}>{render(s)}</Fragment>
          ))}
      </div>
      {rest.length > 0 && !(showAll || sites.length === 0) && (
        <button
          type="button"
          onClick={() => setMore((m) => !m)}
          aria-expanded={more}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-border bg-muted/30 px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent focus-ring"
        >
          {more ? tr("selector.showLess") : tr("selector.showMore", { count: rest.length })}
          <ChevronDown size={14} className={cn("transition-transform", more && "rotate-180")} />
        </button>
      )}
    </div>
  );
}

// ---- Pages ----

const SectionTitle = ({ children }: { children: ReactNode }) => <h2 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{children}</h2>;

/** The home with no org: the recent sites and the orgs, as cards. `before` goes on top (e.g. a greeting). */
export function SelectorHome({ api, compact, before }: { api: SelectorApi; compact?: boolean; before?: ReactNode }) {
  const [recent] = useState(() => api.recent());
  const orgs = api.orgs;
  const orgName = (slug: string) => orgs?.find((o) => o.slug === slug)?.name ?? slug;
  const shown = recent.filter((r) => !orgs || orgs.some((o) => o.slug === r.org)).slice(0, compact ? 4 : 6);
  return (
    <div className={cn("mx-auto flex w-full flex-col gap-6", compact ? "px-3.5 py-4" : "max-w-5xl px-6 py-10 md:py-14")}>
      {before}
      {shown.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <SectionTitle>{tr("selector.recentSites")}</SectionTitle>
          <div className={cardGrid(compact)}>
            {shown.map((r) => (
              <SiteCard key={`${r.org}/${r.site}`} site={recentSite(r)} org={orgs?.find((o) => o.slug === r.org) ?? { name: orgName(r.org) }} sub={orgName(r.org)} href={`/${r.org}/${r.site}/editor`} onOpen={() => api.openSite(r.org, recentSite(r))} compact={compact} />
            ))}
          </div>
        </section>
      )}
      <section className="flex flex-col gap-2.5">
        <SectionTitle>{tr("selector.organizations")}</SectionTitle>
        {!orgs ? (
          <div className={cardGrid(compact)}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className={cn("rounded-xl", compact ? "h-14" : "h-[74px] max-sm:h-18")} />
            ))}
          </div>
        ) : orgs.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{tr("selector.youAreNotInAnOrganization")}</p>
        ) : (
          <div className={cardGrid(compact)}>
            {orgs.map((o) => (
              <OrgCard key={o.slug} org={o} onOpen={() => api.openOrg(o.slug)} compact={compact} />
            ))}
            {api.onCreate && (
              <button
                type="button"
                onClick={() => api.onCreate!("org")}
                className={cn("flex items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 text-sm text-muted-foreground transition-colors hover:bg-accent focus-ring", compact ? "py-2.5" : "min-h-[74px]")}
              >
                <Plus size={14} /> {tr("common.newOrganization")}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** An org's page with plain cards (the MCP app; standalone has its own cards with the sites' state). */
export function OrgSites({ api, org, compact }: { api: SelectorApi; org: string; compact?: boolean }) {
  const [query, setQuery] = useState("");
  // On a phone the search is there from the start, not from the 7th site: nothing moves when the sites arrive.
  const phone = useNarrow();
  const sites = useSiteList(api, org);
  const o = api.orgs?.find((x) => x.slug === org);
  const name = o?.name ?? org;
  const q = query.trim().toLowerCase();
  const list = (sites.items ?? []).filter((s) => !q || s.title.toLowerCase().includes(q) || !!s.site?.includes(q) || !!s.url?.toLowerCase().includes(q));
  return (
    <div className={cn("mx-auto flex w-full flex-col gap-4", compact ? "px-3.5 py-4" : "max-w-5xl px-6 py-10")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <OrgAvatar logo={o?.logo} name={name} size={compact ? "sm" : "md"} className="shrink-0" />
          <div className="flex min-w-0 flex-col">
            <h1 className="truncate font-semibold text-foreground">{name}</h1>
            <p className="text-xs text-muted-foreground">{sites.items ? trn("selector.sites", splitSites(sites.items).sites.length) : tr("common.loadingSites")}</p>
          </div>
        </div>
        {api.onCreate && (
          <button type="button" onClick={() => api.onCreate!("site", org)} className="flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-sm hover:bg-accent focus-ring">
            <Plus size={14} /> {tr("common.newSite")}
          </button>
        )}
      </div>
      {(phone || (sites.items?.length ?? 0) > 6) && (
        <label className="flex h-9 w-full items-center gap-2 rounded-lg border border-border bg-background px-3 focus-within:ring-2 focus-within:ring-ring/30">
          <SearchSm size={16} className="shrink-0 text-muted-foreground" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("common.searchSites")} aria-label={tr("common.searchSites")} className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
        </label>
      )}
      {sites.error ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{sites.error}</p>
      ) : !sites.items ? (
        <div className={cardGrid(compact)}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 rounded-xl" />
          ))}
        </div>
      ) : sites.items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{tr("selector.thisOrganizationHasNoSiteYet")}</p>
      ) : list.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{tr("common.noSitesMatch", { query })}</p>
      ) : (
        <SiteGrid items={list} compact={compact} showAll={!!q} render={(s) => <SiteCard site={s} href={s.site ? `/${org}/${s.site}/editor` : undefined} onOpen={() => api.openSite(org, s)} compact={compact} />} />
      )}
    </div>
  );
}
