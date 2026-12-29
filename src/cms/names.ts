// The CMS identifiers that the tools take (src/cms/tools.ts) and the UI checks (web/editor/cms.ts): one rule for both.
// No imports, so the browser bundle can use it.

/**
 * A draft's name: Studio's rule (`isValidDraftName`: a letter or digit, then letters, digits, `/ . _ -`, at most 255)
 * without the names a path could misread: no empty, `.` or `..` segment (`a//b`, `a/./b`, `a/..`). Any other name
 * Studio or the CLI could have made (`a/_x`, `a/.x`) still passes.
 */
export const DRAFT_NAME = /^(?=.{1,255}$)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/;
/** A release (revision) id: `<12 hex>-<UUIDv7>` (src/cms/studio/revision-id.ts). */
export const REVISION_ID = /^[0-9a-f]{12}-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/**
 * The `_meta` key of a CMS tool result over MCP that carries the call's Server-Timing (src/mcp.ts), as the standalone
 * tools route sends it in its header (src/api.ts): the site's object (`do`, with its own run), the CMS call, the total.
 */
export const SERVER_TIMING_META = "deco/server-timing";
/** The content protocol's calls that only read a draft: a batch of these alone needs only editor:site.read. */
export const READ_RPC: ReadonlySet<string> = new Set(["schema.get", "cms.index", "cms.blocks", "cms.draft", "blocks.list", "changes.list", "changes.get", "describe"]);
/** The tools that only read, whatever their arguments. */
const READ_TOOLS: ReadonlySet<string> = new Set([
  "list_drafts",
  "get_draft",
  "list_releases",
  "get_site_settings",
  "list_site_tokens",
  "watch_site",
  "site_access",
  "list_organizations",
  "list_sites",
  "list_assets",
]);

/** Does this tool call only read, so the UI may make it again? A tool or a content call that is not in the lists does not. */
export function onlyReads(tool: string, args: Record<string, unknown> = {}): boolean {
  if (tool !== "content_rpc") return READ_TOOLS.has(tool);
  const calls = args.calls as Array<{ method: string }> | undefined;
  return !!calls?.length && calls.every((c) => READ_RPC.has(c.method));
}
