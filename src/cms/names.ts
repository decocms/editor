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
/** The header of a direct call from the editor's page inside deco Studio (src/cms/direct-ticket.ts, web/direct-tools.ts). */
export const DIRECT_TICKET_HEADER = "x-deco-editor-ticket";
/** The tools a direct ticket runs: a save (`content_rpc`) and a publish. Nothing else takes it. */
export const DIRECT_TOOLS: ReadonlySet<string> = new Set(["content_rpc", "publish"]);
