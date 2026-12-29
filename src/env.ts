import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  ASSETS: Fetcher;
  /** Sessions (`session:<id>`), Studio client ids per origin, and the OAuth provider's grants and tokens. */
  OAUTH_KV: KVNamespace;
  /** Injected by @cloudflare/workers-oauth-provider. */
  OAUTH_PROVIDER: OAuthHelpers;
  STUDIO_ORIGIN: string;
  /** Public CDN of v8 releases (R2), e.g. https://delivery.decocms.com. */
  DELIVERY_ORIGIN?: string;
  /** The delivery bucket (`deco-delivery`, served at delivery.decocms.com), which Studio also writes: drafts and releases of v8 sites. */
  DELIVERY?: R2Bucket;
  /** One Durable Object per site, next to the delivery bucket, that runs checked saves (src/cms/site-object.ts). */
  CMS_SITE?: DurableObjectNamespace;
  /** Cloudflare API token with only Zone › Cache Purge on decocms.com: purges latest.json after a publish or rollback. Secret. */
  CF_PURGE_API_TOKEN?: string;
  /** The decocms.com zone (delivery.decocms.com), for the purge. */
  CF_DELIVERY_ZONE_ID?: string;
  /**
   * The sites whose drafts, publish, rollback and releases this editor owns (comma list, `*` = every site). The other
   * sites stay on Studio's routes (src/cms/legacy.ts) until the purge token is set and the teams were told.
   */
  CMS_EDITOR_SITES?: string;
  /** The editor's RUM rows (src/rum.ts). Absent in Previews: POST /rum then writes nothing. */
  RUM?: D1Database;
  /** Rate Limiting of POST /rum per client address (wrangler.jsonc `ratelimits`). Absent: the isolate's memory. */
  RUM_LIMIT?: RateLimit;
  /** Signs the session cookie. `wrangler secret put SESSION_SECRET` (and the preview base config). */
  SESSION_SECRET: string;
  /** The telemetry warehouse (stats-lake ClickHouse, HTTP URL) the Monitor's top paths read directly (src/monitor-paths.ts). */
  CLICKHOUSE_ANALYTICS_ADDRESS?: string;
  /** Its read-only user (default "admin_monitor"). */
  CLICKHOUSE_ANALYTICS_USERNAME?: string;
  /** Its password. Secret: `wrangler secret put CLICKHOUSE_ANALYTICS_PASSWORD`. */
  CLICKHOUSE_ANALYTICS_PASSWORD?: string;
  /**
   * The org customer lake (ClickHouse HTTPS URL) the Monitor's audience reads directly (src/monitor-audience.ts), as
   * Studio's same-named vars. Without the URL, admin password and tenant secret (or the control plane below), Studio
   * answers the audience.
   */
  CUSTOMER_LAKE_URL?: string;
  /** The lake user that may only create the per-org users (default "customer_lake_user_admin"). */
  CUSTOMER_LAKE_ADMIN_USERNAME?: string;
  /** Its password. Secret. */
  CUSTOMER_LAKE_ADMIN_PASSWORD?: string;
  /** Derives each org lake user's password (HMAC). Secret. */
  CUSTOMER_LAKE_TENANT_SECRET?: string;
  /** The hosting control plane's REST base URL: a site's Deco Analytics registration (`/sites/:site/analytics/status`). */
  CONTROLPLANE_REST_URL?: string;
  /** Its service token. Secret. */
  CONTROLPLANE_SERVICE_TOKEN?: string;
  /** Deco Analytics' admin API, where a site's allowed hosts are (src/site-keys-hosts.ts). Default: its public workers.dev address. */
  ANALYTICS_ADMIN_ORIGIN?: string;
  /** OneDollarStats' backend key, the audience fallback for sites without Deco Analytics. Secret. */
  ONEDOLLAR_BACKEND_API_KEY?: string;
  /**
   * Deco Analytics' ClickHouse (HTTPS URL, database `analytics`), read as `editor_reader` (src/site-analytics.ts). It is
   * not the warehouse of CLICKHOUSE_ANALYTICS_*, which is the server telemetry.
   */
  SITE_ANALYTICS_DB_ADDRESS?: string;
  /** The password of `editor_reader`. Secret. Without it, or the address, visitor data is not available. */
  SITE_ANALYTICS_DB_PASSWORD?: string;
}

/** deco Studio's origin (the identity provider): `STUDIO_ORIGIN`, without a trailing slash. */
export const studioOrigin = (env: Pick<Env, "STUDIO_ORIGIN">) => (env.STUDIO_ORIGIN || "https://studio.decocms.com").replace(/\/+$/, "");
