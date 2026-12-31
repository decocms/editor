// A page that loads but never says deco:ready (web/editor/content.tsx `usePreviewNoResponse` with `auto`, wired as in
// `DraftPreview`): it is loaded again once by itself, with no message and a new `preview_load` row with `retried`; the
// message shows only when that page is silent too, and a new target gets its own single retry.
import { createRoot, useDom } from "../dom";
import { afterEach, expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { type PreviewFrames, promoteFrame, requestFrame, usePreviewLoadFlow, usePreviewNoResponse } from "../../web/editor/content";
import { setEditorFlowSink, type EditorFlowProps } from "../../web/editor/perf";

useDom();

const GRACE = 30;
const DELAY = 20;
const LATE = 400;
const OPTS = { timeoutMs: LATE, graceMs: GRACE, finalWaitMs: 40 };
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const win = {} as Window;
let sent: EditorFlowProps[] = [];
const now = { noChannel: false, noResponse: false, retries: 0, shown: null as string | null, load: () => {}, loadIncoming: () => {}, final: () => {} };

function Preview({ target }: { target: string }) {
  const [frames, setFrames] = useState<PreviewFrames>({ shown: null, incoming: null });
  const [reloads, setReloads] = useState(0);
  const key = `${target}#${reloads}`;
  useEffect(() => setFrames((f) => requestFrame(f, { url: `https://preview.example/${target}`, key })), [key]);
  const flow = usePreviewLoadFlow(!!frames.shown, () => [win], () => ({ surface: "draft" }), OPTS);
  const retry = () => {
    setFrames({ shown: null, incoming: null });
    setReloads((n) => n + 1);
  };
  const auto = () => {
    now.retries++;
    flow.again({ retried: true });
    retry();
  };
  const r = usePreviewNoResponse(frames, () => ({ shown: win }), LATE, GRACE, { target, retry: auto, delayMs: DELAY });
  Object.assign(now, {
    noChannel: r.noChannel,
    noResponse: r.noResponse,
    shown: frames.shown?.key ?? null,
    load: () => {
      r.answer(frames.shown?.key);
      flow.loaded(true);
    },
    // The frame loading behind the shown one (another page) loads and comes on screen.
    loadIncoming: () => {
      r.answer(frames.incoming?.key);
      flow.loaded(true);
      setFrames(promoteFrame);
    },
    final: () => flow.final(),
  });
  return null;
}

const ready = () => act(async () => void window.dispatchEvent(new MessageEvent("message", { data: { type: "deco:ready" }, source: win as never })));
const load = () => act(async () => now.load());
/** The grace, then the wait before the retry (each a wait of its own: act flushes the updates at its end). */
const graceThenRetry = async () => {
  await wait(GRACE + 10);
  await wait(DELAY + 10);
};

let unmount = async () => {};
afterEach(async () => {
  await unmount();
  setEditorFlowSink(null);
});
async function mount(target = "a") {
  sent = [];
  now.retries = 0;
  setEditorFlowSink((d) => sent.push(d));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = (t: string) => act(async () => root.render(<Preview target={t} />));
  await show(target);
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
    unmount = async () => {};
  };
  return show;
}

test("a silent page is loaded again once, with no message; the reload connects and its row is ok with retried", async () => {
  await mount();
  expect(now.shown).toBe("a#0");
  await load();
  await wait(GRACE + 10);
  // The silent load keeps its own row, as before.
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ flow: "preview_load", outcome: "error", error_kind: "no_channel" });
  expect(sent[0]!.retried).toBeUndefined();
  expect(now.noChannel).toBe(false);
  await wait(DELAY + 10);
  expect(now.retries).toBe(1);
  expect(now.shown).toBe("a#1");
  await ready();
  await load();
  await act(async () => now.final());
  await graceThenRetry();
  expect(now.noChannel).toBe(false);
  expect(now.retries).toBe(1);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({ flow: "preview_load", outcome: "ok", retried: true });
});

test("a reload that is silent too: the message, after exactly one retry", async () => {
  await mount();
  await load();
  await graceThenRetry();
  expect(now.retries).toBe(1);
  expect(now.noChannel).toBe(false);
  await load();
  await wait(GRACE + 10);
  expect(now.noChannel).toBe(true);
  await graceThenRetry();
  await graceThenRetry();
  expect(now.retries).toBe(1);
  expect(now.noChannel).toBe(true);
  expect(sent.map((e) => [e.outcome, e.error_kind, e.retried])).toEqual([
    ["error", "no_channel", undefined],
    ["error", "no_channel", true],
  ]);
});

test("another target after a retry gets its own single retry", async () => {
  const show = await mount();
  await load();
  await graceThenRetry();
  await load();
  await wait(GRACE + 10);
  expect(now.noChannel).toBe(true);
  expect(now.retries).toBe(1);
  await show("b");
  await act(async () => now.loadIncoming());
  expect(now.shown).toBe("b#1");
  await wait(GRACE + 10);
  expect(now.noChannel).toBe(false);
  await wait(DELAY + 10);
  expect(now.retries).toBe(2);
  expect(now.shown).toBe("b#2");
  await load();
  await graceThenRetry();
  expect(now.noChannel).toBe(true);
  expect(now.retries).toBe(2);
});

test("no retry while another page loads behind the silent one; that page, once on screen and silent, gets its own", async () => {
  const show = await mount();
  await load();
  await graceThenRetry();
  expect(now.retries).toBe(1);
  await load();
  await wait(GRACE + 10);
  expect(now.noChannel).toBe(true);
  const rows = sent.length;
  // Page b loads behind the silent a for longer than the grace and the wait: a stays on screen, nothing is retried.
  await show("b");
  expect(now.shown).toBe("a#1");
  await graceThenRetry();
  await graceThenRetry();
  await graceThenRetry();
  expect(now.retries).toBe(1);
  expect(now.shown).toBe("a#1");
  expect(sent.slice(rows).filter((e) => e.retried)).toEqual([]);
  // b comes on screen, silent: its own single retry, then the message.
  await act(async () => now.loadIncoming());
  expect(now.shown).toBe("b#1");
  await graceThenRetry();
  expect(now.retries).toBe(2);
  expect(now.shown).toBe("b#2");
  await load();
  await graceThenRetry();
  await graceThenRetry();
  expect(now.noChannel).toBe(true);
  expect(now.retries).toBe(2);
});

test("a late deco:ready before the retry cancels it", async () => {
  await mount();
  await load();
  await wait(GRACE + 5);
  await ready();
  await wait(DELAY + 20);
  expect(now.retries).toBe(0);
  expect(now.noChannel).toBe(false);
});

test("a page that never loads is not retried by itself: 'did not respond' as before", async () => {
  await mount();
  await wait(LATE + 40);
  expect(now.noResponse).toBe(true);
  expect(now.retries).toBe(0);
});
