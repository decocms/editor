import { describe, expect, test } from "bun:test";
import { APP_ASSETS_PATH, APP_CSS_PATH, APP_JS_PATH, APP_RETRY_KEY, mcpAppPages } from "../src/app-assets";

const template = await Bun.file(new URL("../web/mcp.html", import.meta.url)).text();

describe("the MCP app's two pages (scripts/build.ts)", () => {
  const { bundle, shell } = mcpAppPages(template, "boot()", ".x{color:red}");

  test("the /app shell loads the code and CSS from the asset paths, nothing inline", () => {
    expect(APP_JS_PATH.startsWith(APP_ASSETS_PATH) && APP_CSS_PATH.startsWith(APP_ASSETS_PATH)).toBe(true);
    expect(shell).toContain(`<link rel="stylesheet" href="${APP_CSS_PATH}">`);
    expect(shell).toContain(`<script type="module" src="${APP_JS_PATH}" onerror="`);
    expect(shell).not.toContain("boot()");
    expect(shell).not.toContain(".x{color:red}");
    expect(shell).not.toContain("<!-- APP -->");
    expect(shell).not.toContain("<!-- CSS -->");
  });

  test("the shell's script reloads once when its code fails to load, then writes a line into #root", () => {
    const onerror = shell.match(/<script type="module" src="[^"]+" onerror="([^"]+)"><\/script>/)?.[1];
    expect(onerror).toBeDefined();
    const run = (stamp: string | null, lang = "en-US", storage = true) => {
      const store = new Map<string, string>(stamp === null ? [] : [[APP_RETRY_KEY, stamp]]);
      const root = { textContent: "" };
      let reloads = 0;
      const sessionStorage = storage
        ? { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
        : { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
      new Function("sessionStorage", "location", "document", "navigator", onerror!)(
        sessionStorage,
        { reload: () => reloads++ },
        { getElementById: (id: string) => (id === "root" ? root : null) },
        { language: lang },
      );
      return { reloads, text: root.textContent, stamp: store.get(APP_RETRY_KEY) };
    };
    const first = run(null);
    expect(first.reloads).toBe(1);
    expect(first.text).toBe("");
    expect(Number(first.stamp)).toBeGreaterThan(0);
    // Already reloaded in this tab: no loop, a message instead.
    expect(run(String(Date.now()))).toMatchObject({ reloads: 0, text: "Could not load the editor. Reload the page." });
    expect(run(String(Date.now()), "pt-BR").text).toBe("Não foi possível carregar o editor. Recarregue a página.");
    // A reload long ago (a later failure in the same tab) reloads once more.
    expect(run(String(Date.now() - 3_600_000)).reloads).toBe(1);
    // No sessionStorage (a sandbox): no reload, so no loop.
    expect(run(null, "en", false)).toMatchObject({ reloads: 0, text: "Could not load the editor. Reload the page." });
  });

  test("the srcdoc resource is self-contained: inline code and CSS, no /app-assets/", () => {
    expect(bundle).toContain('<script type="module">boot()</script>');
    expect(bundle).toContain("<style>.x{color:red}</style>");
    expect(bundle).not.toContain(APP_ASSETS_PATH);
    expect(bundle).not.toContain("<!-- APP -->");
  });

  test("a template without a placeholder throws instead of shipping a page without code or CSS", () => {
    expect(() => mcpAppPages(template.replace("<!-- APP -->", ""), "boot()", "")).toThrow("<!-- APP -->");
    expect(() => mcpAppPages(template.replace("<style><!-- CSS --></style>", "<style></style>"), "boot()", "")).toThrow("<!-- CSS -->");
  });
});
