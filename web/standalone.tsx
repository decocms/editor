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

function Home({ me }: { me: Me }) {
  const [site, setSite] = useState<Record<string, string>>({});
  return (
    <div className="center">
      <h1>deco Sites</h1>
      <p className="muted">Signed in as {me.email}</p>
      <ul className="orgs">
        {me.organizations.map((o) => (
          <li key={o.id}>
            <strong>{o.name}</strong>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (site[o.slug]) location.assign(`/${o.slug}/${site[o.slug]}`);
              }}
            >
              <input placeholder="site slug" value={site[o.slug] ?? ""} onChange={(e) => setSite({ ...site, [o.slug]: e.target.value.trim() })} />
              <button>Open</button>
            </form>
          </li>
        ))}
      </ul>
    </div>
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
