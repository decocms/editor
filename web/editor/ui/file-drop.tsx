// Files dropped on a part of the editor: who takes them, and the outline that says so.
import { useEffect, useRef, useState } from "react";
import { tr } from "@/i18n/use-t.ts";

/** Between two elements of the zone some browsers say that the pointer left it. A drag that is still there says so again
 * well before this. */
const LEAVE_MS = 100;

/** `zone` takes the files dropped anywhere on it. True while files are over it and `accepts` them. While it does not, a
 * drop is still stopped: the browser would open the file in the place of the editor. */
export function useFileDrop(zone: HTMLElement | null, { accepts = true, onFiles }: { accepts?: boolean; onFiles(files: FileList): void }): boolean {
  const [over, setOver] = useState(false);
  const now = useRef({ accepts, onFiles });
  now.current = { accepts, onFiles };
  useEffect(() => {
    if (!zone) return;
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const drag = (e: DragEvent) => {
      // A dragged text goes to a field, as usual.
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      clearTimeout(leaving);
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (zone.contains(e.relatedTarget as Node | null)) return;
      clearTimeout(leaving);
      leaving = setTimeout(() => setOver(false), LEAVE_MS);
    };
    const drop = (e: DragEvent) => {
      clearTimeout(leaving);
      setOver(false);
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (now.current.accepts && e.dataTransfer.files.length) now.current.onFiles(e.dataTransfer.files);
    };
    zone.addEventListener("dragover", drag);
    zone.addEventListener("dragleave", leave);
    zone.addEventListener("drop", drop);
    return () => {
      clearTimeout(leaving);
      setOver(false);
      zone.removeEventListener("dragover", drag);
      zone.removeEventListener("dragleave", leave);
      zone.removeEventListener("drop", drop);
    };
  }, [zone]);
  return over && accepts;
}

/** Over the whole of a zone, and the last of its children. The zone is `relative` and does not scroll: what scrolls is
 * inside it, so the four sides are always in sight. The pointer goes through it. */
export function DropOutline() {
  return (
    <div data-drop-outline className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/75">
      <span className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground">{tr("assets.dropToUpload")}</span>
    </div>
  );
}
