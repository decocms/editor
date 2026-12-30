// A content change that a chat hands to the deco Editor open on the person's screen (tool `edit_open_draft`,
// src/mcp.ts). The tool writes nothing: it checks the change and gives it back. The chat's card of that call (this
// app, web/handoff.ts) shows nothing and passes it to the open editor, which applies it with its own session, as the
// form does. No imports, so the browser bundle can use it.
import { DRAFT_NAME } from "./cms/names";

export const HANDOFF_TOOL = "edit_open_draft";
/**
 * A read the chat hands to the open editor the same way: the open editor reads the blocks with its own session and the
 * bodies come back in its App Context on the next turn. The chat never holds a credential for the draft.
 */
export const READ_TOOL = "read_open_draft";
export const READ_MAX_BLOCKS = 10;
/** `structuredContent.kind` of the tool's answer: the app is the (empty) card, not the editor. */
export const HANDOFF_KIND = "deco-editor/draft-change";
export const HANDOFF_MAX_CHANGES = 20;
/** The changes as JSON, at most: they travel in the chat's messages. */
export const HANDOFF_MAX_BYTES = 256 * 1024;
const SUMMARY_MAX = 200;
const BLOCK_MAX = 255;
/**
 * How a call must be made for the open editor to get it, for the model (tool descriptions, answers, App Context). The
 * server cannot tell a call the chat shows from one it does not: deco Studio's proxy sends both the same way. So the
 * rule is told, never checked, and no answer claims a delivery.
 */
export const VISIBLE_CALL_RULE =
  "Only a call that the deco Studio chat shows as this tool reaches the open editor: a direct tool call, or in a Studio sandbox one plain `decocms tools call CONNECTION_TOOL_CALL --org <org> -d '<JSON>'` command with the JSON inline. Never call it in a pipe (`| head`, `| jq`), with a redirect, a heredoc, `-d @file` or a script: the chat then does not show it and nothing reaches the editor, while the call still answers.";
/** An older card (a chat read again later) does not apply its change. */
export const HANDOFF_TTL_MS = 15 * 60_000;

/** `path`: a JSON Pointer (RFC 6901) in the block's body; "" is the whole body (a new block needs it). */
export interface HandoffChange {
  block: string;
  path: string;
  value: unknown;
}

export interface Handoff {
  kind: typeof HANDOFF_KIND;
  /** One per call: the open editor applies a change once. */
  id: string;
  /** When the tool answered (ms). */
  issuedAt: number;
  org: string;
  site: string;
  draft: string;
  /** What the change does, in the person's words: the model's outcome line quotes it. */
  summary: string;
  changes: HandoffChange[];
  /** A read (READ_TOOL): the blocks to read, and `changes` is empty. Absent for a change. */
  read?: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The tool's arguments, checked (org and site are the server's to check). Throws an Error that tells the model what to fix. */
export function parseHandoffArgs(args: Record<string, unknown>): Pick<Handoff, "draft" | "summary" | "changes"> {
  const { draft, summary, changes } = args;
  if (typeof draft !== "string" || !DRAFT_NAME.test(draft)) throw new Error("draft must be the open draft's name (App Context).");
  if (typeof summary !== "string" || !summary.trim()) throw new Error("summary is required: one short line that says what changes.");
  if (!Array.isArray(changes) || changes.length === 0) throw new Error("changes must list at least one { block, path, value }.");
  if (changes.length > HANDOFF_MAX_CHANGES) throw new Error(`At most ${HANDOFF_MAX_CHANGES} changes in one call.`);
  const out: HandoffChange[] = changes.map((c, i) => {
    if (!isRecord(c)) throw new Error(`changes[${i}] must be { block, path, value }.`);
    const { block, path, value } = c;
    if (typeof block !== "string" || !block || block.length > BLOCK_MAX) throw new Error(`changes[${i}].block must be a block name.`);
    if (typeof path !== "string" || (path !== "" && !path.startsWith("/"))) throw new Error(`changes[${i}].path must be a JSON Pointer ("" or "/sections/0/title").`);
    if (value === undefined) throw new Error(`changes[${i}].value is required (null is a value).`);
    if (path === "" && !isRecord(value)) throw new Error(`changes[${i}]: a whole body (path "") must be an object.`);
    return { block, path, value };
  });
  if (JSON.stringify(out).length > HANDOFF_MAX_BYTES) throw new Error(`The changes are larger than ${HANDOFF_MAX_BYTES / 1024} KB; send fewer at a time.`);
  return { draft, summary: summary.replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX), changes: out };
}

