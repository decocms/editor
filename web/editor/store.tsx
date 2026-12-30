// The editing state of one site: the current draft, the schema, the content index and the loaded blocks. Edits are
// saved into the draft after a short pause (like Studio's autosave). Each save is conditional: it names the version of
// the draft that the edit started from, and the server refuses it when someone changed the block since. Then the store
// reads their version, merges the two when only one answer is possible, and else asks the person (conflict-dialog.tsx).
// Nothing reads the draft again on a timer. The watch channel (watch.ts) says when a loaded block changed elsewhere: the
// page shows a notice (stale-notice.tsx), and what is on screen changes only when the person asks. One exception: a save
// of this same person elsewhere (another tab, a chat's change) over a block without an edit here updates by itself.
import { tr } from "@/i18n/use-t.ts";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { displayDrafts, dotClass, DRAFT_COLORS, labelsOfRows, nextDraftColor, nextDraftName as nextDraftLabel, type DraftLabel } from "./draft-names";
import { blockLabel, CmsClient, CmsError, type Change, type ContentIndex, type DraftResource, type DraftRow } from "./cms";
import { differences, sameValue, type Difference } from "./conflict";
import { mergeBlocks, type Side } from "./block-merge";
import { authorOfChange, editingInForm, liveMoved, ownUpdates, versionNow, type Author, type StaleBlock } from "./stale";
import type { Watch } from "./watch";
import { PresenceRoom } from "./presence";
import { setRumSite } from "./rum";
import { EDITOR_BACKEND, editorFlowError, newSaveTrace, reportEditorFlow, saveConflictProps, saveTiming, type EditorFlowProps, type SaveCall, type SaveEnd, type SaveRebaseReason, type SaveTrace } from "./perf";
import { MAX_RELAY_REPLY, type Change as ChannelChange } from "../../src/cms/watch-messages";
import { RelayDesk, relayReply, type Outcome } from "../handoff";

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

/** The waits between the tries to create the person's draft (ms). */
const DRAFT_TRY_WAITS = [500, 2000];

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
  /** The person may change the open draft: they may write (the server checks it too), and it is not another person's
   * draft that a link opened (`linked`), which only "Edit this draft" unlocks. */
  canWrite: boolean;
  /** Another person's draft that a link opened; null when the open draft is not one. `editing`: unlocked. `canEdit`:
   * the person may write on the site. */
  linked: { draft: DraftRow; editing: boolean; canEdit: boolean } | null;
  /** The draft that a link names does not exist any more: the person's own is open. */
  linkGone: boolean;
  /** Lets the person change the draft that a link opened. */
  editLinked(): void;
  /** Opens the person's own draft in place of the one a link opened (a new one when they have none). Throws when edits
   * are not saved: then the open draft stays. */
  leaveLinked(): Promise<void>;
  /** The draft of a link that the person left with `leaveLinked`, until they open another one; and the way back to it, locked as
   * it was. Throws as `leaveLinked`. */
  leftFrom: DraftRow | null;
  backToLinked(): Promise<void>;
  /** Moves when the person's own draft takes the place of a link's: the view opens the same place in it. */
  leftLinked: number;
  /** `index` is the open draft's (after a draft opens it is the last one's for a moment). */
  indexReady: boolean;
  drafts: DraftRow[] | null;
  /** Whether this person made the draft (`isOwnDraft`). */
  isMine(d: DraftRow): boolean;
  /** Another person's draft that this browser opened by itself before (`forgetOldPick`), and does not any more. */
  wasIn: DraftRow | null;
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
  /** Hears each save call (round trip) when it answers or fails, for the `content_change` flow (perf.ts). Returns the
   * unsubscribe. */
  onSaveCall(listener: (call: SaveCall) => void): () => void;
  error: string | null;
  selectDraft(name: string): void;
  /** Create the first draft of the site when it has none. */
  ensureDraft(o?: { auto?: boolean }): Promise<void>;
  /** Why the person's draft could not be created, after its tries. `ensureDraft({ auto: true })` does nothing until the
   * person tries again (`ensureDraft()`). */
  draftFailed: string | null;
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
  /**
   * Change a whole block from outside the form (a chat's change, web/handoff.ts): the form starts again from it, and it
   * is saved at once with the same guard as an edit. "saved" only when the save confirmed it. "conflict": someone else
   * changed it, and the conflict dialog asks. `notSaved`: the save failed (a 503, no network): it waits as an edit of
   * this tab, and the editor tries again as for any edit.
   */
  put(name: string, body: unknown): Promise<"saved" | "conflict" | { notSaved: string }>;
  /** The block has an edit of this tab that is not saved yet (waiting, in flight or in a conflict). */
  editsWaiting(name: string): boolean;
  /** Delete a saved block in the draft, after the edits that wait are saved. A conflict (someone else changed it in the
   * same draft) throws, with the draft read again: a second call deletes what is there now. */
  remove(name: string): Promise<void>;
  /** Save a new block (a new page) into the draft at once, guarded to not exist yet, and reread the index. */
  create(name: string, body: unknown): Promise<void>;
  /**
   * The new release (null: nothing new), and whether the CDN purge of latest.json failed (the edge may lag 1 h).
   * `timing`: where the time went, for the `publish` flow (perf.ts): the save that waited, the publish call and its
   * Server-Timing. The draft's changes are read again after it answers, not waited for.
   */
  publish(message: string): Promise<{ revision: string | null; purgeFailed: boolean; timing: EditorFlowProps }>;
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
  /** Who else has the site open, and where this tab is (presence.ts). */
  room: PresenceRoom;
  /** Where the watch channel hands an agent's change for this person, and this tab's draft key (web/handoff.ts RelayDesk). */
  relay: RelayDesk;
  /** The version of a block that this tab saved or read last; undefined when it does not know (a chat's change, web/handoff.ts). */
  savedVersion(name: string): string | null | undefined;
  /** The blocks that changed elsewhere since this tab read them, or since it read the index for one it did not load (the
   * watch channel). */
  stale: Record<string, StaleBlock>;
  /** When this tab read the block (ms); null: not loaded. */
  openedAt(name: string): number | null;
  /** The block has an edit of this tab that is not saved, or the draft's copy and live's are both changed. */
  needsChoice(name: string): boolean;
  /** A stale block as this tab started from it, and as it is now (undefined: deleted). `exact`: the first is the start
   * of the draft's copy, else the copy itself. */
  staleVersions(name: string): Promise<{ from: unknown; to: unknown; exact: boolean }>;
  /** Asks the question of a conflict (`conflicts`) about a stale block now, before a save or a publish does. */
  compareStale(name: string): Promise<void>;
  /** Reads again what changed elsewhere; edits of this tab stay. */
  updatePage(): Promise<void>;
  /** Edits not saved yet, in this tab (waiting, in flight, failed or in a conflict). */
  unsaved: boolean;
  /** Moves after every publish or rollback, so the releases list refetches. */
  releasesTick: number;
  /** A release was made or rolled back to: lists of releases reload. */
  releasesChanged(): void;
  /**
   * The draft pointer that the read after this tab's last publish brought (the `__draft` value of the draft's preview
   * address) and when it arrived (`Date.now()`); null: none. Only a publish that went live and emptied the whole draft
   * (`published`, `draftEmptied: true`) records one, and only when that read answered for the draft still open. The
   * preview does not swap in that very pointer (content.tsx `isOwnPublishPointer`): it shows what the frame already
   * shows.
   */
  ownPublishPointer(): { pointer: string; at: number } | null;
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
/** The draft that the person chose in this tab: in the selector (`pick`), or with "Edit this draft" (`edit`). The address
 * names it, and a reload must not take it for a link and ask again. */
interface TabDraft {
  name: string;
  by: "pick" | "edit";
}
const tabKey = (org: string, site: string) => `sites:tab-draft:${org}/${site}`;
const tabDraft = (org: string, site: string): TabDraft | null => {
  try {
    return JSON.parse(sessionStorage.getItem(tabKey(org, site)) ?? "null") as TabDraft | null;
  } catch {
    return null;
  }
};
const keepTabDraft = (org: string, site: string, d: TabDraft | null) => {
  try {
    if (d) sessionStorage.setItem(tabKey(org, site), JSON.stringify(d));
    else sessionStorage.removeItem(tabKey(org, site));
  } catch {}
};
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

