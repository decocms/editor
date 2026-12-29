// The draft that the MCP host tells the editor to open: `project.draft` in its context, next to `project.org` and
// `project.site`. deco Studio sets it to the draft of a coding session (its preview address is the session's sandbox)
// after it made that draft with `create_draft` and `update_draft`. The store opens it (web/editor/store.tsx), only on
// the site that the host names.
import { useSyncExternalStore } from "react";
import { DRAFT_NAME } from "../src/cms/names";

/** A draft that the host names, with the org and site (slugs) it belongs to. */
export interface HostDraft {
  org: string;
  site: string;
  draft: string;
}

/**
 * The draft that a host context names, whole or a change: the draft with its org and site, null (no draft, or a value
 * the editor does not accept), or undefined (a change without `project`, which keeps the draft as it is). A change
 * replaces `project` whole (the App SDK merges a change one key deep), so a `project` without `draft` means the draft
 * went away.
 */
export function hostDraftOf(ctx: unknown): HostDraft | null | undefined {
  if (!ctx || typeof ctx !== "object" || !("project" in ctx)) return undefined;
  const project = (ctx as { project?: unknown }).project;
  const { org, site, draft } = (project && typeof project === "object" ? project : {}) as { org?: unknown; site?: unknown; draft?: unknown };
  if (draft === undefined || draft === null) return null;
  if (typeof draft !== "string" || !DRAFT_NAME.test(draft)) {
    console.warn("deco Editor: the host's project.draft is not a draft name; the editor ignores it.", draft);
    return null;
  }
  if (typeof org !== "string" || !org || typeof site !== "string" || !site) {
    console.warn("deco Editor: the host's project.draft comes without project.org and project.site; the editor ignores it.", draft);
    return null;
  }
  return { org, site, draft };
}

/** The host's draft name for the open site: null when the host names none, or names a draft of another site. */
export function hostDraftFor(host: HostDraft | null, org: string, site: string): string | null {
  return host && host.org === org && host.site === site ? host.draft : null;
}

let current: HostDraft | null = null;
const listeners = new Set<() => void>();

export const getHostDraft = (): HostDraft | null => current;

const same = (a: HostDraft | null, b: HostDraft | null) => a === b || (!!a && !!b && a.org === b.org && a.site === b.site && a.draft === b.draft);

/** Takes the host's context, whole or a change (the App SDK's `onhostcontextchanged`). */
export function followHostDraft(ctx: unknown): void {
  const next = hostDraftOf(ctx);
  if (next === undefined || same(next, current)) return;
  current = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The host's draft, and a new render when it changes. */
export function useHostDraft(): HostDraft | null {
  return useSyncExternalStore(subscribe, getHostDraft, getHostDraft);
}
