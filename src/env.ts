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
  /** Signs the session cookie. `wrangler secret put SESSION_SECRET` (and the preview base config). */
  SESSION_SECRET: string;
}
