// On a phone it is at the top: the pill and the keyboard are at the foot.
// One Toaster for the editor, however many places mount it (the site editor and every open schema form).
import { tr } from "@/i18n/use-t.ts";
import { Toaster } from "@decocms/ui/components/sonner.tsx";
import { useEffect, useState } from "react";
import { useNarrow } from "./focus";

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
  return first ? <Toaster position={phone ? "top-center" : "bottom-right"} containerAriaLabel={tr("ui.notifications")} /> : null;
}
