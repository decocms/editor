// A DOM for the test files that call `useDom()`, and the `createRoot` to use with it: React DOM looks for `document` when
// it loads, so it loads after the DOM.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, mock } from "bun:test";
import * as React from "react";
import { act, useLayoutEffect } from "react";

/** The global names that the DOM adds or replaces, as they were without it and with it. */
const names = new Map<PropertyKey, { without: PropertyDescriptor | undefined; with: PropertyDescriptor | undefined }>();
const before = Object.getOwnPropertyDescriptors(globalThis) as Record<PropertyKey, PropertyDescriptor>;
GlobalRegistrator.register({ url: "http://localhost/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const after = Object.getOwnPropertyDescriptors(globalThis) as Record<PropertyKey, PropertyDescriptor>;
for (const k of new Set([...Reflect.ownKeys(before), ...Reflect.ownKeys(after)])) {
  const [a, b] = [before[k], after[k]];
  if (!a || !b || a.value !== b.value || a.get !== b.get) names.set(k, { without: a, with: b });
}
const put = (side: "with" | "without") => {
  for (const [k, d] of names) {
    if (d[side]) Object.defineProperty(globalThis, k, d[side]);
    else Reflect.deleteProperty(globalThis, k);
  }
};

// `bun test` loads a module once for all files, and Radix turns its layout effects off when it loads without a DOM.
void mock.module("@radix-ui/react-use-layout-effect", () => ({ useLayoutEffect }));

export const { createRoot } = await import("react-dom/client");

/** The test that runs. */
let turn = 0;
/** Lets `ms` pass. A test that timed out still runs, and would press buttons in the tests after it: for it, this does not
 * come back. */
export async function tick(ms = 10): Promise<void> {
  const mine = turn;
  await act(() => new Promise<void>((r) => setTimeout(r, ms)));
  if (mine !== turn) await new Promise<never>(() => {});
}
const internals = (React as unknown as Record<string, { actQueue: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
/** Ends the turn of a test. The `act` that a test left open keeps what the next ones draw, so it ends first. */
async function endTurn() {
  turn++;
  stopped = null;
  for (let i = 0; internals.actQueue && i < 200; i++) await new Promise((r) => setTimeout(r, 10));
}

/** The clock of the tests: the real one, or the time at which `stopClock` stopped it, and the time that `skip` added. */
let ahead = 0;
let stopped: number | null = null;
const clocks = new WeakMap<Performance, () => number>();
function setClock() {
  if (clocks.has(performance)) return;
  const now = performance.now.bind(performance);
  clocks.set(performance, now);
  performance.now = () => (stopped ?? now()) + ahead;
}
/** Until the test ends, only `skip` moves `performance.now()`: a slow machine does not end a wait of the page too early.
 * Timers still run in real time. */
export function stopClock(): void {
  setClock();
  stopped = clocks.get(performance)!();
}

/** The timers that wait, with the time at which each is due. */
const timers = new Map<unknown, { at: number; run: () => void }>();
const { setTimeout: later, clearTimeout: cancel } = globalThis;
const timed = {
  setTimeout: (fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const run = () => (timers.delete(id), fn(...args));
    const id = later(run, ms);
    timers.set(id, { at: performance.now() + ms, run });
    return id;
  },
  clearTimeout: (id: Parameters<typeof cancel>[0]) => (timers.delete(id), cancel(id)),
};
for (const [k, value] of Object.entries(timed)) {
  names.set(k, { without: names.get(k)?.without ?? before[k], with: { value, writable: true, configurable: true, enumerable: true } });
}

/** `ms` pass for the page, and the test does not wait: `performance.now()` moves, and the timers that are due run in
 * their order, also those that start on the way. */
export async function skip(ms: number): Promise<void> {
  setClock();
  const end = performance.now() + ms;
  for (;;) {
    const [id, next] = [...timers].filter(([, t]) => t.at <= end).sort(([, a], [, b]) => a.at - b.at)[0] ?? [];
    if (!next) break;
    ahead += Math.max(0, next.at - performance.now());
    cancel(id as Parameters<typeof cancel>[0]);
    await act(async () => next.run());
    // What the timer started comes to its own next timer.
    await tick(0);
  }
  ahead += Math.max(0, end - performance.now());
  await tick();
}

/** Call it once at the top of the file. Every file gets the same DOM (React and Radix keep it), and the files between do
 * not see it. */
export function useDom(): void {
  put("with");
  // Before the file's own `afterEach`, which takes the page away.
  afterEach(endTurn);
  afterAll(() => put("without"));
}
