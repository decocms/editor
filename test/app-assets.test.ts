import { describe, expect, test } from "bun:test";
import { APP_ASSETS_PATH, APP_CSS_PATH, APP_JS_PATH, mcpAppPages } from "../src/app-assets";

const template = await Bun.file(new URL("../web/mcp.html", import.meta.url)).text();

describe("the MCP app's two pages (scripts/build.ts)", () => {
  const { bundle, shell } = mcpAppPages(template, "boot()", ".x{color:red}");

  test("the /app shell loads the code and CSS from the asset paths, nothing inline", () => {
    expect(APP_JS_PATH.startsWith(APP_ASSETS_PATH) && APP_CSS_PATH.startsWith(APP_ASSETS_PATH)).toBe(true);
    expect(shell).toContain(`<link rel="stylesheet" href="${APP_CSS_PATH}">`);
    expect(shell).toContain(`<script type="module" src="${APP_JS_PATH}"></script>`);
    expect(shell).not.toContain("boot()");
    expect(shell).not.toContain(".x{color:red}");
    expect(shell).not.toContain("<!-- APP -->");
    expect(shell).not.toContain("<!-- CSS -->");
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
