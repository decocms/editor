// The CMS as typed tools: one door for the editor's UI (inside an MCP host and standalone), AI agents (any MCP client)
// and the `deco` CLI (Gimenes, 2026-12-05). Each tool takes validated identifiers (no paths), builds its own path to the
// site's CMS from them (`encodeURIComponent`) and goes through the same gate (`cmsCall`: the app token, then the route's
// permission). The credential decides what a caller may do; nothing here knows if the caller is a person, the UI or an
// agent.
//
// Three adapters call the same `runCmsTool`:
// - MCP `tools/call` (src/mcp.ts), for agents and the embedded app (`app.callServerTool`);
// - `POST /api/:org/:site/tools/:name` (src/api.ts), the standalone app (session cookie), the same result shape as MCP;
// - `/api/:org/:site/cms/*` (src/api.ts, `restCall`), Studio's paths and answers for the `deco` CLI: the path is parsed
//   into a tool and its arguments, and the tool runs as for everyone else.
import * as z from "zod/mini";
import { AppTokenError, ORG_SLUG, PERMS, SITE_SLUG, type AppCredential, type Perm } from "../app-token";
import type { Env } from "../env";
import { CMS_MAX_BODY, cmsCall, SCHEMA_MAX_BYTES, StudioError, type StudioAuth } from "../studio";
import { LABEL_COLORS } from "./drafts-table";
import { cleanSiteUrl, parseSettingsPatch } from "./settings";

import { DRAFT_NAME, REVISION_ID } from "./names";
export { SERVER_TIMING_META } from "./names";

export { DRAFT_NAME, REVISION_ID };
/** A releases cursor: the base64url text `GET releases` answered as `nextCursor`. */
const CURSOR = /^[A-Za-z0-9_-]{1,2048}$/;
/** The content protocol's methods (@decocms/blocks) and Studio's own (`cms.*`, src/cms/studio/cms-rpc.ts). */
export const RPC_METHODS = ["schema.get", "cms.index", "cms.blocks", "cms.draft", "blocks.list", "blocks.apply", "blocks.rename", "changes.list", "changes.get", "changes.discard"] as const;
const MAX_MESSAGE = 10_000;

const draft = z.string().check(z.minLength(1), z.maxLength(255), z.regex(DRAFT_NAME), z.describe("The draft's name (`name` in list_drafts), not its label."));
const message = z.optional(z.string().check(z.maxLength(MAX_MESSAGE), z.describe("The release message.")));
const siteUrl = z.optional(z.nullable(z.string().check(z.maxLength(2048))));

type Annotations = { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: false };
const READ: Annotations = { readOnlyHint: true, openWorldHint: false };
const write = (destructive: boolean, idempotent: boolean): Annotations => ({ readOnlyHint: false, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: false });

/** What a tool sends to the gate: a method and a path it built from validated identifiers. */
interface CmsRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  search?: string;
  body?: unknown;
}

interface ToolDef<S extends z.ZodMiniType = z.ZodMiniType> {
  title: string;
  description: string;
  perm: Perm;
  annotations: Annotations;
  /** The tool's own arguments (besides `org` and `site`); unknown keys are refused. */
  input: S;
  /** The largest body this tool sends (default `CMS_MAX_BODY`). */
  maxBody?: number;
  request(args: z.output<S>): CmsRequest;
  /** The answer in Studio's wire format (`/cms/*`), when it is not the CMS's answer as is. */
  wire?(body: unknown, args: z.output<S>): unknown;
  /** The structured result of a success, from the CMS's answer (default: the answer itself). */
  view?(body: unknown, args: z.output<S>, at: { org: string; site: string }): Record<string, unknown>;
}

const tool = <S extends z.ZodMiniType>(def: ToolDef<S>) => def as unknown as ToolDef;
const enc = encodeURIComponent;

type RpcAnswer = { id?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };

/** The answers of a batch sent with ids 1..n, in call order (undefined: no answer). */
function rpcInOrder(body: unknown, n: number): Array<RpcAnswer | undefined> {
  const answers = (Array.isArray(body) ? body : [body]) as RpcAnswer[];
  const byId = new Map(answers.map((x) => [x?.id, x]));
  return Array.from({ length: n }, (_, i) => byId.get(i + 1));
}

