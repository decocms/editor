import { describe, expect, test } from "bun:test";
import { applyTheme, followSystemTheme, hostThemeFollower } from "../web/theme";

function fakeRoot() {
  const classes = new Set<string>();
  const vars: Record<string, string> = {};
  const el = {
    classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c), on), contains: (c: string) => classes.has(c) },
    dataset: {} as Record<string, string>,
    style: { colorScheme: "", setProperty: (k: string, v: string) => void (vars[k] = v) },
  };
  return { el: el as never, classes, vars, dataset: el.dataset, style: el.style };
}
function fakeQuery(matches: boolean) {
  let fn: (() => void) | null = null;
  return {
    matches,
    addEventListener: (_: string, f: () => void) => void (fn = f),
    removeEventListener: (_: string, f: () => void) => void (fn === f && (fn = null)),
    flip(m: boolean) { this.matches = m; fn?.(); },
    get listening() { return fn !== null; },
  };
}

describe("applyTheme", () => {
  test("dark sets class, data-theme and color-scheme", () => {
    const r = fakeRoot();
    applyTheme("dark", r.el);
    expect(r.classes.has("dark")).toBe(true);
    expect(r.dataset.theme).toBe("dark");
    expect(r.style.colorScheme).toBe("dark");
    applyTheme("light", r.el);
    expect(r.classes.has("dark")).toBe(false);
    expect(r.dataset.theme).toBe("light");
  });
});

describe("followSystemTheme", () => {
  test("applies and follows changes until stopped", () => {
    const r = fakeRoot(), q = fakeQuery(true);
    const stop = followSystemTheme(r.el, q as never);
    expect(r.classes.has("dark")).toBe(true);
    q.flip(false);
    expect(r.classes.has("dark")).toBe(false);
    stop();
    q.flip(true);
    expect(r.classes.has("dark")).toBe(false);
  });
});

describe("hostThemeFollower", () => {
  test("system theme until the host sends one, then the host wins", () => {
    const r = fakeRoot(), q = fakeQuery(false);
    const follow = hostThemeFollower(r.el, q as never);
    follow(undefined);
    expect(r.classes.has("dark")).toBe(false);
    follow({ theme: "dark" });
    expect(r.classes.has("dark")).toBe(true);
    expect(q.listening).toBe(false);
    q.flip(false);
    expect(r.classes.has("dark")).toBe(true);
    follow({ theme: "light" });
    expect(r.classes.has("dark")).toBe(false);
  });
  test("a context without theme keeps following the system", () => {
    const r = fakeRoot(), q = fakeQuery(false);
    const follow = hostThemeFollower(r.el, q as never);
    follow({});
    q.flip(true);
    expect(r.classes.has("dark")).toBe(true);
  });
  test("applies host style variables", () => {
    const r = fakeRoot();
    hostThemeFollower(r.el, fakeQuery(false) as never)({ styles: { variables: { "--color-background-primary": "#111" } as never } });
    expect(r.vars["--color-background-primary"]).toBe("#111");
  });
});
