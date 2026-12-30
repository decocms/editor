// Who else has the site open and where, and where this tab is, over the watch channel (./watch.ts). Information only:
// nothing waits for it and nothing is locked. The user ids come from the server, which read them in the app token.
import { useEffect, useSyncExternalStore } from "react";
import type { KeyClaim } from "../../src/cms/draft-keys";
import type { Place, Presence, TabMessage } from "../../src/cms/watch-messages";

/** A person who did nothing for this long is not shown. */
export const IDLE_MS = 5 * 60_000;
/** While others are here, a person who works says so at most this often. */
export const ACTIVE_EVERY_MS = 60_000;
/** A tab that left stays this long: a connection that is renewed, or a reload, does not blink. */
const LEAVE_MS = 4_000;
/** Moves between sections are told after this pause. */
const MOVE_MS = 400;

/** Another person, once, with the place of the tab they used last. */
export interface Other extends Place {
  user: string;
  writes: boolean;
}
interface Tab extends Other {
  seenAt: number;
}

export class PresenceRoom {
  private you: string | null = null;
  private tabs = new Map<string, Tab>();
  private leaving = new Map<string, ReturnType<typeof setTimeout>>();
  private say: ((m: TabMessage) => void) | null = null;
  private place: Place = { draft: null, page: null, section: null };
  private activeAt = Date.now();
  private saidAt = 0;
  private moving: ReturnType<typeof setTimeout> | null = null;
  private expiry: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private moves = new Set<() => void>();
  private list: Other[] = [];
  /** This tab applies the changes an agent sends to its person (web/handoff.ts RelayDesk): told with its place. */
  private relay = false;
  /** The hash of this tab's draft key and its start, told with its place (src/cms/draft-keys.ts); never the key. */
  private key: (KeyClaim & { draft: string }) | null = null;
  /** The last place told had a draft, or took changes: leaving it is told too. */
  private toldDraft = false;
  private toldRelay = false;

  /** Where this tab is: a new object after each move. */
  here = (): Place => this.place;
  /** Calls `f` after each move of this tab. */
  onMove = (f: () => void) => {
    this.moves.add(f);
    return () => void this.moves.delete(f);
  };

  /** The channel opened: this person is `you`. */
  open(you: string, say: (m: TabMessage) => void) {
    this.you = you;
    this.say = say;
    this.tell();
  }

  /** The channel closed: who was here stays for a moment, as it can open again at once. */
  lost() {
    this.say = null;
    for (const id of this.tabs.keys()) this.leave(id);
  }

  hear(m: { t: "all"; here: Presence[] } | { t: "here"; tab: Presence } | { t: "gone"; id: string }) {
    if (m.t === "gone") return this.leave(m.id);
    const known = this.others().length;
    if (m.t === "all") {
      for (const id of this.leaving.keys()) this.stay(id);
      this.tabs.clear();
    }
    for (const p of m.t === "all" ? m.here : [m.tab]) {
      this.stay(p.id);
      if (p.user !== this.you) this.tabs.set(p.id, { user: p.user, writes: p.writes, draft: p.draft, page: p.page, section: p.section, seenAt: Date.now() - p.idle * 1000 });
    }
    this.update();
    // The first other person: they know this tab's place, and now also that its person is active.
    if (!known && this.list.length && Date.now() - this.saidAt > ACTIVE_EVERY_MS) this.tell();
  }

  /**
   * This tab takes an agent's changes now, or no longer: the site's object sends them only to a tab that said so. `key`:
   * the hash of its draft key and the draft it is for (null: none); told only while this tab is in that draft. The object binds it to this socket; a tab that says
   * another key, or none, ends the one before. Told again on each new socket (a reconnect keeps the key).
   */
  setRelay(on: boolean, key: (KeyClaim & { draft: string }) | null = null) {
    if (on === this.relay && key?.hash === this.key?.hash && key?.since === this.key?.since) return;
    this.relay = on;
    this.key = on ? key : null;
    this.tell();
  }

  setDraft(draft: string | null) {
    if (draft !== this.place.draft) this.move({ ...this.place, draft });
  }
  setPage(page: string | null, section: Place["section"]) {
    const was = this.place;
    if (was.page !== page || was.section?.i !== section?.i || was.section?.name !== section?.name) this.move({ ...was, page, section });
  }

