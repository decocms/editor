// The hosts of the drafts' own preview addresses in latest.json, changed without a publish. The site shows a draft only
// on a host of the live release's `previewHosts`, so a draft's new address works only once it is in that list.
//
// The same release stays live: only `previewHosts` and `sequence` change. `sequence` must go up, because the site's SDK
// (`@decocms/blocks`, remoteLoader.ts) ignores a latest.json whose `sequence` is not higher than the one it holds, its
// `previewHosts` included. The write has the same `If-Match` as a publish: it never goes over a release that it did not
// read, and a publish that loses to it starts again.
import { readLatestObject, writeLatest } from "./studio/cms-release";
import type { DeliveryPurge } from "./studio/delivery-purge";
import { type DeliveryStore, deliveryKeys, ObjectChangedError } from "./studio/delivery-store";
import { isHostPattern } from "./studio/preview-hosts";

/** Attempts on a lost race. A publish needs several requests before its write, so a few are enough. */
const ATTEMPTS = 5;

export type HostsSync =
  /** `open`: the site has no release, or one with no list, so it shows drafts on every host. Nothing is written. */
  { ok: true; state: "written" | "unchanged" | "open" } | { ok: false; error: string };

/**
 * Give latest.json the list that `next` makes from the live one. A site with no list keeps none: a first list would
 * refuse every host that it does not name. The purge also runs when nothing changed: to set an address again is the retry
 * of a purge that failed.
 */
export async function syncPreviewHosts(deps: { store: DeliveryStore; purge: DeliveryPurge; site: string }, next: (live: readonly string[]) => string[]): Promise<HostsSync> {
  const { store, purge, site } = deps;
  try {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const { release } = await readLatestObject(store, site);
      if (!release || !release.hostsListed) return { ok: true, state: "open" };
      const { latest, etag } = release;
      const hosts = next(latest.previewHosts);
      const same = hosts.length === latest.previewHosts.length && hosts.every((h) => latest.previewHosts.includes(h));
      if (!same) {
        try {
          await writeLatest(store, site, { ...latest, sequence: latest.sequence + 1, previewHosts: hosts }, etag);
        } catch (e) {
          if (e instanceof ObjectChangedError) continue;
          throw e;
        }
      }
      await purge.purge(deliveryKeys.latest(site));
      return { ok: true, state: same ? "unchanged" : "written" };
    }
    return { ok: false, error: "production moved, try again" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The live list with the drafts' hosts of now: `current` added, and the hosts that only a past draft address added
 * (`added`) removed, except the ones that the site's settings also name (`kept`). Every other entry stays.
 */
export function withDraftHosts(live: readonly string[], drafts: { current: readonly string[]; added: readonly string[] }, kept: readonly string[]): string[] {
  const stay = new Set([...drafts.current, ...kept]);
  const gone = new Set(drafts.added.filter((h) => !stay.has(h)));
  return [...new Set([...live.filter((h) => !gone.has(h)), ...drafts.current.filter(isHostPattern)])].sort();
}