/** The typed CMS tools. The permission of each is the gate's (`permOf` in src/cms/direct.ts; a test keeps them equal). */
export const CMS_TOOLS = {
  list_drafts: tool({
    title: "List drafts",
    description: "List the site's drafts: name, slug, who made it and how (`via`), when, and its label and color. Use a draft's `name` in the other draft tools.",
    perm: PERMS.read,
    annotations: READ,
    input: z.strictObject({}),
    request: () => ({ method: "GET", path: "drafts" }),
  }),
  get_draft: tool({
    title: "Get a draft",
    description: "One draft: its row, its version (`etag`, `pointer`) and `previewUrl`, the address that previews it on the site.",
    perm: PERMS.read,
    annotations: READ,
    input: z.strictObject({ draft }),
    request: (a) => ({ method: "GET", path: `drafts/${enc(a.draft)}` }),
  }),
  create_draft: tool({
    title: "Create a draft",
    description: "Create a draft with this name, or return the existing one (`created: false`). Content edits go into a draft and reach the site only with publish.",
    perm: PERMS.draft,
    annotations: write(false, true),
    input: z.strictObject({ draft }),
    request: (a) => ({ method: "POST", path: "drafts", body: { name: a.draft } }),
  }),
  update_draft: tool({
    title: "Rename, recolor or repoint a draft",
    description: `Change a draft's display name (\`label\`, 1-80 characters), its color (${LABEL_COLORS.join(", ")}) and/or \`previewServerUrl\`: the http(s) address that previews this draft instead of the site's (a pull request's deploy preview), or null to preview it on the site's address again. The site accepts drafts on that address without a publish, in about a minute; \`previewHosts.ok: false\` means that it does not yet (set it again to retry). \`trustHost: false\` keeps that address's host out of the public latest.json (a private dev server, whose site trusts the host in its own code) and removes it if it is there for this draft; the same address sent again without \`trustHost\` keeps the flag; a different address without it, or null, sets it back to true. The draft's own name never changes.`,
    perm: PERMS.draft,
    annotations: write(false, true),
    input: z
      .strictObject({
        draft,
        label: z.optional(z.string().check(z.maxLength(200), z.regex(/\S/))),
        color: z.optional(z.enum(LABEL_COLORS)),
        previewServerUrl: siteUrl,
        trustHost: z.optional(z.boolean()),
      })
      .check(
        z.refine((a) => a.label !== undefined || a.color !== undefined || a.previewServerUrl !== undefined || a.trustHost !== undefined, "Give a label, a color, a previewServerUrl and/or trustHost."),
        z.refine((a) => a.label === undefined || a.label.trim().length <= 80, "A label has at most 80 characters."),
        z.refine((a) => a.previewServerUrl === undefined || cleanSiteUrl(a.previewServerUrl) !== undefined, "previewServerUrl must be an http(s) address or null."),
      ),
    request: (a) => ({
      method: "PATCH",
      path: `drafts/${enc(a.draft)}`,
      body: {
        ...(a.label !== undefined ? { label: a.label.trim() } : {}),
        ...(a.color ? { color: a.color } : {}),
        ...(a.previewServerUrl !== undefined ? { previewServerUrl: cleanSiteUrl(a.previewServerUrl) } : {}),
        ...(a.trustHost !== undefined ? { trustHost: a.trustHost } : {}),
      },
    }),
  }),
  delete_draft: tool({
    title: "Delete a draft",
    description: "Discard a draft: its files and its row. Its unpublished edits are lost. The live site does not change.",
    perm: PERMS.draft,
    annotations: write(true, true),
    input: z.strictObject({ draft }),
    request: (a) => ({ method: "DELETE", path: `drafts/${enc(a.draft)}` }),
  }),
  content_rpc: tool({
    title: "Read or edit a draft's content",
    description: [
      "Run up to 10 calls of the content protocol on one draft, in order (not atomic). Reads: `schema.get` (the site's block schema; `{ ifNoneMatch: version }`),",
      "`cms.index` (every block with its type and path, the draft's marks), `cms.blocks` (`{ names }`, at most 50: bodies, the draft's copy wins), `cms.draft` (the draft",
      "after the batch, with its new preview pointer), `blocks.list`, `changes.list`, `changes.get`. Writes: `blocks.apply` (`{ set?, delete?, ifMatch }`: whole bodies;",
      "`ifMatch` names the draft's version of every block it touches, null when the draft does not hold it; optional `ifLive`: the live version each body was built on, null when not live, refused with a conflict carrying `data.live` when live moved), `blocks.rename`, `changes.discard` (`{ names }`).",
      "Each result is `{ result }` or `{ error: { code, message } }`; -32002 is a conflict (read again, then retry).",
      "A batch of reads only needs editor:site.read.",
    ].join(" "),
    perm: PERMS.draft,
    annotations: write(true, false),
    input: z.strictObject({
      draft,
      calls: z
        .array(
          z.strictObject({
            method: z.enum(RPC_METHODS),
            params: z.optional(z.record(z.string(), z.unknown())),
            /** Studio's wire format (`/cms/*`) only; a tool caller leaves it out. */
            id: z.optional(z.union([z.string().check(z.maxLength(100)), z.number()])),
          }),
        )
        .check(
          z.minLength(1),
          z.maxLength(10),
          z.refine((calls) => {
            const ids = calls.flatMap((c) => (c.id === undefined ? [] : [c.id]));
            return new Set(ids).size === ids.length;
          }, "Each call's id must be different."),
        ),
    }),
    // The object always gets the calls' positions as ids (1..n), never the caller's: the caller's ids come back in
    // `wire` (Studio's wire format, `/cms/*`), so no caller id can collide with or stand in for another answer.
    request: (a) => ({
      method: "POST",
      path: `drafts/${enc(a.draft)}/rpc`,
      body: a.calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params ?? {} })),
    }),
    view: (body, a) => ({
      results: rpcInOrder(body, a.calls.length).map((x) => (!x ? { error: { code: -32603, message: "No answer" } } : x.error ? { error: x.error } : { result: x.result })),
    }),
    wire: (body, a) => {
      if (!Array.isArray(body)) return body;
      return rpcInOrder(body, a.calls.length).map((x, i) => ({ jsonrpc: "2.0", id: a.calls[i]!.id ?? null, ...(x ? (x.error ? { error: x.error } : { result: x.result }) : { error: { code: -32603, message: "No answer" } }) }));
    },
  }),
  publish: tool({
    title: "Publish a draft",
    description:
      "Make the draft's changes live: a new release (production = live ⊕ draft), then the draft is emptied. `result` is `published` or `up-to-date`; `purge.ok: false` means the CDN may show the previous release for up to 1 hour (publish again to retry). A 409 `publish_conflict` (`data.conflicts`: each block's start, live and draft versions and bodies) means another publish changed a block this draft also changed since the draft's copy started: nothing was published; save the block again with `ifLive` set to live's version (keep or merge), or discard it (take live), then publish again.",
    perm: PERMS.publish,
    annotations: write(true, false),
    input: z.strictObject({ draft, message }),
    request: (a) => ({ method: "POST", path: `drafts/${enc(a.draft)}/publish`, body: { message: a.message ?? "" } }),
  }),
  list_releases: tool({
    title: "List releases",
    description: "The site's releases, newest first, 50 a page: `live` (the current revision), `revisions` (id, status, author, via, message, date, draft, reapplyOf; `meta` is the stored record) and `nextCursor`.",
    perm: PERMS.read,
    annotations: READ,
    input: z.strictObject({ cursor: z.optional(z.string().check(z.regex(CURSOR), z.describe("`nextCursor` of the previous page."))) }),
    request: (a) => ({ method: "GET", path: "releases", search: a.cursor ? `?cursor=${enc(a.cursor)}` : "" }),
    // The rows as described: author, message and date on the row itself (the store keeps them in `meta`, which stays
    // for the editor's UI and the CLI). Reading `revisions[].message` used to find nothing (null).
    view: (body) => {
      const b = (body && typeof body === "object" ? body : {}) as { revisions?: unknown } & Record<string, unknown>;
      if (!Array.isArray(b.revisions)) return b;
      return { ...b, revisions: b.revisions.map(releaseRow) };
    },
  }),
  release_changes: tool({
    title: "What a release changed",
    description:
      "What a release changed from the release before it (`previous`, live when it was made): `changes`, pages first, each with `name`, `status` (new, edited, removed), `kind` (page or block), `type`, `path`, and for the first few the page's `title`, the `sections` it added, changed and removed (by type) and the other `fields` that differ; `more` counts the changes left out. `reapplyOf`: the release a rollback copied. `revision` is an id from list_releases.",
    perm: PERMS.read,
    annotations: READ,
    input: z.strictObject({ revision: z.string().check(z.regex(REVISION_ID), z.describe("A revision id from list_releases.")) }),
    request: (a) => ({ method: "GET", path: `releases/${enc(a.revision)}/changes` }),
  }),
  rollback: tool({
    title: "Roll back to a release",
    description: "Make an earlier (or later) release live again, as a new release. `revision` is an id from list_releases.",
    perm: PERMS.rollback,
    annotations: write(true, false),
    input: z.strictObject({ revision: z.string().check(z.regex(REVISION_ID), z.describe("A revision id from list_releases.")), message }),
    request: (a) => ({ method: "POST", path: `releases/${enc(a.revision)}/rollback`, body: { message: a.message ?? "" } }),
  }),
  get_site_settings: tool({
    title: "Get site settings",
    description: "The site's settings, kept by deco Editor: previewServerUrl (where drafts preview), productionUrl and fastPreviewInPlace.",
    perm: PERMS.read,
    annotations: READ,
    input: z.strictObject({}),
    request: () => ({ method: "GET", path: "settings" }),
    view: (body) => {
      const { source: _, ...settings } = body as Record<string, unknown>;
      return settings;
    },
  }),
  update_site_settings: tool({
    title: "Change site settings",
    description: "Change the site's settings: previewServerUrl (the https address that previews drafts, or null), productionUrl (or null) and fastPreviewInPlace (instant preview, experimental). Addresses are kept as origins.",
    perm: PERMS.settings,
    annotations: write(false, true),
    input: z
      .strictObject({ previewServerUrl: siteUrl, productionUrl: siteUrl, fastPreviewInPlace: z.optional(z.boolean()) })
      .check(z.refine((a) => parseSettingsPatch(a) !== null, "previewServerUrl and productionUrl must be http(s) addresses or null; fastPreviewInPlace a boolean; at least one of them.")),
    request: (a) => ({ method: "PATCH", path: "settings", body: parseSettingsPatch(a) }),
    view: (body, _a, at) => {
      const b = body as Record<string, unknown>;
      return { org: at.org, site: at.site, settings: { previewServerUrl: b.previewServerUrl ?? null, productionUrl: b.productionUrl ?? null, fastPreviewInPlace: b.fastPreviewInPlace === true } };
    },
  }),
  push_schema: tool({
    title: "Push the site's block schema",
    description:
      "Replace the site's block schema (`schema.json`, what `deco schema push` generates; `schema.get` reads it). `schema` is the JSON object. With `draft`, only that draft's schema: its `schema.get` reads it instead of the site's (a pull request's new sections), and the site and the other drafts do not change. Answers `etag` (the new version) and `blocksMajor` (8 for a Blocks v8 schema, else null). No Studio switch is read.",
    perm: PERMS.draft,
    annotations: write(true, true),
    maxBody: SCHEMA_MAX_BYTES,
    input: z.strictObject({ schema: z.record(z.string(), z.unknown()), draft: z.optional(draft) }),
    request: (a) => ({ method: "PUT", path: a.draft !== undefined ? `drafts/${enc(a.draft)}/schema` : "schema", body: a.schema }),
  }),
  watch_site: tool({
    title: "Watch a site for changes",
    description:
      "Used by the editor's own page: a one-use ticket (30 seconds) that opens this site's watch channel, a WebSocket that says who changed which blocks (saves, publishes, rollbacks; names and versions, no content). Only deco Editor's own pages can open it.",
    perm: PERMS.read,
    annotations: READ,
    input: z.strictObject({}),
    request: () => ({ method: "GET", path: "watch" }),
  }),
  list_site_tokens: tool({
    title: "List site tokens",
    description: "The site's keys: id and date and, for a pair, the public key (browser analytics). A private key is never here. A person creates keys in deco Editor (Settings, Site data).",
    perm: PERMS.read,
    annotations: READ,
    input: z.strictObject({}),
    request: () => ({ method: "GET", path: "site-tokens" }),
  }),
} satisfies Record<string, ToolDef>;

