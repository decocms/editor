// The same editor as an MCP app inside deco Studio. Studio renders this page in a sandboxed iframe and proxies every
// tool call with the user's identity, so the page never holds a token or the Worker URL.
import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Editor, type Host, type Release, type Section, type SiteAccess, type SiteSettings } from "./editor";

const app = new App({ name: "deco Sites", version: "0.1.0" }, {});

type Opened = { org: string; site: string; access: SiteAccess };

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const r = await app.callServerTool({ name, arguments: args });
  if (r.isError) throw new Error((r.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? `${name} failed`);
  return r.structuredContent as T;
}

const host: Host = {
  kind: "mcp",
  access: async (org, site) => (await call<Opened>("site_access", { org, site })).access,
  releases: (org, site, cursor) => call<{ live: string | null; revisions: Release[]; nextCursor: string | null }>("list_releases", { org, site, ...(cursor ? { cursor } : {}) }),
  saveSettings: async (org, site, patch) => (await call<{ settings: SiteSettings }>("update_site_settings", { org, site, ...patch })).settings,
};

let setOpened: (o: Opened | { error: string }) => void = () => {};
let pending: Opened | { error: string } | null = null;

app.ontoolresult = (result) => {
  const value = result.isError
    ? { error: (result.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text ?? "Could not open the site." }
    : (result.structuredContent as Opened);
  pending = value;
  setOpened(value);
};
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

function Root() {
  const [opened, set] = useState<Opened | { error: string } | null>(pending);
  const [section, setSection] = useState<Section>("preview");
  useEffect(() => {
    setOpened = set;
  }, []);
  if (!opened) return <p className="empty">Opening the site…</p>;
  if ("error" in opened) return <p className="empty">{opened.error}</p>;
  return <Editor access={opened.access} host={host} section={section} onSection={setSection} />;
}

createRoot(document.getElementById("root")!).render(<Root />);
app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
});
