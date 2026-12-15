/**
 * The hosted Deco CMS delivery bucket: an R2 bucket served read-only at
 * `https://delivery.decocms.com`, written by Studio through R2's S3 API.
 *
 *   sites/<site>/blocks/<hash>.json              one block body (immutable)
 *   sites/<site>/revisions/<id>/index.json       { revision, sequence, blocks }
 *   sites/<site>/revisions/<id>/meta.json        { previous, draft?, reapplyOf?, author, via, message, publishedAt }
 *   sites/<site>/latest.json                     the live index + previewHosts
 *   sites/<site>/drafts/<slug>/index.json        { names }
 *   sites/<site>/drafts/<slug>/<name>.json       one draft file per block name
 *   sites/<site>/schema.json                     the schema the last `deco schema push` sent
 *   sites/<site>/draft-schemas/<slug>.json       a draft's own schema (`deco schema push --draft`)
 *
 * Keys are only ever built here, from a validated site slug, block hash,
 * revision id, draft slug or block name, so no caller can address anything
 * outside its site's prefix. Every key starts with the `DELIVERY_KEY_PREFIX`
 * setting (test-only, empty in production).
 */

import { blockFileName, isBlockFileName } from "@decocms/blocks-npm/protocol";
import { isValidSiteSlug } from "./shared";
import { isRevisionId } from "./revision-id";

export const DELIVERY_ORIGIN = "https://delivery.decocms.com";

/** 16 random bytes, base64url without padding. */
const DRAFT_SLUG_RE = /^[A-Za-z0-9_-]{22}$/;

/** A block hash: `blockVersion`, 22 base64url characters. */
const BLOCK_HASH_RE = /^[A-Za-z0-9_-]{22}$/;

/**
 * The edge holds latest.json up to 1 h (purged after every write); browsers
 * and servers revalidate on every read, so no unchecked stale pointer is used.
 */
export const CACHE_LATEST = "public, max-age=0, s-maxage=3600, must-revalidate";
export const CACHE_REVISION = "public, max-age=31536000, immutable";
/** A block object never changes: its key is its content's hash. */
export const CACHE_BLOCK = "public, max-age=31536000, immutable";
export const CACHE_DRAFT = "no-cache, max-age=0, must-revalidate";
/**
 * The schema is replaced by every deploy's `deco schema push`; Studio reads
 * it from the bucket with a conditional GET, and any other reader revalidates.
 */
export const CACHE_SCHEMA = "no-cache, max-age=0, must-revalidate";

/** The test-only key prefix (`DELIVERY_KEY_PREFIX`), `""` in production. */
function keyPrefix(): string {
  // deco Editor: production has no prefix (Studio's DELIVERY_KEY_PREFIX is test-only).
  return "";
}

function siteKey(site: string): string {
  if (!isValidSiteSlug(site)) throw new Error(`invalid site id: ${site}`);
  return `${keyPrefix()}sites/${site}`;
}

function revisionFolder(site: string, id: string): string {
  if (!isRevisionId(id)) throw new Error(`invalid revision: ${id}`);
  return `${siteKey(site)}/revisions/${id}/`;
}

function draftFolder(site: string, slug: string): string {
  if (!DRAFT_SLUG_RE.test(slug)) throw new Error("invalid draft slug");
  return `${siteKey(site)}/drafts/${slug}/`;
}

/**
 * A block's draft file name: `blockFileName(name)`, except that the block
 * named `index` is `%69ndex.json`, so it can't be the draft index.
 * `blockNameFromFile` (one decode) gives the name back either way.
 */
export function draftFileName(name: string): string {
  const file = name === "index" ? "%69ndex.json" : blockFileName(name);
  if (name.length === 0 || !isBlockFileName(file)) {
    throw new Error(`invalid block name: ${JSON.stringify(name)}`);
  }
  return file;
}

export const deliveryKeys = {
  latest: (site: string) => `${siteKey(site)}/latest.json`,
  /** The schema the last `deco schema push` sent: `schema.json`. */
  schema: (site: string) => `${siteKey(site)}/schema.json`,
  /** A draft's own schema (`deco schema push --draft`, deco Editor addition): read instead of the site's. */
  draftSchema: (site: string, slug: string) => `${siteKey(site)}/draft-schemas/${slug}.json`,
  /** A block body by its hash (immutable): `blocks/<hash>.json`. */
  block: (site: string, hash: string) => {
    if (!BLOCK_HASH_RE.test(hash)) throw new Error("invalid block hash");
    return `${siteKey(site)}/blocks/${hash}.json`;
  },
  revisions: (site: string) => `${siteKey(site)}/revisions/`,
  /** A revision's index (immutable): `revisions/<id>/index.json`. */
  revisionIndex: (site: string, id: string) =>
    `${revisionFolder(site, id)}index.json`,
  /** A revision's meta (immutable): `revisions/<id>/meta.json`. */
  revisionMeta: (site: string, id: string) =>
    `${revisionFolder(site, id)}meta.json`,
  /** The names a draft holds: `drafts/<slug>/index.json`. */
  draftIndex: (site: string, slug: string) =>
    `${draftFolder(site, slug)}index.json`,
  /** One block's draft file: `drafts/<slug>/<draftFileName(name)>`. */
  draftFile: (site: string, slug: string, name: string) =>
    `${draftFolder(site, slug)}${draftFileName(name)}`,
};