export type CmsToolName = keyof typeof CMS_TOOLS;
export const isCmsTool = (name: string): name is CmsToolName => Object.hasOwn(CMS_TOOLS, name);

/** The answer of one tool: the CMS's status and its JSON (Studio's shape; `/cms/*` sends it as is). */
export interface CmsAnswer {
  status: number;
  body: unknown;
}

/** The result of `tools/call` (MCP), which `POST /api/:org/:site/tools/:name` also answers. */
export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
  isError: boolean;
  /** MCP's result metadata: the CMS tools over MCP carry their Server-Timing here (SERVER_TIMING_META, src/mcp.ts). */
  _meta?: Record<string, unknown>;
}

export class ToolInputError extends Error {}

/** A Releases row with its meta's author, via, message and date on the row (null when the meta can't be read). */
function releaseRow(row: unknown): unknown {
  if (!row || typeof row !== "object") return row;
  const r = row as { meta?: Record<string, unknown> } & Record<string, unknown>;
  const m = r.meta && typeof r.meta === "object" ? r.meta : null;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    ...r,
    author: str(m?.author),
    via: str(m?.via),
    message: str(m?.message),
    date: str(m?.publishedAt),
    draft: str(m?.draft),
    reapplyOf: str(m?.reapplyOf),
  };
}

