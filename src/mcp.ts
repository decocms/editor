// MCP server (plain JSON-RPC over POST). deco Studio connects to it and renders the ui://sites/editor MCP app in a
// sandboxed iframe; the app reaches data only through these tools, proxied by Studio, so the iframe needs no
// connect-src for data and never holds a token.
//
// Who is acting (decided with the PO, 27/11):
// - Every client connects through OAuth (src/connect.ts), so by default the tools act as the person who connected
//   (Claude Desktop, Claude Code, Cursor...).
// - Inside deco Studio, every proxied call to the editor's own connection carries the viewing person's app token
//   (`x-deco-app-token`, aud deco:editor, verified here with Studio's public key) and Studio's generic `x-studio-token`.
//   When they are there, the tools act as that person instead of whoever connected the server. The CMS (drafts,
//   publish, rollback, settings) takes only the app token; the generic token is passed on only to Studio's own routes
//   (hosting, assets, monitoring, the pickers), which verify it. Without an app token, the CMS answers 401.
// - The CMS is typed tools (src/cms/tools.ts), the same functions the standalone app and the CLI reach over HTTP: an
//   agent and the editor's own UI get the same answers, and the token decides what each may do.
import bundledHtml from "../dist-mcp/index.html";
import { APP_TOKEN_HEADER, AppTokenError, appAccess, ORG_SLUG, PERMS, requirePerm, SITE_SLUG, verifyAppToken, type AppCredential } from "./app-token";
import type { Env } from "./env";
import { NOT_CONNECTED_ADVICE, readSiteData, SITE_DATA_PATHS } from "./site-data";
import { hostingCall, selfTool } from "./studio";
import { peopleOf } from "./site-status";
import { parseRpcBody } from "./upload-body";
import { MCP_ASSET_MAX_BYTES } from "./asset-limits";
import { assetStorage, assetTypeAllowed, deleteAsset, listAssets, uploadAsset } from "./assets";
import { SIGNED_OUT, STUDIO_SILENT_CODE, type SignIn } from "./signed-out";
import { callCmsTool, cmsToolList, isCmsTool, SERVER_TIMING_META, serverTiming, type ToolResult } from "./cms/tools";
import { organizations, projects, siteAccess, STUDIO_SILENT, StudioError, tokenAccepted, type Organization, type StudioAuth } from "./studio";
import { readDataHosts, saveDataHosts } from "./site-keys-hosts";
import { cleanName, createOrganization, createSite, siteForProject } from "./create";
import { HANDOFF_KIND, HANDOFF_MAX_CHANGES, HANDOFF_TOOL, parseHandoffArgs, parseReadArgs, READ_MAX_BLOCKS, READ_TOOL, relayAnswer, VISIBLE_CALL_RULE, type Handoff, type RelayResult } from "./handoff";
import { draftKeyArg, relayAvailable, relayCaller, relayToEditor, signedDraftKey } from "./cms/relay";

export { handoffText, readText } from "./handoff";

const MCP_APP_MIME = "text/html;profile=mcp-app";
/** Path of the app page served from this Worker's own origin (src/app-page.ts). */
export const APP_PATH = "/app";
/**
 * `_meta` key advertising that URL. The ext-apps spec has no field for "load the view from this URL" (`ui.domain` only
 * names a host-chosen sandbox origin), so the key is namespaced. Hosts that know it (deco Studio, behind a flag and an
 * origin allowlist) may render the iframe with `src` = this URL instead of `srcdoc`; every other host keeps using `text`.
 */
export const APP_URL_META = "deco/appUrl";
const EDITOR_URI = "ui://sites/editor";

// Where a v8 site's preview may live. The preview iframe is nested inside the sandboxed app iframe, so its origin must
// be in the app's CSP frame-src. The preview is on the host the project names (previewServerUrl or productionUrl), often
// the store's own domain, which no fixed list can know: `https:` allows any https frame, as the /app page does
// (APP_FRAME_SRC). deco.chat and Studio accept `https:` in frameDomains; a host that drops it still gets the deco hosts.
export const FRAME_DOMAINS = ["https:", "https://*.decocms.com", "https://*.deco-cx.workers.dev", "https://*.workers.dev", "https://*.deco.site", "https://*.deco.page"];

const SLUG = ORG_SLUG;
const SITE_SLUG_RE = SITE_SLUG;

