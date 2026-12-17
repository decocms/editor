// The editing state of one site: the current draft, the schema, the content index and the loaded blocks. Edits are
// saved into the draft after a short pause (like Studio's autosave). Each save is conditional: it names the version of
// the draft that the edit started from, and the server refuses it when someone changed the block since. Then the store
// reads their version, merges the two when only one answer is possible, and else asks the person (conflict-dialog.tsx).
// Nothing reads the draft again on a timer: other people's changes show on a save, on a reload, or when the page opens.
import { tr } from "@/i18n/use-t.ts";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { displayDrafts, dotClass, DRAFT_COLORS, labelsOfRows, nextDraftColor, nextDraftName as nextDraftLabel, type DraftLabel } from "./draft-names";
import { blockLabel, CmsClient, CmsError, type Change, type ContentIndex, type DraftResource, type DraftRow } from "./cms";
import { differences, sameValue, type Difference } from "./conflict";
import { mergeBlocks, type Side } from "./block-merge";

/** The pause after the last keystroke before a save. Short: the preview shows an edit only once it is saved. Saves
 * never overlap (one waits for the one in flight), so typing still coalesces into few writes. */
export const AUTOSAVE_MS = 300;
/** The JSON-RPC codes of a refused save (someone changed the block) and of a save that wrote only some blocks. */
const CONFLICT = -32002;
const UNAVAILABLE = -32008;
/** Conflicts solved in a row without the person (their version moved again each time) before the save stops. */
const MAX_REBASES = 5;

export type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved"; at: number } | { kind: "error"; message: string; conflict?: boolean };

export interface Loaded {
  body: unknown;
  /** The version the body was read or saved at. */
  version: string;
  /** Moves when the body changed under the form (a merge with someone else's change): the form starts again from it. */
  rev?: number;
}

/** A guard of a conditional save: the draft's version, null (the draft does not hold the block) or "tombstone". */
export type Guard = string | null;

/**
 * Someone else changed a block that this tab also changed. Never merged: the person keeps theirs or this tab's, whole
 * (Gimenes, 2026-12-16: "same block (same json file) -> conflicts", for saves and publishes).
 */
export interface BlockConflict {
  name: string;
  /** This tab's version, not saved. */
  mine: unknown;
  /** Theirs, as the draft holds it now; undefined when they deleted the block. */
  theirs: unknown;
  /** Where the two differ (information only; nothing is merged). */
  differences: Difference[];
  /** The version both started from, when known: it tells, block by block, who changed what (`mergeBlocks`). */
  base?: unknown;
  /** Who published live's version (a refused publish), when live's release says. */
  published?: { userId: string; draft?: string; at: number };
  /** Who saved theirs and when (unix seconds), when the server says. */
  editor: { userId: string; at: number } | null;
  /** Their version changed again since a first question about this block. */
  again: boolean;
  /**
   * Theirs is live's (another draft published it), at this version (null: live deleted it). `publish`: the draft holds
   * the block and a publish found it (taking live discards the draft's copy).
   */
  live?: string | null;
  publish?: boolean;
}

/** Where the person's draft is: still being picked, being created, none yet, or open. "creating" is never "none": a
 * section must not show "no draft" (or an empty list) while a draft is on its way. */
export type DraftStatus = "loading" | "creating" | "none" | "ready";

export function draftStatusOf({ picked, creating, draft }: { picked: boolean; creating: boolean; draft: unknown }): DraftStatus {
  if (draft) return "ready";
  if (creating) return "creating";
  if (!picked) return "loading";
  return "none";
}

/** Whether the site has a published schema: unknown until the first draft read answers, then present or missing
 * (`schema.get` answered `{ version: null, schema: null }`: nothing was published from the site's repository yet). */
export type SchemaStatus = "unknown" | "present" | "missing";

export function schemaStatusOf({ read, meta }: { read: boolean; meta: unknown }): SchemaStatus {
  if (meta) return "present";
  return read ? "missing" : "unknown";
}