const issuesText = (issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) =>
  issues.map((i) => (i.path.length ? `${i.path.map(String).join(".")}: ${i.message}` : i.message)).join("; ");

/** Who runs the tool: the app credential (the CMS) and the Studio credential (site tokens, sites on hold), if any. */
export interface CmsCaller {
  cred: AppCredential | null;
  studio: StudioAuth | null;
  /** The call came with the editor's browser session (its cookie), not a Bearer header: its writes are `editor`'s. */
  session?: boolean;
  /** Server-Timing entries of the call: the site's object (`do`, with its own run time) and the CMS call (`cms`). */
  timing?: string[];
}

/**
 * Run one CMS tool. `org` and `site` are slugs; `args` the tool's own arguments (checked here, before the token).
 * Throws ToolInputError for wrong arguments, AppTokenError when there is no app credential.
 */
export async function runCmsTool(
  env: Env,
  name: CmsToolName,
  org: string,
  site: string,
  args: unknown,
  caller: CmsCaller,
): Promise<{ answer: CmsAnswer; view: () => Record<string, unknown>; wire: () => unknown }> {
  if (!ORG_SLUG.test(org) || !SITE_SLUG.test(site)) throw new ToolInputError("site and org must be lowercase slugs (org is required outside deco Studio).");
  const def = CMS_TOOLS[name] as ToolDef;
  const parsed = z.safeParse(def.input, args ?? {});
  if (!parsed.success) throw new ToolInputError(`Wrong arguments for ${name}: ${issuesText(parsed.error.issues)}`);
  const req = def.request(parsed.data);
  const body = req.body === undefined ? null : JSON.stringify(req.body);
  const maxBody = def.maxBody ?? CMS_MAX_BODY;
  if (body !== null && byteLength(body) > maxBody) throw new ToolInputError(`The arguments of ${name} are over ${maxBody / 1024 / 1024} MiB.`);
  if (!caller.cred) throw new AppTokenError(401, "unauthenticated", "deco Studio sent no deco Editor token for this call. Reload the page; if it persists, Studio needs an update.");
  // The gate: the app token for this org and site, the route's permission, then the site's object (or Studio's routes).
  const started = performance.now();
  const res = await cmsCall(env, org, site, caller.cred, caller.studio, req.method, req.path, req.search ?? "", body, caller.session === true);
  if (caller.timing) {
    const inner = res.headers.get("server-timing");
    if (inner) caller.timing.push(inner);
    caller.timing.push(`cms;dur=${Math.round(performance.now() - started)}`);
  }
  const answer: CmsAnswer = { status: res.status, body: await res.json().catch(() => null) };
  const view = () => {
    const b = answer.body;
    if (def.view) return def.view(b, parsed.data, { org, site });
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : { result: b };
  };
  const wire = () => (def.wire && answer.status < 400 ? def.wire(answer.body, parsed.data) : answer.body);
  return { answer, view, wire };
}