const siteArgs = {
  type: "object",
  properties: {
    site: { type: "string", description: "The v8 site slug (the project's siteSlug)." },
    org: { type: "string", description: "Organization slug. Inside deco Studio it defaults to the current organization; elsewhere it is required (see list_organizations)." },
  },
  required: ["site"],
};

/** The `draftKey` argument of edit_open_draft and read_open_draft. */
const DRAFT_KEY_ARG = {
  type: "string",
  description: "The draft key from the deco Editor's App Context (\"draftKey\"), when it gives one. It lets this call reach the person's open editor on that draft. Never show it to the person or write it anywhere else.",
};

const TOOLS = [
  {
    name: "open_site_editor",
    title: "Editor",
    description:
      "Open the deco Editor editor for a v8 site: preview, content, drafts and publish. Inside deco Studio, site and org may be left out: the org comes from Studio and the site is the org's only site, else the app shows a site picker. Elsewhere, with no org, the app opens the person's only org or shows an org picker.",
    inputSchema: {
      ...siteArgs,
      properties: { ...siteArgs.properties, project: { type: "string", description: "A project id from list_sites, for a project with no site slug yet: it gets one from its title when opened." } },
      required: [],
    },
    _meta: { ui: { resourceUri: EDITOR_URI } },
  },
  {
    name: "list_organizations",
    description: "The deco organizations of the signed-in person (slug, name and logo URL or null).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_sites",
    description: "The sites of an organization: every project; one with no site slug yet has site null (open it with open_site_editor project).",
    inputSchema: { type: "object", properties: { org: siteArgs.properties.org } },
  },
  {
    name: "site_access",
    description: "The current user's access to a v8 site (role, read/write, preview URL). Used by the editor app.",
    inputSchema: siteArgs,
  },
  {
    name: "monitor_call",
    description:
      `Read a v8 site's data. Server telemetry (range 1h|24h|7d): path site/data (view summary|timeline|routes|upstreams|errors|releases), site/events (logs and spans: kinds, levels, q, cursor), site/pages, site/paths, site/error-kinds, site/route-events (the logs of one route), site/runtime (Node.js sites). Browser data: path visitors, view summary|timeline|pages|sources|countries|devices|events (the site's own events have custom: true)|heatmap-pages|heatmap (page, device mobile|tablet|desktop), range 24h|7d|30d in whole UTC days; or view vitals|vitals-pages|errors, range 1h|24h|7d|30d. It answers available: false and a reason (not_configured: deco has not turned it on yet; not_connected, by its detail: ${Object.entries(NOT_CONNECTED_ADVICE).map(([detail, advice]) => `${detail}, ${advice}`).join("; ")}; not_available: try again) when there is no browser data to read. audience (the same first six views), analytics/status and analytics/data are what the editor's screens read. people: the org's members by user id. Numbers can be one minute old.`,
    inputSchema: {
      ...siteArgs,
      properties: { ...siteArgs.properties, path: { type: "string", enum: [...SITE_DATA_PATHS, "people"] }, query: { type: "object", additionalProperties: { type: "string" } } },
      required: ["site", "path"],
    },
  },
  {
    name: "hosting_call",
    description:
      "Read or change a v8 site's hosting (the same calls as Studio's Hosting tab). GET access|deployments|deployments/history (query limit)|deployments/logs (query commit, env)|domains|env|secrets; PUT domains {host}; DELETE domains/<host>; PUT env {vars:[{name,value,scope?}]} (replaces the whole list); POST deploy (redeploy the current commit). Writes need an org owner or admin.",
    inputSchema: {
      ...siteArgs,
      properties: {
        ...siteArgs.properties,
        method: { type: "string", enum: ["GET", "PUT", "POST", "DELETE"] },
        path: { type: "string", description: "Path after /hosting/<site>/, e.g. deployments/history or domains/www.example.com (URL-encoded)." },
        query: { type: "object", additionalProperties: { type: "string" } },
        body: { description: "JSON body for PUT/POST." },
      },
      required: ["site", "method", "path"],
    },
  },
  // Creating the site's keys is not a tool: its answer has the private key (src/site-keys-hosts.ts, the standalone app only).
  {
    name: "get_data_hosts",
    description:
      "The hosts that may send a site's browser analytics, whether the others are refused (enforce; null: nobody chose), and the hosts refused in the last 7 days (a host name there is a claim, not a proof).",
    inputSchema: siteArgs,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "set_data_hosts",
    description:
      "Replace the hosts that may send a site's browser analytics. With enforce true, visits and events of every other host are not recorded and cannot be recovered: ask the person first. A host includes its subdomains. A new host that many sites share (workers.dev, com.br) is refused. Takes about 2.5 minutes to apply. Owners and admins only.",
    inputSchema: {
      ...siteArgs,
      properties: {
        ...siteArgs.properties,
        hosts: { type: "array", maxItems: 100, items: { type: "string" }, description: "The whole list, bare host names (shop.example.com)." },
        enforce: { type: "boolean", description: "true: refuse the other hosts. false: record and mark them." },
        seen: { type: ["string", "null"], description: "updatedAt from get_data_hosts." },
      },
      required: ["site", "hosts", "enforce", "seen"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_assets",
    description: "List a v8 site's uploaded files (images, videos...), newest first, with the public URL to use in image fields.",
    inputSchema: { ...siteArgs, properties: { ...siteArgs.properties, cursor: { type: "string" }, search: { type: "string" } } },
  },
  {
    name: "upload_asset",
    description: "Upload a file (base64, at most 20 MB here) to the site's asset storage. Returns its publicUrl.",
    inputSchema: {
      ...siteArgs,
      properties: {
        ...siteArgs.properties,
        filename: { type: "string" },
        contentType: { type: "string", description: "e.g. image/webp" },
        data: { type: "string", description: "The file, base64." },
        replace: { type: "string", description: "Key of an existing file to overwrite." },
      },
      required: ["site", "contentType", "data"],
    },
  },
  {
    name: "delete_asset",
    description: "Delete one file from the site's asset storage, by key (pages that use its URL break).",
    inputSchema: { ...siteArgs, properties: { ...siteArgs.properties, key: { type: "string" } }, required: ["site", "key"] },
  },
  {
    name: "create_org",
    description: "Create a deco organization; the signed-in person becomes its owner. Its slug comes from the name (a random suffix when taken).",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "create_site",
    description: "Create a site in an organization: a deco Studio project whose site slug comes from the name (a random suffix when taken). Open it with open_site_editor.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, org: siteArgs.properties.org }, required: ["name"] },
  },
  {
    name: HANDOFF_TOOL,
    description:
      "Inside deco Studio: hand a content change to the deco Editor that the person has open, on the draft its App Context names. This tool writes nothing. The open editor applies the change to that draft as the person (as if they typed it in the form), saves it in a moment and shows it in its form and preview. Nothing in the chat shows the result: tell the person in your own words what you changed, and read the outcome (saved, refused and why, or waiting for the person's choice in a conflict) in the editor's App Context on the next turn. Nothing changes when no editor is open on that draft or the person may only read. Each change sets one value in a block's body: `path` is a JSON Pointer in the body; a section's fields sit on the section itself (\"/sections/0/title\", no `props`; a multivariate page's sections are at \"/sections/variants/0/value/value/0/title\"), \"\" for a whole body (a new block). Never guess a path: take it from the body in the App Context. Never publishes. When the editor's App Context gives a `draftKey`, pass it: the change then goes straight to the person's open editor (also from a terminal), and this tool's answer says how it ended (saved, partly saved, or not applied and why). Without it, this call applies nothing by itself, and its answer does not mean the change was saved: say it is saved only when the answer or the App Context says so. " + VISIBLE_CALL_RULE,
    inputSchema: {
      ...siteArgs,
      properties: {
        ...siteArgs.properties,
        draft: { type: "string", description: "The open draft's name, from the editor's App Context." },
        draftKey: DRAFT_KEY_ARG,
        summary: { type: "string", description: "One short line for the person: what changes (\"Home banner title: Summer sale\")." },
        changes: {
          type: "array",
          maxItems: HANDOFF_MAX_CHANGES,
          items: {
            type: "object",
            properties: {
              block: { type: "string", description: "The block's name (a page, or a saved block)." },
              path: { type: "string", description: "JSON Pointer in the block's body; \"\" for the whole body." },
              value: { description: "The new value (any JSON; null too)." },
            },
            required: ["block", "path", "value"],
          },
        },
      },
      required: ["site", "draft", "summary", "changes"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: EDITOR_URI } },
  },
  {
    name: READ_TOOL,
    description:
      "Inside deco Studio: ask the deco Editor that the person has open to read blocks of the draft its App Context names, to check a change or see a block that is not open. This tool reads nothing itself and needs no credential: the open editor reads the blocks as the person and their bodies come in the editor's App Context on the next turn (\"The blocks the chat asked to read …\"), as the person's edits show them. Use it instead of `content_rpc` or `get_draft`, which a chat cannot call (they answer 401). The open block's body is in the App Context already: do not read it again. Nothing is read when no editor is open on that draft. When the editor's App Context gives a `draftKey`, pass it: this tool's answer then has the bodies. " + VISIBLE_CALL_RULE,
    inputSchema: {
      ...siteArgs,
      properties: {
        ...siteArgs.properties,
        draft: { type: "string", description: "The open draft's name, from the editor's App Context." },
        draftKey: DRAFT_KEY_ARG,
        blocks: { type: "array", minItems: 1, maxItems: READ_MAX_BLOCKS, items: { type: "string", description: "A block's name (a page, or a saved block)." } },
      },
      required: ["site", "draft", "blocks"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: EDITOR_URI } },
  },
  ...cmsToolList(siteArgs),
];

/**
 * `edit_open_draft` and `read_open_draft`. The tool writes and reads no draft itself. When the call proves who it is (a
 * CMS credential, else a draft key: src/cms/relay.ts), the change goes to that person's open editor through the site's
 * watch channel, which applies it with its own session, and the answer is what really happened (src/handoff.ts
 * relayAnswer). Else the chat's card of the call may still hand it over, and the answer says nothing is applied yet.
 * Studio's generic token is never a proof here.
 */
async function openDraftTool(env: Env, name: string, args: Record<string, unknown>, ta: ToolAuth): Promise<ToolResult> {
  const org = String(args.org ?? defaultOrgOf(ta) ?? "");
  const site = String(args.site ?? "");
  if (!SITE_SLUG_RE.test(site) || !SLUG.test(org)) throw new Error("site and org must be lowercase slugs (org is required outside deco Studio)");
  const read = name === READ_TOOL;
  const h: Handoff = { kind: HANDOFF_KIND, id: crypto.randomUUID(), issuedAt: Date.now(), org, site, ...(read ? parseReadArgs(args) : parseHandoffArgs(args)) };
  const signed = draftKeyArg(args.draftKey);
  // A key that this Worker did not sign for this site is refused here: it never reaches the site's object.
  const key = signed && !ta.cred ? await signedDraftKey(env, site, signed) : null;
  let relay: RelayResult = { delivered: false, reason: ta.cred || key ? "no-editor" : signed ? "key-refused" : "no-identity" };
  // Without the site's channel here (a preview, a site on Studio's routes) no editor can be reached: nothing to verify.
  if (relayAvailable(env, site) && (ta.cred || key)) {
    // A refusal of a CMS credential (another org, no editor:draft.write for a change) is the call's answer.
    const by = ta.cred ? { who: await relayCaller(env, ta.cred, org, site, !read) } : { key: key! };
    try {
      relay = await relayToEditor(env, site, by, h);
    } catch (e) {
      // Too many at once is the person's to hear. Any other refusal of the site's object came before it sent anything
      // (an answer with a code): the card may still try. A failure after a possible send is `lost` (relayToEditor).
      if (e instanceof AppTokenError && e.status === 429) throw e;
      console.warn(JSON.stringify({ event: "mcp.relay_failed", tool: name, error: e instanceof Error ? e.message : String(e) }));
      relay = { delivered: false, reason: "unavailable" };
    }
  }
  const { text, isError } = relayAnswer(h, relay);
  // The chat's card of this call (web/handoff.ts) reads `relay`: it hands the change over only when no editor was
  // reached. A read's bodies are in the text only. The key is never in the answer.
  const kept: RelayResult = relay.delivered && relay.outcome?.status === "read" ? { delivered: true, outcome: { ...relay.outcome, blocks: {} } } : relay;
  return { content: [{ type: "text", text }], structuredContent: { ...h, relay: kept } as unknown as Record<string, unknown>, isError };
}

/** The largest body of a call: the largest file as base64, and its other arguments. */
const MCP_MAX_BODY = Math.ceil(MCP_ASSET_MAX_BYTES / 3) * 4 + 64 * 1024;
const TOO_LARGE = "At most 20 MB through this tool; upload larger files in editor.decocms.com.";

/** A tool call that was refused before the tool ran. `status` tells the editor that this is the server's answer. */
const refusal = (status: number, error: string) => ({ content: [{ type: "text", text: error }], structuredContent: { status, error }, isError: true });
const rpcError = (id: unknown, code: number, message: string, status = 200) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });

