// SHIM (deco Editor): stands in for `@decocms/blocks/protocol`, only what the vendored Studio code imports; see
// web/studio/README.md. `spellingKey` follows @decocms/blocks' keys.ts: a block name's fully decoded file stem.
export type { Change } from "../../editor/cms";

/** The name two spellings of one block share: the file name (`encodeURIComponent(name)`) decoded until it settles. */
export function spellingKey(name: string): string {
  let out = encodeURIComponent(name);
  while (out.includes("%")) {
    let next: string;
    try {
      next = decodeURIComponent(out);
    } catch {
      break;
    }
    if (next === out) break;
    out = next;
  }
  return out;
}
