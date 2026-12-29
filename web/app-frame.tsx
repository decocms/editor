// The MCP app's outer element (web/mcp-app.tsx).
import { cn } from "@decocms/ui/lib/utils.ts";
import type { ReactNode } from "react";

/** `phone`, a site at 640px or less: as high as the panel that the host gives, so that the pill is always in sight. A
 * host that asks the page for its height still reads the one the editor works well in. The same elements at both widths:
 * another type here would make the open site again when a phone turns, and lose what is being typed. */
export const AppFrame = ({ phone, children }: { phone: boolean; children: ReactNode }) => (
  <div className={phone ? "min-h-[520px]" : "contents"}>
    <div className={cn("flex flex-col bg-background text-foreground", phone ? "fixed inset-0 overflow-hidden" : "h-dvh min-h-[520px]")}>{children}</div>
  </div>
);
