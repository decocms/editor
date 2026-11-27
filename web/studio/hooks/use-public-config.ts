// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// No Google Maps key here: the map field falls back to its manual inputs.
export interface PublicConfig {
  googleMapsApiKey?: string;
}
export function usePublicConfig(): PublicConfig {
  return {};
}
