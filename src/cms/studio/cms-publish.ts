/**
 * Publish, rollback and roll-forward on the hosted CMS (design "Publish";
 * contract §4.5–§4.6). A publish commits at exactly one point, the
 * conditional PUT of `latest.json`, which always comes after every object
 * the new index points at is written. It reads an unchanged block's body
 * only to compute `meta.noIndex` (see `composeIndex`): a page's saved SEO
 * block, a page whose saved SEO block's answer changed, and every entry once
 * on an index written before `META_VERSION` (the backfill).
 *
 * Publish a draft:
 *   1. read latest.json (ETag L), the base index; none = first publish;
 *   2. read the draft index, then every listed file with its ETag; a
 *      missing file or a `published` marker is skipped (deco Editor: 1 and
 *      2 run at once: neither read depends on the other, and what keeps the
 *      publish consistent is the `If-Match` of 6 and 8, not their order;
 *      the files of the names this isolate last saw the index list are read
 *      with it, then only a listed name it missed, see `readDraftState`);
 *   3. for each set block, PUT `blocks/<hash>.json` create-only (a 412 is
 *      "already there"), unless the base already names that hash;
 *   4. copy the index, replacing the changed entries and dropping the
 *      deleted names, with `sequence` one higher and `metaVersion`
 *      `META_VERSION` (every entry's meta recomputed when the base's is
 *      older); equal entries on a base at `META_VERSION` → skip to 8
 *      (`up-to-date`);
 *   5. PUT `revisions/<id>/index.json`, then `meta.json`, create-only (deco
 *      Editor: index.json, invisible without its meta.json, is written
 *      along with 3 and the preview hosts, computed over 1's read of
 *      latest.json; meta.json after all of them);
 *   6. PUT latest.json with `If-Match: L` (create-only on a first publish):
 *      live once it lands. A lost race starts again from 1, rereading the
 *      draft too; 3 attempts in total, then `ProductionMovedError` (409);
 *   7. purge latest.json at the CDN (best effort, logged);
 *   8. empty the draft: for each file read in 2 of the committing attempt,
 *      PUT a `published` marker with `If-Match` on that read's ETag (a 412
 *      is a newer save, which stays), then drop from the draft index only
 *      the names whose marker landed (deco Editor: `If-Match` the index as
 *      2 read it, read again only on a 412; 7 and 8 run at once).
 *
 * A rollback is a publish with no draft (1, 4–7): a copy of the target's
 * index under a new id and the next `sequence`, with `reapplyOf` (its
 * entries' meta recomputed when it predates `META_VERSION`); no block
 * object is written, since every hash exists. A no-op when it equals the
 * live index; refused when there is no latest.json at all
 * (`NotPublishedError`, 409 `not_published`). Over a malformed latest.json
 * it replaces it like a publish does (`If-Match` its ETag), with no
 * `previous` and a `sequence` one past both the target's and the malformed
 * object's own (when it has one): a site isolate adopts a latest.json only
 * with a higher `sequence` than the one it holds, and one may still hold
 * the target, or the malformed object (the SDK's parser is looser).
 */

import { canonicalJson } from "@decocms/blocks-npm/protocol";
import {
  datedReleaseNote,
  LEGACY_MADE_CURRENT_PREFIX,
  MADE_CURRENT_PREFIX,
  NO_NOTE_TITLE,
  UNKNOWN_RELEASE_NOTE,
} from "./shared";
import type { CmsVia } from "./shared";
import {
  type BlockIndex,
  type BodyOf,
  blockMeta,
  INLINE_BLOCK,
  type IndexEntry,
  indexEntry,
  META_VERSION,
  seoNoIndex,
} from "./block-meta";
import {
  type DraftFileRead,
  type DraftState,
  holdsName,
  knownDraftNames,
  mapBounded,
  readDraftState,
  updateDraftIndex,
  writeDraftFile,
} from "./cms-drafts";
import {
  MAX_BLOCK_BYTES,
  MAX_INDEX_BYTES,
  metaVersionOf,
  readBlockBody,
  type LatestObject,
  readLatestObject,
  readRevisionIndex,
  readRevisionMeta,
  type RevisionMeta,
  serializeIndex,
  writeBlockObject,
  writeLatest,
  writeRevisionIndex,
  writeRevisionMeta,
} from "./cms-release";
import type { DeliveryPurge } from "./delivery-purge";
import {
  type DeliveryStore,
  DeliveryUnavailableError,
  deliveryKeys,
  ObjectChangedError,
} from "./delivery-store";
import { newRevisionId } from "./revision-id";
import { blockVersion } from "./block-version";
import { TOMBSTONE_VERSION } from "@decocms/blocks-npm/protocol";

