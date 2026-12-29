// How the phone's pill moves: one spring for each side, that always starts from where the side is now, and the drag of
// a finger. Numbers only; web/editor/pill.tsx writes them to the element.

export interface Side {
  x: number;
  v: number;
  to: number;
}
export const side = (x: number): Side => ({ x, v: 0, to: x });

/** Settles in ~220 ms, with almost no bounce. */
const STIFFNESS = 430;
const DAMPING = 35;

/** One frame. False once the side is at its place (and then exactly there). */
export function stepSide(s: Side, seconds: number): boolean {
  const dt = Math.min(seconds, 0.032) / 4;
  for (let i = 0; i < 4; i++) {
    s.v += (-STIFFNESS * (s.x - s.to) - DAMPING * s.v) * dt;
    s.x += s.v * dt;
  }
  if (Math.abs(s.x - s.to) > 0.3 || Math.abs(s.v) > 4) return true;
  s.x = s.to;
  s.v = 0;
  return false;
}

/** The height under a finger that moved `dy` down from an open panel of `from`. Up, it resists. */
export function dragHeight(from: number, dy: number, min: number): number {
  const h = from - dy;
  return h > from ? from + (h - from) * 0.14 : Math.max(min, h);
}

/** Whether letting go closes the panel. `v`: px/ms, down is positive. A short pull springs back. */
export const letGoCloses = (open: number, now: number, v: number): boolean => v > 0.45 || (now < open * 0.62 && v > -0.25);

/** What a drag that starts on the closed pill means, once it moved enough. */
export const restDrag = (dy: number): "shrink" | "open" | null => (dy > 18 ? "shrink" : dy < -18 ? "open" : null);

/** The heights a panel can have over a page of `h` (what the keyboard leaves of it). `form`: the page stays readable over
 * it. `tall`: almost all of it. `fit`: at most this, else its content's own height. */
export function panelHeights(h: number, keyboard: boolean): { form: number; tall: number; fit: number } {
  const most = Math.max(200, h - (keyboard ? 16 : 56));
  return {
    form: Math.round(Math.min(most, Math.max(keyboard ? 292 : 340, Math.min(h * 0.54, 460)))),
    tall: Math.round(Math.min(most, 760)),
    fit: Math.round(Math.min(most, 620)),
  };
}
