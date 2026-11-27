// MCP server (plain JSON-RPC over POST). deco Studio connects to it and renders the ui://sites/editor MCP app in a
// sandboxed iframe; the app reaches data only through these tools, proxied by Studio, so the iframe needs no
// connect-src and never holds a token.
//
// Who is acting: Studio sends `x-studio-token` (a short-lived JWT it signs) with every proxied call. This Worker does
// not verify it itself (it does not hold Studio's secret): it forwards it to Studio's access endpoint, which verifies
// it and answers with the user's access to the site. The decoded org slug below only picks the default org.
import bundledHtml from "../dist-mcp/index.html";
import type { Env } from "./env";
import { safeEqual } from "./session";
import { siteAccess, StudioError } from "./studio";

const MCP_APP_MIME = "text/html;profile=mcp-app";
const EDITOR_URI = "ui://sites/editor";

// Where a v8 site's preview may live. The preview iframe is nested inside the sandboxed app iframe, so its origin must
// be listed in the app's CSP frame-src (Studio's csp-injector accepts exact hosts and *.wildcards).
const FRAME_DOMAINS = ["https://*.decocms.com", "https://*.deco-cx.workers.dev", "https://*.workers.dev", "https://*.deco.site", "https://*.deco.page"];

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/i;

const siteArgs = {
  type: "object",
  properties: {
    site: { type: "string", description: "The v8 site slug (the project's siteSlug)." },
    org: { type: "string", description: "Organization slug. Defaults to the organization Studio is calling from." },
  },
  required: ["site"],
};

const TOOLS = [
  {
    name: "open_site_editor",
    description: "Open the deco Sites editor for a v8 site: preview, content, drafts and publish.",
    inputSchema: siteArgs,
    _meta: { ui: { resourceUri: EDITOR_URI } },
  },
  {
    name: "site_access",
    description: "The current user's access to a v8 site (role, read/write, preview URL). Used by the editor app.",
    inputSchema: siteArgs,
  },
];

const rpcError = (id: unknown, code: number, message: string, status = 200) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });

/** The org slug inside Studio's x-studio-token, unverified (Studio verifies the token when we forward it). */
function tokenOrg(token: string): string | null {
  try {
    const part = token.split(".")[1] ?? "";
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    const slug = json?.metadata?.organizationSlug;
    return typeof slug === "string" ? slug : null;
  } catch {
    return null;
  }
}

async function callTool(env: Env, name: string, args: Record<string, unknown>, studioToken: string) {
  const site = String(args.site ?? "");
  const org = String(args.org ?? tokenOrg(studioToken) ?? "");
  if (!SLUG.test(site) || !SLUG.test(org)) throw new Error("site and org must be slugs");
  const access = await siteAccess(env, org, site, { studioToken });
  if (!access.canRead) throw new StudioError(403, "No access to this site.");
  if (name === "open_site_editor" || name === "site_access") return { org, site, access };
  throw new Error(`Unknown tool: ${name}`);
}

export async function handleMcp(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("MCP endpoint: POST JSON-RPC", { status: 405 });
  if (!env.MCP_AUTH_TOKEN) return rpcError(null, -32002, "MCP_AUTH_TOKEN is not configured.", 503);
  const auth = request.headers.get("authorization") ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!bearer || !safeEqual(bearer, env.MCP_AUTH_TOKEN)) return rpcError(null, -32001, "Unauthorized.", 401);

  const body = (await request.json().catch(() => null)) as { id?: unknown; method?: string; params?: Record<string, unknown> } | null;
  if (!body || typeof body.method !== "string") return rpcError(null, -32600, "Invalid Request", 400);
  if (body.id === undefined) return new Response(null, { status: 202 });
  const p = body.params ?? {};
  try {
    let result: unknown;
    switch (body.method) {
      case "initialize":
        result = {
          protocolVersion: "2024-11-05",
          capabilities: { tools: { listChanged: false }, resources: {} },
          serverInfo: { name: "deco-sites", version: "0.1.0" },
          instructions: "deco Sites: the v8 site editor. Use open_site_editor with the site slug.",
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: TOOLS };
        break;
      case "tools/call": {
        const studioToken = request.headers.get("x-studio-token") ?? request.headers.get("x-mesh-token");
        if (!studioToken) throw new StudioError(401, "Missing x-studio-token: call this server through deco Studio.");
        const args = p.arguments && typeof p.arguments === "object" ? (p.arguments as Record<string, unknown>) : {};
        const out = await callTool(env, String(p.name), args, studioToken);
        result = { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: false };
        break;
      }
      case "resources/list":
        result = { resources: [{ uri: EDITOR_URI, name: "Site editor", mimeType: MCP_APP_MIME }] };
        break;
      case "resources/read":
        if (p.uri !== EDITOR_URI) throw new Error(`Unknown resource: ${p.uri}`);
        result = {
          contents: [{ uri: EDITOR_URI, mimeType: MCP_APP_MIME, text: bundledHtml, _meta: { ui: { csp: { frameDomains: FRAME_DOMAINS } } } }],
        };
        break;
      case "prompts/list":
        result = { prompts: [] };
        break;
      case "resources/templates/list":
        result = { resourceTemplates: [] };
        break;
      default:
        return rpcError(body.id, -32601, `Method not found: ${body.method}`);
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result });
  } catch (e) {
    if (e instanceof StudioError && body.method === "tools/call") {
      const text = e.status === 403 ? "You do not have access to this site." : e.status === 404 ? "Site not found in this organization." : e.message;
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text }], isError: true } });
    }
    return rpcError(body.id, -32603, e instanceof Error ? e.message : String(e));
  }
}
