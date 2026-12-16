// The site's blocks as one object, for Studio's form code (its decofile), that keeps its identity while the open block is
// edited. Without this, each key made a new object and every field of the form was drawn again.
import { useMemo, useRef } from "react";
import { decofileWithStubs } from "./cms";
import { useEditor } from "./store";

type Obj = Record<string, unknown>;

/**
 * The blocks `names`: loaded bodies, and for the rest an index stub (`stubs`, see `decofileWithStubs`) or only the type.
 * A new object when any of them changes, except `own`, the block being edited: its entry always reads the current body,
 * but a change of it alone does not draw again what uses the object. The form gets that body as its value.
 */
export function useDecofile(names: string[], own: string | null, stubs: boolean): Obj {
  const { blocks, index } = useEditor();
  const ownBody = useRef<unknown>(undefined);
  ownBody.current = own === null ? undefined : blocks[own]?.body;
  const last = useRef<{ own: string | null; names: string[]; parts: unknown[]; out: Obj } | null>(null);
  return useMemo(() => {
    const live = own !== null && ownBody.current !== undefined ? own : null;
    // What each entry is made of. The store keeps these objects until they change.
    const parts = names.map((n) => (n === live ? null : blocks[n]?.body !== undefined ? blocks[n].body : index?.entries[n]?.meta));
    const was = last.current;
    if (was && was.own === live && was.names.length === names.length && names.every((n, i) => n === was.names[i] && parts[i] === was.parts[i])) return was.out;
    let out: Obj;
    if (stubs) out = decofileWithStubs(names, blocks, index);
    else {
      out = {};
      for (const n of names) out[n] = blocks[n]?.body ?? { __resolveType: index?.entries[n]?.meta?.type };
    }
    if (live !== null && live in out) Object.defineProperty(out, live, { enumerable: true, configurable: true, get: () => ownBody.current });
    last.current = { own: live, names, parts, out };
    return out;
  }, [names, own, stubs, blocks, index]);
}
