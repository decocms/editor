/**
 * How a v8 schema reads.
 *
 * - A schema is a v8-shaped one when its content says so ({@link
 *   isV8Schema}): `deco schema` writes a top-level `"blocksMajor": 8` into
 *   `.deco/schema.gen.json`, and only that strict value counts. It only tells
 *   the editor's forms how to read the schema they were given (v8 or v7
 *   names); it never decides whether a project is v8, in any editor mode.
 *
 * deco Editor: Studio's `isBlocksV8Project` (the project's "Blocks v8 site"
 * switch) is left out on purpose; the editor never reads that switch.
 */

/** The Blocks major this Studio edits over the content protocol. */
export const BLOCKS_V8_MAJOR = 8;

/** Whether a parsed schema is v8-shaped (`"blocksMajor": 8`): how its forms read, never whether the project is v8. */
export function isV8Schema(schema: unknown): boolean {
  return (
    typeof schema === "object" &&
    schema !== null &&
    !Array.isArray(schema) &&
    (schema as { blocksMajor?: unknown }).blocksMajor === BLOCKS_V8_MAJOR
  );
}

/**
 * The version a hosted v8 draft gives a block it deletes (a tombstone): the
 * deleted block is in the draft, so a save guarded "must not exist in the
 * draft" (`ifMatch: null`) is refused, and one guarded by this version
 * passes. The same value as @decocms/blocks' `TOMBSTONE_VERSION` (protocol
 * 1.2), so a client shared with that protocol reads it the same way.
 */
export const DRAFT_TOMBSTONE_VERSION = "tombstone";

/**
 * What a refused hosted v8 save (a Conflict) carries besides the protocol's
 * `entries`: each refused block as the draft holds it now, so the editor
 * opens its reconcile flow without reading anything else. A block deleted
 * in the draft is `{ block: null, version: DRAFT_TOMBSTONE_VERSION }`; a
 * block the draft doesn't hold is `null` (main's copy shows: the editor
 * reads it).
 */
export interface DraftConflictBlocks {
  draft: Record<
    string,
    {
      block: unknown;
      version: string;
      /**
       * Who last changed the block in the draft, and when (Unix seconds),
       * from the same read as `block` and `version`; null when unknown.
       */
      editor: { userId: string; at: number } | null;
    } | null
  >;
}
