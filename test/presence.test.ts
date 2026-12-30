// Who else is here (web/editor/presence.ts): each person once, never this one, nobody idle, and few messages.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { Presence, TabMessage } from "../src/cms/watch-messages";
import { ACTIVE_EVERY_MS, bySection, IDLE_MS, PresenceRoom } from "../web/editor/presence";

let n = 0;
const tab = (user: string, over: Partial<Presence> = {}): Presence => ({ id: `s${++n}`, user, writes: true, draft: "d1", page: "home", section: null, idle: 0, ...over });
let room: PresenceRoom;
let said: TabMessage[];
beforeEach(() => {
  jest.useFakeTimers();
  room = new PresenceRoom();
  said = [];
  room.setDraft("d1");
  room.open("usr_ana", (m) => said.push(m));
  jest.advanceTimersByTime(1_000);
  said = [];
});
afterEach(() => {
  jest.useRealTimers();
});
const users = (draft = "d1") => room.inDraft(draft).map((o) => o.user);

test("several tabs of a person count once, at the place used last; this person's own tabs are not shown", () => {
  room.hear({ t: "all", here: [tab("usr_bia", { page: "about", idle: 60 }), tab("usr_bia", { page: "home", idle: 5 }), tab("usr_ana", { page: "home" }), tab("usr_caio", { draft: "d2" })] });
  expect(room.inDraft("d1")).toEqual([{ user: "usr_bia", writes: true, draft: "d1", page: "home", section: null }]);
  expect(users("d2")).toEqual(["usr_caio"]);
  // A tab on another page is still a person on that page.
  expect(room.onPage("d1", "about").map((o) => o.user)).toEqual(["usr_bia"]);
  expect(room.inDraft(null)).toEqual([]);
});

test("a person who does nothing leaves the screen after some minutes, with no message", () => {
  let drawn = 0;
  room.subscribe(() => drawn++);
  const t = tab("usr_bia");
  room.hear({ t: "here", tab: t });
  jest.advanceTimersByTime(IDLE_MS - 1_000);
  expect(users()).toEqual(["usr_bia"]);
  const before = drawn;
  jest.advanceTimersByTime(2_000);
  expect(users()).toEqual([]);
  expect(drawn).toBe(before + 1);
  room.hear({ t: "here", tab: { ...t, idle: 0 } });
  expect(users()).toEqual(["usr_bia"]);
  room.hear({ t: "all", here: [tab("usr_old", { idle: IDLE_MS / 1000 + 1 })] });
  expect(users()).toEqual([]);
});

test("a closed tab leaves after a few seconds; a connection that is renewed does not blink", () => {
  const t = tab("usr_bia");
  room.hear({ t: "here", tab: t });
  room.hear({ t: "gone", id: t.id });
  expect(users()).toEqual(["usr_bia"]);
  room.hear({ t: "here", tab: tab("usr_bia") });
  jest.advanceTimersByTime(10_000);
  expect(users()).toEqual(["usr_bia"]);
  room.hear({ t: "gone", id: `s${n}` });
  jest.advanceTimersByTime(10_000);
  expect(users()).toEqual([]);
});

test("this tab's lost channel empties the list, unless it opens again at once", () => {
  const t = tab("usr_bia");
  room.hear({ t: "here", tab: t });
  room.lost();
  jest.advanceTimersByTime(1_000);
  room.hear({ t: "all", here: [t] });
  jest.advanceTimersByTime(10_000);
  expect(users()).toEqual(["usr_bia"]);
  room.lost();
  jest.advanceTimersByTime(10_000);
  expect(users()).toEqual([]);
});

test("a move is one message after a pause; the same place is none", () => {
  room.setPage("home", { i: 0, name: "Hero" });
  room.setPage("home", { i: 1, name: "Shelf" });
  expect(said).toEqual([]);
  jest.advanceTimersByTime(500);
  room.setPage("home", { i: 1, name: "Shelf" });
  jest.advanceTimersByTime(500);
  expect(said).toMatchObject([{ t: "here", draft: "d1", page: "home", section: { i: 1, name: "Shelf" } }]);
});

test("alone, a person who works says nothing; with others, once a minute", () => {
  const work = (ms: number) => {
    for (let t = 0; t < ms; t += 5_000) {
      jest.advanceTimersByTime(5_000);
      room.active();
    }
  };
  work(10 * ACTIVE_EVERY_MS);
  expect(said).toHaveLength(0);
  room.hear({ t: "here", tab: tab("usr_bia") });
  expect(said).toHaveLength(1); // they learn that this person is active
  work(5 * ACTIVE_EVERY_MS);
  expect(said.length).toBeLessThanOrEqual(6);
  expect(said.length).toBeGreaterThanOrEqual(5);
});

test("a section is marked by its place, or by its name when the list moved; never a wrong one", () => {
  const at = (i: number, name: string) => ({ user: `u${i}${name}`, writes: true, draft: "d1", page: "home", section: { i, name } });
  const labels = ["Hero", "Shelf", "Shelf", "Footer"];
  expect([...bySection([at(1, "Shelf"), at(1, "Footer"), at(0, "Shelf"), at(0, "Gone")], labels).keys()].sort()).toEqual([1, 3]);
  expect(bySection([at(0, "Hero"), { ...at(0, "Hero"), user: "b" }], labels).get(0)).toHaveLength(2);
});

test("this tab's place: a new object after each move, told to who listens (the model context, web/mcp-app.tsx)", () => {
  const moved: string[] = [];
  const stop = room.onMove(() => moved.push(room.here().page ?? "none"));
  const before = room.here();
  room.setPage("home", null);
  expect(room.here()).toEqual({ draft: "d1", page: "home", section: null });
  expect(room.here()).not.toBe(before);
  room.setPage("home", null);
  room.setPage(null, null);
  stop();
  room.setPage("about", null);
  expect(moved).toEqual(["home", "none"]);
});

test("review #342 P2 'after a short reconnect the key ends' / 'turn off': a tab that takes an agent's changes says so with its key's hash (only in that key's draft), also alone, and when it leaves its draft", () => {
  const key = { hash: "a".repeat(64), since: 100, draft: "d1" };
  room.setRelay(true, key);
  expect(said.at(-1)).toMatchObject({ t: "here", draft: "d1", relay: true, key: { hash: key.hash, since: 100 } });
  expect(said.at(-1)!.key.draft).toBeUndefined();
  said = [];
  // Alone: its activity is still told (at most once a minute), so the object picks the tab used last.
  jest.advanceTimersByTime(ACTIVE_EVERY_MS + 1);
  room.active();
  expect(said).toHaveLength(1);
  // Another draft: the key of d1 is not said there.
  room.setDraft("d2");
  jest.advanceTimersByTime(1_000);
  expect(said.at(-1)).toMatchObject({ draft: "d2", relay: true });
  expect(said.at(-1)!.key).toBeUndefined();
  room.setDraft(null);
  jest.advanceTimersByTime(1_000);
  expect(said.at(-1)).toMatchObject({ draft: null, relay: true });
  // A new socket (a reconnect, a renewal) hears the key again.
  room.setDraft("d1");
  jest.advanceTimersByTime(1_000);
  room.lost();
  said = [];
  room.open("usr_ana", (m) => said.push(m));
  expect(said.at(-1)).toMatchObject({ draft: "d1", relay: true, key: { hash: key.hash, since: 100 } });
  room.setRelay(false, key);
  expect(said.at(-1)!.relay).toBeUndefined();
  expect(said.at(-1)!.key).toBeUndefined();
});
