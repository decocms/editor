// The preview's "site did not respond" message (web/editor/content.tsx `usePreviewNoResponse`): only while the shown
// frame did not answer, and never against a page that is slow but there.
import { createRoot, useDom } from "../dom";
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { type PreviewFrames, promoteFrame, requestFrame, usePreviewNoResponse, withAnswer } from "../../web/editor/content";

useDom();

const LATE = 60;
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const first = { url: "https://preview.example/", key: "first" };
const second = { url: "https://preview.example/", key: "second" };
const onlyFirst: PreviewFrames = requestFrame({ shown: null, incoming: null }, first);
const reloading = requestFrame(onlyFirst, second);

const wins = { shown: {} as Window, incoming: {} as Window };
const now = { noResponse: false, answer: (_: string | null | undefined) => {} };
function Preview({ frames }: { frames: PreviewFrames }) {
  Object.assign(now, usePreviewNoResponse(frames, () => wins, LATE));
  return null;
}
const ready = (source: Window) =>
  act(async () => void window.dispatchEvent(new MessageEvent("message", { data: { type: "deco:ready" }, source: source as never })));

let unmount = async () => {};
afterEach(() => unmount());
async function mount(frames: PreviewFrames) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = (f: PreviewFrames) => act(async () => root.render(<Preview frames={f} />));
  await show(frames);
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return show;
}

test("a page that never answers: the message after the wait, gone when the page loads late", async () => {
  await mount(onlyFirst);
  expect(now.noResponse).toBe(false);
  await wait(LATE + 20);
  expect(now.noResponse).toBe(true);
  await act(async () => now.answer(first.key));
  expect(now.noResponse).toBe(false);
});

test("a page that loaded in time never shows it", async () => {
  await mount(onlyFirst);
  await act(async () => now.answer(first.key));
  await wait(LATE + 20);
  expect(now.noResponse).toBe(false);
});

test("deco:ready is an answer, also when the load event never comes; another window's is not", async () => {
  await mount(onlyFirst);
  await ready(wins.shown);
  await wait(LATE + 20);
  expect(now.noResponse).toBe(false);
  await unmount();
  await mount(onlyFirst);
  await ready(window);
  await wait(LATE + 20);
  expect(now.noResponse).toBe(true);
});

test("a reload behind it hides it while it loads, and it comes back when that is late too, at once on its promotion", async () => {
  const show = await mount(onlyFirst);
  await wait(LATE + 20);
  await show(reloading);
  expect(now.noResponse).toBe(false);
  await wait(LATE + 20);
  expect(now.noResponse).toBe(true);
  await show(promoteFrame(reloading));
  expect(now.noResponse).toBe(true);
});

test("Try again (the blank frame goes, a new one is shown) starts a new wait", async () => {
  const show = await mount(onlyFirst);
  await wait(LATE + 20);
  await show({ shown: null, incoming: null });
  expect(now.noResponse).toBe(false);
  await show(requestFrame({ shown: null, incoming: null }, second));
  expect(now.noResponse).toBe(false);
  await wait(LATE + 20);
  expect(now.noResponse).toBe(true);
});

test("a reload that answers replaces the blank frame with no message", async () => {
  const show = await mount(onlyFirst);
  await wait(LATE + 20);
  await show(reloading);
  await ready(wins.incoming);
  await show(promoteFrame(reloading));
  await wait(LATE + 20);
  expect(now.noResponse).toBe(false);
});

test("a reload that hangs behind a page on screen shows it only once the blank frame takes the page's place", async () => {
  const show = await mount(onlyFirst);
  await act(async () => now.answer(first.key));
  await show(reloading);
  await wait(LATE + 20);
  expect(now.noResponse).toBe(false);
  await show(promoteFrame(reloading));
  expect(now.noResponse).toBe(true);
});

test("the answered frames: no repeats, only the last few", () => {
  const one = withAnswer([], "a");
  expect(withAnswer(one, "a")).toBe(one);
  expect(withAnswer(one, null)).toBe(one);
  expect(["b", "c", "d", "e"].reduce(withAnswer, one)).toEqual(["b", "c", "d", "e"]);
});