  /**
   * This person did something. Told only while somebody else is here, or while this tab takes an agent's changes: the
   * site's object gives a change to the tab its person used last.
   */
  active = () => {
    const back = Date.now() - this.activeAt > IDLE_MS;
    this.activeAt = Date.now();
    if ((this.list.length || back || this.relay) && this.activeAt - this.saidAt > ACTIVE_EVERY_MS) this.tell();
  };
  /** Follows the person's clicks and keys; the answer stops it. */
  listen(): () => void {
    const events = ["pointerdown", "keydown"] as const;
    for (const e of events) addEventListener(e, this.active, { capture: true, passive: true });
    return () => {
      for (const e of events) removeEventListener(e, this.active, { capture: true });
      this.lost();
      if (this.moving) clearTimeout(this.moving);
    };
  }

  /** The other people of the site, each once, who did something in the last minutes; one list until it changes. */
  others = (): Other[] => this.list;
  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };

  /** The people with a tab in this draft, each once, in the place they used last. */
  inDraft(draft: string | null): Other[] {
    return draft ? this.people((t) => t.draft === draft) : [];
  }
  /** The people with a tab on this page of this draft. */
  onPage(draft: string | null, page: string): Other[] {
    return draft ? this.people((t) => t.draft === draft && t.page === page) : [];
  }

  private people(where: (t: Tab) => boolean): Other[] {
    const since = Date.now() - IDLE_MS;
    const last = new Map<string, Tab>();
    for (const t of this.tabs.values()) {
      if (t.seenAt <= since || !where(t)) continue;
      const had = last.get(t.user);
      if (!had || had.seenAt < t.seenAt) last.set(t.user, t);
    }
    return [...last.values()].sort((a, b) => a.user.localeCompare(b.user)).map(({ seenAt: _, ...o }) => o);
  }

  private move(place: Place) {
    this.place = place;
    for (const f of this.moves) f();
    if (this.moving) clearTimeout(this.moving);
    this.moving = setTimeout(() => this.tell(), MOVE_MS);
  }
  private tell() {
    // With no draft open, a tab says so only to undo what it said before (a draft, or that it takes changes).
    if (!this.say || (!this.place.draft && !this.toldDraft && !this.relay && !this.toldRelay)) return;
    this.saidAt = Date.now();
    this.toldDraft = !!this.place.draft;
    this.toldRelay = this.relay;
    this.say({ t: "here", ...this.place, idle: Math.floor((Date.now() - this.activeAt) / 1000), ...(this.relay ? { relay: true } : {}), ...(this.relay && this.key && this.key.draft === this.place.draft ? { key: { hash: this.key.hash, since: this.key.since } } : {}) });
  }
  private leave(id: string) {
    if (!this.tabs.has(id) || this.leaving.has(id)) return;
    this.leaving.set(
      id,
      setTimeout(() => {
        this.leaving.delete(id);
        this.tabs.delete(id);
        this.update();
      }, LEAVE_MS),
    );
  }
  private stay(id: string) {
    const t = this.leaving.get(id);
    if (t) clearTimeout(t);
    this.leaving.delete(id);
  }

  private update() {
    this.list = this.people(() => true);
    for (const f of this.listeners) f();
    // The next person to become idle leaves the screen then; a clock of this page, no request.
    if (this.expiry) clearTimeout(this.expiry);
    const now = Date.now();
    const next = Math.min(...[...this.tabs.values()].map((t) => t.seenAt + IDLE_MS).filter((at) => at > now));
    this.expiry = Number.isFinite(next) ? setTimeout(() => this.update(), next - now + 50) : null;
  }
}

/** Draws again when someone comes, moves or leaves. */
export function useRoom(room: PresenceRoom): PresenceRoom {
  useSyncExternalStore(room.subscribe, room.others, room.others);
  return room;
}

/** Says that this tab has `page` open, and the section in it, while the caller is on screen. */
export function usePlace(room: PresenceRoom, page: string, section: Place["section"]) {
  useEffect(() => room.setPage(page, section), [room, page, section?.i, section?.name]); // oxlint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => room.setPage(null, null), [room]);
}

/** The people in each section of a list, by position. Their list can differ for a moment: the name must match too. */
export function bySection(people: Other[], labels: string[]): Map<number, Other[]> {
  const out = new Map<number, Other[]>();
  for (const p of people) {
    if (!p.section) continue;
    const { i, name } = p.section;
    const at = labels[i] === name ? i : labels.filter((l) => l === name).length === 1 ? labels.indexOf(name) : -1;
    if (at >= 0) out.set(at, [...(out.get(at) ?? []), p]);
  }
  return out;
}
