// Is the MCP App running inside deco Studio? Studio's app bridge announces itself as hostInfo { name: "Studio" } on
// ui/initialize and passes the opened project in hostContext.project; either signal is enough.
type HostInfo = { name?: string } | undefined;
type HostContext = { project?: unknown } | undefined;

export function isStudioHost(hostInfo: HostInfo, hostContext?: HostContext): boolean {
  if (hostInfo?.name && /^(deco )?studio$/i.test(hostInfo.name.trim())) return true;
  return hostContext?.project != null;
}

/** The org / site selector bar and its pickers: in every MCP host but Studio, which owns the org and the project. */
export const showsSelector = (studio: boolean): boolean => !studio;

/** Optional deep-link hint ("view") from the tool result or hostContext, validated against the known sections. */
export function initialView<T extends string>(sections: readonly T[], ...hints: unknown[]): T | undefined {
  for (const h of hints) if (typeof h === "string" && (sections as readonly string[]).includes(h)) return h as T;
  return undefined;
}
