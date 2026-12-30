// Where the phone's pill goes, and how it moves (web/editor/pill-nav.ts, web/editor/pill-motion.ts).
import { describe, expect, test } from "bun:test";
import { canGrow, dragHeight, letGoAt, letGoCloses, panelHeights, restDrag, side, stepSide } from "../web/editor/pill-motion";
import { keepsPage, nextNav, openerOf, PILL_START, trailOf, type Panel, type PillEvent, type PillNav } from "../web/editor/pill-nav";

const run = (events: PillEvent[], from: PillNav = PILL_START) => events.reduce((s, e) => nextNav(s, e), from);
const open = (panel: Panel): PillEvent => ({ type: "open", panel });

describe("navigation", () => {
  test("a panel of the menu goes back to the menu, and the menu to the bar", () => {
    for (const p of ["more", "drafts", "account", "sites", "review"] as const) {
      const there = run([open("menu"), open(p)]);
      expect(there.panel).toBe(p);
      expect(run([{ type: "back" }], there).panel).toBe("menu");
      expect(run([{ type: "back" }, { type: "back" }], there).panel).toBeNull();
    }
    for (const p of ["menu", "pages", "edit", "result"] as const) expect(run([open(p), { type: "back" }]).panel).toBeNull();
  });
  test("the panels above the open one stay mounted, and the focus goes back to the button they came from", () => {
    expect(trailOf("drafts")).toEqual(["drafts", "menu"]);
    expect(trailOf(null)).toEqual([]);
    expect(["drafts", "edit", "pages"].map((p) => openerOf(p as Panel))).toEqual(["left", "left", "middle"]);
  });
  test("close goes to the bar from any depth, and editing goes on until Done", () => {
    const form = run([{ type: "edit" }, open("edit")]);
    expect(form).toEqual({ panel: "edit", editing: true, mini: false });
    expect(run([{ type: "close" }], form)).toEqual({ panel: null, editing: true, mini: false });
    expect(run([{ type: "close" }, { type: "done" }], form)).toEqual(PILL_START);
  });
  test("a form opens only while editing: opening it turns editing on", () => {
    expect(run([open("edit")]).editing).toBe(true);
    expect(run([open("menu")]).editing).toBe(false);
  });
  test("it shrinks only at rest, and anything it opens makes it whole again", () => {
    expect(run([{ type: "shrink" }]).mini).toBe(true);
    expect(run([{ type: "shrink" }, { type: "grow" }]).mini).toBe(false);
    expect(run([{ type: "shrink" }, open("menu")]).mini).toBe(false);
    expect(run([{ type: "edit" }, { type: "shrink" }]).mini).toBe(false);
    expect(run([open("menu"), { type: "shrink" }]).mini).toBe(false);
  });
  test("another screen ends the editing and closes the panel", () => {
    expect(run([{ type: "edit" }, open("edit"), { type: "screen" }])).toEqual(PILL_START);
  });
  test("while a publish runs, only its end opens a panel", () => {
    for (const e of [open("menu"), { type: "edit" }, { type: "shrink" }, { type: "screen" }] as PillEvent[]) expect(nextNav(PILL_START, e, true)).toBe(PILL_START);
    expect(nextNav(PILL_START, open("result"), true).panel).toBe("result");
    expect(nextNav(PILL_START, open("review"), true).panel).toBe("review");
  });
  test("only the form keeps the page under it for taps", () => {
    expect((["menu", "pages", "edit", "review", null] as const).filter(keepsPage)).toEqual(["edit"]);
  });
});

describe("motion", () => {
  test("a side settles exactly at its place, in under half a second, also when it is sent somewhere else on the way", () => {
    const s = side(60);
    s.to = 440;
    for (let i = 0; i < 6; i++) stepSide(s, 1 / 60);
    const speed = s.v;
    s.to = 60;
    stepSide(s, 1 / 60);
    // It turns from the speed it had; it does not start again from zero.
    expect(Math.abs(s.v)).toBeLessThan(speed);
    let frames = 0;
    while (stepSide(s, 1 / 60)) frames++;
    expect([s.x, s.v]).toEqual([60, 0]);
    expect(frames).toBeLessThan(30);
  });
  test("the panel follows a finger down, resists up, and is never under the bar", () => {
    expect(dragHeight(400, 100, 60)).toBe(300);
    expect(dragHeight(400, 900, 60)).toBe(60);
    expect(dragHeight(400, -100, 60)).toBe(414);
  });
  test("a fast flick or a long pull closes; a short pull springs back; a pull that turns up does not close", () => {
    expect(letGoCloses(400, 380, 0.8)).toBe(true);
    expect(letGoCloses(400, 200, 0)).toBe(true);
    expect(letGoCloses(400, 340, 0.1)).toBe(false);
    expect(letGoCloses(400, 200, -0.6)).toBe(false);
  });
  test("a form goes up to its full height and one step down, and a long pull closes it", () => {
    const at = { form: 456, full: 788 };
    const go = (from: number, now: number, v = 0) => letGoAt(at, from, now, v);
    // Up: a flick, or a pull of 80 px. A short pull goes back.
    expect([go(456, 500, -0.8), go(456, 540), go(456, 500)]).toEqual(["full", "full", "form"]);
    // Down from full: a flick or a pull is the usual height; far down it closes, fast or not.
    expect([go(788, 740, 0.9), go(788, 700), go(788, 760), go(788, 200), go(788, 200, 0.9)]).toEqual(["form", "form", "full", "close", "close"]);
    // Down from the usual height, as in the other panels.
    expect([go(456, 430, 0.9), go(456, 250), go(456, 420)]).toEqual(["close", "close", "form"]);
    expect(dragHeight(456, -100, 60, 788)).toBe(556);
    expect(dragHeight(788, -100, 60, 788)).toBeLessThan(810);
  });
  test("a low page has one height for a form", () => {
    expect([844, 568, 400].map((h) => canGrow(panelHeights(h, false)))).toEqual([true, true, false]);
  });
  test("on the bar, down shrinks and up opens", () => {
    expect([30, 5, -5, -30].map(restDrag)).toEqual(["shrink", null, null, "open"]);
  });
  test("a panel always fits its page, and a form leaves the page in sight on a phone", () => {
    for (const h of [320, 480, 568, 844, 1200]) for (const keyboard of [false, true]) for (const size of Object.values(panelHeights(h, keyboard))) expect(size).toBeLessThanOrEqual(h);
    expect(panelHeights(844, false).form).toBeLessThan(844 * 0.6);
  });
});
