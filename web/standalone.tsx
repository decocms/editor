// sites.decocms.com: sign in with deco Studio, pick an org, open /:org/:site.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Editor, type Host, type SiteAccess } from "./editor";

interface Me {
  email: string;
  name: string | null;
  organizations: Array<{ id: string; slug: string; name: string }>;
}

const host: Host = {
  kind: "standalone",
  async access(org, site) {
    const r = await fetch(`/api/${encodeURIComponent(org)}/${encodeURIComponent(site)}/access`);
    if (r.status === 401) throw new Error("unauthenticated");
    if (r.status === 403) throw new Error("You do not have access to this site.");
    if (r.status === 404) throw new Error("Site not found in this organization.");
    if (!r.ok) throw new Error(`Could not load the site (HTTP ${r.status}).`);
    return r.json();
  },
};

const login = () => location.assign(`/auth/studio/start?next=${encodeURIComponent(location.pathname)}`);

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const parts = location.pathname.split("/").filter(Boolean);
  useEffect(() => {
    fetch("/api/me").then(async (r) => setMe(r.ok ? await r.json() : null), () => setMe(null));
  }, []);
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
  if (parts.length >= 2) return <SitePage org={parts[0]!} site={parts[1]!} />;
  return <Home me={me} />;
}

interface SiteItem {
  id: string;
  title: string;
  icon: string | null;
  site: string;
}

function Home({ me }: { me: Me }) {
  const [open, setOpen] = useState<string | null>(me.organizations.length === 1 ? me.organizations[0]!.slug : null);
  return (
    <div className="center wide">
      <h1>deco Sites</h1>
      <p className="muted">
        Signed in as {me.email} · <button className="link" onClick={() => fetch("/auth/logout", { method: "POST" }).then(() => location.assign("/"))}>Sign out</button>
      </p>
      {me.organizations.length === 0 && <p className="empty">You are not in any organization in deco Studio.</p>}
      <ul className="orgs">
        {me.organizations.map((o) => (
          <li key={o.id} className={open === o.slug ? "open" : ""}>
            <button className="org" aria-expanded={open === o.slug} onClick={() => setOpen(open === o.slug ? null : o.slug)}>
              <strong>{o.name}</strong>
              <span className="muted">{o.slug}</span>
            </button>
            {open === o.slug && <Sites org={o.slug} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Sites({ org }: { org: string }) {
  const [state, setState] = useState<{ sites?: SiteItem[]; error?: string }>({});
  useEffect(() => {
    fetch(`/api/${encodeURIComponent(org)}/sites`).then(async (r) => {
      if (r.status === 401) return login();
      if (!r.ok) return setState({ error: r.status === 403 ? "You cannot list the projects of this organization." : `Could not load the sites (HTTP ${r.status}).` });
      setState({ sites: ((await r.json()) as { sites: SiteItem[] }).sites });
    }, () => setState({ error: "Could not load the sites." }));
  }, [org]);
  if (state.error) return <p className="empty">{state.error}</p>;
  if (!state.sites) return <p className="empty">Loading sites…</p>;
  if (state.sites.length === 0) return <p className="empty">No v8 sites in this organization yet.</p>;
  return (
    <ul className="sites">
      {state.sites.map((s) => (
        <li key={s.id}>
          <a href={`/${org}/${s.site}`}>
            {s.icon ? <img src={s.icon} alt="" width={24} height={24} /> : <span className="dot" />}
            <span>
              <strong>{s.title}</strong>
              <span className="muted"> {s.site}</span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function SitePage({ org, site }: { org: string; site: string }) {
  const [state, setState] = useState<{ access?: SiteAccess; error?: string }>({});
  useEffect(() => {
    host.access(org, site).then(
      (access) => setState({ access }),
      (e: Error) => (e.message === "unauthenticated" ? login() : setState({ error: e.message })),
    );
  }, [org, site]);
  if (state.error) return <p className="empty">{state.error}</p>;
  if (!state.access) return <p className="empty">Loading {site}…</p>;
  return <Editor access={state.access} host={host} />;
}

createRoot(document.getElementById("root")!).render(<App />);
