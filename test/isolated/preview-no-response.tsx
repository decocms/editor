// The preview's "site did not respond" message (web/editor/content.tsx `usePreviewNoResponse`): only while the shown
// frame did not answer, and never against a page that is slow but there. And "the page did not connect to the editor"
// (`noChannel`): the page loaded but never said deco:ready (the `no_channel` of preview_load).
import { createRoot, useDom } from "../dom";
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { PreviewNoChannel, type PreviewFrames, promoteFrame, requestFrame, usePreviewNoResponse, withAnswer } from "../../web/editor/content";

useDom();

const LATE = 60;
const GRACE = 30;
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const first = { url: "https://preview.example/", key: "first" };
const second = { url: "https://preview.example/", key: "second" };
const onlyFirst: PreviewFrames = requestFrame({ shown: null, incoming: null }, first);
const reloading = requestFrame(onlyFirst, second);

const wins = { shown: {} as Window, incoming: {} as Window };
const now = { noResponse: false, noChannel: false, answer: (_: string | null | undefined) => {}, dismiss: () => {} };
function Preview({ frames }: { frames: PreviewFrames }) {
  Object.assign(now, usePreviewNoResponse(frames, () => wins, LATE, GRACE));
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

test("a page that loads but never says deco:ready: never 'did not respond', but 'did not connect' after the grace", async () => {
  await mount(onlyFirst);
  await act(async () => now.answer(first.key));
  expect(now.noChannel).toBe(false);
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(true);
  await wait(LATE);
  expect(now.noResponse).toBe(false);
  expect(now.noChannel).toBe(true);
});

test("a page that loads and says deco:ready, before or late, does not show 'did not connect'", async () => {
  await mount(onlyFirst);
  await ready(wins.shown);
  await act(async () => now.answer(first.key));
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(false);
  await unmount();
  await mount(onlyFirst);
  await act(async () => now.answer(first.key));
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(true);
  await ready(wins.shown);
  expect(now.noChannel).toBe(false);
});

test("a page that never loads is 'did not respond', not 'did not connect'; another window's deco:ready does not connect it", async () => {
  await mount(onlyFirst);
  await ready(window);
  await wait(LATE + 20);
  expect(now.noResponse).toBe(true);
  expect(now.noChannel).toBe(false);
});

test("Try again and a reload start a new grace: a connected reload clears it", async () => {
  const show = await mount(onlyFirst);
  await act(async () => now.answer(first.key));
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(true);
  await show(reloading);
  await ready(wins.incoming);
  await act(async () => now.answer(second.key));
  await show(promoteFrame(reloading));
  expect(now.noChannel).toBe(false);
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(false);
  await show({ shown: null, incoming: null });
  expect(now.noChannel).toBe(false);
});

test("closing 'did not connect' hides it for that frame only: a reload that does not connect either shows it again", async () => {
  const show = await mount(onlyFirst);
  await act(async () => now.answer(first.key));
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(true);
  await act(async () => now.dismiss());
  expect(now.noChannel).toBe(false);
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(false);
  await show(reloading);
  await act(async () => now.answer(second.key));
  await show(promoteFrame(reloading));
  expect(now.noChannel).toBe(false);
  await wait(GRACE + 20);
  expect(now.noChannel).toBe(true);
});

test("the 'did not connect' banner: Try again and a close button with its own label", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const calls: string[] = [];
  await act(async () => root.render(<PreviewNoChannel onRetry={() => calls.push("retry")} onDismiss={() => calls.push("dismiss")} />));
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const banner = host.querySelector('[data-testid="preview-no-channel"]')!;
  expect(banner.getAttribute("role")).toBe("status");
  const close = banner.querySelector('button[aria-label]') as HTMLButtonElement;
  expect(close.getAttribute("aria-label")).toBeTruthy();
  expect(close.getAttribute("aria-label")).not.toBe("content.hidePageDidNotConnect");
  await act(async () => close.click());
  const retry = [...banner.querySelectorAll("button")].find((b) => b !== close)!;
  await act(async () => retry.click());
  expect(calls).toEqual(["dismiss", "retry"]);
});
