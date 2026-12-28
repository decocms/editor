// Renewing the Studio login behind a browser session and its MCP grants (src/auth.ts), against Studio's own rules for
// refresh tokens (test/studio-login-helpers.ts).
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { auth, freshSession, shareSession } from "../src/auth";
import { api } from "../src/api";
import type { Session } from "../src/session";
import { StudioError } from "../src/studio";
import { fakeLoginStudio, slowKv, T0 } from "./studio-login-helpers";

const ORIGIN = "https://editor.test";
const HOUR = 3600_000;
const clock = {
  get now() {
    return Date.now();
  },
};
let studio: ReturnType<typeof fakeLoginStudio>;
let kv: ReturnType<typeof slowKv>;
const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
const envAt = (location: ReturnType<ReturnType<typeof slowKv>["at"]>) => ({ STUDIO_ORIGIN: "https://studio.test", OAUTH_KV: location, SESSION_SECRET: "x" }) as never;
const pass = (ms: number) => setSystemTime(new Date(Date.now() + ms));

beforeEach(() => {
  setSystemTime(new Date(T0));
  studio = fakeLoginStudio(clock);
  kv = slowKv(clock);
  kv.store.set(`studio-client:${ORIGIN}`, "client");
  globalThis.fetch = studio.fetch;
  // The waits between tries pass on the test's clock.
  spyOn(globalThis, "setTimeout").mockImplementation(((f: () => void, ms = 0) => realTimeout(() => (pass(ms), f()), 0)) as never);
});
afterEach(() => {
  setSystemTime();
  globalThis.fetch = realFetch;
  (globalThis.setTimeout as unknown as { mockRestore(): void }).mockRestore();
});

const login = (id: string, email = "ana@acme.example.com"): Session => {
  const t = studio.issue(email);
  const s: Session = { email, name: null, accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + HOUR };
  kv.store.set(`session:${id}`, JSON.stringify(s));
  return s;
};

describe("renewing one session", () => {
  test("parallel requests in many locations renew once and all get the same live token", async () => {
    login("s");
    pass(HOUR);
    const got = await Promise.all(Array.from({ length: 8 }, () => freshSession(envAt(kv.at()), ORIGIN, "s")));
    expect(studio.state.renewals).toBe(1);
    expect(new Set(got.map((s) => s?.accessToken)).size).toBe(1);
    expect(studio.alive(got[0]!.accessToken)).toBe(true);
  });

  test("a request that Studio refuses while the winner's answer is being stored gets the winner's session", async () => {
    login("s");
    pass(HOUR);
    const winner = await freshSession(envAt(kv.at()), ORIGIN, "s");
    const late = kv.at();
    // This location read everything just before the winner wrote it.
    const stale = { ...late, get: async (k: string, type?: string) => (k.startsWith("renewed:") ? null : late.get(k, type)) };
    kv.store.set("session:s", JSON.stringify({ ...winner!, accessToken: "a1", refreshToken: "r1", expiresAt: T0 + HOUR }));
    studio.state.storing = true;
    const loser = freshSession(envAt(stale as never), ORIGIN, "s");
    realTimeout(() => (studio.state.storing = false), 0);
    expect((await loser)?.accessToken).toBe(winner!.accessToken);
  });

  test("a location with the old session cached, after Studio's 30 s, does not send the used token", async () => {
    login("s");
    pass(HOUR - 20_000);
    const old = kv.at();
    await old.get("session:s", "json");
    const winner = await freshSession(envAt(kv.at()), ORIGIN, "s");
    pass(45_000);
    expect((await old.get("session:s", "json")).refreshToken).toBe("r1");
    expect((await freshSession(envAt(old), ORIGIN, "s"))?.accessToken).toBe(winner!.accessToken);
    expect(studio.alive(winner!.accessToken)).toBe(true);
  });

  test("Studio down: not signed out. 503 when the token ran out, and the same session works when Studio is back", async () => {
    login("s");
    pass(HOUR - 30_000);
    studio.state.mode = "down";
    expect((await freshSession(envAt(kv.at()), ORIGIN, "s"))?.accessToken).toBe("a1");
    pass(HOUR);
    for (const mode of ["down", "500"] as const) {
      studio.state.mode = mode;
      const e = await freshSession(envAt(kv.at()), ORIGIN, "s").catch((x) => x);
      expect(e).toBeInstanceOf(StudioError);
      expect(e.status).toBe(503);
    }
    studio.state.mode = "up";
    expect(studio.alive((await freshSession(envAt(kv.at()), ORIGIN, "s"))!.accessToken)).toBe(true);
  });

  test("Studio renewed but its answer was lost: asked again at once, inside the 30 s", async () => {
    login("s");
    pass(HOUR);
    studio.state.mode = "lost";
    expect(studio.alive((await freshSession(envAt(kv.at()), ORIGIN, "s"))!.accessToken)).toBe(true);
    expect(studio.state.renewals).toBe(1);
  });

  test("Studio ended the login: null, and the stored session is not changed", async () => {
    login("s");
    const before = kv.store.get("session:s");
    studio.endAll("ana@acme.example.com");
    pass(HOUR);
    expect(await freshSession(envAt(kv.at()), ORIGIN, "s")).toBeNull();
    expect(kv.store.get("session:s")).toBe(before);
  });
});

describe("the browser and its MCP grants", () => {
  /** Signs in through the real routes and gives the login to `sids`, as /authorize does. */
  const connected = async (...sids: string[]) => {
    const app = new Hono<{ Bindings: never }>().route("/auth", auth as never).route("/api", api as never);
    app.get("/share/:sid", async (c) => c.json({ ok: !!(await shareSession(c as never, c.req.param("sid"))) }));
    const env = envAt(kv.at());
    const start = await app.request(`${ORIGIN}/auth/studio/start?next=/`, {}, env);
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const back = await app.request(`${ORIGIN}/auth/studio/callback?code=ana@acme.example.com&state=${state}`, { headers: { cookie: start.headers.get("set-cookie")!.split(";")[0]! } }, env);
    const cookie = back.headers.getSetCookie().find((s) => s.startsWith("sites_session="))!.split(";")[0]!;
    const get = (path: string) => app.request(`${ORIGIN}${path}`, { headers: { cookie } }, envAt(kv.at()));
    for (const sid of sids) expect(await (await get(`/share/${sid}`)).json()).toEqual({ ok: true });
    return { get };
  };

  test("hours apart, each renews without ending the other's login", async () => {
    const { get } = await connected("grant-1", "grant-2");
    // Before the fix the second record sent the refresh token that the first had used, and Studio ended all three.
    for (let hour = 0; hour < 5; hour++) {
      pass(HOUR);
      expect((await get("/share/other")).status).toBe(200);
      pass(10 * 60_000);
      const g1 = await freshSession(envAt(kv.at()), ORIGIN, "grant-1");
      expect(studio.alive(g1!.accessToken)).toBe(true);
    }
    // One that slept all that time.
    const g2 = await freshSession(envAt(kv.at()), ORIGIN, "grant-2");
    expect(studio.alive(g2!.accessToken)).toBe(true);
  });

  test("the app's API answers 502, not 401, while Studio is down", async () => {
    const { get } = await connected();
    pass(HOUR);
    studio.state.mode = "down";
    expect((await get("/api/me")).status).toBe(502);
    studio.state.mode = "up";
    expect((await get("/api/me")).status).toBe(200);
  });
});
