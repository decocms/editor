// The content store of the local backend (src/local.ts): the saved blocks of a legacy (Fresh/Deno) site, read and
// written as files under `.deco/blocks` of a git checkout. It answers the same protocol as Studio's hosted CMS
// (web/editor/cms.ts), with one fixed draft: the working tree. A change is a file that differs from `HEAD`; nothing
// here commits or pushes.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The one draft of a checkout: its working tree. The name starts with the local person's draft prefix (`local-`). */
export const LOCAL_DRAFT = "local-worktree";
/** The version of a block that the working tree deletes (the same marker as Studio's drafts). */
export const TOMBSTONE = "tombstone";
/** JSON-RPC code of a refused save: the block moved since the editor read it (the same code as Studio). */
export const CONFLICT = -32002;

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

interface FileBlock {
  /** The file name inside `.deco/blocks`. */
  file: string;
  text: string;
  /** The git blob hash of the file's bytes. */
  version: string;
}

interface IndexEntry {
  version: string;
  meta?: { type?: string; path?: string; refs?: string[] };
}

interface Change {
  kind: "set" | "delete";
  version: string;
  baseVersion: string | null;
}

type Obj = Record<string, unknown>;
/** Versions by block name, as a conditional write names them. */
type Guards = Record<string, string | null>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The hash git gives a file with these bytes (`git hash-object`). */
export function blobHash(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

/** A block's name from its file name: the name without `.json`, percent-decoded once (like the runtime's `parseBlockId`). */
export function blockNameFromFile(file: string): string | null {
  if (!file.endsWith(".json")) return null;
  try {
    return decodeURIComponent(file.slice(0, -".json".length));
  } catch {
    return null;
  }
}

/** The file name of a new block: the name percent-encoded once. Null when the name cannot be a file. */
export function fileNameOfBlock(name: string): string | null {
  if (typeof name !== "string" || !name || name.length > 512 || [...name].some((ch) => ch.charCodeAt(0) < 0x20)) return null;
  let file: string;
  try {
    file = `${encodeURIComponent(name)}.json`;
  } catch {
    return null; // a lone surrogate
  }
  // encodeURIComponent leaves no path separator; the length is the usual limit of one file name.
  if (file.includes("/") || file.includes("\\") || file.startsWith(".") || Buffer.byteLength(file) > 255) return null;
  return blockNameFromFile(file) === name ? file : null;
}

/**
 * A block body as file text. An existing file keeps its style (indentation, or one line; a last newline or none), so a
 * diff shows only the edit. A new file is written like the legacy admin writes it: two spaces, no last newline.
 */
export function serializeBlock(body: unknown, previous: string | null): string {
  let indent: string | number = 2;
  let newline = false;
  if (previous !== null) {
    const m = /^[[{]\r?\n([ \t]+)/.exec(previous);
    const trimmed = previous.trim();
    if (m) indent = m[1]!;
    else if (!trimmed.includes("\n") && trimmed.length > 2) indent = 0;
    newline = previous.endsWith("\n");
  }
  return JSON.stringify(body, null, indent) + (newline ? "\n" : "");
}

function collectTypes(value: unknown, out: Set<string>) {
  if (Array.isArray(value)) {
    for (const item of value) collectTypes(item, out);
    return;
  }
  if (!isObj(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (key === "__resolveType" && typeof inner === "string") out.add(inner);
    else collectTypes(inner, out);
  }
}

/** The index meta of a block, like Studio's: its type, its path (a page), and the saved blocks it points to. */
function metaOf(body: unknown, names: ReadonlySet<string>): IndexEntry["meta"] {
  if (!isObj(body)) return undefined;
  const meta: NonNullable<IndexEntry["meta"]> = {};
  if (typeof body.__resolveType === "string") meta.type = body.__resolveType;
  if (typeof body.path === "string") meta.path = body.path;
  const found = new Set<string>();
  collectTypes(body, found);
  const refs = [...found].filter((n) => names.has(n)).sort();
  if (refs.length > 0) meta.refs = refs;
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function git(cwd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

export class LocalBlocks {
  /** The folder of the blocks: `<checkout>/.deco/blocks`. */
  readonly dir: string;
  private queue: Promise<unknown> = Promise.resolve();
  private parsed = new Map<string, unknown>(); // blob hash → parsed body (a parse cache)

  constructor(readonly root: string) {
    this.dir = join(root, ".deco", "blocks");
  }

  /** The blocks of the working tree, by name. A file that is not a regular `.json` file is not a block. */
  private async tree(): Promise<Map<string, FileBlock>> {
    const out = new Map<string, FileBlock>();
    const entries = await readdir(this.dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      entries.map(async (e) => {
        if (!e.isFile()) return;
        const name = blockNameFromFile(e.name);
        if (name === null) return;
        const bytes = await readFile(join(this.dir, e.name)).catch(() => null);
        if (bytes) out.set(name, { file: e.name, text: bytes.toString("utf8"), version: blobHash(bytes) });
      }),
    );
    return out;
  }

  /** The blocks of `HEAD`, by name: the file and its blob hash. Empty when the checkout has no commit. */
  private async base(): Promise<{ head: string | null; files: Map<string, { file: string; version: string }> }> {
    const files = new Map<string, { file: string; version: string }>();
    const head = await git(this.root, ["rev-parse", "--verify", "HEAD"]).then(
      (b) => b.toString().trim(),
      () => null,
    );
    if (!head) return { head: null, files };
    const listing = await git(this.root, ["ls-tree", "-z", "HEAD", "--", ".deco/blocks/"]).catch(() => Buffer.alloc(0));
    for (const row of listing.toString("utf8").split("\0")) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(row);
      if (!m) continue;
      const file = m[2]!.slice(m[2]!.lastIndexOf("/") + 1);
      const name = blockNameFromFile(file);
      if (name !== null) files.set(name, { file, version: m[1]! });
    }
    return { head, files };
  }

  private body(block: FileBlock): unknown {
    if (this.parsed.has(block.version)) return this.parsed.get(block.version);
    let body: unknown = null;
    try {
      body = JSON.parse(block.text);
    } catch {} // a broken file reads as null, like the runtime skips it
    if (this.parsed.size > 5000) this.parsed.clear();
    this.parsed.set(block.version, body);
    return body;
  }

  private diff(tree: Map<string, FileBlock>, base: Map<string, { version: string }>): Record<string, Change> {
    const changes: Record<string, Change> = {};
    for (const [name, b] of tree) {
      const was = base.get(name)?.version ?? null;
      if (was !== b.version) changes[name] = { kind: "set", version: b.version, baseVersion: was };
    }
    for (const [name, b] of base) if (!tree.has(name)) changes[name] = { kind: "delete", version: TOMBSTONE, baseVersion: b.version };
    return changes;
  }

  /** A token of the working tree's content: it moves on every change of a block. */
  private revisionOf(tree: Map<string, FileBlock>): string {
    const h = createHash("sha1");
    for (const name of [...tree.keys()].sort()) h.update(`${name}\0${tree.get(name)!.version}\0`);
    return h.digest("hex").slice(0, 20);
  }

  async revision(): Promise<string> {
    return this.revisionOf(await this.tree());
  }

  /** `cms.index`: every block of the working tree, and what differs from `HEAD` as the draft. */
  async index() {
    const [tree, base] = await Promise.all([this.tree(), this.base()]);
    const names = new Set(tree.keys());
    const entries: Record<string, IndexEntry> = {};
    for (const [name, b] of tree) {
      const meta = metaOf(this.body(b), names);
      entries[name] = { version: b.version, ...(meta ? { meta } : {}) };
    }
    const draft: Record<string, { operation: "set" | "delete"; version: string; editor: null }> = {};
    for (const [name, c] of Object.entries(this.diff(tree, base.files))) draft[name] = { operation: c.kind, version: c.version, editor: null };
    return { revision: this.revisionOf(tree), resolvedRef: base.head, entries, draft, notModified: false as const };
  }

  /** `cms.blocks`: the bodies of the named blocks. */
  async blocks(names: string[]) {
    const tree = await this.tree();
    const blocks: Record<string, unknown> = {};
    const versions: Record<string, string> = {};
    for (const name of names) {
      const b = tree.get(name);
      if (!b) continue;
      blocks[name] = this.body(b);
      versions[name] = b.version;
    }
    return { blocks, versions };
  }

  /** `changes.list`: the blocks that differ from `HEAD`. */
  async changes() {
    const [tree, base] = await Promise.all([this.tree(), this.base()]);
    return { revision: this.revisionOf(tree), changes: this.diff(tree, base.files) };
  }

  /** `changes.get`: both sides of the named blocks, `HEAD` (before) and the working tree (after). */
  async changesGet(names: string[]) {
    const [tree, base] = await Promise.all([this.tree(), this.base()]);
    const changes = this.diff(tree, base.files);
    const entries: Record<string, { kind: "set" | "delete" | null; before: Obj | null; after: Obj | null; version: string | null; baseVersion: string | null }> = {};
    for (const name of names) {
      const committed = base.files.get(name);
      const now = tree.get(name);
      let before: unknown = null;
      if (committed) {
        const bytes = await git(this.root, ["cat-file", "blob", committed.version]).catch(() => null);
        if (bytes) before = this.body({ file: committed.file, text: bytes.toString("utf8"), version: committed.version });
      }
      const after = now ? this.body(now) : null;
      entries[name] = {
        kind: changes[name]?.kind ?? null,
        before: isObj(before) ? before : null,
        after: isObj(after) ? after : null,
        version: now?.version ?? (committed ? TOMBSTONE : null),
        baseVersion: committed?.version ?? null,
      };
    }
    return { entries };
  }

  /** The whole decofile of the working tree (`{ <block name>: <body> }`), which the site's runtime pulls for a draft preview. */
  async decofile(): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const [name, b] of await this.tree()) {
      const body = this.body(b);
      if (body !== null) out[name] = body;
    }
    return out;
  }

  /** One write at a time, so a guard reads the state the write before it left. */
  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  /** The path of a block's file. It is always a direct child of the blocks folder, and never a link. */
  private async target(file: string): Promise<string> {
    const path = join(this.dir, file);
    if (dirname(path) !== this.dir || !file.endsWith(".json")) throw new RpcError(-32602, "Bad block name");
    const stat = await lstat(path).catch(() => null);
    if (stat && !stat.isFile()) throw new RpcError(-32602, "The block's path is not a regular file");
    return path;
  }

  /** Write a file through a temporary file outside the blocks folder: the dev server watches that folder. */
  private async write(file: string, text: string | Uint8Array): Promise<void> {
    const path = await this.target(file);
    await mkdir(this.dir, { recursive: true });
    const tmp = join(dirname(this.dir), `.editor-${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeFile(tmp, text, { flag: "wx" });
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  /**
   * The blocks whose state is not the one the editor knows, as Studio's conflict (-32002) carries them: `entries` (the
   * expected and the actual guard) and `draft` (the working tree's copy, null when it has no change of the block).
   */
  private guard(names: string[], ifMatch: Guards | undefined, ifLive: Guards | undefined, tree: Map<string, FileBlock>, base: Map<string, { version: string }>) {
    const changes = this.diff(tree, base);
    const entries: Record<string, { expected: string | null; actual: string | null }> = {};
    const draft: Record<string, { block: unknown; version: string; editor: null } | null> = {};
    for (const name of names) {
      const expected = ifMatch?.[name];
      const start = ifLive?.[name];
      const inDraft = changes[name]?.version ?? null;
      // The file's own version also passes: an edit can bring a block back to its committed content.
      const onDisk = tree.get(name)?.version ?? (base.has(name) ? TOMBSTONE : null);
      const same = expected === undefined || expected === inDraft || expected === onDisk;
      // `ifLive`: the committed version the body was read at. A pull or a checkout can move `HEAD` and the file together.
      if (same && (start === undefined || start === (base.get(name)?.version ?? null))) continue;
      entries[name] = { expected: expected ?? null, actual: inDraft };
      const now = tree.get(name);
      draft[name] = inDraft === null ? null : { block: now ? this.body(now) : null, version: inDraft, editor: null };
    }
    if (Object.keys(entries).length > 0) throw new RpcError(CONFLICT, "The files changed since the editor read them", { entries, draft });
  }

  /**
   * `blocks.apply`: write whole bodies, or delete blocks. `ifMatch` is the draft's version of each name as the editor
   * knows it: null when the block has no change, "tombstone" when it is deleted. `ifLive` is the committed version that
   * the body was read at. A different state is a conflict, and nothing is written.
   */
  apply(p: { set?: Record<string, unknown>; delete?: string[]; ifMatch?: Guards; ifLive?: Guards }) {
    return this.exclusive(async () => {
      const set = isObj(p.set) ? p.set : {};
      const del = Array.isArray(p.delete) ? p.delete.filter((n): n is string => typeof n === "string") : [];
      const [tree, base] = await Promise.all([this.tree(), this.base()]);
      const names = [...Object.keys(set), ...del];
      const files = new Map<string, string>();
      for (const name of names) {
        const file = tree.get(name)?.file ?? fileNameOfBlock(name);
        if (!file) throw new RpcError(-32602, `Bad block name: ${JSON.stringify(name)}`);
        files.set(name, file);
      }
      this.guard(names, p.ifMatch, p.ifLive, tree, base.files);
      const versions: Record<string, string> = {};
      for (const [name, body] of Object.entries(set)) {
        if (body === undefined || body === null) throw new RpcError(-32602, `No body for ${JSON.stringify(name)}`);
        const text = serializeBlock(body, tree.get(name)?.text ?? null);
        const bytes = Buffer.from(text, "utf8");
        const version = blobHash(bytes);
        if (tree.get(name)?.version !== version) await this.write(files.get(name)!, bytes);
        tree.set(name, { file: files.get(name)!, text, version });
        versions[name] = version;
      }
      for (const name of del) {
        if (tree.has(name)) await rm(await this.target(files.get(name)!), { force: true });
        tree.delete(name);
        versions[name] = TOMBSTONE;
      }
      return { revision: this.revisionOf(tree), versions };
    });
  }

  /**
   * `changes.discard`: bring the named blocks back to `HEAD`. A block that `HEAD` does not have is deleted. `ifMatch`
   * (the versions the person saw) refuses it, with nothing discarded, when a file changed since.
   */
  discard(names: string[], ifMatch?: Guards) {
    return this.exclusive(async () => {
      const [tree, base] = await Promise.all([this.tree(), this.base()]);
      this.guard(names, ifMatch, undefined, tree, base.files);
      for (const name of names) {
        const committed = base.files.get(name);
        const now = tree.get(name);
        if (committed) {
          if (now?.version === committed.version) continue;
          // The blob goes straight to the file: the git index stays as the person left it.
          await this.write(committed.file, await git(this.root, ["cat-file", "blob", committed.version]));
          if (now && now.file !== committed.file) await rm(await this.target(now.file), { force: true });
        } else if (now) {
          await rm(await this.target(now.file), { force: true });
        }
      }
      return { discarded: names, revision: await this.revision() };
    });
  }
}
