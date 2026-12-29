// The panel of the open page in one lasting element. Wide screens show it beside the preview, a phone shows it in its
// pill: the element moves between the two, so a turned phone or a wider panel does not make the form again. A form made
// again loses its open item, its caret and, in a field that keeps its own text, what was typed.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePill } from "./pill";

interface Held {
  field: HTMLElement | null;
  selection: [number, number] | null;
  scrolls: Array<[Element, number]>;
}

/** What a move in the document takes from the element: its focus with the caret, and its scroll positions. */
function hold(home: HTMLElement): Held {
  const at = document.activeElement as HTMLInputElement | null;
  const field = at && home.contains(at) ? at : null;
  let selection: Held["selection"] = null;
  try {
    if (field && field.selectionStart !== null && field.selectionStart !== undefined) selection = [field.selectionStart, field.selectionEnd ?? field.selectionStart];
  } catch {
    // A field with no caret (a number, an email).
  }
  return { field, selection, scrolls: [...home.querySelectorAll("*")].filter((e) => e.scrollTop > 0).map((e) => [e, e.scrollTop]) };
}

/** `place`: a new value says that the element is about to move. */
export function usePaneHome(place: unknown) {
  const [home] = useState(() => {
    const el = document.createElement("div");
    el.className = "contents";
    return el;
  });
  const held = useRef<Held | null>(null);
  const last = useRef(place);
  // While it renders: by the time an effect runs, the element has already left its place.
  if (last.current !== place) {
    last.current = place;
    held.current = hold(home);
  }
  return {
    /** Drawn at one position of the tree, wherever it shows. */
    draw: (content: ReactNode) => createPortal(content, home),
    /** Where it shows. */
    slot: <PaneSlot home={home} held={held} />,
  };
}

function PaneSlot({ home, held }: { home: HTMLElement; held: { current: Held | null } }) {
  const ref = useRef<HTMLDivElement>(null);
  const front = usePill()?.front;
  useLayoutEffect(() => {
    if (home.parentElement !== ref.current) ref.current!.append(home);
    for (const [el, top] of held.current?.scrolls ?? []) el.scrollTop = top;
  }, [home, held]);
  // A panel of the pill takes the focus only once it is in front.
  useEffect(() => {
    const h = held.current;
    if (!h || home.closest("[inert]")) return;
    held.current = null;
    if (!h.field || !home.contains(h.field)) return;
    h.field.focus({ preventScroll: true });
    try {
      if (h.selection) (h.field as HTMLInputElement).setSelectionRange(...h.selection);
    } catch {
      // As above.
    }
  }, [front, home, held]);
  return <div ref={ref} className="contents" />;
}