/** Today's `PUBLISH_COMMIT_ATTEMPTS`: attempts in total on a lost race. */
export const PUBLISH_ATTEMPTS = 3;

/** latest.json moved under every attempt: nothing was published. */
export class ProductionMovedError extends Error {
  constructor() {
    super("production moved, try again");
    this.name = "ProductionMovedError";
  }
}

/** deco Editor addition: one block that live changed since the draft's copy started from it. */
export interface PublishConflict {
  name: string;
  /** The live version the draft's copy started from (null: it was not live). */
  base: string | null;
  /** Live's version now (null: live deleted it). */
  live: string | null;
  /** The bodies: the start, the draft's (absent: the draft deletes it) and live's (absent: not live). */
  baseBlock?: unknown;
  mine?: unknown;
  theirs?: unknown;
  /** The draft file's `version` as a save's `ifMatch` names it ("tombstone" for a delete). */
  draftVersion: string;
  /**
   * Who published live's release (its meta.json): the person's user id, the draft's name, and when (unix seconds).
   * For the question the person sees; absent when the meta cannot be read.
   */
  published?: { userId: string; draft?: string; at: number };
}

/**
 * deco Editor addition: the draft holds blocks that live changed since the draft's copies started from them (another
 * draft published them): publishing would overwrite that change unseen. Nothing was published.
 */
export class PublishConflictError extends Error {
  constructor(readonly conflicts: PublishConflict[]) {
    super(
      `live changed since this draft started from: ${conflicts.map((c) => c.name).join(", ")}`,
    );
    this.name = "PublishConflictError";
  }
}

/** R2 writes a publish runs at once (block objects, step 3; draft markers, step 8). */
const WRITE_CONCURRENCY = 16;

/** Bodies in a `PublishConflictError`: at most this many blocks carry them (the rest only their versions). */
const CONFLICT_BODIES = 20;

/** An index or a block object over its cap (contract §2.2, §2.5). */
export class RevisionTooLargeError extends Error {
  constructor(what: string, bytes: number, limit: number) {
    super(`${what} is ${bytes} bytes; the limit is ${limit}`);
    this.name = "RevisionTooLargeError";
  }
}

/** The rollback target has no meta.json: not a revision. */
export class RevisionNotFoundError extends Error {
  constructor(id: string) {
    super(`revision ${id} not found`);
    this.name = "RevisionNotFoundError";
  }
}

/** A rollback before the site's first publish: no latest.json to roll back. */
export class NotPublishedError extends Error {
  constructor() {
    super("the site has no published release yet; publish a draft first");
    this.name = "NotPublishedError";
  }
}

export interface CmsPublishDeps {
  store: DeliveryStore;
  purge: DeliveryPurge;
  site: string;
  /**
   * The site's preview hosts (preview-hosts.ts), written into latest.json only.
   * deco Editor: a function is called in every attempt, after its read of
   * latest.json, so a draft address set during the publish is never lost. It
   * gets that read: latest.json as the attempt's `If-Match` will find it, or
   * the attempt is lost and runs again.
   */
  previewHosts:
    | readonly string[]
    | ((live: LatestObject) => Promise<readonly string[]>);
  /** The caller (Studio user id) and how it called (server-derived). */
  author: string;
  via: CmsVia;
  /** Test seams. */
  now?: () => Date;
  newId?: () => string;
  /** Runs before each latest.json write (tests make races here). */
  beforeLatestWrite?: (attempt: number) => Promise<void>;
}

/**
 * deco Editor addition: the bucket failed on the last write, of latest.json: it may have landed, so the release may be
 * live. Not "nothing was published, try again".
 */
export class ReleaseUnknownError extends DeliveryUnavailableError {
  constructor(key: string, cause: unknown) {
    super(key, cause);
    this.name = "ReleaseUnknownError";
  }
}

