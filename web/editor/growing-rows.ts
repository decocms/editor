// Long lists of pages: the first rows, and more as the person scrolls. The picker's rows (cmdk) each look through the
// whole list when they mount or leave, so thousands at once block the page.
import { useState, type UIEvent } from "react";

export const GROW_ROWS = 100;

/** How many of `total` rows to draw. It starts again when `key` (the search) changes. Put `onScroll` on the list. */
export function useGrowingRows(total: number, key: string): { count: number; more(): void; onScroll(e: UIEvent<HTMLElement>): void } {
  const [grown, setGrown] = useState({ key, count: GROW_ROWS });
  const count = grown.key === key ? grown.count : GROW_ROWS;
  const more = () => {
    if (count < total) setGrown({ key, count: count + GROW_ROWS });
  };
  return {
    count: Math.min(count, total),
    more,
    onScroll: (e) => {
      const el = e.currentTarget;
      if (el.scrollTop + el.clientHeight > el.scrollHeight - 200) more();
    },
  };
}
