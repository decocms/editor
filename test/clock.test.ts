// The clock of the tests (test/dom.ts).
import { expect, test } from "bun:test";
import { skip, stopClock, tick, useDom } from "./dom";

useDom();

test("skip runs the timers that are due, in their order, also those that start on the way, and no others", async () => {
  const ran: Array<[string, number]> = [];
  const from = performance.now();
  const note = (name: string) => ran.push([name, Math.round((performance.now() - from) / 1000)]);
  setTimeout(() => note("late"), 60_000);
  setTimeout(() => {
    note("first");
    setTimeout(() => note("on the way"), 5_000);
  }, 10_000);
  setTimeout(() => note("last"), 20_000);
  clearTimeout(setTimeout(() => note("cleared"), 10_000));
  await skip(30_000);
  expect(ran).toEqual([["first", 10], ["on the way", 15], ["last", 20]]);
  await skip(30_000);
  expect(ran.at(-1)).toEqual(["late", 60]);
});

test("a stopped clock moves only with skip", async () => {
  stopClock();
  const from = performance.now();
  await tick(30);
  expect(performance.now()).toBe(from);
  await skip(600);
  expect(performance.now() - from).toBeCloseTo(600);
});

test("the clock goes on in the next test", async () => {
  const from = performance.now();
  await tick(30);
  expect(performance.now()).toBeGreaterThan(from);
});
