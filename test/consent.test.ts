import { describe, expect, mock, test } from "bun:test";

mock.module("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
const { consentPage } = await import("../src/connect");

describe("consent page", () => {
  const html = consentPage({
    client: "Claude <script>",
    redirectHost: "claude.ai",
    email: "a@b.co",
    scopes: ["sites", "offline_access"],
    q: '?client_id=x&state="s"',
  });

  test("renders the same form fields", () => {
    expect(html).toContain('<form method="post">');
    expect(html).toContain('<input type="hidden" name="q" value="?client_id=x&#38;state=&#34;s&#34;">');
    expect(html).toContain('name="decision" value="approve">Allow</button>');
    expect(html).toContain('name="decision" value="deny">Cancel</button>');
    expect(html.indexOf('value="approve"')).toBeLessThan(html.indexOf('value="deny"'));
  });

  test("escapes and shows client, scopes and account", () => {
    expect(html).not.toContain("<script>");
    expect(html).toContain("Connect Claude &#60;script&#62;?");
    expect(html).toContain("sites, offline_access");
    expect(html).toContain("a@b.co");
    expect(html).toContain("<svg");
  });
});
