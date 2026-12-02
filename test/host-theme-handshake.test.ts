// Reproduces Studio's handshake with the editor page: a real AppBridge (host) sending theme "dark" over the editor's
// OriginPinnedTransport, the page's App + hostThemeFollower on the other side.
import { describe, expect, test } from "bun:test";
import { App } from "@modelcontextprotocol/ext-apps";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { OriginPinnedTransport } from "../web/host-transport";
import { hostThemeFollower } from "../web/theme";

type L = (e: MessageEvent) => void;
function fakeWindow(origin: string) {
  const ls = new Set<L>();
  const w = {
    origin,
    addEventListener: (_: string, l: L) => ls.add(l),
    removeEventListener: (_: string, l: L) => ls.delete(l),
    dispatch: (data: unknown, from: { origin: string }) => queueMicrotask(() => ls.forEach((l) => l({ data, origin: from.origin, source: from } as unknown as MessageEvent))),
    postMessage: (_d: unknown, _o: string) => {},
  };
  return w;
}
function fakeRoot() {
  const cls = new Set<string>();
  return {
    classList: { toggle: (c: string, on?: boolean) => (on ? cls.add(c) : cls.delete(c), !!on), contains: (c: string) => cls.has(c) },
    dataset: {} as Record<string, string>,
    style: { colorScheme: "", setProperty() {} },
  };
}
const lightOs = { matches: false, addEventListener() {}, removeEventListener() {} };

describe("host theme handshake", () => {
  test("theme dark from ui/initialize and host-context-changed is applied", async () => {
    const studio = fakeWindow("https://studio.decocms.com");
    const page = fakeWindow("https://editor.decocms.com");
    studio.postMessage = (d) => studio.dispatch(d, page); // posting to a window delivers to its listeners
    page.postMessage = (d) => page.dispatch(d, studio);

    const ctx = (theme: "light" | "dark") => ({ theme, styles: { variables: { "--color-background-primary": "x" } }, displayMode: "inline" as const });
    const bridge = new AppBridge(null, { name: "Studio", version: "1.0.0" }, { serverTools: {} }, { hostContext: ctx("dark") });
    await bridge.connect(new OriginPinnedTransport(page as unknown as Window, page.origin, studio as unknown as Window));

    const el = fakeRoot();
    const follow = hostThemeFollower(el as never, lightOs);
    expect(el.dataset.theme).toBe("light");
    const app = new App({ name: "t", version: "0" }, {}, { autoResize: false });
    app.onhostcontextchanged = follow;
    await app.connect(new OriginPinnedTransport(studio as unknown as Window, studio.origin, page as unknown as Window));
    follow(app.getHostContext());
    expect(app.getHostContext()?.theme).toBe("dark");
    expect(el.dataset.theme).toBe("dark");
    expect(el.classList.contains("dark")).toBe(true);

    bridge.setHostContext(ctx("light"));
    await new Promise((r) => setTimeout(r, 10));
    expect(el.dataset.theme).toBe("light");
    bridge.setHostContext(ctx("dark"));
    await new Promise((r) => setTimeout(r, 10));
    expect(el.dataset.theme).toBe("dark");
  });
});