/**
 * The newest draft of these, but one that previews on the site's address when there is one: a draft with its own
 * address (a coding session's sandbox, a pull request's deploy preview) can stop answering when that server stops.
 */
export function newestDraft<T extends Pick<DraftRow, "createdAt" | "previewServerUrl">>(rows: readonly T[]): T | undefined {
  const sorted = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return sorted.find((d) => !d.previewServerUrl) ?? sorted[0];
}

/** The person at the editor: their Studio user id (null: not known) and their draft prefix (null: no email). */
export interface DraftPerson {
  userId: string | null;
  prefix: string | null;
}

/** How the names that Studio and the editor give a draft end. */
const RANDOM_END = /-[a-z0-9]{8}$/;

/**
 * Whether the person made this draft. Its creator says so. Only when one of the two user ids is not known, its name
 * does: the person's prefix and then only the random part, 8 characters in Studio's names and in ours. A name that
 * only starts with the prefix can be another person's (`ana-silva-…` is not ana's).
 */
export function isOwnDraft(d: Pick<DraftRow, "name"> & { createdBy?: string | null }, { userId, prefix }: DraftPerson): boolean {
  if (userId && d.createdBy) return d.createdBy === userId;
  return !!prefix && d.name.startsWith(`${prefix}-`) && RANDOM_END.test(d.name) && d.name.length === prefix.length + 9;
}

/** Studio's Blog view keeps its own drafts, told apart by this start of their names. */
const BLOG_DRAFT = "blog-draft-";
/** Whether the editor may open the draft with nobody asking: a draft that the person made here or in Studio. Not one of
 * the Blog view, and not one with another name: an automation makes those with the person's key (`pr-13`). */
const opensByItself = (d: Pick<DraftRow, "name" | "createdBy">, me: DraftPerson) => isOwnDraft(d, me) && RANDOM_END.test(d.name) && !d.name.startsWith(BLOG_DRAFT);

const checkedKey = (org: string, site: string) => `sites:draft-checked:${org}/${site}`;
/**
 * Once for each site in a browser: the draft used last, when the editor, not the person, chose it. Until 2026-12-30 a
 * draft counted as the person's when its name started with their prefix, or in an MCP host with `sites-`, so it could be
 * another person's. `forgetOldPick` then forgets it, with the notice that says so.
 */
export function oldPick(org: string, site: string, list: readonly DraftRow[], me: DraftPerson, prefix: string, canWrite: boolean): DraftRow | null {
  const old = list.find((d) => d.name === storedDraft(org, site));
  // Who the person is must be known, or this one check says nothing.
  if (!old || !me.userId || readStored(checkedKey(org, site)) === "1") return null;
  // Not now: a later visit checks again.
  if (!canWrite || readStored(journalKey(org, site, old.name)) !== null) return null;
  const theirs = !!old.createdBy && old.createdBy !== me.userId && (old.name.startsWith(`${prefix}-`) || old.name.startsWith("sites-"));
  // "0": found, and the person was not told yet. A browser that cannot keep it (its storage is full) would move them on
  // each visit, so the draft stays.
  const mark = theirs ? "0" : "1";
  writeStored(checkedKey(org, site), mark);
  return theirs && readStored(checkedKey(org, site)) === mark ? old : null;
}
/** Forgets the draft of `oldPick`: only together with its notice, so nobody is moved without a word. */
export function forgetOldPick(org: string, site: string): void {
  writeStored(checkedKey(org, site), "1");
  try {
    localStorage.removeItem(storeKey(org, site));
  } catch {}
}

/**
 * The draft the editor opens by itself: the one used last on the site, else the person's newest (`newestDraft`), else,
 * for a person who may only read, the newest of anyone. Never someone else's for a person who may write.
 */
export function usualDraft<T extends Pick<DraftRow, "name" | "createdBy" | "createdAt" | "previewServerUrl">>(
  list: readonly T[],
  { stored, me, canWrite }: { stored: string | null; me: DraftPerson; canWrite: boolean },
): T | undefined {
  return list.find((d) => d.name === stored) ?? newestDraft(list.filter((d) => opensByItself(d, me))) ?? (canWrite ? undefined : newestDraft(list));
}

/** A new draft name for the person: `<prefix>-<8 random>`, like Studio's. */
function nextDraftName(prefix: string): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
  return `${prefix}-${rand}`;
}

/** What an index says of a block, from its body, until the next read of the index. */
function metaOf(body: unknown): { type?: string; path?: string } | undefined {
  const { __resolveType: type, path } = (body ?? {}) as { __resolveType?: unknown; path?: unknown };
  return typeof type === "string" ? { type, ...(typeof path === "string" ? { path } : {}) } : undefined;
}

/** A field of a form can keep its text until the focus leaves: it says it now. */
function leaveField() {
  const field = document.activeElement as HTMLElement | null;
  if (field?.closest?.("[data-form-block]")) flushSync(() => field.blur());
}

/** The open draft has edits that are not saved, so it stays open. */
export class NotSavedError extends Error {}

/** The client, with every write to the draft that `locked` names refused before it is sent: whatever part of the editor
 * asks for it, a draft that a link opened stays as it was. */
function guardClient(client: CmsClient, locked: () => string | null): CmsClient {
  const guarded = Object.create(client) as CmsClient;
  for (const write of ["save", "apply", "discard", "publish", "deleteDraft", "labelDraft"] as const) {
    const run = client[write] as ((name: string, ...rest: unknown[]) => Promise<unknown>) | undefined;
    if (!run) continue;
    Object.defineProperty(guarded, write, {
      value: async (name: string, ...rest: unknown[]) => {
        if (locked() === name) throw new CmsError(tr("linked.readOnly"), 403, "linked_draft");
        return run.call(client, name, ...rest);
      },
    });
  }
  return guarded;
}

/** The draft is read only just because a link opened another person's: the person may write on the site. */
export const lockedByLink = (ed: Pick<EditorState, "canWrite" | "linked">) => !ed.canWrite && !!ed.linked?.canEdit;