export interface EditorState {
  client: CmsClient;
  /** The person may change the site's drafts (the server checks it too). */
  canWrite: boolean;
  drafts: DraftRow[] | null;
  /** The start of this person's draft names (`<email-local>-`), to tell their drafts from others'. */
  prefix: string;
  draft: DraftResource | null;
  draftStatus: DraftStatus;
  meta: LiveMeta | null;
  /** Whether the site has a schema (see SchemaStatus); sections that need one show NoSchema when it is missing. */
  schemaStatus: SchemaStatus;
  index: ContentIndex | null;
  blocks: Record<string, Loaded>;
  changes: Record<string, Change> | null;
  save: SaveState;
  /** The preview's edit cycle (its pending bar) is running: save, swap or reload, until the bar's grace ends. */
  previewCycle: boolean;
  /** The draft preview reports its edit cycle here, so the bar and the toolbar end together. */
  setPreviewCycle(on: boolean): void;
  error: string | null;
  selectDraft(name: string): void;
  /** Create the first draft of the site when it has none. */
  ensureDraft(): Promise<void>;
  newDraft(): Promise<void>;
  /** The drafts' stored display names and colors (the drafts rows' `label` and `color`); empty until read. */
  labels: DraftLabel[];
  /** Give a draft a new display name (its own name never changes). */
  renameDraft(name: string, label: string): Promise<void>;
  /** Delete a draft and its label. Deleting the open draft opens the person's newest other draft (or a new one). */
  deleteDraft(name: string): Promise<void>;
  load(names: string[]): Promise<void>;
  /** Change a block body locally; it is saved into the draft after a pause. */
  edit(name: string, body: unknown): void;
  /** Delete a saved block in the draft, after the edits that wait are saved. A conflict (someone else changed it in the
   * same draft) throws, with the draft read again: a second call deletes what is there now. */
  remove(name: string): Promise<void>;
  /** Save a new block (a new page) into the draft at once, guarded to not exist yet, and reread the index. */
  create(name: string, body: unknown): Promise<void>;
  /** The new release (null: nothing new), and whether the CDN purge of latest.json failed (the edge may lag 1 h). */
  publish(message: string): Promise<{ revision: string | null; purgeFailed: boolean }>;
  discardChanges(names: string[]): Promise<void>;
  refresh(): Promise<void>;
  /** Send the edits of a failed save again. */
  retrySave(): Promise<void>;
  /** After a conflict: drop local edits and reread the draft as it is now. */
  reloadDraft(): Promise<void>;
  /** The blocks whose save waits for the person to choose between their version and someone else's. */
  conflicts: BlockConflict[];
  /** The answer to a conflict, for the whole block: "mine" saves this tab's version again (conditionally), "theirs" keeps theirs. */
  /**
   * The answer to a conflict: the whole of one side, or one side per block (`mergeBlocks` choices over mine, the start
   * and theirs).
   */
  resolveConflict(name: string, choice: Side | { blocks: Record<string, Side> }): Promise<void>;
  /** Edits not saved yet, in this tab (waiting, in flight, failed or in a conflict). */
  unsaved: boolean;
  /** Moves after every publish or rollback, so the releases list refetches. */
  releasesTick: number;
  /** A release was made or rolled back to: lists of releases reload. */
  releasesChanged(): void;
  /** The preview address of a path on the current draft, or null without a preview server. */
  previewOf(path: string): string | null;
  /** The preview address comes from the site's settings (preview server or production address), not the live-release
   * fallback. Only Publish uses it: without it, the dialog shows the change list alone. */
  previewFromSettings: boolean;
  /** The site's production address (its settings), or null: links to it are links to the site. */
  productionUrl: string | null;
}

/** Whether an edit is still under way for the toolbar ("Saving…", Publish disabled): the save itself, or the preview's
 * edit cycle that follows it until its bar ends. A failed save ends it. */
export function editCycleRunning(save: SaveState, previewCycle: boolean): boolean {
  return save.kind === "saving" || (previewCycle && save.kind !== "error");
}

const Ctx = createContext<EditorState | null>(null);

export function useEditor(): EditorState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useEditor outside EditorProvider");
  return v;
}

/** The editing state, or null outside an EditorProvider (the Monitoring skeleton renders without one). */
export function useEditorOptional(): EditorState | null {
  return useContext(Ctx);
}

const storeKey = (org: string, site: string) => `sites:draft:${org}/${site}`;
/** The draft this browser used last on the site (the likely pick), or null. */
export const storedDraft = (org: string, site: string) => readStored(storeKey(org, site));
function readStored(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
const writeStored = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};

/** The person's draft prefix, the way Studio names drafts (`<first>-<last>-<random>`): from the email's local part. */
export function draftPrefix(person: string | null | undefined): string {
  const local = (person ?? "").split("@")[0]!.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return local || "sites";
}

/** A new draft name for the person: `<prefix>-<8 random>`, like Studio's. */
function nextDraftName(prefix: string): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
  return `${prefix}-${rand}`;
}

