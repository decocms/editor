import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";

// The signed-out app asks /api/me, which answers 401: Chrome logs that as a console error. Anything else is a failure.
const EXPECTED = [/status of 401/];

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => {
    if (m.type() === "error" && !EXPECTED.some((r) => r.test(m.text()))) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

test("health endpoint answers", async ({ request }) => {
  const r = await request.get("/.well-known/health");
  expect(r.status()).toBe(200);
  expect(await r.json()).toEqual({ ok: true });
});

test("app shell loads and shows sign-in when signed out", async ({ page }) => {
  const errors = collectErrors(page);
  const failed: string[] = [];
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.origin === new URL(page.url() || "http://x").origin && r.status() >= 400 && u.pathname !== "/api/me") failed.push(`${r.status()} ${u.pathname}`);
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "deco Editor" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with deco Studio" })).toBeVisible();
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
});

test("deep link while signed out also shows sign-in", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/some-org/some-site");
  await expect(page.getByRole("button", { name: "Sign in with deco Studio" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("API rejects unauthenticated calls", async ({ request }) => {
  expect((await request.get("/api/me")).status()).toBe(401);
});

test("sign-in starts the Studio OAuth redirect", async ({ request }) => {
  const r = await request.get("/auth/studio/start?next=/", { maxRedirects: 0 });
  expect(r.status()).toBe(302);
  expect(r.headers()["location"]).toContain("studio.decocms.com");
});

test("static assets referenced by the shell are served", async ({ request }) => {
  const html = await (await request.get("/")).text();
  const refs = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]!);
  expect(refs).toEqual(expect.arrayContaining(["/app.js", "/app.css"]));
  for (const ref of refs) {
    const r = await request.get(ref);
    expect(r.status(), ref).toBe(200);
  }
});
