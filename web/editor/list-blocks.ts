// The bodies that the sections list needs. A row's "Missing a required field" warning reads the section itself, and for a
// shared block the index has only its type. The list loads those blocks in the background, after it is on screen.
import { isIndexStub } from "@/cms/block-body";
import type { LiveMeta } from "@/components/sections-editor/resolve-schema";
import { unloadedSectionBlock } from "@/components/sections-editor/section-required-status";
import type { RawSection } from "@/components/sections-editor/section-types";
import { useEffect, useReducer, useRef } from "react";
import type { ContentIndex } from "./cms";
import { useEditor } from "./store";

/** The list stops when the bodies that it loaded reach this size (their JSON, not compressed). The rows that are left
 * have no warning until their section opens. The index has no sizes, so a batch is measured only after it arrives: the
 * most that a page can cost is this plus one batch, and one very large block costs its whole size. */
export const LIST_BYTES = 512 * 1024;
/** Blocks in one request. Small, because the size is checked between requests. */
export const LIST_BATCH = 10;

export interface ListLoad {
  /** The blocks asked for and not here, each with the index version it was asked at. */
  asked: Map<string, string>;
  /** The size of each body that this list loaded. */
  bytes: Map<string, number>;
  loading: boolean;
}
export const newListLoad = (): ListLoad => ({ asked: new Map(), bytes: new Map(), loading: false });

/**
 * Asks, in one `load`, for the next blocks that the rows need. Call it again when the returned promise ends (it never
 * rejects): for the next batch, or for the block that a loaded one points to. `null` when there is nothing to ask for.
 * A block is asked for once per version, so one that fails or does not exist is not asked for again, and one that was
 * dropped (someone else saved it) is.
 */
export function loadListBlocks(
  rows: readonly RawSection[],
  decofile: Record<string, unknown>,
  meta: LiveMeta,
  entries: ContentIndex["entries"],
  state: ListLoad,
  load: (names: string[]) => Promise<void>,
): Promise<void> | null {
  const { asked, bytes } = state;
  for (const n of asked.keys()) {
    if (isIndexStub(decofile[n])) continue;
    asked.delete(n);
    bytes.set(n, JSON.stringify(decofile[n] ?? null).length);
  }
  for (const n of bytes.keys()) if (isIndexStub(decofile[n])) bytes.delete(n);
  if (state.loading || [...bytes.values()].reduce((a, b) => a + b, 0) >= LIST_BYTES) return null;
  const version = (n: string) => entries[n]?.version ?? "";
  const needed = new Set(rows.map((r) => unloadedSectionBlock(r, decofile, meta)).filter((n) => n !== null));
  const ask = [...needed].filter((n) => asked.get(n) !== version(n)).slice(0, LIST_BATCH);
  if (ask.length === 0) return null;
  for (const n of ask) asked.set(n, version(n));
  state.loading = true;
  // Silent: without the body, the row shows no warning. Its own screen loads it again when it opens.
  return load(ask)
    .catch(() => {})
    .then(() => void (state.loading = false));
}

/** Loads what the list of `rows` needs. `decofile` has index stubs (`decofileWithStubs`). */
export function useListBlocks(rows: readonly RawSection[] | null, decofile: Record<string, unknown>): void {
  const ed = useEditor();
  const state = useRef<ListLoad | null>(null);
  const [ended, end] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (rows && ed.meta && ed.index) void loadListBlocks(rows, decofile, ed.meta, ed.index.entries, (state.current ??= newListLoad()), ed.load)?.then(end);
  }, [rows, decofile, ed.meta, ed.index, ed.load, ended]);
}
