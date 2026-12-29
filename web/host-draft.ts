// The draft that the MCP host tells the editor to open: `project.draft` in its context, next to `project.org` and
// `project.site`. deco Studio sets it to the draft of a coding session (its preview address is the session's sandbox)
// after it made that draft with `create_draft` and `update_draft`. The store opens it (web/editor/store.tsx).
import { useSyncExternalStore } from "react";
import { DRAFT_NAME } from "../src/cms/names";

/**
 * The draft that a host context names, whole or a change: a valid name, null (no draft, or a name the editor does not
 * accept), or undefined (a change without `project`, which keeps the draft as it is). A change replaces `project`
 * whole (the App SDK merges a change one key deep), so a `project` without `draft` means the draft went away.
 */
export function hostDraftOf(ctx: unknown): string | null | undefined {
  if (!ctx || typeof ctx !== "object" || !("project" in ctx)) return undefined;
  const project = (ctx as { project?: unknown }).project;
  const draft = project && typeof project === "object" ? (project as { draft?: unknown }).draft : undefined;
  if (draft === undefined || draft === null) return null;
  if (typeof draft === "string" && DRAFT_NAME.test(draft)) return draft;
  console.warn("deco Editor: the host's project.draft is not a draft name; the editor ignores it.", draft);
  return null;
}

let current: string | null = null;
const listeners = new Set<() => void>();

export const getHostDraft = (): string | null => current;

/** Takes the host's context, whole or a change (the App SDK's `onhostcontextchanged`). */
export function followHostDraft(ctx: unknown): void {
  const next = hostDraftOf(ctx);
  if (next === undefined || next === current) return;
  current = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The host's draft, and a new render when it changes. */
export function useHostDraft(): string | null {
  return useSyncExternalStore(subscribe, getHostDraft, getHostDraft);
}
