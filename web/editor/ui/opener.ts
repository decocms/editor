// The element that opened a drawer or a question, to give the focus back to it. The focus alone does not say it: Safari
// gives no focus to a button that is tapped or clicked, so it stays on the page, or on the drawer around the button.
import { useEffect, useLayoutEffect, useRef } from "react";

/** A press opens something at once, or after a short wait (a read). An older press did not open it. */
const PRESS_MS = 1_000;
let last: { el: HTMLElement; at: number } | null = null;

/** Notes the last button or link that was pressed. The frame of the editor uses it, once. A key is a click too. */
export function usePressed() {
  useEffect(() => {
    const note = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>("button, a[href], [role=button]");
      if (el) last = { el, at: performance.now() };
    };
    document.addEventListener("click", note, true);
    return () => {
      document.removeEventListener("click", note, true);
      last = null;
    };
  }, []);
}

/** What opened this, from the moment `open` becomes true. The answer gives the focus back to it, or to `backTo` when that
 * is given and still there at that moment; `gone`: only when what opened it is gone (its row was deleted), to the title of the screen. */
export function useOpener(open: boolean, backTo?: HTMLElement | null) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const pressed = last && last.el.isConnected && performance.now() - last.at < PRESS_MS ? last.el : null;
    opener.current = pressed ?? (document.activeElement as HTMLElement | null);
  }, [open]);
  const other = useRef(backTo);
  other.current = backTo;
  return (gone = false) => {
    const to = other.current?.isConnected ? other.current : opener.current;
    if (!gone) return void (to?.isConnected && to.focus({ preventScroll: true }));
    // Not from what took the focus meanwhile, nor from a drawer that is still open: only from nothing, or from the bar.
    const now = document.activeElement;
    if (to && !to.isConnected && !document.querySelector("[data-front]") && (!now || now === document.body || now.closest("[data-pill]"))) document.querySelector<HTMLElement>("h1[tabindex]")?.focus({ preventScroll: true });
  };
}
