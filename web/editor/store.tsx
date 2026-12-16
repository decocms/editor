// The editing state of one site: the current draft, the schema, the content index and the loaded blocks. Edits are
// saved into the draft after a short pause (like Studio's autosave), with the draft's version as the guard.
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { displayDrafts, dotClass, DRAFT_COLORS, labelsOfRows, nextDraftColor, nextDraftName as nextDraftLabel, type DraftLabel } from "./draft-names";
import { CmsClient, CmsError, type Change, type ContentIndex, type DraftResource, type DraftRow } from "./cms";

/** The pause after the last keystroke before a save. Short: the preview shows an edit only once it is saved. Saves
 * never overlap (one waits for the one in flight), so typing still coalesces into few writes. */
export const AUTOSAVE_MS = 300;
const POLL_MS = 30_000;

export type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved"; at: number } | { kind: "error"; message: string; conflict?: boolean };

export interface Loaded {
  body: unknown;
  /** The version the body was read or saved at. */
  version: string;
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

/** What the person reads after a publish or rollback whose CDN purge failed. */
export const PURGE_WARNING = "The CDN may show the previous version for up to 1 hour. Publish again to try the purge again.";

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
  const pending = useRef(new Map<string, unknown>()); // name → body waiting to be saved
  /** The edits of the last save when it failed (not a conflict), for Retry. */
  const failed = useRef<{ name: string; set: Record<string, unknown> } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The save in flight: the next one waits for it, so its ifMatch carries the versions this one wrote. */
  const inflight = useRef<Promise<void> | null>(null);
  /** Versions this tab wrote since the index was last read (the index state lags a render behind). */
  const written = useRef(new Map<string, string>());
  const draftSeq = useRef(0);
  const [releasesTick, setReleasesTick] = useState(0);
  const releasesChanged = useCallback(() => setReleasesTick((n) => n + 1), []);
  const indexRef = useRef<ContentIndex | null>(null);
  indexRef.current = index;
  const draftRef = useRef<string | null>(null);
  draftRef.current = draftName;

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
        const pick = list.find((d) => d.name === stored) ?? mine[0];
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
  }, [client, org, site, prefix]);

  // Load the schema and the index of the draft. `apply` puts a read index in state; the first load applies it together
  // with the schema, so the editor goes from its skeleton straight to the page (no "No schema yet" or "Pick a page" in
  // between, when the index lands before the schema that says which blocks are pages).
  const readIndex = useCallback((name: string) => client.indexAndChanges(name), [client]);
  const apply = useCallback((name: string, idx: ContentIndex, ch: { changes: Record<string, Change> }) => {
    if (draftRef.current !== name) return false;
    if (!inflight.current) written.current.clear();
    setIndex(idx);
    setChanges(ch.changes);
    // Drop loaded bodies that moved (someone else saved them); they reload on demand.
    setBlocks((b) => {
      let changed = false;
      const next = { ...b };
      for (const [k, v] of Object.entries(b)) {
        if (!pending.current.has(k) && idx.entries[k] && idx.entries[k].version !== v.version) {
          delete next[k];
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
    writeStored(storeKey(org, site), draftName);
    // One request: the schema, the index and the changes (revalidated against this browser's copies).
    client.boot(draftName).then(
      ({ schema, index: idx, changes: ch }) => {
        if (!live) return;
        // One render: the schema and the index arrive together.
        setMeta(schema);
        setSchemaRead(true);
        apply(draftName, idx, ch);
      },
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    const t = setInterval(() => {
      if (pending.current.size === 0) refresh().catch(() => {});
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [client, draftName, org, site, refresh, apply]);

  const load = useCallback(
    async (names: string[]) => {
      const name = draftRef.current;
      const want = names.filter((n) => !(n in blocks));
      if (!name || want.length === 0) return;
      const r = await client.blocks(name, want);
      if (draftRef.current !== name) return;
      setBlocks((b) => {
        const next = { ...b };
        for (const [k, body] of Object.entries(r.blocks)) if (!(k in next)) next[k] = { body, version: r.versions[k] ?? "" };
        return next;
      });
    },
    [client, blocks],
  );

  const flush = useCallback(async (): Promise<void> => {
    // One save at a time: a second one sent before the first answers would guard on the old versions (a conflict).
    while (inflight.current) await inflight.current;
    const name = draftRef.current;
    if (!name || pending.current.size === 0) return;
    const run = saveNow(name);
    inflight.current = run;
    try {
      await run;
    } finally {
      inflight.current = null;
    }
  }, [client]); // saveNow reads refs, setters and client only

  async function saveNow(name: string) {
    const set = Object.fromEntries(pending.current);
    pending.current.clear();
    const idx = indexRef.current;
    const ifMatch = Object.fromEntries(Object.keys(set).map((k) => [k, written.current.get(k) ?? idx?.draft[k]?.version ?? null]));
    setSave({ kind: "saving" });
    failed.current = null;
    try {
      // One request: the save, then the changes and the new preview pointer read after it (Studio's cms.draft).
      const r = await client.save(name, { set, ifMatch });
      for (const [k, v] of Object.entries(r.versions)) written.current.set(k, v);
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
      // The preview follows the draft's new token. Skipped while more edits wait (their save fetches it), and an older
      // answer never replaces a newer one.
      if (pending.current.size === 0) {
        const seq = ++draftSeq.current;
        const show = (d: DraftResource) => draftRef.current === name && seq === draftSeq.current && setDraft(d);
        // A Studio without cms.draft: read the draft on its own, as before.
        if (r.draft) show(r.draft);
        else client.getDraft(name).then(show, () => {});
      }
      if (r.changes) {
        if (draftRef.current === name) setChanges(r.changes);
      } else client.changes(name).then((c) => draftRef.current === name && setChanges(c.changes), () => {});
    } catch (e) {
      const conflict = e instanceof CmsError && e.code === -32002;
      // Retry sends a failed save's edits again (in the same draft only).
      failed.current = conflict ? null : { name, set };
      setSave({
        kind: "error",
        conflict,
        message: conflict ? "Someone else changed this in the same draft. Reload to see their version." : e instanceof Error ? e.message : String(e),
      });
    }
  }

  const edit = useCallback(
    (name: string, body: unknown) => {
      setBlocks((b) => ({ ...b, [name]: { body, version: b[name]?.version ?? "" } }));
      pending.current.set(name, body);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [flush],
  );

  // Save what is pending before the page goes away.
  useEffect(() => {
    const on = () => void flush();
    addEventListener("pagehide", on);
    return () => removeEventListener("pagehide", on);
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
        void flush().then(() => client.getDraft(name).then(setDraft, (e) => setError(String(e))));
      },
      async ensureDraft() {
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
        await flush();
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
          if (timer.current) clearTimeout(timer.current);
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
        if (!d) throw new Error("No draft open");
        const ifMatch = { [name]: written.current.get(name) ?? indexRef.current?.draft[name]?.version ?? null };
        try {
          await client.apply(d, { delete: [name], ifMatch });
        } catch (e) {
          if (e instanceof CmsError && e.code === -32002) await refresh().catch(() => {});
          throw e;
        }
        written.current.delete(name);
        // Retry must not bring the block back with the edits of a save that failed.
        pending.current.delete(name);
        if (failed.current && name in failed.current.set) {
          delete failed.current.set[name];
          if (Object.keys(failed.current.set).length === 0) {
            failed.current = null;
            setSave({ kind: "idle" });
          }
        }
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
        if (!d) throw new Error("No draft open");
        const r = await client.apply(d, { set: { [name]: body }, ifMatch: { [name]: null } });
        setBlocks((b) => ({ ...b, [name]: { body, version: r.versions[name] ?? "" } }));
        await refresh();
        client.getDraft(d).then(setDraft, () => {});
      },
      async publish(message) {
        const d = draftRef.current;
        if (!d) return { revision: null, purgeFailed: false };
        await flush();
        let r: Awaited<ReturnType<CmsClient["publish"]>>;
        try {
          r = await client.publish(d, message);
        } catch (e) {
          // Interrupted (the server cannot tell whether it went live): Releases reloads to show what is live.
          if (e instanceof CmsError && e.code === "publish_unknown") releasesChanged();
          throw e;
        }
        if (r.result === "published") releasesChanged();
        await refresh();
        client.getDraft(d).then(setDraft, () => {});
        return { revision: r.result === "published" ? r.revision : null, purgeFailed: r.purge?.ok === false };
      },
      async discardChanges(names) {
        const d = draftRef.current;
        if (!d) return;
        await client.discard(d, names);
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
        const f = failed.current;
        if (f && f.name === draftRef.current) for (const [k, v] of Object.entries(f.set)) if (!pending.current.has(k)) pending.current.set(k, v);
        failed.current = null;
        if (pending.current.size === 0) setSave({ kind: "idle" });
        else await flush();
      },
      async reloadDraft() {
        pending.current.clear();
        failed.current = null;
        written.current.clear();
        setBlocks({});
        setSave({ kind: "idle" });
        await refresh();
      },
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
    [previewFromSettings, productionUrl, client, canWrite, drafts, draft, meta, schemaRead, index, blocks, changes, save, previewCycle, error, load, edit, flush, refresh, prefix, picked, draftStatus, creatingDraft, releasesTick, releasesChanged, labels, takeLabel, nameNew],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