/** Step 7's purge: best effort, only logged. */
async function purgeLatest(deps: CmsPublishDeps) {
  const key = deliveryKeys.latest(deps.site);
  try {
    await deps.purge.purge(key);
  } catch (error) {
    console.error(
      "cms publish: purging latest.json failed; edges may lag up to 1 h",
      {
        site: deps.site,
        error: error instanceof Error ? error.message : String(error),
      },
    );
  }
}

const utf8Length = (text: string) => Buffer.byteLength(text, "utf8");

/**
 * Steps 5–6 over the latest.json read in this attempt: writes the revision,
 * then moves latest.json, `If-Match` the `etag` read (create-only when
 * there was none). The new index's `sequence` is one past `after.sequence`
 * and its meta's `previous` is `after.previous`: the live release's, or
 * (none live: a first publish, a malformed latest.json) the malformed
 * object's own `sequence` (else 0) and null for a publish. Returns the new
 * id, or null on a lost race. deco Editor: `alongside` (a publish's block
 * objects) runs with the preview hosts' read and the revision's index.json,
 * none of which the others need; meta.json, which makes the revision
 * visible, waits for all three, and latest.json for meta.json. The caller
 * purges (step 7). `read` is the attempt's read of latest.json: the write is
 * `If-Match` its ETag, and the preview hosts are computed over it (not read
 * again: when the write lands, latest.json still is these bytes).
 */
async function writeAndPoint(
  deps: CmsPublishDeps,
  after: { sequence: number; previous: string | null },
  read: LatestObject,
  blocks: BlockIndex,
  meta: Omit<RevisionMeta, "previous" | "publishedAt" | "author" | "via">,
  attempt: number,
  alongside?: () => Promise<unknown>,
): Promise<string | null> {
  const id = (deps.newId ?? newRevisionId)();
  const index = {
    revision: id,
    sequence: after.sequence + 1,
    metaVersion: META_VERSION,
    blocks,
  };
  const text = serializeIndex(index);
  const bytes = utf8Length(text);
  if (bytes > MAX_INDEX_BYTES) {
    throw new RevisionTooLargeError("the index", bytes, MAX_INDEX_BYTES);
  }
  const [, , previewHosts] = await Promise.all([
    alongside?.(),
    writeRevisionIndex(deps.store, deps.site, text, id),
    typeof deps.previewHosts === "function"
      ? deps.previewHosts(read)
      : deps.previewHosts,
  ]);
  await writeRevisionMeta(deps.store, deps.site, id, {
    ...meta,
    previous: after.previous,
    author: deps.author,
    via: deps.via,
    publishedAt: (deps.now?.() ?? new Date()).toISOString(),
  });
  await deps.beforeLatestWrite?.(attempt);
  try {
    await writeLatest(
      deps.store,
      deps.site,
      { ...index, previewHosts: [...previewHosts] },
      read.etag,
    );
  } catch (error) {
    if (error instanceof ObjectChangedError) return null;
    if (error instanceof DeliveryUnavailableError) {
      // If it landed, the CDN must not keep the old one.
      await purgeLatest(deps);
      throw new ReleaseUnknownError(deliveryKeys.latest(deps.site), error);
    }
    throw error;
  }
  return id;
}

