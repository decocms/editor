// The place of the open form: its scroll position, open groups and trail. They stay when the block is read again (someone
// else changed it) and when the person comes back from a list item.
import { togglePath, type ObjectFieldExpansionStore } from "@/components/sections-editor/object-field-expansion";
import type { Crumb } from "@/components/sections-editor/schema-form-breadcrumb";
import { ScrollArea } from "@decocms/ui/components/scroll-area.tsx";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FormCrumbs, FormPlace } from "./schema-form";
import { useEditor, type Loaded } from "./store";
import { ViewOnlyNotice } from "./draft-bar";

export interface HeldBlock {
  /** The block; while it is read again, as it was (not to edit: see `reading`). Undefined until the first read. */
  block: Loaded | undefined;
  /** The store dropped the block (someone else changed it) and its new body is on the way. */
  reading: boolean;
  /** How many times it was read again. A key: the fields that keep a text of their own (rich text) start from the new body. */
  reads: number;
}

/** Loads a block and holds what it shows while the store reads it again, so the panel around its form stays. */
export function useHeldBlock(name: string): HeldBlock {
  const ed = useEditor();
  const loaded = ed.blocks[name];
  const held = useRef<{ name: string; block: Loaded | undefined; reading: boolean; reads: number } | null>(null);
  const [failed, setFailed] = useState(false);
  if (held.current?.name !== name) held.current = { name, block: undefined, reading: false, reads: 0 };
  const h = held.current;
  if (loaded) {
    if (h.reading) h.reads++;
    h.block = loaded;
    h.reading = false;
  } else if (h.block) h.reading = true;
  useEffect(() => {
    setFailed(false);
    // A failed read shows the loading state, not an old body that nobody can edit.
    if (!loaded) void ed.load([name]).catch(() => setFailed(true));
  }, [name, !loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  // A merge with someone else's change moves `rev`: the form starts again from the merged body too.
  return { block: h.reading && failed ? undefined : h.block, reading: h.reading, reads: h.reads + (h.block?.rev ?? 0) };
}

/**
 * The scroll area around a form. Key it by what the form edits; `reads` makes only the form again. `block`: the block
 * the form edits, for the store (a field with the focus there is an edit: stale.ts `editingInForm`).
 */
export function FormPanel({ block, reads, children }: { block: string; reads: number; children: ReactNode }) {
  const shared = useContext(FormCrumbs);
  const [own, setOwn] = useState<Crumb[]>([]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const place = useMemo(() => {
    const expansion: ObjectFieldExpansionStore = { isExpanded: (path) => open.has(path), toggle: (path) => setOpen((o) => togglePath(o, path)) };
    return { crumbs: own, setCrumbs: setOwn, expansion };
  }, [own, open]);
  const depth = (shared?.crumbs ?? own).length;
  const canWrite = useEditor().canWrite;

  const viewport = useRef<HTMLDivElement>(null);
  /** The scroll position on screen. From its events: the DOM's own can already be cut to a shorter form. */
  const at = useRef(0);
  /** Where each outer level of the trail was when a deeper one opened. */
  const outer = useRef<number[]>([]);
  const last = useRef({ depth, reads });
  // The field with the focus when the form starts again: it gets it back, with its caret (no key typed is lost). A rich
  // text (contenteditable) has no selectionStart: its caret is kept as a count of characters from its start.
  const focused = useRef<{ id: string; start: number | null; end: number | null; editable: boolean } | null>(null);
  if (last.current.reads !== reads && typeof document !== "undefined") {
    const el = document.activeElement as HTMLInputElement | null;
    focused.current = el?.id && viewport.current?.contains(el) ? (el.isContentEditable ? { id: el.id, ...textCaret(el), editable: true } : { id: el.id, start: el.selectionStart ?? null, end: el.selectionEnd ?? null, editable: false }) : null;
  }
  useLayoutEffect(() => {
    const f = focused.current;
    focused.current = null;
    if (!f) return;
    let frame = 0;
    let tries = 0;
    const restore = () => {
      const el = document.getElementById(f.id) as HTMLInputElement | null;
      // The rich text editor draws its text a frame later: it is tried again for a few frames.
      if (!el || !viewport.current?.contains(el)) {
        if (++tries < 10) frame = requestAnimationFrame(restore);
        return;
      }
      el.focus({ preventScroll: true });
      try {
        if (f.editable) setTextCaret(el, f.start, f.end);
        else if (f.start !== null) el.setSelectionRange(f.start, f.end ?? f.start);
      } catch {}
    };
    restore();
    return () => cancelAnimationFrame(frame);
  }, [reads]);
  useLayoutEffect(() => {
    const from = last.current;
    if (from.depth === depth && from.reads === reads) return;
    last.current = { depth, reads };
    let to = at.current;
    if (depth > from.depth) {
      // A list item opens at its top.
      outer.current = outer.current.slice(0, from.depth);
      outer.current[from.depth] = at.current;
      to = 0;
    } else if (depth < from.depth) {
      to = outer.current[depth] ?? 0;
      outer.current = outer.current.slice(0, depth);
    }
    const go = () => viewport.current && (viewport.current.scrollTop = to);
    go();
    at.current = to;
    // Again when the fields that size themselves after their first paint are there.
    const frame = requestAnimationFrame(go);
    return () => cancelAnimationFrame(frame);
  }, [depth, reads]);

  return (
    <FormPlace.Provider value={place}>
      <ScrollArea
        data-fs-editor-form=""
        viewportRef={viewport}
        onScrollCapture={(e) => {
          if (e.target === viewport.current) at.current = viewport.current.scrollTop;
        }}
        className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block"
      >
        <div className="min-w-0 max-w-full overflow-x-hidden px-6 py-4">
          <div key={reads} className="mx-auto max-w-2xl" data-form-block={block}>
            {/* View only (no editor:draft.write): the browser disables every field and button of the form. */}
            <fieldset disabled={!canWrite} className="contents" data-view-only={canWrite ? undefined : ""}>
              {!canWrite && <ViewOnlyNotice className="mb-3" />}
              {children}
            </fieldset>
          </div>
        </div>
      </ScrollArea>
    </FormPlace.Provider>
  );
}

/** The selection in a contenteditable, as characters from its start. */
function textCaret(el: HTMLElement): { start: number | null; end: number | null } {
  const sel = getSelection();
  if (!sel?.rangeCount || !el.contains(sel.anchorNode)) return { start: null, end: null };
  const at = (node: Node, offset: number) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    r.setEnd(node, offset);
    return r.toString().length;
  };
  const r = sel.getRangeAt(0);
  return { start: at(r.startContainer, r.startOffset), end: at(r.endContainer, r.endOffset) };
}

/** Puts a contenteditable's selection at these characters from its start (the end when the text is shorter). */
function setTextCaret(el: HTMLElement, start: number | null, end: number | null) {
  if (start === null) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const place = (want: number): [Node, number] => {
    walker.currentNode = el;
    let left = want;
    let last: Text | null = null;
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      if (left <= n.length) return [n, left];
      left -= n.length;
      last = n;
    }
    return last ? [last, last.length] : [el, el.childNodes.length];
  };
  const r = document.createRange();
  r.setStart(...place(start));
  r.setEnd(...place(end ?? start));
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}
