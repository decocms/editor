// What a screen of the editor puts in the phone's bar (web/editor/focus.tsx): its main action on the right, and its own
// words in the middle. The bar is drawn over the screens, so a screen tells it here. Nothing said: the button goes to the page.
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";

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
const Say = createContext<(s: BarSays | null) => void>(() => {});

export function BarSaysProvider({ children }: { children: ReactNode }) {
  const [says, say] = useState<BarSays | null>(null);
  return (
    <Say.Provider value={say}>
      <Said.Provider value={says}>{children}</Said.Provider>
    </Say.Provider>
  );
}

/** What the open screen says, for the bar. */
export const useSaid = () => useContext(Said);

/** Says it while the caller is on screen. One screen speaks at a time: the last one to change wins. */
export function useBarSays(says: BarSays | null) {
  const say = useContext(Say);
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
    say(shown);
    return () => say(null);
  }, [shown, say]);
}

/** `useBarSays` for a screen that knows what to say only after an early return. */
export function Says({ says }: { says: BarSays | null }) {
  useBarSays(says);
  return null;
}