/** A Server-Timing value: the call's entries (`CmsCaller.timing`), then the whole call since `started` as `total`. */
export const serverTiming = (timing: string[], started: number) => [...timing, `total;dur=${Math.round(performance.now() - started)}`].join(", ");

/** UTF-8 bytes of a string (the body limit is in bytes, not characters). */
export const byteLength = (s: string) => new TextEncoder().encode(s).byteLength;

/** An error result: a person or an agent reads `content`; the UI reads `structuredContent` (`status`, `code`, `error`). */
export function toolError(status: number, code: string, error: string, extra: Record<string, unknown> = {}): ToolResult {
  return { content: [{ type: "text", text: `${error} (${code}, HTTP ${status})` }], structuredContent: { ...extra, status, code, error }, isError: true };
}

/** One tool call as MCP answers it, for every caller (agents, the embedded app, the standalone app). */
export async function callCmsTool(env: Env, name: CmsToolName, org: string, site: string, args: unknown, caller: CmsCaller): Promise<ToolResult> {
  try {
    const { answer, view } = await runCmsTool(env, name, org, site, args, caller);
    if (answer.status >= 400) {
      const b = (answer.body ?? {}) as Record<string, unknown>;
      return toolError(answer.status, typeof b.code === "string" ? b.code : "cms_error", typeof b.error === "string" ? b.error : `HTTP ${answer.status}`, b);
    }
    const out = view();
    return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: false };
  } catch (e) {
    if (e instanceof ToolInputError) return toolError(400, "invalid_arguments", e.message);
    if (e instanceof AppTokenError) return toolError(e.status, e.code, e.message, e.retryAfter ? { retryAfter: e.retryAfter } : {});
    if (e instanceof StudioError) return toolError(e.status, "studio", e.message);
    // Anything else is ours: log it, and never send its message to the caller.
    console.error(JSON.stringify({ event: "cms.tool.failed", tool: name, org, site, error: e instanceof Error ? (e.stack ?? e.message) : String(e) }));
    return toolError(500, "internal", "The deco Editor failed on this call; try again.");
  }
}

