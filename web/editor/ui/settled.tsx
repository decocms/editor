// A button that takes the place of another under the same finger: the second tap of a double tap would press it too.
import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";

/** A button that has just come does nothing for this long. */
export const SETTLE_MS = 600;

/** Around a button. It does nothing for `SETTLE_MS` after `at` changes, and after that a press must start on it: a key has
 * no press, only the wait. `at`: what the button is now. `mounts`: it also waits when it first appears. `only`: a
 * selector, when just one of the buttons inside is the one that changes. */
export function Settled({ at, mounts = true, only, children }: { at: string; mounts?: boolean; only?: string; children: ReactNode }) {
  const since = useRef<number | null>(null);
  const pressed = useRef(false);
  useLayoutEffect(() => {
    since.current = since.current === null && !mounts ? -Infinity : performance.now();
    pressed.current = false;
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = () => since.current !== null && performance.now() - since.current >= SETTLE_MS;
  return (
    <div
      className="contents"
      onPointerDownCapture={() => void (pressed.current = ready())}
      onClickCapture={(e: MouseEvent<HTMLElement>) => {
        if (only && !(e.target as Element).closest(only)) return;
        if (ready() && (pressed.current || e.detail === 0)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}
