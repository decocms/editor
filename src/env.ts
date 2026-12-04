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
  /** Signs the session cookie. `wrangler secret put SESSION_SECRET` (and the preview base config). */
  SESSION_SECRET: string;
}
