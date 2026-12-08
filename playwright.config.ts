import { defineConfig, devices } from "@playwright/test";

// Smoke tests against the built worker running locally in wrangler dev (no real secrets, no Studio login).
// Run `bun run build` first. Browsers run in CI only.
const PORT = 8799;
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts", // not *.spec.ts, so `bun test` never picks these up
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `bunx wrangler dev --local --port ${PORT} --ip 127.0.0.1 --var SESSION_SECRET:e2e-only-not-a-real-secret-0123456789`,
    url: `http://127.0.0.1:${PORT}/.well-known/health`,
    timeout: 120_000,
    reuseExistingServer: !process.env.CI,
  },
});
