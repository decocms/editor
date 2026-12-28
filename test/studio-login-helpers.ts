// deco Studio's token endpoint with the rules of the real one (@better-auth/oauth-provider 1.7.30 as Studio configures
// it): a refresh token works once; for 30 s a repeat gets the same answer; a repeat after that ends every login of the
// person. And a KV that, as Cloudflare's, gives each location its cached value (or its cached miss) for a minute.

export const T0 = 1_800_000_000_000;

export function fakeLoginStudio(clock: { now: number }) {
  type Row = { email: string; family: number; usedAt: number | null; answer: Record<string, unknown> | null };
  const refresh = new Map<string, Row>();
  const access = new Map<string, { email: string; until: number }>();
  let n = 0;
  const state = {
    /** `down`: no answer; `lost`: Studio renews, but its answer never arrives (once). */
    mode: "up" as "up" | "down" | "lost" | "500",
    /** While the winner's answer is not stored yet, a repeat is refused (and nothing is ended). */
    storing: false,
    renewals: 0,
    tokenCalls: 0,
  };
  const issue = (email: string) => {
    const id = ++n;
    refresh.set(`r${id}`, { email, family: id, usedAt: null, answer: null });
    access.set(`a${id}`, { email, until: clock.now + 3600_000 });
    return { access_token: `a${id}`, refresh_token: `r${id}`, expires_in: 3600 };
  };
  const endAll = (email: string) => {
    for (const [k, r] of refresh) if (r.email === email) refresh.delete(k);
    for (const [k, a] of access) if (a.email === email) access.delete(k);
  };
  const refused = () => Response.json({ error: "invalid_grant" }, { status: 400 });
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    await Promise.resolve();
    if (state.mode === "down") throw new TypeError("fetch failed");
    if (state.mode === "500") return new Response("oops", { status: 500 });
    if (url.endsWith("/api/auth/mcp/userinfo")) {
      const a = access.get((new Headers(init?.headers).get("authorization") ?? "").slice(7));
      return a && a.until > clock.now ? Response.json({ email: a.email, email_verified: true, name: "Ana" }) : new Response(null, { status: 401 });
    }
    if (url.endsWith("/api/auth/mcp/token")) {
      state.tokenCalls++;
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "authorization_code") return Response.json(issue(body.get("code")!));
      const row = refresh.get(body.get("refresh_token")!);
      if (!row) return refused();
      if (row.usedAt !== null) {
        if (clock.now - row.usedAt <= 30_000) return row.answer && !state.storing ? Response.json(row.answer) : refused();
        endAll(row.email);
        return refused();
      }
      row.usedAt = clock.now;
      row.answer = issue(row.email);
      state.renewals++;
      if (state.mode === "lost") {
        state.mode = "up";
        throw new TypeError("connection reset");
      }
      return Response.json(row.answer);
    }
    return new Response("unexpected", { status: 599 });
  }) as typeof globalThis.fetch;
  return { state, issue, endAll, fetch, alive: (token: string) => access.has(token) };
}

export function slowKv(clock: { now: number }) {
  const store = new Map<string, string>();
  const at = () => {
    const cache = new Map<string, { value: string | null; until: number }>();
    return {
      get: async (k: string, type?: string) => {
        let hit = cache.get(k);
        if (!hit || hit.until <= clock.now) cache.set(k, (hit = { value: store.get(k) ?? null, until: clock.now + 60_000 }));
        return hit.value === null ? null : type === "json" ? JSON.parse(hit.value) : hit.value;
      },
      put: async (k: string, v: string) => {
        store.set(k, v);
        cache.set(k, { value: v, until: clock.now + 60_000 });
      },
      delete: async (k: string) => {
        store.delete(k);
        cache.set(k, { value: null, until: clock.now + 60_000 });
      },
    };
  };
  return { store, at };
}