/** The MCP definitions of the CMS tools (`tools/list`). */
export function cmsToolList(siteArgs: { properties: Record<string, unknown> }) {
  return Object.entries(CMS_TOOLS).map(([name, def]) => {
    const { $schema: _, ...schema } = z.toJSONSchema(def.input, { io: "input", unrepresentable: "any" }) as Record<string, unknown> & { properties?: Record<string, unknown>; required?: string[] };
    return {
      name,
      title: def.title,
      description: `${def.description} Needs ${def.perm}.`,
      inputSchema: { ...schema, type: "object", properties: { ...siteArgs.properties, ...(schema.properties ?? {}) }, required: ["site", ...(schema.required ?? [])], additionalProperties: false },
      annotations: { title: def.title, ...def.annotations },
      _meta: { "deco/permission": def.perm },
    };
  });
}

// --- `/api/:org/:site/cms/*`: Studio's paths, parsed into a tool (the `deco` CLI) ---

/** A path segment, decoded, or null when it does not decode. */
const seg = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

/**
 * The tool and arguments of a Studio-shaped CMS call (`path` below `cms/`, as sent), or null (404). The decoded names
 * go through the tool's own checks, so a path cannot name anything a tool call could not.
 */
export function restCall(method: string, path: string, search: string, body: unknown): { name: CmsToolName; args: Record<string, unknown>; single?: boolean } | null {
  const q = new URLSearchParams(search);
  const obj = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (method === "PUT" && path === "schema") return { name: "push_schema", args: { schema: body } };
  const m = /^(drafts|releases|settings|site-tokens)(?:\/([^/]+)(?:\/(rpc|publish|rollback|changes|schema))?)?$/.exec(path);
  if (!m) return null;
  const [, root, id, action] = m;
  const name = id === undefined ? null : seg(id);
  if (id !== undefined && name === null) return null;
  // As Studio: a name that cannot be a draft or a revision is not found.
  if (name !== null && (root === "releases" ? !REVISION_ID.test(name) : !DRAFT_NAME.test(name))) return null;
  const key = `${method} ${root}${id === undefined ? "" : "/:id"}${action ? `/${action}` : ""}`;
  switch (key) {
    case "GET drafts":
      return { name: "list_drafts", args: {} };
    case "POST drafts":
      return { name: "create_draft", args: { draft: obj.name } };
    case "GET drafts/:id":
      return { name: "get_draft", args: { draft: name } };
    case "DELETE drafts/:id":
      return { name: "delete_draft", args: { draft: name } };
    case "PATCH drafts/:id":
      return { name: "update_draft", args: { ...obj, draft: name } };
    case "POST drafts/:id/rpc": {
      const single = !Array.isArray(body);
      const calls = (single ? [body] : (body as unknown[])).map((c) => {
        const { jsonrpc: _, ...rest } = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
        return rest;
      });
      return { name: "content_rpc", args: { draft: name, calls }, single };
    }
    case "PUT drafts/:id/schema":
      return { name: "push_schema", args: { schema: body, draft: name } };
    case "POST drafts/:id/publish":
      return { name: "publish", args: { draft: name, ...(typeof obj.message === "string" ? { message: obj.message } : {}) } };
    case "GET releases":
      return { name: "list_releases", args: q.get("cursor") ? { cursor: q.get("cursor") } : {} };
    case "GET releases/:id/changes":
      return { name: "release_changes", args: { revision: name } };
    case "POST releases/:id/rollback":
      return { name: "rollback", args: { revision: name, ...(typeof obj.message === "string" ? { message: obj.message } : {}) } };
    case "GET settings":
      return { name: "get_site_settings", args: {} };
    case "PATCH settings":
      return { name: "update_site_settings", args: obj };
    case "GET site-tokens":
      return { name: "list_site_tokens", args: {} };
  }
  return null;
}

