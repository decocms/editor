// What the "Site data" screen says for each refusal of its calls (src/site-keys-hosts.ts gives the code), and what to do next.
import { tr, type TranslationKey } from "@/i18n/use-t.ts";

/** Codes that share a text, as `siteData.error.<name>.title` and `.body`. A code that is not here reads `unexpected`. */
const TEXT = {
  unauthenticated: "signIn",
  studio_sign_in_required: "signIn",
  forbidden: "forbidden",
  project_not_allowed: "forbidden",
  feature_not_in_plan: "plan",
  org_blocked: "blocked",
  site_not_found: "notFound",
  org_not_found: "notFound",
  analytics_site_unproven: "unproven",
  key_pairs_disabled: "notEnabled",
  hosted_delivery_unconfigured: "notConfigured",
  app_tokens_unconfigured: "notConfigured",
  analytics_site_unavailable: "ownershipUnavailable",
  rate_limited: "tooMany",
  credential_not_supported: "openEditor",
  org_fence: "openEditor",
  studio_unreachable: "studioSilent",
  keys_unknown: "keysUnknown",
  analytics_unreachable: "analyticsSilent",
  analytics_refused: "analyticsRefused",
  not_saved: "notSaved",
  bad_hosts: "badHosts",
  hosts_changed: "hostsChanged",
} as const satisfies Record<string, string>;

export type DataErrorText = (typeof TEXT)[keyof typeof TEXT] | "unexpected";

export interface DataError {
  text: DataErrorText;
  title: string;
  body: string;
}

/** The message for an answer that is not 200. */
export function dataError(answer: { status: number; body: unknown }, site: string): DataError {
  const code = (answer.body as { code?: unknown } | null)?.code;
  const byStatus = answer.status === 401 ? "signIn" : answer.status === 403 ? "forbidden" : answer.status === 404 ? "notFound" : answer.status === 429 ? "tooMany" : "unexpected";
  const text: DataErrorText = typeof code === "string" && Object.hasOwn(TEXT, code) ? TEXT[code as keyof typeof TEXT] : byStatus;
  return { text, title: tr(`siteData.error.${text}.title` satisfies TranslationKey), body: tr(`siteData.error.${text}.body` satisfies TranslationKey, { site }) };
}
