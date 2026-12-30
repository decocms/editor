// The address of the standalone page, kept in step with what is open (./place.ts). Null inside an MCP host: the frame's
// address opens nothing, and its history is the host's.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { parsePlace, placeQuery, type Place } from "./place";

/** `push`: another page; `open`: something over it (a section), which closing takes back; `close`: that closing. */
export type Move = "push" | "open" | "close" | "replace";

export interface Address {
  /** Which site and tab the address is at. A view reads and writes only at its own. */
  tab(): string;
  read(): Place;
  write(place: Place, move: Move): void;
  /** Hears Back and Forward. */
  onBack(listener: () => void): () => void;
}

/** How long a step back may take. The preview's frame can have steps of its own, and then no event comes. */
const BACK_MS = 400;

/** The address of this window. `tab` tells from the path which site and tab it is at. */
export function browserAddress(tab: () => string): Address {
  const listeners = new Set<() => void>();
  /** A close goes one step back; what is written meanwhile waits for it. */
  let closing: { place: Place; next: { place: Place; move: Move } | null; timer: ReturnType<typeof setTimeout>; at: string } | null = null;
  const put = (place: Place, how: "pushState" | "replaceState", state: unknown) => {
    const q = placeQuery(place);
    if (how === "replaceState" && q === location.search.slice(1)) return;
    try {
      history[how](state, "", `${location.pathname}${q ? `?${q}` : ""}${how === "replaceState" ? location.hash : ""}`);
    } catch {
      // A browser that refuses (too many changes in a short time): the address is late, nothing else.
    }
  };
  const closed = () => {
    if (!closing) return;
    const { place, next, timer, at } = closing;
    clearTimeout(timer);
    closing = null;
    if (tab() !== at) return;
    put(place, "replaceState", history.state);
    if (next) api.write(next.place, next.move);
  };
  addEventListener("popstate", () => {
    if (closing) return closed();
    for (const l of listeners) l();
  });
  const api: Address = {
    tab,
    read: () => parsePlace(location.search),
    write(place, move) {
      if (closing) {
        const was = closing.next?.move;
        closing.next = { place, move: move === "replace" && was ? was : move };
        return;
      }
      if (move === "close" && (history.state as { opened?: boolean } | null)?.opened) {
        closing = { place, next: null, timer: setTimeout(closed, BACK_MS), at: tab() };
        history.back();
      } else if (move === "push" || move === "open") put(place, "pushState", { opened: move === "open" });
      else put(place, "replaceState", history.state);
    },
    onBack(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return api;
}

const Ctx = createContext<Address | null>(null);
export const AddressProvider = Ctx.Provider;

/** A place to open: from a link (the page's first address), from Back or Forward, or the open one again in another draft. */
export interface Arrival {
  place: Place;
  by: "link" | "back" | "draft";
  /** The block is open; its section still has to be found. */
  inBlock?: boolean;
}

/** A view's side of the address: what it must open, and how it says what is open. */
export function useArrival() {
  const address = useContext(Ctx);
  const at = useRef(address?.tab());
  const [arrival, setArrival] = useState<Arrival | null>(() => {
    const place = address?.read();
    return place && (place.block || place.path || place.mobile) ? { place, by: "link" } : null;
  });
  useEffect(() => address?.onBack(() => address.tab() === at.current && setArrival({ place: address.read(), by: "back" })), [address]);
  /** What the address said last; null: the next place replaces it (the first one, and what a link or Back opened). */
  const last = useRef<Place | null>(null);
  /** The arrival is over, open or not. `openedSection`: on a phone, Back from it must go to its page. */
  const under = useRef(false);
  const settle = (backToPage = false) => {
    last.current = null;
    under.current = backToPage && arrival?.by === "link" && !(history.state as { opened?: boolean } | null)?.opened;
    setArrival(null);
  };
  /** The person went somewhere else first. */
  const cancel = () => setArrival(null);
  const say = (place: Place) => {
    if (!address || address.tab() !== at.current) return;
    const was = last.current;
    last.current = place;
    if (!was) {
      if (under.current && place.section) {
        address.write({ ...place, section: undefined }, "replace");
        address.write(place, "open");
      } else address.write(place, "replace");
      under.current = false;
      return;
    }
    const same = was.block === place.block && was.path === place.path;
    const move: Move = !same ? (!was.block ? "open" : !place.block && !place.path ? "close" : "push") : !was.section && place.section ? "open" : was.section && !place.section ? "close" : "replace";
    address.write(place, move);
  };
  return { on: !!address, arrival, setArrival, settle, cancel, say };
}