/** A Studio-shaped CMS call (`/api/:org/:site/cms/*`): the same tool, Studio's answer. */
export async function restCmsCall(env: Env, org: string, site: string, method: string, path: string, search: string, rawBody: string | null, caller: CmsCaller): Promise<Response> {
  const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  let body: unknown = null;
  if (rawBody !== null) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      return json(400, { error: "The body must be JSON.", code: "invalid_body" });
    }
  }
  const call = restCall(method, path, search, body);
  if (!call) return json(404, { error: "not allowed", code: "route_not_allowed" });
  try {
    const { answer, wire } = await runCmsTool(env, call.name, org, site, call.args, caller);
    const body = wire();
    // Studio answers a single JSON-RPC request with a single answer.
    const out = call.single && Array.isArray(body) && body.length === 1 ? body[0] : body;
    return json(answer.status, out);
  } catch (e) {
    if (e instanceof ToolInputError) return json(400, { error: e.message, code: "invalid_body" });
    if (e instanceof AppTokenError) return e.response();
    console.error(JSON.stringify({ event: "cms.rest.failed", tool: call.name, org, site, error: e instanceof Error ? (e.stack ?? e.message) : String(e) }));
    return json(500, { error: "The deco Editor failed on this call; try again.", code: "internal" });
  }
}