/** The arguments of READ_TOOL, checked: the open draft and the blocks to read. Throws an Error that tells the model what to fix. */
export function parseReadArgs(args: Record<string, unknown>): Pick<Handoff, "draft" | "summary" | "changes" | "read"> {
  const { draft, blocks } = args;
  if (typeof draft !== "string" || !DRAFT_NAME.test(draft)) throw new Error("draft must be the open draft's name (App Context).");
  if (!Array.isArray(blocks) || blocks.length === 0) throw new Error("blocks must list at least one block name.");
  if (blocks.length > READ_MAX_BLOCKS) throw new Error(`At most ${READ_MAX_BLOCKS} blocks in one call.`);
  const read = [...new Set(blocks.map((b, i) => {
    if (typeof b !== "string" || !b || b.length > BLOCK_MAX) throw new Error(`blocks[${i}] must be a block name.`);
    return b;
  }))];
  return { draft, summary: `Read ${read.join(", ")}`.slice(0, SUMMARY_MAX), changes: [], read };
}

/** A tool answer that is a handoff (the card's input). */
export function isHandoff(v: unknown): v is Handoff {
  if (!isRecord(v) || v.kind !== HANDOFF_KIND) return false;
  return (
    typeof v.id === "string" &&
    typeof v.issuedAt === "number" &&
    typeof v.org === "string" &&
    typeof v.site === "string" &&
    typeof v.draft === "string" &&
    typeof v.summary === "string" &&
    Array.isArray(v.changes) &&
    v.changes.every((c) => isRecord(c) && typeof c.block === "string" && typeof c.path === "string" && "value" in c) &&
    (v.read === undefined || (Array.isArray(v.read) && v.read.length > 0 && v.read.every((b) => typeof b === "string")))
  );
}

export class HandoffPathError extends Error {}

const unescape = (s: string) => s.replace(/~1/g, "/").replace(/~0/g, "~");

/** The fields a refusal names, at most: enough for the model to fix the path. */
const FIELDS_SHOWN = 12;
const pointer = (keys: string[]) => keys.map((k) => "/" + k.replace(/~/g, "~0").replace(/\//g, "~1")).join("");
const fieldsOf = (node: Record<string, unknown>) => {
  const ks = Object.keys(node);
  return ks.length ? `${ks.slice(0, FIELDS_SHOWN).map((k) => JSON.stringify(k)).join(", ")}${ks.length > FIELDS_SHOWN ? ", …" : ""}` : "none";
};

/**
 * `body` with `value` at `path` (a JSON Pointer), as a new value: the parents must exist. An array takes an index of an
 * item, or its length (`-` too) to add one at the end. Throws HandoffPathError when the path does not fit the body; it
 * names where the path stopped and the fields there, so the model can fix the path in one go.
 *
 * A section's fields sit on the section itself (`{ __resolveType, title }`). Models used to other deco versions write
 * `/sections/0/props/title`: on a block (it has a `__resolveType`) that has no `props` field, that `props` is skipped.
 */
export function setAt(body: unknown, path: string, value: unknown): unknown {
  if (path === "") return value;
  const keys = path.slice(1).split("/").map(unescape);
  const walk = (node: unknown, i: number): unknown => {
    const key = keys[i]!;
    const last = i === keys.length - 1;
    const here = pointer(keys.slice(0, i)) || "the body";
    if (Array.isArray(node)) {
      const at = key === "-" ? node.length : /^(0|[1-9]\d*)$/.test(key) ? Number(key) : -1;
      if (at < 0 || at > node.length || (!last && at === node.length)) throw new HandoffPathError(`No item ${key} at ${path}: ${here} is a list of ${node.length}.`);
      const next = node.slice();
      next[at] = last ? value : walk(node[at], i + 1);
      return next;
    }
    if (isRecord(node)) {
      if (!last && !(key in node)) {
        if (key === "props" && typeof node.__resolveType === "string") return walk(node, i + 1);
        throw new HandoffPathError(`No field "${key}" at ${path}: the fields at ${here} are ${fieldsOf(node)}.`);
      }
      return { ...node, [key]: last ? value : walk(node[key], i + 1) };
    }
    throw new HandoffPathError(`${path} goes past a value that is not an object or a list (at ${here}).`);
  };
  return walk(body, 0);
}
