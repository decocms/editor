// sites.decocms.com: sign in with deco Studio; a sidebar switches org and site; /:org/:site/:section opens the editor.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Editor, isSection, type Host, type Section, type SiteAccess, type SiteSettings } from "./editor";

interface Me {
  email: string;
  name: string | null;
  organizations: Array<{ id: string; slug: string; name: string }>;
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
  const body = (await r.json().catch(() => null)) as { message?: string } | null;
  return new Error(body?.message || `Could not ${what} (HTTP ${r.status}).`);
}

const base = (org: string, site: string) => `/api/${encodeURIComponent(org)}/${encodeURIComponent(site)}`;

const host: Host = {
  kind: "standalone",
  async access(org, site) {
    const r = await fetch(`${base(org, site)}/access`);
    if (!r.ok) throw await failure(r, "open this site");
    return r.json();
  },
  async releases(org, site, cursor) {
    const r = await fetch(`${base(org, site)}/releases${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (!r.ok) throw await failure(r, "list the releases");
    return r.json();
  },
  async saveSettings(org, site, patch) {
    const r = await fetch(`${base(org, site)}/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
    if (!r.ok) throw await failure(r, "change the settings of this site");
    return ((await r.json()) as { settings: SiteSettings }).settings;
  },
};

const login = () => location.assign(`/auth/studio/start?next=${encodeURIComponent(location.pathname)}`);

interface Route {
  org: string | null;
  site: string | null;
  section: Section;
}

function readRoute(): Route {
  const [org, site, section] = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  return { org: org ?? null, site: site ?? null, section: isSection(section) ? section : "preview" };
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
    fetch("/api/me").then(async (r) => setMe(r.ok ? await r.json() : null), () => setMe(null));
  }, []);
  // "/" opens the first organization.
  useEffect(() => {
    if (me && !route.org && me.organizations[0]) go(`/${me.organizations[0].slug}`);
  }, [me, route.org]);
  if (me === undefined) return <p className="empty">Loading…</p>;
  if (me === null)
    return (
      <div className="center">
        <h1>deco Sites</h1>
        <p className="muted">Edit and publish your v8 sites.</p>
        <button className="primary" onClick={login}>
          Sign in with deco Studio
        </button>
      </div>
    );
  return (
    <div className="shell">
      <Sidebar me={me} route={route} go={go} />
      <div className="content">
        {route.org && route.site ? (
          <SitePage key={`${route.org}/${route.site}`} org={route.org} site={route.site} section={route.section} go={go} />
        ) : me.organizations.length === 0 ? (
          <p className="empty">You are not in any organization in deco Studio.</p>
        ) : (
          <p className="empty">Pick a site on the left.</p>
        )}
      </div>
    </div>
  );
}

function Sidebar({ me, route, go }: { me: Me; route: Route; go(path: string): void }) {
  const [open, setOpen] = useState(false); // the site list on narrow screens
  const org = route.org;
  const sites = useSites(org);
  const current = sites.items?.find((s) => s.site === route.site);
  return (
    <aside className={`sidebar${open ? " open" : ""}`}>
      <div className="brand">
        <strong>deco Sites</strong>
        <button className="menu" aria-expanded={open} aria-controls="site-list" onClick={() => setOpen(!open)}>
          {current?.title ?? "Sites"} ▾
        </button>
      </div>
      <div id="site-list" className="sidebar-body">
        <label className="field">
          <span className="muted small">Organization</span>
          <select value={org ?? ""} onChange={(e) => go(`/${e.target.value}`)}>
            {!org && <option value="">Pick one</option>}
            {org && !me.organizations.some((o) => o.slug === org) && <option value={org}>{org}</option>}
            {me.organizations.map((o) => (
              <option key={o.id} value={o.slug}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <span className="muted small">Sites</span>
        {sites.error ? (
          <p className="muted small">{sites.error}</p>
        ) : !sites.items ? (
          <p className="muted small">{org ? "Loading…" : ""}</p>
        ) : sites.items.length === 0 ? (
          <p className="muted small">No v8 sites in this organization yet.</p>
        ) : (
          <ul className="site-list">
            {sites.items.map((s) => (
              <li key={s.id}>
                <a
                  href={`/${org}/${s.site}/${route.section}`}
                  className={s.site === route.site ? "on" : ""}
                  aria-current={s.site === route.site ? "page" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    setOpen(false);
                    go(`/${org}/${s.site}/${route.site ? route.section : "preview"}`);
                  }}
                >
                  {s.icon ? <img src={s.icon} alt="" width={20} height={20} /> : <span className="dot" />}
                  <span className="name">{s.title}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        <div className="me muted small">
          {me.email}
          <button className="link" onClick={() => fetch("/auth/logout", { method: "POST" }).then(() => location.assign("/"))}>
            Sign out
          </button>
        </div>
      </div>
    </aside>
  );
}

function useSites(org: string | null) {
  const [state, setState] = useState<{ org: string | null; items?: SiteItem[]; error?: string }>({ org: null });
  useEffect(() => {
    if (!org) return;
    let live = true;
    setState({ org });
    fetch(`/api/${encodeURIComponent(org)}/sites`).then(
      async (r) => {
        if (!live) return;
        if (r.status === 401) return login();
        if (!r.ok) return setState({ org, error: r.status === 403 ? "You cannot list the projects of this organization." : `Could not load the sites (HTTP ${r.status}).` });
        setState({ org, items: ((await r.json()) as { sites: SiteItem[] }).sites });
      },
      () => live && setState({ org, error: "Could not load the sites." }),
    );
    return () => {
      live = false;
    };
  }, [org]);
  return state.org === org ? state : { org };
}

function SitePage({ org, site, section, go }: { org: string; site: string; section: Section; go(path: string): void }) {
  const [state, setState] = useState<{ access?: SiteAccess; error?: string }>({});
  useEffect(() => {
    host.access(org, site).then(
      (access) => setState({ access }),
      (e: Error) => (e.message === "unauthenticated" ? login() : setState({ error: e.message })),
    );
  }, [org, site]);
  if (state.error) return <p className="empty">{state.error}</p>;
  if (!state.access) return <p className="empty">Loading {site}…</p>;
  return <Editor access={state.access} host={host} section={section} onSection={(s) => go(`/${org}/${site}/${s}`)} />;
}

createRoot(document.getElementById("root")!).render(<App />);
