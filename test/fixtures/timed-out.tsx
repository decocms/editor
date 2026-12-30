// Run by test/dom.test.ts with a short limit: the first test is cut in the middle of a wait, the second must not see it.
import { afterEach, expect, test } from "bun:test";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot, tick, useDom } from "../dom";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
});
function Counter() {
  const [n, setN] = useState(0);
  return <button onClick={() => setN(n + 1)}>{n}</button>;
}
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Counter />));
};
const press = () => act(async () => document.querySelector("button")!.click());

test("too slow", async () => {
  await show();
  await tick(500);
  for (let i = 0; i < 20; i++) {
    await press();
    await tick();
  }
});
test("the next one", async () => {
  await show();
  await press();
  await tick(100);
  expect(document.querySelector("button")!.textContent).toBe("1");
});