/** A new draft slug: unguessable, since holding its URL is the read grant. */
export function newDraftSlug(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
    "base64url",
  );
}

/** An ETag without its quotes (and weak prefix), as the draft pointer carries it. */
export function bareEtag(etag: string | null | undefined): string | null {
  if (!etag) return null;
  return etag.replace(/^W\//, "").replace(/^"|"$/g, "");
}

export interface StoredObject {
  text: string;
  etag: string | null;
}

/** A conditional read's answer when the object still has the ETag sent. */
export interface NotModified {
  notModified: true;
}

export interface GetOptions {
  /** Answer {@link NotModified} while the object's ETag is this one. */
  ifNoneMatch?: string | null;
}

/** {@link DeliveryStore.get}, with its conditional form. */
export interface DeliveryGet {
  (key: string): Promise<StoredObject | null>;
  (
    key: string,
    options: GetOptions,
  ): Promise<StoredObject | NotModified | null>;
}

/**
 * A write that lands only while the object is as the writer last read it:
 * still at `ifMatch` (its ETag), or, with `ifNoneMatch: "*"`, still absent.
 */
export type PutCondition = { ifMatch: string } | { ifNoneMatch: "*" };

/**
 * A conditional write found the object changed since it was read (S3 412
 * `PreconditionFailed`, or 409 `ConditionalRequestConflict` while another
 * write of it lands): nothing was written; read it again and retry.
 */
export class ObjectChangedError extends Error {
  constructor(key: string) {
    super(`${key} changed while it was being written`);
    this.name = "ObjectChangedError";
  }
}

/**
 * R2 couldn't answer a write or read now: a 429, a 5xx, a network error or
 * a timeout. On a conditional PUT this is never a lost race and never a
 * success (contract §2.6): the caller answers Unavailable and nothing is
 * retried here.
 */
export class DeliveryUnavailableError extends Error {
  constructor(key: string, cause: unknown) {
    super(
      `${key}: the delivery bucket is unavailable (${
        cause instanceof Error ? cause.message : String(cause)
      })`,
    );
    this.name = "DeliveryUnavailableError";
  }
}

/** One page of a delimiter listing: the common prefixes ("folders"). */
export interface ListPage {
  prefixes: string[];
  /** The continuation token of the next page, or null on the last one. */
  nextToken: string | null;
}

/** The object operations the hosted features need. */
export interface DeliveryStore {
  putJson(
    key: string,
    value: unknown,
    cacheControl: string,
    /** Write only if the object is still as read; else {@link ObjectChangedError}. */
    condition?: PutCondition,
  ): Promise<{ etag: string | null }>;
  /** Writes an already serialized JSON text as is (an index, a block body). */
  putText(
    key: string,
    text: string,
    cacheControl: string,
    condition?: PutCondition,
  ): Promise<{ etag: string | null }>;
  /**
   * The object, or null when there is none; with `ifNoneMatch`, `{
   * notModified: true }` while the object still has that ETag.
   */
  get: DeliveryGet;
  delete(key: string): Promise<void>;
  /**
   * One page of the "folders" right under `prefix` (a delimiter listing,
   * ascending key order). `maxKeys` caps folders and plain objects together,
   * as S3 does, so a page can hold fewer than `maxKeys` folders. `startAfter`
   * (a full key) starts the listing past it; a continuation token wins over it.
   */
  listPage(
    prefix: string,
    options: {
      delimiter: "/";
      maxKeys: number;
      continuationToken?: string | null;
      startAfter?: string | null;
    },
  ): Promise<ListPage>;
}

/**
 * How long one conditional PUT of a draft object may wait before it is given
 * up as Unavailable (Studio's S3 store; the R2 binding store in
 * `src/cms/r2-store.ts` applies the same rule to draft keys only).
 */
export const CONDITIONAL_PUT_TIMEOUT_MS = 15_000;

/** A draft object's key (its slug is the read grant, hidden in logs). */
export const DRAFT_KEY_RE = /\/drafts\/[A-Za-z0-9_-]{22}\//;

/**
 * A draft's pointer target without scheme or version
 * (`delivery.decocms.com/sites/<site>/drafts/<slug>/index.json`), the form
 * the SDK's `?__draft=<pointer>@<version>` carries.
 */
export function draftPointerTarget(site: string, slug: string): string {
  const origin = new URL(DELIVERY_ORIGIN);
  return `${origin.host}/${deliveryKeys.draftIndex(site, slug)}`;
}
