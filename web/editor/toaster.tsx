// One Toaster for the editor, however many places mount it (the site editor and every open schema form).
import { tr } from "@/i18n/use-t.ts";
import { Toaster } from "@decocms/ui/components/sonner.tsx";
import { useEffect, useState } from "react";

let toasters = 0;
export function OneToaster() {
  const [first, setFirst] = useState(false);
  useEffect(() => {
    toasters++;
    if (toasters === 1) setFirst(true);
    return () => {
      toasters--;
    };
  }, []);
  return first ? <Toaster position="bottom-right" containerAriaLabel={tr("ui.notifications")} /> : null;
}
