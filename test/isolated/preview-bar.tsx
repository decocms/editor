// The bar over the preview ("Saving…" and Publish follow it) ends after the grace, also when React renders late.
import { createRoot, useDom } from "../dom";
import { expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { PREVIEW_BAR_GRACE_MS, usePreviewBar } from "../../web/editor/content";

useDom();

const seen = { on: false };
/** How long a render takes now. */
let renderMs = 0;
/** Another state changes in the same effects, as in the preview: React then runs the bar's updater in the next render. */
function Preview({ pending }: { pending: boolean }) {
  const [, setOther] = useState(0);
  useEffect(() => setOther((n) => n + 1), [pending]);
  for (const end = Date.now() + renderMs; Date.now() < end; );
  seen.on = usePreviewBar(pending);
  return null;
}

test("the preview bar ends after the grace when the render after it goes idle is slow", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = (pending: boolean) => act(async () => root.render(<Preview pending={pending} />));
  await show(true);
  expect(seen.on).toBe(true);
  renderMs = 40;
  await show(false);
  renderMs = 0;
  expect(seen.on).toBe(true);
  // Not in `act`: it would keep the timer's update until its own end, when the grace is long over.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  await new Promise((r) => setTimeout(r, PREVIEW_BAR_GRACE_MS + 400));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  expect(seen.on).toBe(false);
  await act(async () => root.unmount());
});
