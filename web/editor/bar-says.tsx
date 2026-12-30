// What a screen of the editor puts in the phone's bar (web/editor/focus.tsx): its main action on the right, and its own
// words in the middle. The bar is drawn over the screens, so a screen tells it here. Nothing said: the button goes to the page.
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";

export interface BarAction {
  /** One short word: the bar is narrow. */
  label: string;
  /** The whole name, for a screen reader ("New experiment"). It starts with or contains `label`. */
  name?: string;
  icon?: ComponentType<{ size?: number; className?: string }>;
  onClick?(): void;
  disabled?: boolean;
  /** It runs: a spinner in the place of the icon, and no second tap. */
  busy?: boolean;
}
export interface BarSays {
  action?: BarAction | null;
  /** In the place of the screen's name. */
  title?: string;
  /** In the place of the draft's state. */
  line?: string;
}

const Said = createContext<BarSays | null>(null);
/** `order`: who says it. `says` null: it has nothing more to say. */
const Say = createContext<(order: number, says: BarSays | null) => void>(() => {});

export function BarSaysProvider({ children }: { children: ReactNode }) {
  const [all, setAll] = useState<{ order: number; says: BarSays }[]>([]);
  const say = useCallback((order: number, says: BarSays | null) => setAll((was) => [...was.filter((s) => s.order !== order), ...(says ? [{ order, says }] : [])].sort((a, b) => a.order - b.order)), []);
  return (
    <Say.Provider value={say}>
      <Said.Provider value={all.at(-1)?.says ?? null}>{children}</Said.Provider>
    </Say.Provider>
  );
}

/** What the open screen says, for the bar. */
export const useSaid = () => useContext(Said);

let count = 0;

/** Says it while the caller is on screen. With more than one caller, the view that opened last speaks (a view inside a
 * screen opens after it), and when it leaves the one under it speaks again. */
export function useBarSays(says: BarSays | null) {
  const say = useContext(Say);
  // Taken in the render, not in an effect: a parent renders before its children, but its effects run after theirs.
  const [order] = useState(() => ++count);
  const now = useRef(says);
  now.current = says;
  const { action, title, line } = says ?? {};
  const has = !!action;
  const shown = useMemo<BarSays | null>(
    () => (says ? { title, line, action: action ? { ...action, onClick: () => now.current?.action?.onClick?.() } : null } : null),
    [!says, has, action?.label, action?.name, action?.icon, action?.disabled, action?.busy, title, line], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Before the paint: the bar must not show the button of the screen that left.
  useLayoutEffect(() => {
    if (!shown) return;
    say(order, shown);
    return () => say(order, null);
  }, [shown, say, order]);
}

/** `useBarSays` for a screen that knows what to say only after an early return. */
export function Says({ says }: { says: BarSays | null }) {
  useBarSays(says);
  return null;
}