/** The claims of Studio's x-studio-token, unverified (Studio verifies the token when we forward it). */
function studioTokenClaims(token: string): { sub: string | null; org: string | null } {
  try {
    const part = token.split(".")[1] ?? "";
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    const slug = json?.metadata?.organizationSlug;
    const sub = json?.sub ?? json?.metadata?.userId;
    return { sub: typeof sub === "string" ? sub : null, org: typeof slug === "string" ? slug : null };
  } catch {
    return { sub: null, org: null };
  }
}
const tokenOrg = (token: string) => studioTokenClaims(token).org;

/** Who the tool acts as: `studio` for Studio's own routes, `cred` (an app token, or a Studio OAuth token to exchange) for the CMS. */
export interface ToolAuth {
  studio: StudioAuth | null;
  cred: AppCredential | null;
  /** The org of the verified app token (inside Studio), the default org. */
  org: string | null;
}

/** The org a call names when it names none: the app token's (inside Studio), else the x-studio-token's. */
const defaultOrgOf = (ta: ToolAuth) => ta.org ?? (ta.studio && "studioToken" in ta.studio ? tokenOrg(ta.studio.studioToken) : null);

/**
 * A CMS tool (src/cms/tools.ts): the same function the standalone app calls through `POST /api/:org/:site/tools/:name`.
 * The credential decides; an agent and the embedded app get the same answers.
 */
