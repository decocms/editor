// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Loads the saved blocks a form opens (they come as index stubs until then), through the editor around the form. The
// section open being timed waits for these loads (web/editor/perf.ts, `section_open`'s `final_ms`).
import { tr } from "@/i18n/use-t.ts";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { useEffect, useState, type ReactNode } from "react";
import { useFormHost } from "../../editor/form-host";
import { sectionOpenLoads } from "../../editor/perf";

export function CmsBlockBoundary({ names, children }: { scope: unknown; names: readonly string[]; listing: Record<string, unknown>; children: ReactNode }) {
  const host = useFormHost();
  const missing = names.filter((n) => !host.loaded(n));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const key = missing.join("|");
  useEffect(() => {
    if (!missing.length) return;
    setFailed(false);
    const load = host.load(missing);
    sectionOpenLoads(missing, load);
    load.catch(() => setFailed(true));
  }, [key, attempt]);
  if (!missing.length) return children;
  if (failed)
    return (
      <div className="flex flex-col items-center gap-2 p-4 text-center text-sm">
        <p>{tr("form.blockNotLoaded")}</p>
        <Button variant="outline" size="sm" onClick={() => setAttempt((a) => a + 1)}>
          {tr("form.tryAgain")}
        </Button>
      </div>
    );
  return (
    <div className="flex items-center justify-center p-4">
      <Spinner className="size-5 text-muted-foreground" />
    </div>
  );
}
