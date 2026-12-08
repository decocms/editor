import { expect, test } from "bun:test";
import { pageTitle } from "../web/title";

test("site pages: section · site · deco", () => {
  expect(pageTitle({ org: "acme", site: "store", section: "releases" })).toBe("Releases · store · deco");
  expect(pageTitle({ org: "acme", site: "store", section: "settings" }, { site: "Acme Store" })).toBe("Settings · Acme Store · deco");
});

test("org home: org · deco", () => {
  expect(pageTitle({ org: "acme", site: null, section: "editor" }, { org: "Acme Inc" })).toBe("Acme Inc · deco");
  expect(pageTitle({ org: "acme", site: null, section: "editor" })).toBe("acme · deco");
});

test("no org: deco Editor", () => {
  expect(pageTitle({ org: null, site: null, section: "editor" })).toBe("deco Editor");
});
