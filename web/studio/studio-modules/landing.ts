/** How long a page may still move by itself after it was asked for a section: it hydrates, its router scrolls. */
export const LAND_MS = 10_000;
const TICK_MS = 50;
/** So many ticks at one place: the scroll ended. */
const STILL = 3;
const MAX_TRIES = 10;
/** The person moves the page, or uses it: it is theirs. */
const TAKES_OVER = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/**
 * Brings the page to a section and keeps it there while the page loads. One `scrollIntoView` is not enough: a router
 * that restores the scroll (TanStack's, Next's) goes to the top once it hydrated, which also stops a smooth scroll
 * that is on its way, and a section can render late or again. So it goes again when the page went back to its top by
 * itself. Ends after {@link LAND_MS}, or at once when the person takes over. Returns the stop (with no `end`).
 */
export function landOn(on: {
  /** The section now; null: not there yet. */
  find(): Element | null;
  go(section: Element): void;
  /** The section is in sight: once, and again after the page left it. */
  arrived(section: Element): void;
  end(): void;
}): () => void {
  const until = performance.now() + LAND_MS;
  let top = Number.NaN;
  let still = 0;
  let tries = 0;
  let at: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    for (const type of TAKES_OVER) removeEventListener(type, end, true);
  };
  const end = () => {
    stop();
    on.end();
  };
  const goTo = (section: Element) => {
    tries++;
    at = null;
    still = -STILL;
    on.go(section);
  };
  const inSight = (y: number) => {
    const atFoot = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    return y > -5 && y < (atFoot ? innerHeight : innerHeight / 2);
  };
  const tick = () => {
    if (performance.now() > until) return end();
    timer = setTimeout(tick, TICK_MS);
    const section = on.find();
    if (!section) return;
    const y = section.getBoundingClientRect().top;
    still = Math.abs(y - top) > 1 ? Math.min(still, 0) : still + 1;
    top = y;
    if (!tries) return goTo(section);
    if (still < STILL) return;
    if (inSight(y)) {
      if (at !== section) on.arrived((at = section));
      return;
    }
    // It was there, and the page is not at its top: it grew, or the person moved it another way.
    if ((at && scrollY > 1) || tries >= MAX_TRIES) return;
    goTo(section);
  };
  for (const type of TAKES_OVER) addEventListener(type, end, { capture: true, passive: true });
  tick();
  return stop;
}