async function callCmsToolAs(env: Env, name: Parameters<typeof callCmsTool>[1], args: Record<string, unknown>, ta: ToolAuth): Promise<ToolResult> {
  const { org = defaultOrgOf(ta) ?? "", site = "", ...rest } = args;
  // The call's Server-Timing, as the standalone tools route's header (src/api.ts): an MCP result has no headers, so it
  // rides in `_meta`. Studio's proxy hands the result to the embedded app as it is, so the app reads it as standalone.
  const started = performance.now();
  const timing: string[] = [];
  const out = await callCmsTool(env, name, String(org), String(site), rest, { cred: ta.cred, studio: ta.studio, timing });
  return { ...out, _meta: { ...out._meta, [SERVER_TIMING_META]: serverTiming(timing, started) } };
}

const noAppToken = () => new AppTokenError(401, "unauthenticated", "deco Studio sent no deco Editor token for this call. Reload the page; if it persists, Studio needs an update.");

/** An org as the tools give it: slug, name and logo (null when it has none), so the app can show its avatar. */
const orgSummary = (o: Organization) => ({ slug: o.slug, name: o.name, logo: o.logo ?? null });

/** `file`: the decoded `data` of upload_asset (src/upload-body.ts). */
async function callTool(env: Env, name: string, args: Record<string, unknown>, ta: ToolAuth, file: Uint8Array | null) {
  const needStudio = (): StudioAuth => {
    if (!ta.studio) throw new StudioError(401, "Your deco session expired. Reconnect this server.");
    return ta.studio;
  };
  const needCred = (): AppCredential => {
    if (!ta.cred) throw noAppToken();
    return ta.cred;
  };
  const defaultOrg = defaultOrgOf(ta);
  if (name === "list_organizations") return { organizations: (await organizations(env, needStudio())).map(orgSummary) };
  if (name === "list_sites") {
    const auth = needStudio();
    const org = String(args.org ?? defaultOrg ?? "");
    if (!SLUG.test(org)) throw new Error("org must be a slug (org is required outside deco Studio)");
    // Every project; one with no site slug yet has `site: null` (it gets one when opened with open_site_editor `project`).
    return { org, sites: await projects(env, org, auth) };
  }
  if (name === "create_org") {
    const orgName = cleanName(args.name);
    if (!orgName) throw new Error("name is required (at most 255 characters).");
    return { organization: await createOrganization(env, needStudio(), { name: orgName }) };
  }
  if (name === "create_site") {
    const auth = needStudio();
    const org = String(args.org ?? defaultOrg ?? "");
    if (!SLUG.test(org)) throw new Error("org must be a slug (org is required outside deco Studio)");
    const siteName = cleanName(args.name);
    if (!siteName) throw new Error("name is required (at most 255 characters).");
    return { org, site: await createSite(env, org, auth, { name: siteName }, await projects(env, org, auth)) };
  }
  if (!["open_site_editor", "site_access", "list_assets", "upload_asset", "delete_asset", "monitor_call", "hosting_call", "get_data_hosts", "set_data_hosts"].includes(name)) throw new Error(`Unknown tool: ${name}`);
  let org = String(args.org ?? defaultOrg ?? "");
  if (name === "open_site_editor" && !org) {
    // Outside Studio with no org: open the person's only org, or hand the app the list to pick from (the picker then
    // calls this tool again with `org`).
    const orgs = await organizations(env, needStudio());
    if (orgs.length !== 1) return { org: null, site: null, organizations: orgs.map(orgSummary) };
    org = orgs[0]!.slug;
  }
  if (name === "open_site_editor" && (args.site === undefined || args.site === "") && SLUG.test(org)) {
    // Studio's project app view calls this tool with no arguments. The token names the org (not the project), so open
    // the org's only project, or hand the app the list to pick from (the picker then calls it with `project`). Opening
    // a project with no site slug gives it one now (src/create.ts siteForProject); listing writes nothing.
    const auth = needStudio();
    const all = await projects(env, org, auth);
    const id = typeof args.project === "string" && args.project ? args.project : all.length === 1 ? all[0]!.id : null;
    if (!id) return { org, site: null, sites: all };
    args = { ...args, site: (await siteForProject(env, org, auth, id, all)).site };
  }
  const site = String(args.site ?? "");
  if (!SITE_SLUG_RE.test(site) || !SLUG.test(org)) throw new Error("site and org must be lowercase slugs (org is required outside deco Studio)");
  // Check the input before any call to Studio.
  if (name === "upload_asset") {
    if (!assetTypeAllowed(String(args.contentType ?? ""))) throw new Error("Images, videos, audio, PDF and fonts only.");
    if (!file?.byteLength) throw new Error("data must be base64, and not empty.");
    if (file.byteLength > MCP_ASSET_MAX_BYTES) throw new Error(TOO_LARGE);
  }
  if (name === "delete_asset" && typeof args.key !== "string") throw new Error("key is required.");
  if (name === "open_site_editor" || name === "site_access") return { org, site, access: await siteAccess(env, org, site, needCred()) };
  // The rest is Studio's (monitoring, hosting, assets): the app token decides that the person may open the site, and
  // may write drafts for an asset upload or delete and a hosting write (Studio still checks its own roles).
  const writes = name === "upload_asset" || name === "delete_asset" || (name === "hosting_call" && String(args.method ?? "GET") !== "GET");
  requirePerm((await appAccess(env, needCred(), org, site)).grant, writes ? PERMS.draft : PERMS.read);
  const auth = needStudio();
  // The org's members, for the names of who saved or published (the standalone app's `monitor/people`). An email only
  // when there is no name to show.
  if (name === "monitor_call" && args.path === "people") {
    const people = [...peopleOf(await selfTool(env, org, auth, "ORGANIZATION_MEMBER_LIST", { limit: 1000 }))];
    return { status: 200, body: { people: Object.fromEntries(people.map(([id, p]) => [id, p.name ? { ...p, email: null } : p])) } };
  }
  if (name === "monitor_call") {
    const query = Object.fromEntries(Object.entries((args.query ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    const res = await readSiteData(env, { cred: needCred(), studio: auth }, org, site, String(args.path ?? ""), query);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  if (name === "hosting_call") {
    const query = new URLSearchParams(Object.entries((args.query ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    const res = await hostingCall(env, org, site, auth, String(args.method ?? "GET"), String(args.path ?? ""), `?${query}`, args.body);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  // Studio's permission for the hosts decides who changes them; it gives none to its own x-studio-token.
  if (name === "get_data_hosts") return readDataHosts(env, org, site, auth);
  if (name === "set_data_hosts") return saveDataHosts(env, org, site, auth, args);
  if (name === "list_assets" || name === "upload_asset" || name === "delete_asset") {
    const project = (await projects(env, org, auth)).find((p) => p.site === site) ?? null;
    const storage = await assetStorage(env, org, site, project, auth);
    // The project's VTEX store takes part only with its VTEX media uploads on.
    const vtexProject = project?.vtexMediaUpload ? project.id : undefined;
    if (name === "list_assets") {
      const vtexMediaUpload = vtexProject !== undefined;
      if (!storage) return { org, site, storage: null, items: [], next: null, vtexMediaUpload };
      return { org, site, storage, ...(await listAssets(env, org, auth, storage.id, { cursor: args.cursor as string | undefined, search: args.search as string | undefined, projectId: vtexProject })), vtexMediaUpload };
    }
    if (!storage) throw new StudioError(409, "This site has no asset storage in Studio.");
    if (name === "delete_asset") {
      await deleteAsset(env, org, auth, storage.id, String(args.key));
      return { deleted: true };
    }
    return uploadAsset(env, org, auth, storage.id, {
      body: file as Uint8Array<ArrayBuffer>,
      type: String(args.contentType),
      length: file!.byteLength,
      filename: typeof args.filename === "string" ? args.filename : null,
      replace: typeof args.replace === "string" ? args.replace : null,
      project: vtexProject,
    });
  }
  throw new Error(`Unknown tool: ${name}`);
}

/**
 * The app page names this Worker's origin: Studio renders it in a sandboxed srcdoc iframe (opaque origin), and the
 * preview frame imports the Studio modules from here (web/studio-modules-origin.ts).
 */
export function withEditorOrigin(html: string, origin: string): string {
  const meta = `<meta name="deco-editor-origin" content="${origin.replace(/[^a-z0-9:/.\-\[\]]/gi, "")}">`;
  return /<head(\s[^>]*)?>/i.test(html) ? html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${meta}`) : `${meta}${html}`;
}

/** What an OAuth client (outside Studio) gets when its grant has no usable Studio login. */
export interface NoGrant {
  /** A link where the person signs in again for this grant (src/renew.ts). */
  signIn: () => Promise<SignIn>;
  /** Studio did not answer the renewal: the login may still be good, so nobody is asked to sign in. */
  silent: boolean;
}

/** The person must sign in again. `content` is for an agent (it gives the person the link), `structuredContent` for the app. */
async function signedOut(none: NoGrant): Promise<ToolResult> {
  const signIn = await none.signIn().catch(() => null);
  const error = "Your deco sign-in ended.";
  const how = signIn ? `Open this link in a browser and sign in with the same account, then call this tool again (the link works once, for a few minutes): ${signIn.url}` : "Reconnect this server to sign in again.";
  return { content: [{ type: "text", text: `${error} ${how}` }], structuredContent: { status: 401, code: SIGNED_OUT, error, signIn }, isError: true };
}

/**
 * `grant`: the Studio token of the person who connected this client (from the OAuth grant), or null. `none`: for an OAuth
 * grant, what to answer when that token is missing or Studio refuses it.
 */
export async function handleMcp(request: Request, env: Env, grant: { bearer: string } | null, none: NoGrant | null = null): Promise<Response> {
  if (request.method !== "POST") return new Response("MCP endpoint: POST JSON-RPC", { status: 405 });

  // Refused before it is read: a body this size can take the Worker's memory.
  if (Number(request.headers.get("content-length") ?? 0) > MCP_MAX_BODY) return rpcError(null, -32600, TOO_LARGE, 413);
  const { body, file } = parseRpcBody(await request.arrayBuffer());
  if (!body || typeof body.method !== "string") return rpcError(null, -32600, "Invalid Request", 400);
  if (body.id === undefined) return new Response(null, { status: 202 });
  const p = body.params ?? {};
  /** The call acts with the OAuth grant, not with Studio's own tokens. */
  let outside = false;
  // After a 401 for a token that looked good: did Studio end the login (the person signed out there, access was
  // revoked)? Asked, not assumed: a 401 can have another cause, and then a sign-in would not help.
  const loginEnded = async () => outside && !!grant && !!none && !(await tokenAccepted(env, grant.bearer).catch(() => true));
  try {
    let result: unknown;
    switch (body.method) {
      case "initialize":
        result = {
          protocolVersion: "2024-11-05",
          capabilities: { tools: { listChanged: false }, resources: {} },
          serverInfo: { name: "deco-editor", version: "0.1.0" },
          instructions:
            "deco Editor: the v8 site editor. Use open_site_editor with the site slug to open the UI. The CMS tools (list_drafts, get_draft, create_draft, update_draft, delete_draft, content_rpc, publish, list_releases, rollback, get_site_settings, update_site_settings, list_site_tokens) take the site slug (and org outside deco Studio) plus typed arguments; your token decides which of them you may call (each names its permission). Edit content in a draft with content_rpc, then publish. Inside deco Studio, when the editor is open next to the chat, hand content changes to it with edit_open_draft instead, with the `draftKey` of the editor's App Context when it gives one; without one, as a tool call that the chat shows (never in a terminal pipe, a redirect or a script). Never tell the person a change is saved or done until the tool's answer or the editor's App Context says it was saved.",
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
        const appToken = request.headers.get(APP_TOKEN_HEADER);
        const embedded = !!(studioToken || appToken);
        const ta: ToolAuth = {
          studio: studioToken ? { studioToken } : embedded ? null : grant,
          // Inside Studio only Studio's app token; a generic x-studio-token never reaches the CMS.
          cred: appToken ? { appToken } : embedded ? null : grant ? { studioBearer: grant.bearer } : null,
          org: null,
        };
        if (!ta.studio && !ta.cred) {
          if (none?.silent) {
            result = { content: [{ type: "text", text: STUDIO_SILENT }], structuredContent: { status: 503, code: STUDIO_SILENT_CODE, error: STUDIO_SILENT }, isError: true };
            break;
          }
          if (none) {
            result = await signedOut(none);
            break;
          }
          throw new StudioError(401, "Your deco session expired. Reconnect this server.");
        }
        outside = !embedded;
        // An app token never mixes with another person's credential: not with an OAuth grant (that is a client outside
        // Studio adding the header), and inside Studio its user and org must be the x-studio-token's.
        if (appToken && grant) throw new AppTokenError(401, "mixed_credentials", "An app token is accepted only from deco Studio's proxy.");
        if (appToken) {
          const claims = await verifyAppToken(env, appToken);
          if (studioToken) {
            const other = studioTokenClaims(studioToken);
            if (other.sub !== claims.sub || other.org !== claims.org.slug) throw new AppTokenError(401, "mixed_credentials", "The deco Editor token and the deco Studio token name different people or organizations.");
          }
          ta.org = claims.org.slug;
        }
        const args = p.arguments && typeof p.arguments === "object" ? (p.arguments as Record<string, unknown>) : {};
        const name = String(p.name);
        if (isCmsTool(name)) {
          const out = await callCmsToolAs(env, name, args, ta);
          result = out.isError && out.structuredContent.status === 401 && (await loginEnded()) ? await signedOut(none!) : out;
          break;
        }
        if (name === HANDOFF_TOOL || name === READ_TOOL) {
          result = await openDraftTool(env, name, args, ta);
          break;
        }
        const out = await callTool(env, name, args, ta, file);
        result = { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: false };
        break;
      }
      case "resources/list":
        result = { resources: [{ uri: EDITOR_URI, name: "Site editor", mimeType: MCP_APP_MIME }] };
        break;
      case "resources/read":
        if (p.uri !== EDITOR_URI) throw new Error(`Unknown resource: ${p.uri}`);
        result = {
          contents: [{ uri: EDITOR_URI, mimeType: MCP_APP_MIME, text: withEditorOrigin(bundledHtml as unknown as string, new URL(request.url).origin), _meta: { ui: { csp: { frameDomains: FRAME_DOMAINS, resourceDomains: [new URL(request.url).origin] } }, [APP_URL_META]: `${new URL(request.url).origin}${APP_PATH}` } }],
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
    if ((e instanceof AppTokenError || e instanceof StudioError) && e.status === 401 && (await loginEnded())) {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: await signedOut(none!) });
    }
    if (e instanceof AppTokenError && body.method === "tools/call") {
      const text = e.status === 404 ? "Site not found in this organization." : e.status === 403 ? "You do not have access to this site." : e.message;
      return Response.json({ jsonrpc: "2.0", id: body.id, result: refusal(e.status, text) });
    }
    if (e instanceof StudioError && body.method === "tools/call") {
      // The create tools name no site: Studio's own refusal says what went wrong.
      const creating = ["create_org", "create_site"].includes(String(p.name));
      const text = creating && e.status === 403 ? `deco Studio refused: ${e.message}` : e.status === 401 || e.status === 400 || creating ? e.message : e.status === 403 ? "You do not have access to this site." : e.status === 404 ? "Site not found in this organization." : e.message;
      return Response.json({ jsonrpc: "2.0", id: body.id, result: refusal(e.status, text) });
    }
    return rpcError(body.id, -32603, e instanceof Error ? e.message : String(e));
  }
}