/** What `composeIndex` needs besides the base and the draft. */
export interface ComposeOptions {
  /** A published body by its hash (a base entry's `version`). */
  readBody: (version: string) => Promise<unknown>;
  /** The base index's meta version (`metaVersionOf`). */
  baseMetaVersion: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * The saved blocks `seoNoIndex(seo, bodyOf)` follows from `seo`, loaded:
 * the same walk (a boolean `noIndexing` ends it; otherwise its
 * `__resolveType`, when a name of the index, is the next body), so the
 * synchronous `bodyOf` over the result answers every lookup it makes.
 */
async function loadSeoChain(
  seo: unknown,
  names: ReadonlySet<string>,
  load: (name: string) => Promise<unknown>,
): Promise<BodyOf> {
  const loaded = new Map<string, unknown>();
  let node = seo;
  while (isRecord(node) && typeof node.noIndexing !== "boolean") {
    const ref = node.__resolveType;
    if (typeof ref !== "string" || !names.has(ref) || loaded.has(ref)) break;
    node = await load(ref);
    loaded.set(ref, node);
  }
  return (name) => loaded.get(name);
}

/**
 * Whether a page's `seo` that is the saved block `name` says `noIndexing`,
 * in an index of `names` whose bodies `load` gives.
 */
async function savedSeoNoIndex(
  name: string,
  names: ReadonlySet<string>,
  load: (name: string) => Promise<unknown>,
): Promise<boolean> {
  const seo = { __resolveType: name };
  return seoNoIndex(seo, await loadSeoChain(seo, names, load));
}

/**
 * Step 4: the base index with the draft's set names replaced in place (or
 * appended, code-unit order) and its deleted names removed. `meta` of a set
 * name is computed over the new index's names, a page's saved SEO block
 * (`noIndex`) looked up in the new index.
 *
 * An unchanged entry keeps its `meta`, except:
 * - on a base whose meta version is not `META_VERSION` (an index written
 *   before `noIndex`), every entry's `meta` is recomputed (each body read
 *   once): the one-time backfill after which readers trust a missing
 *   `noIndex` as `false`;
 * - a page whose `seo` may reach a changed or deleted saved block whose
 *   answer as a `seo` (`seoNoIndex`) changed: a page whose `refs` reach that
 *   block (through other blocks' `refs`) is recomputed. A block whose answer
 *   didn't change (a `Header` edit, say) recomputes nothing.
 *
 * Refs of an unchanged page are the names it referenced when it was
 * computed, so a page whose `seo` named a block that didn't exist yet is
 * not found when that block is added (it resolved to nothing until then).
 */
export async function composeIndex(
  base: BlockIndex,
  sets: ReadonlyMap<string, Record<string, unknown>>,
  deletes: ReadonlySet<string>,
  options: ComposeOptions,
): Promise<BlockIndex> {
  const names = new Set(
    [...Object.keys(base), ...sets.keys()].filter(
      (n) => sets.has(n) || !deletes.has(n),
    ),
  );
  const baseNames = new Set(Object.keys(base));
  // The bodies a page's `seo` reaches (saved SEO blocks), read once.
  const reads = new Map<string, Promise<unknown>>();
  const readVersion = (version: string) => {
    let read = reads.get(version);
    if (!read) {
      read = options.readBody(version);
      reads.set(version, read);
    }
    return read;
  };
  const oldBody = (name: string) => {
    const entry = Object.hasOwn(base, name) ? base[name] : undefined;
    return entry ? readVersion(entry.version) : Promise.resolve(undefined);
  };
  const newBody = (name: string) => {
    if (sets.has(name)) return Promise.resolve(sets.get(name));
    return names.has(name) ? oldBody(name) : Promise.resolve(undefined);
  };
  /** A body's entry in the new index, its saved SEO block looked up. */
  const entryOf = async (name: string, body: unknown, version?: string) => {
    const bodyOf =
      isRecord(body) && typeof body.path === "string"
        ? await loadSeoChain(body.seo, names, newBody)
        : undefined;
    if (version === undefined) return indexEntry(name, body, names, bodyOf);
    const entry: IndexEntry = { version };
    const meta = blockMeta(body, names, bodyOf);
    if (Object.keys(meta).length > 0) entry.meta = meta;
    if (name === INLINE_BLOCK) entry.data = body;
    return entry;
  };

  const recompute = new Set<string>();
  if (options.baseMetaVersion !== META_VERSION) {
    for (const name of names) if (!sets.has(name)) recompute.add(name);
  } else {
    // Who references whom, over the new index's entries (stale refs of
    // unchanged entries included: they may name a deleted block).
    const referrers = new Map<string, string[]>();
    const refer = (from: string, refs: readonly string[] | undefined) => {
      for (const ref of refs ?? []) {
        const list = referrers.get(ref) ?? [];
        list.push(from);
        referrers.set(ref, list);
      }
    };
    for (const name of names) {
      if (sets.has(name)) {
        refer(name, blockMeta(sets.get(name), names).refs);
      } else {
        refer(name, base[name]?.meta?.refs);
      }
    }
    /** The unchanged pages whose refs reach `name`, through any blocks. */
    const pagesReaching = (name: string) => {
      const pages: string[] = [];
      const reached = new Set([name]);
      const queue = [name];
      while (queue.length > 0) {
        for (const from of referrers.get(queue.pop()!) ?? []) {
          if (reached.has(from)) continue;
          reached.add(from);
          queue.push(from);
          if (!sets.has(from) && typeof base[from]?.meta?.path === "string")
            pages.push(from);
        }
      }
      return pages;
    };
    const changed = new Set(
      [...sets.keys(), ...deletes].filter(
        (n) => sets.has(n) || baseNames.has(n),
      ),
    );
    for (const name of changed) {
      const pages = pagesReaching(name);
      if (pages.length === 0) continue;
      const before = await savedSeoNoIndex(name, baseNames, oldBody);
      const after = await savedSeoNoIndex(name, names, newBody);
      if (before !== after) for (const p of pages) recompute.add(p);
    }
  }

  const out: Array<[string, IndexEntry]> = [];
  for (const [name, entry] of Object.entries(base)) {
    if (sets.has(name)) out.push([name, await entryOf(name, sets.get(name))]);
    else if (recompute.has(name))
      out.push([
        name,
        // Not memoized: a backfill holds one body at a time.
        await entryOf(
          name,
          await options.readBody(entry.version),
          entry.version,
        ),
      ]);
    else if (!deletes.has(name)) out.push([name, entry]);
  }
  const added = [...sets.keys()].filter((n) => !Object.hasOwn(base, n)).sort();
  for (const name of added) {
    out.push([name, await entryOf(name, sets.get(name))]);
  }
  // fromEntries: an entry named "__proto__" stays an entry.
  return Object.fromEntries(out);
}

export type CmsPublishResult =
  | {
      result: "published";
      revision: string;
      previous: string | null;
      draftEmptied: boolean;
    }
  | { result: "up-to-date"; revision: string | null; draftEmptied: boolean };

/** The draft's own files (step 2): `set` and `delete` only. */
function heldFiles(state: DraftState) {
  const held: Array<[string, DraftFileRead]> = [];
  for (const [name, read] of state.files)
    if (holdsName(read)) held.push([name, read]);
  return held;
}

/**
 * Step 8: a `published` marker over each held file, `If-Match` on its
 * read; then the names whose marker landed leave the draft index. True when
 * every marker landed.
 */
async function emptyDraft(
  deps: CmsPublishDeps,
  slug: string,
  draftName: string,
  state: DraftState,
  revision: string | null,
  index: BlockIndex,
): Promise<boolean> {
  const { store, site } = deps;
  const held = heldFiles(state);
  if (held.length === 0) return false;
  const landed = new Set<string>();
  // Independent files, each `If-Match` its own read: written in parallel (bounded), the index after all of them.
  await mapBounded(held, WRITE_CONCURRENCY, async ([name, read]) => {
    try {
      await writeDraftFile(
        store,
        site,
        slug,
        name,
        {
          operation: "published",
          revision,
          version:
            read.file?.operation === "set"
              ? (index[name]?.version ?? null)
              : null,
        },
        read.etag,
      );
      landed.add(name);
    } catch (error) {
      // A save landed during the publish (412): it stays in the draft.
      if (!(error instanceof ObjectChangedError)) {
        console.error("cms publish: emptying a draft file failed", {
          site,
          draft: draftName,
          block: name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });
  if (landed.size > 0) {
    try {
      // deco Editor: `If-Match` the index as step 2 read it (a 412 reads it again).
      await updateDraftIndex(
        store,
        site,
        slug,
        (names) => names.filter((n) => !landed.has(n)),
        state.index,
      );
    } catch (error) {
      // The markers read as "not in the draft" anyway.
      console.error("cms publish: updating the draft index failed", {
        site,
        draft: draftName,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return landed.size === held.length;
}

/** Publish the draft at `slug` (named `draftName`): steps 1–8. */
export async function publishCmsDraft(
  deps: CmsPublishDeps,
  draft: { name: string; slug: string },
  message: string,
): Promise<CmsPublishResult> {
  const { store, site } = deps;
  for (let attempt = 1; attempt <= PUBLISH_ATTEMPTS; attempt++) {
    // A malformed latest.json is no release yet, overwritten `If-Match`.
    // deco Editor: both reads at once (step 2 does not need step 1), and the
    // files of the names this isolate last saw the draft index list are read
    // with them (`readDraftState`'s `likely`; the answer is the plain read's).
    const [read, state] = await Promise.all([
      readLatestObject(store, site),
      readDraftState(store, site, draft.slug, knownDraftNames(site, draft.slug)),
    ]);
    const base = read.release;
    const baseBlocks = base?.latest.blocks ?? {};
    const sets = new Map<string, Record<string, unknown>>();
    const deletes = new Set<string>();
    for (const [name, read] of heldFiles(state)) {
      if (read.file?.operation === "set") sets.set(name, read.file.data);
      else deletes.add(name);
    }
    // deco Editor addition: a held block whose start is not live's version now was changed on live by someone else.
    // Checked against this attempt's latest.json read, whose ETag the write below needs: atomic with the publish.
    const moved: PublishConflict[] = [];
    // deco Editor: the bodies a conflict carries and its meta are read at once
    // (none needs another), then taken in order: the first body read that
    // fails is the error, as when each was read after the one before.
    const bodies: Array<Promise<() => Partial<PublishConflict>>> = [];
    // One read per hash (the blocks a draft started from often share one).
    const bodyReads = new Map<string, Promise<unknown>>();
    const body = (hash: string) => {
      let read = bodyReads.get(hash);
      if (!read) bodyReads.set(hash, (read = readBlockBody(store, site, hash)));
      return read;
    };
    for (const [name, held] of heldFiles(state)) {
      const file = held.file;
      if (!file || file.operation === "published" || file.base === undefined)
        continue;
      const live = Object.hasOwn(baseBlocks, name)
        ? baseBlocks[name]!.version
        : null;
      if (live === file.base) continue;
      const mine = file.operation === "set" ? blockVersion(file.data) : null;
      // Live already is the draft's copy: nothing would be lost.
      if (live === mine) continue;
      if (moved.length < CONFLICT_BODIES) {
        const data = file.operation === "set" ? file.data : undefined;
        bodies.push(
          Promise.all([
            file.base ? body(file.base).catch(() => undefined) : undefined,
            live ? body(live) : undefined,
          ]).then(
            ([baseBlock, theirs]) =>
              () => ({ baseBlock, mine: data, theirs }),
            (error: unknown) => () => {
              throw error;
            },
          ),
        );
      }
      moved.push({
        name,
        base: file.base,
        live,
        draftVersion: mine ?? TOMBSTONE_VERSION,
      });
    }
    if (moved.length > 0) {
      // Who made live move: named in the question (not "another draft"). Read only when there is a conflict.
      const readMeta = base
        ? readRevisionMeta(store, site, base.latest.revision).catch(() => null)
        : Promise.resolve(null);
      for (const [i, got] of bodies.entries()) {
        Object.assign(moved[i]!, (await got)());
      }
      const meta = await readMeta;
      if (meta) {
        const at = Math.floor(Date.parse(meta.publishedAt) / 1000);
        const published = {
          userId: meta.author,
          ...(meta.draft ? { draft: meta.draft } : {}),
          at: Number.isFinite(at) ? at : 0,
        };
        for (const c of moved) c.published = published;
      }
      throw new PublishConflictError(moved);
    }
    const blocks = await composeIndex(baseBlocks, sets, deletes, {
      readBody: (version) => readBlockBody(store, site, version),
      baseMetaVersion: base ? metaVersionOf(base.latest) : META_VERSION,
    });
    if (
      canonicalJson(blocks) === canonicalJson(baseBlocks) &&
      (!base || metaVersionOf(base.latest) === META_VERSION)
    ) {
      return {
        result: "up-to-date",
        revision: base?.latest.revision ?? null,
        draftEmptied: await emptyDraft(
          deps,
          draft.slug,
          draft.name,
          state,
          base?.latest.revision ?? null,
          blocks,
        ),
      };
    }
    const known = new Set(Object.values(baseBlocks).map((e) => e.version));
    const texts = new Map<string, string>();
    for (const [name, data] of sets) {
      const version = blocks[name]!.version;
      if (known.has(version) || texts.has(version)) continue;
      const text = JSON.stringify(data);
      const bytes = utf8Length(text);
      if (bytes > MAX_BLOCK_BYTES) {
        throw new RevisionTooLargeError(
          `the block ${name}`,
          bytes,
          MAX_BLOCK_BYTES,
        );
      }
      texts.set(version, text);
    }
    // Create-only content-addressed objects, independent of each other: in parallel (bounded). All of them land
    // before the revision's meta.json and latest.json (writeAndPoint) are written.
    const writeBlocks = () =>
      mapBounded([...texts], WRITE_CONCURRENCY, ([version, text]) =>
        writeBlockObject(store, site, version, text),
      );
    const id = await writeAndPoint(
      deps,
      base
        ? { sequence: base.latest.sequence, previous: base.latest.revision }
        : { sequence: read.malformedSequence ?? 0, previous: null },
      read,
      blocks,
      { draft: draft.name, message: message.trim() },
      attempt,
      writeBlocks,
    );
    if (id === null) continue;
    // deco Editor: the purge (step 7) and emptying the draft (step 8) need only latest.json written: at once.
    const [, draftEmptied] = await Promise.all([
      purgeLatest(deps),
      emptyDraft(deps, draft.slug, draft.name, state, id, blocks),
    ]);
    return {
      result: "published",
      revision: id,
      previous: base?.latest.revision ?? null,
      draftEmptied,
    };
  }
  throw new ProductionMovedError();
}

/** `2026-10-14 13:05 UTC`, or null for an unreadable date. */
function utcMinute(date: string): string | null {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * The new version's title for reapplying a version whose note is `message`
 * and date `date`: `Made current: <its note>`. Reapplying a reapplied
 * version keeps the one prefix (an older `Reapply: ` becomes `Made
 * current: `); a version without a note is named by its date.
 */
function reapplyTitle(original: { message: string; date: string }): string {
  const title = original.message.split("\n")[0]?.trim() ?? "";
  if (
    title.startsWith(MADE_CURRENT_PREFIX) &&
    title.length > MADE_CURRENT_PREFIX.length
  )
    return title;
  if (
    title.startsWith(LEGACY_MADE_CURRENT_PREFIX) &&
    title.length > LEGACY_MADE_CURRENT_PREFIX.length
  ) {
    return `${MADE_CURRENT_PREFIX}${title.slice(LEGACY_MADE_CURRENT_PREFIX.length)}`;
  }
  if (title && !NO_NOTE_TITLE.test(title))
    return `${MADE_CURRENT_PREFIX}${title}`;
  const when = utcMinute(original.date);
  return `${MADE_CURRENT_PREFIX}${when ? datedReleaseNote(when) : UNKNOWN_RELEASE_NOTE}`;
}

export type CmsRollbackResult =
  | { result: "published"; revision: string; previous: string | null }
  | { result: "up-to-date"; revision: string };

/**
 * Rollback / roll-forward to `target`, any revision with a readable
 * meta.json and index.json (whether latest.json ever named it or not):
 * steps 1 and 4–7, writing no block object. Refused when there is no
 * latest.json (`NotPublishedError`); a malformed one is replaced, as a
 * publish replaces it (`previous` null, a `sequence` past the target's and
 * the malformed object's own).
 */
export async function rollbackToRevision(
  deps: CmsPublishDeps,
  target: string,
  message: string,
): Promise<CmsRollbackResult> {
  const { store, site } = deps;
  const targetMeta = await readRevisionMeta(store, site, target);
  if (!targetMeta) throw new RevisionNotFoundError(target);
  const targetIndex = await readRevisionIndex(store, site, target);
  // A target written before this meta version: its entries recomputed.
  const wanted = await composeIndex(targetIndex.blocks, new Map(), new Set(), {
    readBody: (version) => readBlockBody(store, site, version),
    baseMetaVersion: metaVersionOf(targetIndex),
  });
  for (let attempt = 1; attempt <= PUBLISH_ATTEMPTS; attempt++) {
    // A malformed latest.json is no release live, overwritten `If-Match`.
    const read = await readLatestObject(store, site);
    const live = read.release;
    if (!live && read.etag === null) throw new NotPublishedError();
    if (
      live &&
      canonicalJson(wanted) === canonicalJson(live.latest.blocks) &&
      metaVersionOf(live.latest) === META_VERSION
    ) {
      return { result: "up-to-date", revision: live.latest.revision };
    }
    const id = await writeAndPoint(
      deps,
      live
        ? { sequence: live.latest.sequence, previous: live.latest.revision }
        : {
            sequence: Math.max(
              targetIndex.sequence,
              read.malformedSequence ?? 0,
            ),
            previous: null,
          },
      read,
      wanted,
      {
        reapplyOf: target,
        message:
          message.trim() ||
          reapplyTitle({
            message: targetMeta.message,
            date: targetMeta.publishedAt,
          }),
      },
      attempt,
    );
    if (id === null) continue;
    await purgeLatest(deps);
    return {
      result: "published",
      revision: id,
      previous: live?.latest.revision ?? null,
    };
  }
  throw new ProductionMovedError();
}
