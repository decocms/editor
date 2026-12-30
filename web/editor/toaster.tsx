// On a phone it is at the top: the pill and the keyboard are at the foot.
// One Toaster for the editor, however many places mount it (the site editor and every open schema form).
import { tr } from "@/i18n/use-t.ts";
import { Toaster } from "@decocms/ui/components/sonner.tsx";
import { useEffect, useState } from "react";
import { useNarrow } from "./focus";

/** The height of the strip over the screen (linked-draft.tsx), while it is there. */
export const STRIP_HEIGHT = "--linked-strip-height";

let toasters = 0;
export function OneToaster() {
  const [first, setFirst] = useState(false);
  const phone = useNarrow();
  useEffect(() => {
    toasters++;
    if (toasters === 1) setFirst(true);
    return () => {
      toasters--;
    };
  }, []);
  return first ? <Toaster position={phone ? "top-center" : "bottom-right"} mobileOffset={{ top: `calc(16px + var(${STRIP_HEIGHT}, 0px))` }} containerAriaLabel={tr("ui.notifications")} /> : null;
}
