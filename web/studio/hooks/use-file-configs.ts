// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// One storage: the site's (deco Editor picks it on the server, see src/assets.ts), with the id "site".
import { useAssets } from "../../editor/assets";

export interface FileConfigInfo {
  id: string;
  name: string;
  description: string | null;
  bucket: string;
  region: string;
  endpoint: string | null;
  forcePathStyle: boolean;
  prefix: string | null;
  publicUrlBase: string | null;
  credentialType: "static" | "sts-session" | "managed";
  refreshUrl: string | null;
  siteSlug: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export const SITE_CONFIG_ID = "site";
const SITE_CONFIG: FileConfigInfo = {
  id: SITE_CONFIG_ID,
  name: "Site assets",
  description: null,
  bucket: SITE_CONFIG_ID,
  region: "",
  endpoint: null,
  forcePathStyle: false,
  prefix: null,
  publicUrlBase: null,
  credentialType: "managed",
  refreshUrl: null,
  siteSlug: null,
  createdBy: "",
  createdAt: "",
  updatedBy: "",
  updatedAt: "",
};

export function useFileConfigsQuery(_opts?: { enabled?: boolean }) {
  const api = useAssets();
  return { data: { configs: api ? [SITE_CONFIG] : [] }, isLoading: false, isError: false, error: null };
}
