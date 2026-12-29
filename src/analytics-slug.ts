/**
 * From a site's slug to the id that its rows carry in Deco Analytics' warehouse. deco Studio knows a site by its slug
 * only; the sites that came before have rows under an older id, and only Deco Analytics has that map
 * (`GET /resolve/<slug>` of its admin API, with the person's token of Studio's `analytics` app, which must name the slug).
 *
 * On any answer but a good 200 there is no id. Never go on with the slug: it can be the id of another customer.
 * No answer, log or error here carries the id.
 */
import { ANALYTICS_SITE_ID } from "./app-token";
import type { Env } from "./env";
import { analyticsAdminOrigin } from "./site-keys-hosts";

/** The Traffic tab waits for it before it falls back to its other source. */
const TIMEOUT_MS = 3_000;

/**
 * Why there is no id: `not_loaded` (the map is not ready: no slug works yet), `in_doubt` (an operator must say whose the
 * id is), `no_permission`, `no_answer` (anything else: try again).
 */
export type NotResolved = "not_loaded" | "in_doubt" | "no_permission" | "no_answer";

export async function resolveAnalyticsSlug(env: Pick<Env, "ANALYTICS_ADMIN_ORIGIN">, slug: string, token: string, f: typeof fetch): Promise<{ id: string } | { why: NotResolved }> {
  let status = 0;
  let body: { slug?: unknown; site_id?: unknown; code?: unknown } = {};
  try {
    // Not "error": Workers refuse that value. A redirect is a status that is not 200, so it is no answer.
    const res = await f(`${analyticsAdminOrigin(env)}/resolve/${encodeURIComponent(slug)}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
    body = ((await res.json()) as typeof body | null) ?? {};
  } catch {
    // No answer, or one that is not JSON.
  }
  if (status === 200 && body.slug === slug && typeof body.site_id === "string" && ANALYTICS_SITE_ID.test(body.site_id)) return { id: body.site_id };
  const why: NotResolved =
    status === 503 && body.code === "slug_map_not_loaded" ? "not_loaded" : status === 409 && body.code === "slug_in_doubt" ? "in_doubt" : status === 403 ? "no_permission" : "no_answer";
  console.warn(JSON.stringify({ event: "site_data.analytics_resolve_failed", site: slug, status, why }));
  return { why };
}