export function EditorProvider({
  org,
  site,
  client: openClient,
  person,
  userId = null,
  previewFromSettings = false,
  productionUrl = null,
  canWrite: mayWrite = true,
  watch = null,
  hostDraft = null,
  linkDraft = null,
  children,
}: {
  org: string;
  site: string;
  client: CmsClient;
  person?: string | null;
  /** The person's Studio user id (`SiteAccess.userId`), to tell their drafts from others'. */
  userId?: string | null;
  previewFromSettings?: boolean;
  productionUrl?: string | null;
  canWrite?: boolean;
  /** The site's watch channel; null where there is none. Keep it the same between renders. */
  watch?: Watch | null;
  /**
   * The draft that the MCP host names (web/host-draft.ts), or null. It wins over the draft used last. A new name opens
   * that draft, as a pick in the selector does; null keeps the open draft.
   */
  hostDraft?: string | null;
  /**
   * The draft that the page's address names, or null. Read once, when the site opens. It is never created and never kept
   * as the draft used last. Another person's opens for reading only, until `editLinked`.
   */
  linkDraft?: string | null;
  children: ReactNode;
}) {
  /** The open draft that a link opened and the person did not unlock. A ref: no write goes out between two renders. */
  const lock = useRef<string | null>(null);
  const client = useMemo(() => guardClient(openClient, () => lock.current), [openClient]);
  const [linked, setLinked] = useState<EditorState["linked"]>(null);
  const [linkGone, setLinkGone] = useState(false);
  const [leftLinked, setLeftLinked] = useState(0);
  const [leftFrom, setLeftFrom] = useState<DraftRow | null>(null);
  /** A draft that a link opened: it is not kept as the draft used last. */
  const linkOpened = useRef<string | null>(null);
  const linkRef = useRef(linkDraft);
  const canWrite = mayWrite && (!linked || linked.editing);
  const prefix = draftPrefix(person);
  const me = useMemo<DraftPerson>(() => ({ userId, prefix: person ? prefix : null }), [userId, person, prefix]);
  // The flow timings (perf.ts) of this editor are this site's (rum.ts).
  useEffect(() => setRumSite(org, site), [org, site]);
  const [labels, setLabels] = useState<DraftLabel[]>([]);
  /** One draft's label, as its row now has it. */
  const takeLabel = useCallback((row: DraftRow) => {
    setLabels((ls) => [...ls.filter((l) => l.branch !== row.name), ...labelsOfRows([row])]);
  }, []);
  const [drafts, setDrafts] = useState<DraftRow[] | null>(null);
  const [wasIn, setWasIn] = useState<DraftRow | null>(null);
  const [draft, setDraft] = useState<DraftResource | null>(null);
  const [meta, setMeta] = useState<LiveMeta | null>(null);
  /** The schema was read at least once (with the first draft boot). */
  const [schemaRead, setSchemaRead] = useState(false);
  const [index, setIndex] = useState<ContentIndex | null>(null);
  /** The draft whose index is in `index`. */
  const [indexOf, setIndexOf] = useState<string | null>(null);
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
  /** name → the body of this tab's last save of it that failed without an answer that says it was not written (it may
   *  have landed). Telemetry only: it tells a conflict with this tab's own write (perf.ts SaveRebaseReason). */
  const unanswered = useRef(new Map<string, unknown>());
  /**
   * name → the body this tab last read or saved, and the guard of the next save: the draft's version of that body. An
   * edit is a change from this body; only a save of this tab or a choice of the person moves it, never a read of the
   * index (that was the bug that lost someone else's change: the guard moved to their version under a waiting edit).
   */
  // `live`: the live version `body` was read at, for a block the draft did not hold (a save sends it as `ifLive`, so a
  // publish of another draft since is a conflict, not a silent overwrite).
  const held = useRef(new Map<string, { body: unknown; guard: Guard; live?: string | null }>());
  /** name → what the server has now, for a block that changed elsewhere: its version (null: deleted) and author. */
  const seen = useRef(new Map<string, Author & { version: string | null }>());
  /** The same for live's version under a copy of the draft. */
  const seenLive = useRef(new Map<string, Author & { version: string | null }>());
  /** name → the live version that the draft's copy started from as far as this tab knows, with its body when it read it. */
  const liveStart = useRef(new Map<string, { live: string | null; body?: unknown }>());
  const openedAt = useRef(new Map<string, number>());
  const [room] = useState(() => new PresenceRoom());
  useEffect(() => room.setDraft(draftName), [room, draftName]);
  const [relay] = useState(() => new RelayDesk());
  // The tab says on the channel that it takes an agent's changes only while an editor serves the desk, with the hash of
  // its draft key (never the key: src/cms/draft-keys.ts).
  useEffect(() => {
    const say = () => {
      const k = relay.chatKey();
      // Off: the tab says it takes no changes, on this socket and on each new one (presence keeps it).
      room.setRelay(relay.open && !relay.off, k.kind === "on" ? { hash: k.key.hash, since: k.key.since, draft: k.key.draft } : null);
    };
    say();
    const a = relay.onChange(say);
    const b = relay.onChatKey(say);
    return () => (a(), b());
  }, [room, relay]);
  const [you, setYou] = useState<string | null>(null);
  // A copy that this tab did not start: live as this tab first saw it under the copy.
  useEffect(() => {
    if (!changes) return;
    for (const k of liveStart.current.keys()) if (!changes[k]) liveStart.current.delete(k);
    for (const [k, c] of Object.entries(changes)) if (!liveStart.current.has(k)) liveStart.current.set(k, { live: c.baseVersion });
  }, [changes]);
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
  // The pointer the read after this tab's last publish brought (EditorState.ownPublishPointer).
  const ownPublishPointerRef = useRef<{ pointer: string; at: number } | null>(null);
  const indexRef = useRef<ContentIndex | null>(null);
  indexRef.current = index;
  const draftRef = useRef<string | null>(null);
  draftRef.current = draftName;
  const [unsavedTick, setUnsavedTick] = useState(0);
  const hasUnsaved = () => pending.current.size > 0 || sending.current.size > 0 || Object.keys(conflictsRef.current).length > 0;
  const unsaved = pending.current.size > 0 || sending.current.size > 0 || Object.keys(conflicts).length > 0;
  /** The open draft is being deleted: nothing is saved in it. */
  const deleting = useRef<string | null>(null);
  const touch = () => setUnsavedTick((n) => n + 1);

  const hostDraftRef = useRef(hostDraft);
  hostDraftRef.current = hostDraft;
  /**
   * The value of `hostDraft` that the editor took: opened, tried, gone away, or overtaken by a pick of the person. Only
   * a value different from it is a change. A switch that the edits stop (`settle`) does not set it, so it runs again.
   */
  const followed = useRef<string | null>(null);
  /** The value of `hostDraft` whose switch is under way. */
  const switching = useRef<string | null | undefined>(undefined);
  /**
   * The open draft when the host opened it: it is not kept as the draft used last, because its preview server (a coding
   * session's sandbox) stops with the session. A pick in the selector clears it.
   */
  const hostOpened = useRef<string | null>(null);
  /** The draft that was open before the host's draft took over: the editor opens it again when the host's goes away. */
  const beforeHost = useRef<string | null>(null);
  /** The site of the last boot: a boot again on the same site keeps the open draft. */
  const bootedSite = useRef<string | null>(null);
  /**
   * Moves with each request to open a draft (boot, the selector, a new draft, a delete, the host). A request that
   * answers after a newer one does not open its draft: the newest wins.
   */
  const intent = useRef(0);
  /**
   * The host's draft when the drafts list does not have it: read it, else create it (`create_draft` returns a draft
   * that exists). Null when neither works: the editor keeps its usual pick, and the boot does not fail.
   */
  const fetchHostDraft = useCallback(
    async (name: string, ahead?: Promise<DraftResource> | null): Promise<DraftResource | null> => {
      try {
        return await (ahead ?? client.getDraft(name));
      } catch {}
      if (mayWrite) {
        try {
          return await client.createDraft(name);
        } catch (e) {
          console.warn(`deco Editor: could not open the host's draft "${name}".`, e);
          return null;
        }
      }
      console.warn(`deco Editor: the host's draft "${name}" does not exist, and this person may only read.`);
      return null;
    },
    [client, mayWrite],
  );

  // Pick the draft: the one the host names, else the one used last on this site, else the person's newest. Never
  // someone else's by default.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        setPicked(false);
        ++intent.current;
        // A boot again on the same site (a new client, a change of canWrite) keeps the open draft, and opens the host's
        // only if it is a new value. Another site starts again.
        const sameSite = bootedSite.current === `${org}/${site}`;
        bootedSite.current = `${org}/${site}`;
        if (!sameSite) {
          followed.current = null;
          switching.current = undefined;
          hostOpened.current = null;
          beforeHost.current = null;
          setWasIn(null);
          lock.current = null;
          linkOpened.current = null;
          setLinked(null);
          setLeftFrom(null);
        }
        const keep = sameSite ? draftRef.current : null;
        const wanted = hostDraftRef.current !== followed.current ? hostDraftRef.current : null;
        if (wanted) followed.current = wanted;
        // The likely pick (the host's draft, else the open one, else the one used last on this site): read it (the draft
        // and its schema, index and changes) while the drafts list loads, instead of after it.
        let stored = storedDraft(org, site);
        const link = keep || wanted ? null : linkRef.current;
        const first = wanted ?? keep ?? link ?? stored;
        const ahead = first ? client.getDraft(first) : null;
        ahead?.catch(() => {});
        if (first) client.prefetchBoot(first);
        let list = await client.listDrafts();
        if (!live) return;
        // Studio made the host's draft before it named it, but the list can be older than that.
        const added = wanted && !list.some((d) => d.name === wanted) ? await fetchHostDraft(wanted, ahead) : null;
        if (!live) return;
        if (added) list = [...list, added];
        const old = oldPick(org, site, list, me, prefix, mayWrite);
        if (old) stored = null;
        const fromHost = wanted ? list.find((d) => d.name === wanted) : undefined;
        if (fromHost) {
          if (hostOpened.current !== keep) beforeHost.current = keep;
          hostOpened.current = fromHost.name;
        }
        // The link's draft only if it exists: a link creates nothing.
        const read = link && !list.some((d) => d.name === link) ? await ahead!.catch(() => null) : null;
        if (!live) return;
        if (read) list = [...list, read];
        const fromLink = link ? list.find((d) => d.name === link) : undefined;
        const usual = () => usualDraft(list, { stored, me, canWrite: mayWrite });
        const pick = fromHost ?? (keep ? list.find((d) => d.name === keep) : undefined) ?? fromLink ?? usual();
        // No draft yet: one is created only when the person opens Content (ensureDraft), not on every visit.
        let res: DraftResource | null = added ?? (pick ? await (ahead && pick.name === first ? ahead.catch(() => client.getDraft(pick.name)) : client.getDraft(pick.name)).catch((e) => {
          if (pick !== fromLink) throw e;
          return null;
        }) : null);
        if (!live) return;
        const gone = !!link && !(fromLink && res);
        if (fromLink && !res) {
          // Listed, and deleted before it was read.
          list = list.filter((d) => d !== fromLink);
          const own = usual();
          res = own ? await client.getDraft(own.name) : null;
          if (!live) return;
        }
        linkRef.current = null;
        setLinkGone(gone);
        if (link && !gone) {
          linkOpened.current = link;
          // The one that this browser used last was the person's pick: it is not locked, and the strip still says whose it is.
          const here = tabDraft(org, site);
          const picked = here?.name === link && here.by === "pick";
          if (picked) linkOpened.current = null;
          if (!isOwnDraft(fromLink!, me) && !picked) {
            const editing = mayWrite && (here?.name === link || link === stored);
            lock.current = editing ? null : link;
            setLinked({ draft: fromLink!, editing, canEdit: mayWrite });
          }
        }
        if (old && old.name !== res?.name) {
          forgetOldPick(org, site);
          setWasIn(old);
        }
        setDrafts(list);
        setLabels(labelsOfRows(list));
        // Another draft opened than the one this tab picked or unlocked: the next link to that one asks again.
        if (tabDraft(org, site)?.name !== res?.name) keepTabDraft(org, site, null);
        if (res) setDraft(res);
        setPicked(true);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [client, org, site, me, prefix, mayWrite, fetchHostDraft]);

  // Load the schema and the index of the draft. `apply` puts a read index in state; the first load applies it together
  // with the schema, so the editor goes from its skeleton straight to the page (no "No schema yet" or "Pick a page" in
  // between, when the index lands before the schema that says which blocks are pages).
  const readIndex = useCallback((name: string) => client.indexAndChanges(name), [client]);
  const apply = useCallback((name: string, idx: ContentIndex, ch: { changes: Record<string, Change> }) => {
    if (draftRef.current !== name) return false;
    setIndex(idx);
    setIndexOf(name);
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
  /** The refresh in flight: news waits for it, so what this tab just wrote is in its index. */
  const refreshing = useRef<Promise<void> | null>(null);
  /** Counts the reads sent and the changes a save put in state: an answer that left before either is old. */
  const reads = useRef(0);
  const saved = useRef(0);
  const refresh = useCallback((): Promise<void> => {
    const name = draftRef.current;
    if (!name) return Promise.resolve();
    const read = ++reads.current;
    const [writes, at] = [client.writes, saved.current];
    const run: Promise<void> = readIndex(name).then(([idx, ch]) => {
      if (draftRef.current !== name) return;
      // A newer read is out: its answer is the one to show.
      if (read !== reads.current) return refreshing.current ?? undefined;
      // This tab wrote, or a save put its changes in, since the read left: the answer can be older. Read again.
      if (client.writes !== writes || saved.current !== at) return refresh();
      apply(name, idx, ch);
    });
    refreshing.current = run;
    return run;
  }, [client, readIndex, apply]);

  /** Puts back the edits that a closed tab could not save in `name`. Not in a draft that is locked: they wait. */
  const restoreEdits = (name: string) => {
    if (lock.current === name) return;
    const kept = readJournal(org, site, name);
    if (!kept.length) return;
    for (const j of kept) {
      held.current.set(j.name, { body: j.base, guard: j.guard, ...(j.live !== undefined ? { live: j.live } : {}) });
      pending.current.set(j.name, j.body);
    }
    setBlocks((b) => ({ ...b, ...Object.fromEntries(kept.map((j) => [j.name, { body: j.body, version: "" }])) }));
    void flushRef.current();
  };

  useEffect(() => {
    if (!draftName) return;
    let live = true;
    setIndex(null);
    setBlocks({});
    setChanges(null);
    setError(null);
    setConflicts({});
    held.current.clear();
    unanswered.current.clear();
    seen.current.clear();
    seenLive.current.clear();
    liveStart.current.clear();
    openedAt.current.clear();
    if (hostOpened.current !== draftName && linkOpened.current !== draftName) writeStored(storeKey(org, site), draftName);
    // One request: the schema, the index and the changes (revalidated against this browser's copies).
    client.boot(draftName).then(
      ({ schema, index: idx, changes: ch }) => {
        if (!live) return;
        // One render: the schema and the index arrive together.
        setMeta(schema);
        setSchemaRead(true);
        apply(draftName, idx, ch);
        // Edits that a closed tab could not save: back as edits of this tab, with the guard they had.
        restoreEdits(draftName);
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
          openedAt.current.set(k, Date.now());
          if (seen.current.get(k)?.version === version) seen.current.delete(k);
        }
        return next;
      });
      // Newer than this tab's index (it changed elsewhere): the form shows it, so the preview follows.
      if (idx && want.some((k) => k in r.blocks && idx.entries[k] && versionNow(idx, k) !== r.versions[k])) {
        client.getDraft(name).then((d) => draftRef.current === name && setDraft(d), () => {});
      }
    },
    [client, blocks],
  );

  const flushRef = useRef<() => Promise<void>>(async () => {});
  const saveCallListeners = useRef(new Set<(call: SaveCall) => void>());
  /** How the last saveNow ended, for the `save` flow. */
  const saveEnd = useRef<SaveEnd>({ outcome: "ok" });
  const flush = useCallback(async (): Promise<void> => {
    // One save at a time: a second one sent before the first answers would guard on the old versions (a conflict).
    // The `save` flow (perf.ts): from the first write to the last round, conflict reads and saves again included.
    let startedAt: number | null = null;
    let blocks = 0;
    let rounds = 0;
    // The server's share of this flow's last round (perf.ts `saveTiming`): its plain keys only for a flow of one round,
    // where it covers the whole flow. A flow that met a conflict also says why and where its time went (`last_*` keys
    // for the last round of several; perf.ts saveConflictProps).
    const trace = newSaveTrace();
    const ended = (end: SaveEnd) => {
      if (startedAt === null) return;
      const endedAt = performance.now();
      const split = rounds === 1 && end.outcome === "ok" ? trace.timing : {};
      reportEditorFlow("save", end.outcome, startedAt, { backend: EDITOR_BACKEND, blocks, rounds, ...split, ...saveConflictProps(trace, rounds, endedAt), ...(end.outcome === "error" ? editorFlowError(end.error) : {}) }, endedAt);
    };
    for (let round = 0; ; round++) {
      const asked = performance.now();
      while (inflight.current) await inflight.current;
      const waitMs = performance.now() - asked;
      const name = draftRef.current;
      const ready = [...pending.current.keys()].filter((k) => !conflictsRef.current[k]);
      if (!name || ready.length === 0 || deleting.current === name) return ended(saveEnd.current);
      startedAt ??= performance.now();
      blocks = Math.max(blocks, ready.length);
      rounds++;
      saveEnd.current = { outcome: "ok" };
      const sentAt = performance.now();
      const run = saveNow(name, ready, round >= MAX_REBASES, trace);
      inflight.current = run.then(() => {});
      let again = false;
      try {
        again = await run;
      } catch (e) {
        ended({ outcome: "error", error: e });
        throw e;
      } finally {
        inflight.current = null;
        // Counted here, not from the save state: chained saves change it twice in one task, and React shows one render.
        // Telemetry only: a listener that throws never changes how the save ends.
        const call: SaveCall = { startedAt: sentAt, endedAt: performance.now(), waitMs };
        for (const l of saveCallListeners.current) {
          try {
            l(call);
          } catch {
            // ignored
          }
        }
      }
      if (!again) return ended(saveEnd.current);
    }
  }, [client]); // saveNow reads refs, setters and client only
  flushRef.current = flush;

  /** Puts a block's body on screen; `remount`: the form starts again from it (it changed under the form). */
  const show = (k: string, body: unknown, version: string | undefined, remount: boolean) =>
    setBlocks((b) => ({ ...b, [k]: { body, version: version ?? b[k]?.version ?? "", rev: (b[k]?.rev ?? 0) + (remount ? 1 : 0) } }));

  /** Saves `names` (their waiting bodies). True when a conflict was solved without the person: save again. */
  async function saveNow(name: string, names: string[], noMoreRebases: boolean, trace?: SaveTrace): Promise<boolean> {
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
    // Telemetry (the `save` flow's trace): when the call answered, ok or refused.
    const sentAt = performance.now();
    let answeredAt: number | null = null;
    const answered = () => {
      answeredAt ??= performance.now();
      if (trace && trace.firstRoundMs === null) trace.firstRoundMs = answeredAt - sentAt;
      return answeredAt;
    };
    if (trace) Object.assign(trace, { ok: false, timing: {}, timed: false });
    try {
      // One request: the save, then the changes and the new preview pointer read after it (Studio's cms.draft).
      const r = await client.save(name, { set, ifMatch, ...(Object.keys(ifLive).length ? { ifLive } : {}) });
      answered();
      if (trace) Object.assign(trace, { ok: true, timing: saveTiming(r.timing), timed: r.timing != null });
      for (const k of names) {
        sending.current.delete(k);
        unanswered.current.delete(k);
        // The draft's copy starts here, from the live version that it was made on.
        const h = held.current.get(k);
        if (h?.live !== undefined) liveStart.current.set(k, { live: h.live, body: h.body });
        if (seen.current.get(k)?.version === ifMatch[k]) seen.current.delete(k);
        held.current.set(k, { body: set[k], guard: r.versions[k] ?? null });
      }
      setIndex((cur) => {
        if (!cur) return cur;
        const entries = { ...cur.entries };
        const d = { ...cur.draft };
        for (const [k, v] of Object.entries(r.versions)) {
          // A block this save adds: its type says which lists show it.
          entries[k] = { ...entries[k], version: v, meta: entries[k]?.meta ?? metaOf(set[k]) };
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
      saved.current++;
      if (r.changes) {
        if (draftRef.current === name) setChanges(r.changes);
      } else client.changes(name).then((c) => draftRef.current === name && setChanges(c.changes), () => {});
      return false;
    } catch (e) {
      for (const k of names) sending.current.delete(k);
      const code = e instanceof CmsError ? e.code : (e as { code?: unknown } | null)?.code;
      const data = (e as { data?: unknown } | null)?.data as ConflictData | undefined;
      const at = answered();
      if (trace && code === CONFLICT && trace.conflictAt === null) trace.conflictAt = at;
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
          const res = await reconcile(name, k, mine, entry, data.draft?.[k], noMoreRebases, data.live?.[k], trace);
          again ||= res;
        }
        touch();
        if (Object.keys(conflictsRef.current).length) saveEnd.current = { outcome: "needs_input" };
        if (Object.keys(conflictsRef.current).length || !again) setSave({ kind: "idle" });
        writeJournal();
        return again;
      }
      // Unavailable after a partial save: the blocks that landed are saved; their versions come with the index.
      const landed = code === UNAVAILABLE && Array.isArray((data as { landed?: unknown } | undefined)?.landed) ? ((data as { landed: string[] }).landed) : [];
      for (const k of names) {
        if (landed.includes(k)) held.current.set(k, { body: set[k], guard: held.current.get(k)?.guard ?? null });
        else back(k);
        // Telemetry: a save without an answer may still have landed (perf.ts SaveRebaseReason `own_lost_answer`).
        if (code !== CONFLICT && !landed.includes(k)) unanswered.current.set(k, set[k]);
      }
      if (trace && code === CONFLICT) trace.reason ??= "unknown";
      if (landed.length) {
        await refresh().catch(() => {});
        for (const k of landed) held.current.set(k, { body: set[k], guard: indexGuard(k) });
      }
      failed.current = true;
      saveEnd.current = { outcome: "error", error: e };
      touch();
      writeJournal();
      setSave({ kind: "error", conflict: code === CONFLICT, message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }

  /** Why a save of `k` was refused, for the `save` flow (perf.ts SaveRebaseReason). Changes nothing. */
  function rebaseReason(k: string, mine: unknown, theirs: unknown, base: unknown, expected: Guard, actual: Guard, liveMoved: boolean): SaveRebaseReason {
    if (liveMoved) return "live_moved";
    if (actual === "tombstone") return "deleted";
    if (expected !== null && actual === null) return "draft_emptied";
    if (unanswered.current.has(k) && sameValue(unanswered.current.get(k), theirs)) return "own_lost_answer";
    if (sameValue(mine, theirs)) return "same_body";
    if (base !== undefined && sameValue(base, theirs)) return "guard_only";
    return "other_writer";
  }

  /**
   * A refused save of `k`: someone else's version (`actual` guard; `block` from the refusal, else read) against `mine`.
   * True when it is solved without the person (save again); else the conflict waits for their choice.
   */
  async function reconcile(name: string, k: string, mine: unknown, { expected, actual }: { expected: Guard; actual: Guard }, block: ConflictBlock | null | undefined, noMoreRebases: boolean, live?: LiveBlock, trace?: SaveTrace): Promise<boolean> {
    let theirs: unknown = block?.block ?? undefined;
    if (live) {
      // Live moved under a copy built on it (another draft published): theirs is live's body now.
      theirs = live.block ?? undefined;
    } else if (actual !== "tombstone" && block?.block == null) {
      // The draft does not hold it (or the refusal did not carry it): the body as the draft reads now.
      const readAt = performance.now();
      try {
        theirs = (await client.blocks(name, [k])).blocks[k];
      } catch {
        theirs = undefined;
      } finally {
        if (trace) trace.readMs += performance.now() - readAt;
      }
    }
    if (actual === "tombstone") theirs = undefined;
    const editor = block?.editor ? { userId: block.editor.userId, at: Number(block.editor.at) } : null;
    const base = held.current.get(k);
    if (trace && trace.reason === null) {
      // Telemetry never changes how the save ends.
      try {
        trace.reason = rebaseReason(k, mine, theirs, base?.body, expected, actual, !!live);
      } catch {
        trace.reason = "unknown";
      }
    }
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
    liveStart.current.set(c.name, { live: c.live ?? null, body: c.theirs });
    seenLive.current.delete(c.name);
    await refresh().catch(() => {});
    client.getDraft(d).then((r) => draftRef.current === d && setDraft(r), () => {});
  }

  /** The version of what this tab shows of a block; undefined when it does not know. */
  const heldVersion = (k: string): string | null | undefined => {
    const h = held.current.get(k);
    if (!h) return undefined;
    return h.guard === "tombstone" ? null : (h.guard ?? h.live ?? undefined);
  };

  /** The same for any block: one that is not loaded is as old as this tab's index. */
  const shownVersion = (k: string): string | null | undefined => {
    if (held.current.has(k)) return heldVersion(k);
    const idx = indexRef.current;
    return idx?.entries[k] ? versionNow(idx, k) : undefined;
  };
  /** Waits for what this tab itself writes and reads again. */
  const ownDone = async () => {
    await client.settled();
    await refreshing.current?.catch(() => {});
    await client.settled();
  };

  // The watch channel. One piece of news at a time, after this tab's own writes answered: the versions it holds are
  // then the ones it wrote, so its own news changes nothing.
  useEffect(() => {
    if (!watch) return;
    let ended = false;
    let me: string | null = null;
    let queue = Promise.resolve();
    const inOrder = (run: () => Promise<void>) => {
      queue = queue.then(() => (ended ? undefined : run())).catch(() => {}); // no news is as before
    };
    /** Reads the index once (conditional) and compares this tab's blocks with it. */
    const compare = async (author: Author | null) => {
      for (let round = 0; round < 3; round++) {
        const name = draftRef.current;
        if (!name || !indexRef.current) return;
        const writes = client.writes;
        const [idx, { changes: ch }] = await client.indexAndChanges(name);
        await ownDone();
        if (ended || draftRef.current !== name) return;
        if (client.writes !== writes) continue; // this tab wrote meanwhile: the read can be older than that
        for (const k of new Set([...held.current.keys(), ...Object.keys(indexRef.current?.entries ?? {})])) {
          const [has, now] = [shownVersion(k), versionNow(idx, k)];
          const editor = idx.draft[k]?.editor;
          const known = author ?? (editor ? { by: editor.userId, at: Number(editor.at) || null, how: "saved" as const } : { by: null, at: null, how: null });
          if (has === undefined || has === now) seen.current.delete(k);
          else if (seen.current.get(k)?.version !== now) seen.current.set(k, { ...known, version: now });
          const start = liveStart.current.get(k);
          if (!start || !liveMoved(ch[k], start.live)) seenLive.current.delete(k);
          else if (seenLive.current.get(k)?.version !== ch[k]!.baseVersion) seenLive.current.set(k, { ...(author?.how === "saved" ? { by: null, at: null, how: null } : (author ?? { by: null, at: null, how: null })), version: ch[k]!.baseVersion });
        }
        touch();
        return;
      }
    };
    /** The open draft's own schema or preview address changed: read it again. Another draft's is no news here. */
    const reread = async (c: Extract<ChannelChange, { t: "schema" | "preview" }>) => {
      const name = c.draft;
      if (draftRef.current !== name) return;
      if (c.t === "schema") {
        const schema = await client.schema(name);
        // The person opened another draft meanwhile: its own boot set its schema.
        if (!ended && draftRef.current === name) setMeta(schema);
        return;
      }
      // The draft's row resolves its preview address (its own, else the site's), as on the first read.
      const row = await client.getDraft(name);
      if (!ended && draftRef.current === name) setDraft(row);
    };
    const onChange = async (c: ChannelChange) => {
      await ownDone();
      if (ended) return;
      if (c.t === "schema" || c.t === "preview") return reread(c);
      if (c.t === "saved" && c.draft !== draftRef.current) return;
      if (c.t === "released" || !c.blocks) return compare(authorOfChange(c));
      let read = false;
      for (const [k, v] of Object.entries(c.blocks)) {
        if (shownVersion(k) === undefined && !held.current.has(k)) continue; // new to this tab
        if (v === null) read = true;
        // An own save that a later one of this tab already replaced.
        else if (v === shownVersion(k) || (c.by === me && client.wrote.has(v))) seen.current.delete(k);
        else seen.current.set(k, { ...authorOfChange(c), version: v });
      }
      touch();
      if (read) await compare(authorOfChange(c));
    };
    const channel = watch({
      onHere: (m) => room.hear(m),
      onLost: () => room.lost(),
      onOpen(user) {
        me = user;
        setYou(user);
        room.open(user, channel.say);
        inOrder(() => compare(null));
      },
      onChange: (c) => inOrder(() => onChange(c)),
      // Not in the news queue: the change is saved with this tab's own writes, which that queue waits for.
      onRelay: (m) =>
        void relay
          .handle(m.handoff)
          .catch((e: unknown): Outcome => ({ status: "refused", reason: "error", detail: e instanceof Error ? e.message : String(e) }))
          .then((o) => channel.reply(m.id, relayReply(m.id, o, MAX_RELAY_REPLY))),
      onKey: (m) => relay.signKey(m.hash, m.mac),
      // An idle editor that takes changes keeps a socket with a valid token (web/editor/watch.ts).
      fresh: () => relay.open,
    });
    const stop = room.listen();
    return () => {
      ended = true;
      stop();
      channel.close();
    };
  }, [watch, client, room, relay]); // oxlint-disable-line react-hooks/exhaustive-deps -- the rest are refs and setters

  const edit = useCallback(
    (name: string, body: unknown) => {
      // View only: the form's fields are disabled; nothing else may write either (the server refuses it too).
      if (!canWrite || (lock.current && lock.current === draftRef.current)) return;
      // A form of the draft that was open (a field that says its text when it goes): never into the new one.
      if (draftName !== draftRef.current) return;
      setBlocks((b) => ({ ...b, [name]: { ...b[name], body, version: b[name]?.version ?? "" } }));
      pending.current.set(name, body);
      touch();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
    },
    [flush, canWrite, draftName],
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
  // The editor closes and its page stays (another site, in the MCP app): what is not saved stays in this browser. An
  // autosave that waits still runs.
  const leaves = useRef(() => {});
  leaves.current = () => {
    if (hasUnsaved()) writeJournal();
  };
  useEffect(() => () => leaves.current(), []);

  /** Saves what waits; throws when an edit is still not saved (a failed save, a conflict), so nothing goes without it. */
  const settle = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    try {
      await flush();
    } catch (e) {
      throw new NotSavedError(e instanceof Error ? e.message : String(e));
    }
    if (Object.keys(conflictsRef.current).length) throw new NotSavedError(tr("conflict.chooseFirst"));
    if (pending.current.size || sending.current.size) throw new NotSavedError(tr("conflict.notSavedYetTryAgain"));
  }, [flush]);
  /** `settle`, right before another draft takes the place of the open one: with the field that has the focus, which can
   * keep its text until the focus leaves. No edit comes between its end and the code after it. */
  const settleForm = useCallback(async () => {
    leaveField();
    await settle();
  }, [settle]);

  // The host names another draft while the editor is open (a coding session starts): open it as a pick in the selector
  // does, after the edits that wait are saved. When the host's draft goes away (the session ends), open again the draft
  // that was open before it (else the usual one), unless the person picked the host's draft in the selector since.
  // Edits that stop the switch (a conflict, a save that failed) leave `followed` as it was: the switch runs again when
  // they change. A newer request to open a draft wins (`intent`).
  const conflictCount = Object.keys(conflicts).length;
  useEffect(() => {
    const want = hostDraft;
    if (!picked || want === followed.current || switching.current === want) return;
    const open = draftRef.current;
    let name: string;
    if (want) {
      name = want;
    } else {
      // Gone: only a draft that the host opened goes back, and only to a draft that still exists.
      const back =
        open && open === hostOpened.current
          ? ((beforeHost.current && drafts?.find((d) => d.name === beforeHost.current)) ||
            usualDraft((drafts ?? []).filter((d) => d.name !== open), { stored: storedDraft(org, site), me, canWrite: mayWrite }))
          : undefined;
      if (!back) {
        followed.current = want;
        return;
      }
      name = back.name;
    }
    if (open === name) {
      followed.current = want;
      return;
    }
    const my = ++intent.current;
    switching.current = want;
    const listed = !!drafts?.some((d) => d.name === name);
    const stays = (e: unknown) => {
      if (switching.current === want) switching.current = undefined;
      setSave({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    };
    void settle().then(
      async () => {
        const d = want ? await fetchHostDraft(name) : await client.getDraft(name).catch(() => null);
        if (switching.current === want) switching.current = undefined;
        // A pick of the person since: the host's value is taken, and the person's draft stays.
        if (my !== intent.current) {
          if (hostDraftRef.current === want) followed.current = want;
          return;
        }
        if (d) {
          // What was typed while the other draft was read is this draft's.
          try {
            await settleForm();
          } catch (e) {
            return stays(e);
          }
          if (my !== intent.current) return;
        }
        followed.current = want;
        if (!d) return;
        if (want) {
          if (hostOpened.current !== open) beforeHost.current = open;
          hostOpened.current = name;
        } else {
          hostOpened.current = null;
          beforeHost.current = null;
        }
        if (!listed) {
          setDrafts((ds) => (ds && !ds.some((r) => r.name === name) ? [...ds, d] : ds));
          takeLabel(d);
        }
        flushSync(() => setDraft(d));
      },
      stays,
    );
  }, [picked, hostDraft, drafts, unsaved, conflictCount, settle, settleForm, fetchHostDraft, takeLabel, client, org, site, me, mayWrite]);

  /**
   * Opens a draft that the person asked for (`my`: their `intent`), unless a newer request came since. The host's value
   * is then taken: a switch to it that waits does not run over this pick. What the person typed while `d` was read or
   * created is saved first, in the draft it was typed in; when it is not, this throws (`NotSavedError`) and that draft
   * stays open. `link`: it opens as the draft of a link. `left`: the draft of a link that it takes the place of.
   */
  const personOpens = useCallback(
    async (my: number, d: DraftResource, { link = null, left = null }: { link?: EditorState["linked"]; left?: DraftRow | null } = {}) => {
      if (my !== intent.current) return false;
      await settleForm();
      if (my !== intent.current) return false;
      followed.current = hostDraftRef.current;
      lock.current = link && !link.editing ? d.name : null;
      linkOpened.current = link ? d.name : null;
      // The next link to the draft that was open asks again.
      keepTabDraft(org, site, null);
      // At once: a key pressed before a later render would edit the old form, and be saved in the new draft.
      flushSync(() => {
        setLinked(link);
        setLeftFrom(left);
        setLinkGone(false);
        setDraft(d);
      });
      return true;
    },
    [settleForm, org, site],
  );

  /** Run a draft creation with `creating` set, so no section reads the gap as "no draft". */
  const [draftFailed, setDraftFailed] = useState<string | null>(null);
  /** Another object for each site, and after the editor closes: a creation that waits for its next try stops. */
  const place = useRef({});
  /** The name of the person's draft while it is not created. */
  const newName = useRef<{ at: string; name: string } | null>(null);
  useEffect(
    () => () => {
      place.current = {};
      setDraftFailed(null);
    },
    [client, org, site],
  );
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

  /** The stale blocks, as one object while nothing in it changes. */
  const staleRef = useRef<Record<string, StaleBlock>>({});
  const staleNow: Record<string, StaleBlock> = {};
  for (const [kind, from] of [["live", seenLive.current], ["copy", seen.current]] as const) {
    for (const [k, s] of from) {
      if (conflicts[k]) continue;
      const has = shownVersion(k);
      if (kind === "copy" ? has !== undefined && has !== s.version : true) staleNow[k] = { ...s, kind, openedAt: openedAt.current.get(k) ?? null, you: !!s.by && s.by === you };
    }
  }
  if (JSON.stringify(staleNow) !== JSON.stringify(staleRef.current)) staleRef.current = staleNow;
  const stale = staleRef.current;

  // A newer version that this same person saved elsewhere (another tab, a chat's change that another frame applied),
  // over a block without an edit of this tab: read again by itself, as "Update page" does, without the notice. The
  // guard is not moved under an edit: a block with one keeps the notice, and its save asks (reconcile).
  const ownUpdating = useRef(false);
  useEffect(() => {
    if (ownUpdating.current) return;
    // A field with the focus in the block's form counts as an edit: some keep what is typed until the focus leaves.
    if (!ownUpdates(stale, (k) => pending.current.has(k) || sending.current.has(k) || !!conflictsRef.current[k] || editingInForm(k)).length) return;
    const d = draftRef.current;
    if (!d) return;
    ownUpdating.current = true;
    refresh()
      .catch(() => {})
      .finally(() => {
        ownUpdating.current = false;
        touch();
        // The preview follows the draft's pointer of now.
        if (draftRef.current === d) client.getDraft(d).then((r) => draftRef.current === d && setDraft(r), () => {});
      });
  }, [stale]); // oxlint-disable-line react-hooks/exhaustive-deps -- the rest are refs, setters and the client

  const [previewCycle, setPreviewCycle] = useState(false);
  const value = useMemo<EditorState>(
    () => ({
      client,
      canWrite,
      linked,
      linkGone,
      leftLinked,
      indexReady: !!index && !!draft && indexOf === draft.name,
      editLinked() {
        const name = lock.current;
        if (!name || !mayWrite) return;
        lock.current = null;
        keepTabDraft(org, site, { name, by: "edit" });
        setLinked((l) => l && { ...l, editing: true });
        restoreEdits(name);
      },
      async leaveLinked() {
        if (!linked) return;
        const my = ++intent.current;
        await settle();
        const list = (drafts ?? []).filter((d) => d.name !== linked.draft.name);
        // The one used last can be another person's that they picked: not theirs.
        const own = usualDraft(list.filter((d) => isOwnDraft(d, me)), { stored: storedDraft(org, site), me, canWrite: true });
        const open = async (d: DraftResource) => {
          if (await personOpens(my, d, { left: linked.draft })) setLeftLinked((n) => n + 1);
        };
        if (own) return open(await client.getDraft(own.name));
        await creatingDraft(async () => {
          const res = await client.createDraft(nextDraftName(prefix));
          setDrafts([...(drafts ?? []), res]);
          nameNew(res.name, drafts ?? []);
          await open(res);
        });
      },
      leftFrom,
      async backToLinked() {
        if (!leftFrom) return;
        const my = ++intent.current;
        await settle();
        if (await personOpens(my, await client.getDraft(leftFrom.name), { link: { draft: leftFrom, editing: false, canEdit: mayWrite } })) setLeftLinked((n) => n + 1);
      },
      drafts,
      isMine: (d) => isOwnDraft(d, me),
      wasIn,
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
      onSaveCall(listener) {
        saveCallListeners.current.add(listener);
        return () => void saveCallListeners.current.delete(listener);
      },
      error,
      selectDraft(name) {
        const my = ++intent.current;
        // Another draft only once this one's edits are saved: they would be lost, or saved into the other draft.
        void settle().then(
          () =>
            client.getDraft(name).then(async (d) => {
              const same = name === draftRef.current;
              if (!(await personOpens(my, d))) return;
              // Picked by hand, the draft that a link opened is one like any other.
              if (same) restoreEdits(name);
              // The person's pick is the draft used last, also the host's draft (already open: no new draft name).
              hostOpened.current = null;
              writeStored(storeKey(org, site), name);
              keepTabDraft(org, site, { name, by: "pick" });
            }).catch((e) => (e instanceof NotSavedError ? setSave({ kind: "error", message: e.message }) : setError(String(e)))),
          (e) => setSave({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
        );
      },
      draftFailed: draftStatus === "none" ? draftFailed : null,
      async ensureDraft({ auto = false } = {}) {
        if (!mayWrite) return; // view only: no draft of one's own
        if (creatingRef.current) return creatingRef.current; // one creation at a time, also from two sections
        if (!picked || draft || drafts === null) return;
        if (auto && draftFailed) return; // the effects that ask for a draft run again after each failure
        const list = drafts;
        const my = ++intent.current;
        const at = place.current;
        setDraftFailed(null);
        await creatingDraft(async () => {
          // One name until it is there, also for "Try again": a try whose answer was lost made that draft, not one more.
          const of = `${org}/${site}`;
          if (newName.current?.at !== of) newName.current = { at: of, name: nextDraftName(prefix) };
          const { name } = newName.current;
          let res: DraftResource | null = null;
          for (let i = 0; !res; i++) {
            try {
              res = await client.createDraft(name);
            } catch (e) {
              const wait = DRAFT_TRY_WAITS[i];
              const refused = e instanceof CmsError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
              if (place.current !== at) return;
              if (refused || wait === undefined) {
                setDraftFailed(e instanceof Error ? e.message : String(e));
                throw e;
              }
              await new Promise((r) => setTimeout(r, wait));
              // The person opened another draft, or left the site.
              if (place.current !== at || intent.current !== my) return;
            }
          }
          newName.current = null;
          if (place.current !== at) return;
          setDrafts([...list, res]);
          nameNew(res.name, list);
          await personOpens(my, res);
        });
      },
      async newDraft() {
        const my = ++intent.current;
        await settle();
        const list = drafts ?? [];
        await creatingDraft(async () => {
          const res = await client.createDraft(nextDraftName(prefix));
          setDrafts([...list.filter((d) => d.name !== res.name), res]);
          nameNew(res.name, list);
          await personOpens(my, res);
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
        /** What waits to be saved goes with the draft, once it is deleted; also what is typed until another one opens. */
        const forget = () => {
          if (draftRef.current !== name) return;
          leaveField();
          if (timer.current) clearTimeout(timer.current);
          pending.current.clear();
          conflictsRef.current = {};
          setConflicts({});
          clearJournal(org, site, name);
        };
        // No save goes out beside the delete.
        if (open) {
          if (timer.current) clearTimeout(timer.current);
          deleting.current = name;
          await inflight.current?.catch(() => {});
        }
        try {
          await client.deleteDraft(name);
        } catch (e) {
          if (deleting.current === name) deleting.current = null;
          if (open && draftRef.current === name && pending.current.size) void flush().catch(() => {});
          throw e;
        }
        if (open) forget();
        try {
          const list = (drafts ?? []).filter((d) => d.name !== name);
          setDrafts(list);
          // The label goes with the row.
          setLabels((ls) => ls.filter((l) => l.branch !== name));
          if (!open) return;
          const my = ++intent.current;
          const mine = list.filter((d) => opensByItself(d, me)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          if (mine[0]) {
            const next = await client.getDraft(mine[0].name);
            forget();
            await personOpens(my, next);
            return;
          }
          await creatingDraft(async () => {
            const res = await client.createDraft(nextDraftName(prefix));
            setDrafts([...list, res]);
            nameNew(res.name, list);
            forget();
            await personOpens(my, res);
          });
        } finally {
          if (deleting.current === name) deleting.current = null;
        }
      },
      load,
      edit,
      async put(name, body) {
        // View only: the server refuses it too.
        if (!canWrite) throw new Error("This person may only read the draft that is open.");
        if (draftName !== draftRef.current) throw new Error("Another draft is open now.");
        show(name, body, undefined, true);
        pending.current.set(name, body);
        touch();
        writeJournal();
        await flush();
        if (conflictsRef.current[name]) return "conflict";
        // Still waiting or in flight after the flush: the save did not land.
        if (pending.current.has(name) || sending.current.has(name)) {
          const end = saveEnd.current;
          return { notSaved: end.outcome === "error" && end.error instanceof Error ? end.error.message : "the save did not finish" };
        }
        return "saved";
      },
      editsWaiting: (name) => pending.current.has(name) || sending.current.has(name) || !!conflictsRef.current[name],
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
        // It is deleted. A read that fails now is not a delete that failed: the index says what this tab knows.
        await refresh().catch(() => setIndex((cur) => cur && { ...cur, draft: { ...cur.draft, [name]: { operation: "delete", version: "", editor: null } } }));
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
        client.getDraft(d).then((r) => draftRef.current === d && setDraft(r), () => {});
      },
      async publish(message) {
        const d = draftRef.current;
        if (!d) return { revision: null, purgeFailed: false, timing: {} };
        const t0 = performance.now();
        // Never a publish without the edits on screen: they are saved first, or it stops.
        await settle();
        const t1 = performance.now();
        const seen: { timing?: string | null } = {};
        let r: Awaited<ReturnType<CmsClient["publish"]>>;
        try {
          r = await client.publish(d, message, seen);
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
        const timing: EditorFlowProps = { settle_ms: Math.round(t1 - t0), publish_ms: Math.round(performance.now() - t1), ...saveTiming(seen.timing) };
        if (r.result === "published") releasesChanged();
        // The draft's changes after the publish: read in the background (one more round trip the person need not wait
        // for; the dialog shows the result, not the list). News waits for it (`refreshing`).
        void refresh().catch(() => {});
        // A publish that put the whole draft live: the pointer this read brings is live over an empty draft, what the
        // preview already shows, so it keeps its page (recorded before the address moves). Not after `up-to-date` (the
        // pointer does not move) nor when a save landed during the publish (`draftEmptied` false: the frame does not
        // show it). Another draft opened meanwhile: its own read is the one to show.
        ownPublishPointerRef.current = null;
        const emptied = r.result === "published" && r.draftEmptied === true;
        client.getDraft(d).then(
          (row) => {
            if (draftRef.current !== d) return;
            const pointer = row.previewUrl ? URL.canParse(row.previewUrl) && new URL(row.previewUrl).searchParams.get("__draft") : null;
            if (emptied && pointer) ownPublishPointerRef.current = { pointer, at: Date.now() };
            setDraft(row);
          },
          () => {},
        );
        return { revision: r.result === "published" ? r.revision : null, purgeFailed: r.purge?.ok === false, timing };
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
        client.getDraft(d).then((r) => draftRef.current === d && setDraft(r), () => {});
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
      room,
      relay,
      savedVersion: heldVersion,
      stale,
      openedAt: (name) => openedAt.current.get(name) ?? null,
      needsChoice: (name) => stale[name]?.kind === "live" || pending.current.has(name) || sending.current.has(name),
      async staleVersions(name) {
        const d = draftRef.current;
        const shown = held.current.get(name)?.body;
        if (!d) return { from: shown, to: shown, exact: true };
        if (stale[name]?.kind !== "live") return { from: shown, to: (await client.blocks(d, [name])).blocks[name], exact: true };
        const start = liveStart.current.get(name);
        const exact = start?.body !== undefined;
        return { from: exact ? start!.body : shown, to: (await client.changesGet(d, [name])).entries[name]?.before ?? undefined, exact };
      },
      async compareStale(name) {
        // The save first: refused, it asks the question itself (saveNow).
        if (timer.current) clearTimeout(timer.current);
        await flush();
        const d = draftRef.current;
        const s = stale[name];
        if (!d || s?.kind !== "live" || conflictsRef.current[name]) return;
        // The question a publish would ask (publish_conflict), now.
        const e = (await client.changesGet(d, [name])).entries[name];
        if (draftRef.current !== d || !e?.version) return;
        const [mine, theirs] = [e.after ?? undefined, e.before ?? undefined];
        const start = liveStart.current.get(name);
        held.current.set(name, { body: theirs, guard: e.version, live: e.baseVersion });
        conflictsRef.current = {
          ...conflictsRef.current,
          [name]: { name, mine, theirs, differences: differences(mine, theirs), ...(start?.body !== undefined ? { base: start.body } : {}), ...(s.by && s.at ? { published: { userId: s.by, at: s.at } } : {}), editor: null, again: false, live: e.baseVersion, publish: true },
        };
        setConflicts(conflictsRef.current);
      },
      async updatePage() {
        await refresh();
        const d = draftRef.current;
        // Deleted elsewhere: the index can still list it (live's), so the body goes here.
        const gone = Object.keys(stale).filter((k) => stale[k]!.kind === "copy" && stale[k]!.version === null && !pending.current.has(k) && !sending.current.has(k));
        for (const k of gone) held.current.delete(k);
        if (gone.length) setBlocks((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !gone.includes(k))));
        touch();
        // The preview follows the draft's pointer of now.
        if (d) client.getDraft(d).then((r) => draftRef.current === d && setDraft(r), () => {});
      },
      unsaved,
      releasesTick,
      releasesChanged,
      ownPublishPointer: () => ownPublishPointerRef.current,
      previewOf(path) {
        if (!draft?.previewUrl) return null;
        const u = new URL(draft.previewUrl);
        // The address gets the draft's read grant: never on another site (`//host`, `/\\host`, a full address).
        let p: URL;
        try {
          p = new URL(path || "/", u.origin); // not URL.canParse: Safari 16 has none
        } catch {
          return null;
        }
        if (p.origin !== u.origin) return null;
        p.searchParams.set("__draft", u.searchParams.get("__draft") ?? "");
        return p.toString();
      },
      previewFromSettings,
      productionUrl,
    }),
    [previewFromSettings, productionUrl, client, org, site, personOpens, mayWrite, canWrite, linked, linkGone, leftLinked, leftFrom, indexOf, drafts, wasIn, draft, meta, schemaRead, index, blocks, changes, save, previewCycle, error, load, edit, flush, settle, refresh, prefix, me, picked, draftStatus, draftFailed, creatingDraft, releasesTick, releasesChanged, labels, takeLabel, nameNew, conflicts, unsaved, unsavedTick, stale, room, relay],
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