export function EditorProvider({
  org,
  site,
  client,
  person,
  previewFromSettings = false,
  productionUrl = null,
  canWrite = true,
  children,
}: {
  org: string;
  site: string;
  client: CmsClient;
  person?: string | null;
  previewFromSettings?: boolean;
  productionUrl?: string | null;
  canWrite?: boolean;
  children: ReactNode;
}) {
  const prefix = draftPrefix(person);
  const [labels, setLabels] = useState<DraftLabel[]>([]);
  /** One draft's label, as its row now has it. */
  const takeLabel = useCallback((row: DraftRow) => {
    setLabels((ls) => [...ls.filter((l) => l.branch !== row.name), ...labelsOfRows([row])]);
  }, []);
  const [drafts, setDrafts] = useState<DraftRow[] | null>(null);
  const [draft, setDraft] = useState<DraftResource | null>(null);
  const [meta, setMeta] = useState<LiveMeta | null>(null);
  /** The schema was read at least once (with the first draft boot). */
  const [schemaRead, setSchemaRead] = useState(false);
  const [index, setIndex] = useState<ContentIndex | null>(null);
  const [blocks, setBlocks] = useState<Record<string, Loaded>>({});
  const [changes, setChanges] = useState<Record<string, Change> | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  /** The first draft choice finished (an existing draft was opened, or there is none to open). */
  const [picked, setPicked] = useState(false);
  /** A draft is being created (ensureDraft, newDraft, discardDraft). */
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef<Promise<void> | null>(null);
  const draftStatus = draftStatusOf({ picked, creating, draft });

  const draftName = draft?.name ?? null;
  /** name → this tab's body waiting to be saved (a failed save puts its bodies back here). */
  const pending = useRef(new Map<string, unknown>());
  /** name → body of the save in flight. */
  const sending = useRef(new Map<string, unknown>());
  /**
   * name → the body this tab last read or saved, and the guard of the next save: the draft's version of that body. An
   * edit is a change from this body; only a save of this tab or a choice of the person moves it, never a read of the
   * index (that was the bug that lost someone else's change: the guard moved to their version under a waiting edit).
   */
  // `live`: the live version `body` was read at, for a block the draft did not hold (a save sends it as `ifLive`, so a
  // publish of another draft since is a conflict, not a silent overwrite).
  const held = useRef(new Map<string, { body: unknown; guard: Guard; live?: string | null }>());
  const [conflicts, setConflicts] = useState<Record<string, BlockConflict>>({});
  const conflictsRef = useRef(conflicts);
  conflictsRef.current = conflicts;
  /** Blocks this tab already asked about: a new question about one says their version changed again. */
  const asked = useRef(new Set<string>());
  /** The last save failed (not a conflict): Retry sends what waits. */
  const failed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The save in flight: the next one waits for it, so its guards are the versions this one wrote. */
  const inflight = useRef<Promise<void> | null>(null);
  const draftSeq = useRef(0);
  const [releasesTick, setReleasesTick] = useState(0);
  const releasesChanged = useCallback(() => setReleasesTick((n) => n + 1), []);
  const indexRef = useRef<ContentIndex | null>(null);
  indexRef.current = index;
  const draftRef = useRef<string | null>(null);
  draftRef.current = draftName;
  const [unsavedTick, setUnsavedTick] = useState(0);
  const hasUnsaved = () => pending.current.size > 0 || sending.current.size > 0 || Object.keys(conflictsRef.current).length > 0;
  const unsaved = pending.current.size > 0 || sending.current.size > 0 || Object.keys(conflicts).length > 0;
  const touch = () => setUnsavedTick((n) => n + 1);

  // Pick the draft: the one used last on this site, else the person's newest. Never someone else's by default.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        setPicked(false);
        // The draft used last on this site is the likely pick: read it (the draft and its schema, index and changes)
        // while the drafts list loads, instead of after it.
        const stored = storedDraft(org, site);
        const ahead = stored ? client.getDraft(stored) : null;
        ahead?.catch(() => {});
        if (stored) client.prefetchBoot(stored);
        const list = await client.listDrafts();
        if (!live) return;
        const mine = list.filter((d) => d.name.startsWith(`${prefix}-`)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        // Someone who may only read opens the newest draft of anyone: they cannot start one of their own.
        const newest = canWrite ? undefined : [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        const pick = list.find((d) => d.name === stored) ?? mine[0] ?? newest;
        // No draft yet: one is created only when the person opens Content (ensureDraft), not on every visit.
        const res = pick ? await (ahead && pick.name === stored ? ahead.catch(() => client.getDraft(pick.name)) : client.getDraft(pick.name)) : null;
        if (!live) return;
        setDrafts(list);
        setLabels(labelsOfRows(list));
        if (res) setDraft(res);
        setPicked(true);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [client, org, site, prefix, canWrite]);

  // Load the schema and the index of the draft. `apply` puts a read index in state; the first load applies it together
  // with the schema, so the editor goes from its skeleton straight to the page (no "No schema yet" or "Pick a page" in
  // between, when the index lands before the schema that says which blocks are pages).
  const readIndex = useCallback((name: string) => client.indexAndChanges(name), [client]);
  const apply = useCallback((name: string, idx: ContentIndex, ch: { changes: Record<string, Change> }) => {
    if (draftRef.current !== name) return false;
    setIndex(idx);
    setChanges(ch.changes);
    // Drop loaded bodies that moved (someone else saved them); they reload on demand. A body with an edit of this tab
    // stays, with its guard: its save finds their change and asks.
    setBlocks((b) => {
      let changed = false;
      const next = { ...b };
      for (const [k, v] of Object.entries(b)) {
        if (pending.current.has(k) || sending.current.has(k) || conflictsRef.current[k]) continue;
        if (idx.entries[k] && idx.entries[k].version !== v.version) {
          delete next[k];
          held.current.delete(k);
          changed = true;
        }
      }
      return changed ? next : b;
    });
    return true;
  }, []);
  const refresh = useCallback(async () => {
    const name = draftRef.current;
    if (!name) return;
    const [idx, ch] = await readIndex(name);
    apply(name, idx, ch);
  }, [readIndex, apply]);

  useEffect(() => {
    if (!draftName) return;
    let live = true;
    setIndex(null);
    setBlocks({});
    setChanges(null);
    setError(null);
    setConflicts({});
    held.current.clear();
    writeStored(storeKey(org, site), draftName);
    // One request: the schema, the index and the changes (revalidated against this browser's copies).
    client.boot(draftName).then(
      ({ schema, index: idx, changes: ch }) => {
        if (!live) return;
        // One render: the schema and the index arrive together.
        setMeta(schema);
        setSchemaRead(true);
        apply(draftName, idx, ch);
        // Edits that a closed tab could not save: back as edits of this tab, with the guard they had.
        const kept = readJournal(org, site, draftName);
        if (kept.length) {
          for (const j of kept) {
            held.current.set(j.name, { body: j.base, guard: j.guard, ...(j.live !== undefined ? { live: j.live } : {}) });
            pending.current.set(j.name, j.body);
          }
          setBlocks((b) => ({ ...b, ...Object.fromEntries(kept.map((j) => [j.name, { body: j.body, version: "" }])) }));
          void flushRef.current();
        }
      },
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [client, draftName, org, site, apply]);

  /** The guard of a block this tab never read: the index's mark of it in the draft. */
  const indexGuard = (name: string): Guard => {
    const d = indexRef.current?.draft[name];
    return d ? (d.operation === "delete" ? "tombstone" : d.version) : null;
  };

  const load = useCallback(
    async (names: string[]) => {
      const name = draftRef.current;
      const want = names.filter((n) => !(n in blocks));
      if (!name || want.length === 0) return;
      const r = await client.blocks(name, want);
      if (draftRef.current !== name) return;
      const idx = indexRef.current;
      setBlocks((b) => {
        const next = { ...b };
        for (const [k, body] of Object.entries(r.blocks)) {
          if (k in next) continue;
          const version = r.versions[k] ?? "";
          next[k] = { body, version };
          // The read gives the draft's copy when there is one. Not in the draft (by the index, and the version is the
          // index's): null, else the version read.
          const inDraft = !!idx?.draft[k] || idx?.entries[k]?.version !== version;
          if (!pending.current.has(k)) held.current.set(k, inDraft ? { body, guard: version } : { body, guard: null, live: version || null });
        }
        return next;
      });
    },
    [client, blocks],
  );

  const flushRef = useRef<() => Promise<void>>(async () => {});
  const flush = useCallback(async (): Promise<void> => {
    // One save at a time: a second one sent before the first answers would guard on the old versions (a conflict).
    for (let round = 0; ; round++) {
      while (inflight.current) await inflight.current;
      const name = draftRef.current;
      const ready = [...pending.current.keys()].filter((k) => !conflictsRef.current[k]);
      if (!name || ready.length === 0) return;
      const run = saveNow(name, ready, round >= MAX_REBASES);
      inflight.current = run.then(() => {});
      let again = false;
      try {
        again = await run;
      } finally {
        inflight.current = null;
      }
      if (!again) return;
    }
  }, [client]); // saveNow reads refs, setters and client only
  flushRef.current = flush;

  /** Puts a block's body on screen; `remount`: the form starts again from it (it changed under the form). */
  const show = (k: string, body: unknown, version: string | undefined, remount: boolean) =>
    setBlocks((b) => ({ ...b, [k]: { body, version: version ?? b[k]?.version ?? "", rev: (b[k]?.rev ?? 0) + (remount ? 1 : 0) } }));

  /** Saves `names` (their waiting bodies). True when a conflict was solved without the person: save again. */
  async function saveNow(name: string, names: string[], noMoreRebases: boolean): Promise<boolean> {
    const set: Record<string, unknown> = {};
    const ifMatch: Record<string, Guard> = {};
    const ifLive: Record<string, string | null> = {};
    for (const k of names) {
      set[k] = pending.current.get(k);
      pending.current.delete(k);
      sending.current.set(k, set[k]);
      const h = held.current.get(k);
      ifMatch[k] = h ? h.guard : indexGuard(k);
      if (h?.live !== undefined) ifLive[k] = h.live;
    }
    setSave({ kind: "saving" });
    failed.current = false;
    const back = (k: string) => {
      // A newer edit made while this save was out wins over the body it sent.
      if (!pending.current.has(k)) pending.current.set(k, set[k]);
    };
    try {
      // One request: the save, then the changes and the new preview pointer read after it (Studio's cms.draft).
      const r = await client.save(name, { set, ifMatch, ...(Object.keys(ifLive).length ? { ifLive } : {}) });
      for (const k of names) {
        sending.current.delete(k);
        held.current.set(k, { body: set[k], guard: r.versions[k] ?? null });
      }
      setIndex((cur) => {
        if (!cur) return cur;
        const entries = { ...cur.entries };
        const d = { ...cur.draft };
        for (const [k, v] of Object.entries(r.versions)) {
          entries[k] = { ...entries[k], version: v };
          d[k] = { operation: "set", version: v, editor: null };
        }
        return { ...cur, revision: r.revision, entries, draft: d };
      });
      setBlocks((b) => {
        const next = { ...b };
        for (const [k, v] of Object.entries(r.versions)) if (next[k]) next[k] = { ...next[k], version: v };
        return next;
      });
      setSave({ kind: "saved", at: Date.now() });
      if (!hasUnsaved()) clearJournal(org, site, name);
      touch();
      // The preview follows the draft's new token. Skipped while more edits wait (their save fetches it), and an older
      // answer never replaces a newer one.
      if (pending.current.size === 0) {
        const seq = ++draftSeq.current;
        const showDraft = (d: DraftResource) => draftRef.current === name && seq === draftSeq.current && setDraft(d);
        // A Studio without cms.draft: read the draft on its own, as before.
        if (r.draft) showDraft(r.draft);
        else client.getDraft(name).then(showDraft, () => {});
      }
      if (r.changes) {
        if (draftRef.current === name) setChanges(r.changes);
      } else client.changes(name).then((c) => draftRef.current === name && setChanges(c.changes), () => {});
      return false;
    } catch (e) {
      for (const k of names) sending.current.delete(k);
      const code = e instanceof CmsError ? e.code : (e as { code?: unknown } | null)?.code;
      const data = (e as { data?: unknown } | null)?.data as ConflictData | undefined;
      if (code === CONFLICT && data?.entries && draftRef.current === name) {
        let again = false;
        for (const k of names) {
          const entry = data.entries[k];
          if (!entry) {
            back(k);
            again = true;
            continue;
          }
          const mine = pending.current.get(k) ?? set[k];
          pending.current.delete(k);
          const res = await reconcile(name, k, mine, entry.actual, data.draft?.[k], noMoreRebases, data.live?.[k]);
          again ||= res;
        }
        touch();
        if (Object.keys(conflictsRef.current).length || !again) setSave({ kind: "idle" });
        writeJournal();
        return again;
      }
      // Unavailable after a partial save: the blocks that landed are saved; their versions come with the index.
      const landed = code === UNAVAILABLE && Array.isArray((data as { landed?: unknown } | undefined)?.landed) ? ((data as { landed: string[] }).landed) : [];
      for (const k of names) {
        if (landed.includes(k)) held.current.set(k, { body: set[k], guard: held.current.get(k)?.guard ?? null });
        else back(k);
      }
      if (landed.length) {
        await refresh().catch(() => {});
        for (const k of landed) held.current.set(k, { body: set[k], guard: indexGuard(k) });
      }
      failed.current = true;
      touch();
      writeJournal();
      setSave({ kind: "error", conflict: code === CONFLICT, message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }

  /**
   * A refused save of `k`: someone else's version (`actual` guard; `block` from the refusal, else read) against `mine`.
   * True when it is solved without the person (save again); else the conflict waits for their choice.
   */
  async function reconcile(name: string, k: string, mine: unknown, actual: Guard, block: ConflictBlock | null | undefined, noMoreRebases: boolean, live?: LiveBlock): Promise<boolean> {
    let theirs: unknown = block?.block ?? undefined;
    if (live) {
      // Live moved under a copy built on it (another draft published): theirs is live's body now.
      theirs = live.block ?? undefined;
    } else if (actual !== "tombstone" && block?.block == null) {
      // The draft does not hold it (or the refusal did not carry it): the body as the draft reads now.
      try {
        theirs = (await client.blocks(name, [k])).blocks[k];
      } catch {
        theirs = undefined;
      }
    }
    if (actual === "tombstone") theirs = undefined;
    const editor = block?.editor ? { userId: block.editor.userId, at: Number(block.editor.at) } : null;
    const base = held.current.get(k);
    held.current.set(k, live ? { body: theirs, guard: actual, live: live.version } : { body: theirs, guard: actual });
    if (sameValue(mine, theirs)) {
      // Theirs is this edit already (a save whose answer was lost, or the same change).
      show(k, theirs, block?.version, false);
      return false;
    }
    // Only the guard moved (theirs is the body this edit started from: a lost answer of this tab's own save): saved
    // again, as it is. Any other change of the block is a question about the whole block; nothing is merged.
    if (base !== undefined && base.body !== undefined && !noMoreRebases && sameValue(base.body, theirs)) {
      pending.current.set(k, mine);
      return true;
    }
    const entry: BlockConflict = { name: k, mine, theirs, differences: differences(mine, theirs), ...(base?.body !== undefined ? { base: base.body } : {}), editor, again: asked.current.has(k) || noMoreRebases, ...(live ? { live: live.version } : {}) };
    asked.current.add(k);
    conflictsRef.current = { ...conflictsRef.current, [k]: entry };
    setConflicts(conflictsRef.current);
    return false;
  }

  /**
   * A refused publish's block, settled with `body`: live's version as it is lets go of the draft's copy; else the body
   * (undefined: the draft's delete) is saved over live's version now (`ifLive`), so the next publish takes it.
   */
  async function keepPublishChoice(d: string, c: BlockConflict, body: unknown) {
    const guard = held.current.get(c.name)?.guard ?? null;
    if (sameValue(body, c.theirs)) {
      await client.discard(d, [c.name], { [c.name]: guard });
      held.current.delete(c.name);
      setBlocks((b) => {
        const next = { ...b };
        delete next[c.name];
        return next;
      });
    } else {
      const r = await client.apply(d, body === undefined ? { delete: [c.name], ifMatch: { [c.name]: guard }, ifLive: { [c.name]: c.live ?? null } } : { set: { [c.name]: body }, ifMatch: { [c.name]: guard }, ifLive: { [c.name]: c.live ?? null } });
      held.current.set(c.name, { body, guard: r.versions[c.name] ?? null });
      if (body !== undefined) show(c.name, body, r.versions[c.name] ?? undefined, true);
    }
    await refresh().catch(() => {});
    client.getDraft(d).then((r) => draftRef.current === d && setDraft(r), () => {});
  }

  const edit = useCallback(
    (name: string, body: unknown) => {
      // View only: the form's fields are disabled; nothing else may write either (the server refuses it too).
      if (!canWrite) return;
      setBlocks((b) => ({ ...b, [name]: { ...b[name], body, version: b[name]?.version ?? "" } }));
      pending.current.set(name, body);
      touch();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [flush, canWrite],
  );

  /** The edits this tab has not saved, kept in this browser until they are (a closed tab, a lost network). */
  const writeJournal = () => {
    const d = draftRef.current;
    if (!d) return;
    const names = new Set([...pending.current.keys(), ...sending.current.keys(), ...Object.keys(conflictsRef.current)]);
    const rows = [...names].map((n) => ({
      name: n,
      body: pending.current.get(n) ?? sending.current.get(n) ?? conflictsRef.current[n]?.mine,
      base: held.current.get(n)?.body,
      guard: conflictsRef.current[n] ? null : (held.current.get(n)?.guard ?? indexGuard(n)),
      ...(held.current.get(n)?.live !== undefined ? { live: held.current.get(n)!.live } : {}),
    }));
    // A conflict comes back as an edit with no known start: its save is refused again and asks again.
    if (rows.length) saveJournal(org, site, d, rows);
    else clearJournal(org, site, d);
  };

  // Before the page goes away: what is not saved stays in this browser, the save is tried, and the browser asks first.
  useEffect(() => {
    const hide = () => {
      if (!hasUnsaved()) return;
      writeJournal();
      void flush();
    };
    const ask = (e: BeforeUnloadEvent) => {
      if (!hasUnsaved()) return;
      writeJournal();
      e.preventDefault();
      e.returnValue = "";
    };
    // Back online: the saves that failed go again.
    const online = () => {
      if (failed.current) void flush();
    };
    addEventListener("pagehide", hide);
    addEventListener("beforeunload", ask);
    addEventListener("online", online);
    return () => {
      removeEventListener("pagehide", hide);
      removeEventListener("beforeunload", ask);
      removeEventListener("online", online);
    };
  }, [flush]);

  /** Saves what waits; throws when an edit is still not saved (a failed save, a conflict), so nothing goes without it. */
  const settle = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    await flush();
    if (Object.keys(conflictsRef.current).length) throw new Error(tr("conflict.chooseFirst"));
    if (pending.current.size || sending.current.size) throw new Error(tr("conflict.notSavedYetTryAgain"));
  }, [flush]);

  /** Run a draft creation with `creating` set, so no section reads the gap as "no draft". */
  const creatingDraft = useCallback(async (run: () => Promise<void>) => {
    setCreating(true);
    const p = run().finally(() => {
      creatingRef.current = null;
      setCreating(false);
    });
    creatingRef.current = p;
    return p;
  }, []);

  /** Name a new draft "Draft N" (one above the highest shown) with the next color, as Studio does. Best effort. */
  const nameNew = useCallback(
    (name: string, before: DraftRow[]) => {
      const shown = [...displayDrafts(before, labels).values()].map((d) => d.label);
      const label = { branch: name, name: nextDraftLabel(shown), color: nextDraftColor(before.length) };
      setLabels((ls) => [...ls.filter((l) => l.branch !== name), label]);
      client.labelDraft(name, { label: label.name, color: label.color }).then(takeLabel, () => {});
    },
    [client, labels, takeLabel],
  );

  const [previewCycle, setPreviewCycle] = useState(false);
  const value = useMemo<EditorState>(
    () => ({
      client,
      canWrite,
      drafts,
      prefix,
      draft,
      draftStatus,
      meta,
      schemaStatus: schemaStatusOf({ read: schemaRead, meta }),
      index,
      blocks,
      changes,
      save,
      previewCycle,
      setPreviewCycle,
      error,
      selectDraft(name) {
        // Another draft only once this one's edits are saved: they would be lost, or saved into the other draft.
        void settle().then(
          () => client.getDraft(name).then(setDraft, (e) => setError(String(e))),
          (e) => setSave({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
        );
      },
      async ensureDraft() {
        if (!canWrite) return; // view only: no draft of one's own
        if (creatingRef.current) return creatingRef.current; // one creation at a time, also from two sections
        if (!picked || draft || drafts === null) return;
        const list = drafts;
        await creatingDraft(async () => {
          const res = await client.createDraft(nextDraftName(prefix));
          setDrafts([...list, res]);
          setDraft(res);
          nameNew(res.name, list);
        });
      },
      async newDraft() {
        await settle();
        const list = drafts ?? [];
        await creatingDraft(async () => {
          const res = await client.createDraft(nextDraftName(prefix));
          setDrafts([...list.filter((d) => d.name !== res.name), res]);
          setDraft(res);
          nameNew(res.name, list);
        });
      },
      labels,
      async renameDraft(name, label) {
        const next = label.trim();
        if (!next) return;
        const before = labels;
        setLabels((ls) => (ls.some((l) => l.branch === name) ? ls.map((l) => (l.branch === name ? { ...l, name: next } : l)) : [...ls, { branch: name, name: next, color: "" }]));
        try {
          const shown = displayDrafts(drafts ?? [], before).get(name);
          // A draft with no label yet keeps the color it showed.
          const color = before.some((l) => l.branch === name) ? undefined : DRAFT_COLORS.find((c) => shown && dotClass(c, name) === shown.dot);
          takeLabel(await client.labelDraft(name, { label: next, ...(color ? { color } : {}) }));
        } catch (e) {
          setLabels(before);
          throw e;
        }
      },
      async deleteDraft(name) {
        const open = draftRef.current === name;
        if (open) {
          pending.current.clear();
          conflictsRef.current = {};
          setConflicts({});
          if (timer.current) clearTimeout(timer.current);
          clearJournal(org, site, name);
        }
        await client.deleteDraft(name);
        const list = (drafts ?? []).filter((d) => d.name !== name);
        setDrafts(list);
        // The label goes with the row.
        setLabels((ls) => ls.filter((l) => l.branch !== name));
        if (!open) return;
        const mine = list.filter((d) => d.name.startsWith(`${prefix}-`)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        if (mine[0]) {
          setDraft(await client.getDraft(mine[0].name));
          return;
        }
        await creatingDraft(async () => {
          const res = await client.createDraft(nextDraftName(prefix));
          setDrafts([...list, res]);
          setDraft(res);
          nameNew(res.name, list);
        });
      },
      load,
      edit,
      async remove(name) {
        // Saved first, so a delete that fails loses no edit.
        if (timer.current) clearTimeout(timer.current);
        await flush();
        const d = draftRef.current;
        if (!d) throw new Error(tr("deletePage.noDraft"));
        const ifMatch = { [name]: held.current.has(name) ? held.current.get(name)!.guard : indexGuard(name) };
        try {
          await client.apply(d, { delete: [name], ifMatch });
        } catch (e) {
          if (e instanceof CmsError && e.code === CONFLICT) {
            // A second call deletes what is there now (the index's version).
            held.current.delete(name);
            await refresh().catch(() => {});
          }
          throw e;
        }
        held.current.delete(name);
        // Retry must not bring the block back with the edits of a save that failed.
        pending.current.delete(name);
        if (conflictsRef.current[name]) {
          const { [name]: _, ...rest } = conflictsRef.current;
          conflictsRef.current = rest;
          setConflicts(rest);
        }
        if (failed.current && pending.current.size === 0) {
          failed.current = false;
          setSave({ kind: "idle" });
        }
        writeJournal();
        setBlocks((b) => {
          const next = { ...b };
          delete next[name];
          return next;
        });
        await refresh();
        client.getDraft(d).then((r) => draftRef.current === d && setDraft(r), () => {});
      },
      async create(name, body) {
        await flush();
        const d = draftRef.current;
        if (!d) throw new Error(tr("common.noDraftOpen"));
        const r = await client.apply(d, { set: { [name]: body }, ifMatch: { [name]: null } });
        held.current.set(name, { body, guard: r.versions[name] ?? null });
        setBlocks((b) => ({ ...b, [name]: { body, version: r.versions[name] ?? "" } }));
        await refresh();
        client.getDraft(d).then(setDraft, () => {});
      },
      async publish(message) {
        const d = draftRef.current;
        if (!d) return { revision: null, purgeFailed: false };
        // Never a publish without the edits on screen: they are saved first, or it stops.
        await settle();
        let r: Awaited<ReturnType<CmsClient["publish"]>>;
        try {
          r = await client.publish(d, message);
        } catch (e) {
          // Interrupted (the server cannot tell whether it went live): Releases reloads to show what is live.
          if (e instanceof CmsError && e.code === "publish_unknown") releasesChanged();
          // Another draft published blocks this draft also changed: nothing went live. Each one is a question about
          // the whole block, never merged.
          const found = e instanceof CmsError && e.code === "publish_conflict" ? ((e.data as { conflicts?: PublishConflict[] } | undefined)?.conflicts ?? []) : [];
          if (!found.length) throw e;
          const asked: Record<string, BlockConflict> = {};
          for (const c of found) {
            if (!("theirs" in c) && !("mine" in c)) continue;
            held.current.set(c.name, { body: c.theirs, guard: c.draftVersion, live: c.live });
            asked[c.name] = { name: c.name, mine: c.mine, theirs: c.theirs, differences: differences(c.mine, c.theirs), ...(c.base !== null && c.baseBlock !== undefined ? { base: c.baseBlock } : {}), ...(c.published ? { published: c.published } : {}), editor: null, again: false, live: c.live, publish: true };
          }
          conflictsRef.current = { ...conflictsRef.current, ...asked };
          setConflicts(conflictsRef.current);
          const labels = found.map((c) => blockLabel(c.name, c.theirs ?? c.mine));
          throw new CmsError(tr("conflict.publishRefused", { blocks: labels.join(", ") }), (e as CmsError).status, (e as CmsError).code, (e as CmsError).data);
        }
        if (r.result === "published") releasesChanged();
        await refresh();
        client.getDraft(d).then(setDraft, () => {});
        return { revision: r.result === "published" ? r.revision : null, purgeFailed: r.purge?.ok === false };
      },
      async discardChanges(names) {
        const d = draftRef.current;
        if (!d) return;
        // Only the versions the person saw: a change someone made since stays (a conflict, and the list reads again).
        const idx = indexRef.current;
        const ifMatch = Object.fromEntries(names.map((n) => [n, changes?.[n]?.version ?? indexGuard(n)]));
        try {
          await client.discard(d, names, idx ? ifMatch : undefined);
        } catch (e) {
          if (e instanceof CmsError && e.code === CONFLICT) await refresh().catch(() => {});
          throw e;
        }
        for (const n of names) {
          pending.current.delete(n);
          held.current.delete(n);
        }
        if (names.some((n) => conflictsRef.current[n])) {
          conflictsRef.current = Object.fromEntries(Object.entries(conflictsRef.current).filter(([n]) => !names.includes(n)));
          setConflicts(conflictsRef.current);
        }
        writeJournal();
        setBlocks((b) => {
          const next = { ...b };
          for (const n of names) delete next[n];
          return next;
        });
        await refresh();
        client.getDraft(d).then(setDraft, () => {});
      },
      refresh,
      async retrySave() {
        if (pending.current.size === 0) setSave({ kind: "idle" });
        else await flush();
      },
      async reloadDraft() {
        pending.current.clear();
        failed.current = false;
        held.current.clear();
        conflictsRef.current = {};
        setConflicts({});
        writeJournal();
        setBlocks({});
        setSave({ kind: "idle" });
        await refresh();
      },
      conflicts: Object.values(conflicts),
      async resolveConflict(name, choice) {
        const c = conflictsRef.current[name];
        if (!c) return;
        const { [name]: _, ...rest } = conflictsRef.current;
        conflictsRef.current = rest;
        setConflicts(rest);
        // Mine: an edit made while the question was open (autosave waits for the answer) is the newer version of mine.
        const mine = c.publish ? c.mine : pending.current.has(name) ? pending.current.get(name) : c.mine;
        // Block by block: the choices over the three versions (a block without one keeps its preset, else mine).
        const body = typeof choice === "object" ? mergeBlocks(c.base, mine, c.theirs).compose(choice.blocks) : choice === "mine" ? mine : c.theirs;
        if (!sameValue(body, mine)) pending.current.delete(name);
        const h = held.current.get(name);
        if (c.publish) {
          const d = draftRef.current;
          if (d) await keepPublishChoice(d, c, body);
          writeJournal();
          return;
        }
        if (body === undefined) {
          // Kept deleted, as they left it: nothing to save.
          held.current.delete(name);
          setBlocks((b) => {
            const next = { ...b };
            delete next[name];
            return next;
          });
          writeJournal();
          await refresh().catch(() => {});
          return;
        }
        // Their version as it is: the form shows it, with nothing to save.
        if (h && sameValue(body, h.body)) {
          show(name, body, undefined, true);
          writeJournal();
          return;
        }
        show(name, body, undefined, true);
        pending.current.set(name, body);
        writeJournal();
        await flush();
      },
      unsaved,
      releasesTick,
      releasesChanged,
      previewOf(path) {
        if (!draft?.previewUrl) return null;
        const u = new URL(draft.previewUrl);
        const p = new URL(path || "/", u.origin);
        p.searchParams.set("__draft", u.searchParams.get("__draft") ?? "");
        return p.toString();
      },
      previewFromSettings,
      productionUrl,
    }),
    [previewFromSettings, productionUrl, client, canWrite, drafts, draft, meta, schemaRead, index, blocks, changes, save, previewCycle, error, load, edit, flush, settle, refresh, prefix, picked, draftStatus, creatingDraft, releasesTick, releasesChanged, labels, takeLabel, nameNew, conflicts, unsaved, unsavedTick],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** What a refused save (`-32002`) carries: each refused block's expected and actual guard, and the draft's copy. */
interface ConflictBlock {
  block: unknown;
  version: string;
  editor?: { userId: string; at: number | string } | null;
}
/** Live's copy of a block now, when a save's `ifLive` no longer matched (null version: live does not have it). */
interface LiveBlock {
  version: string | null;
  block: unknown;
}
interface ConflictData {
  entries?: Record<string, { expected: Guard; actual: Guard }>;
  draft?: Record<string, ConflictBlock | null>;
  live?: Record<string, LiveBlock>;
}
/** A publish refused (409 `publish_conflict`): a block that live changed since this draft's copy started from it. */
export interface PublishConflict {
  name: string;
  base: string | null;
  live: string | null;
  baseBlock?: unknown;
  mine?: unknown;
  theirs?: unknown;
  draftVersion: string;
  /** Who published live's version, from its release (absent when unknown). */
  published?: { userId: string; draft?: string; at: number };
}

type JournalRow = { name: string; body: unknown; base: unknown; guard: Guard; live?: string | null };
const journalKey = (org: string, site: string, draft: string) => `editor:unsaved:${org}/${site}/${draft}`;
function saveJournal(org: string, site: string, draft: string, rows: JournalRow[]) {
  try {
    localStorage.setItem(journalKey(org, site, draft), JSON.stringify(rows));
  } catch {}
}
function clearJournal(org: string, site: string, draft: string) {
  try {
    localStorage.removeItem(journalKey(org, site, draft));
  } catch {}
}
/** The edits a closed tab left for this draft (then forgotten here: they are edits of this tab now). */
function readJournal(org: string, site: string, draft: string): JournalRow[] {
  try {
    const raw = localStorage.getItem(journalKey(org, site, draft));
    if (!raw) return [];
    localStorage.removeItem(journalKey(org, site, draft));
    const rows = JSON.parse(raw) as unknown;
    return Array.isArray(rows) ? rows.filter((r): r is JournalRow => !!r && typeof r === "object" && typeof (r as JournalRow).name === "string") : [];
  } catch {
    return [];
  }
}
