// Files dropped on a part of the editor: who takes them, and the outline that says so.
import { useEffect, useRef, useState } from "react";
import { tr } from "@/i18n/use-t.ts";

/** Between two elements of the zone some browsers say that the pointer left it. A drag that is still there says so again
 * well before this. */
const LEAVE_MS = 100;
/** A drag that is still says so again and again. After this silence it is gone: when the element under the pointer is
 * taken away, no browser says that the pointer left. */
const SILENT_MS = 500;

/** What is dragged began in this page. Chrome gives a dragged `<img>` as a file too, and a drop would upload a copy. */
let ownDrag = false;
const files = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
const refuse = (e: DragEvent) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
};

/** Once for each page. Knows the drags that begin in the page, and stops the files that no part of it takes: the browser
 * would open them in the place of the editor. */
export function watchFileDrags(): () => void {
  const start = () => void (ownDrag = true);
  // The end does not come when the dragged element is gone. No pointer moves during a drag, so a move is an end too.
  const end = () => void (ownDrag = false);
  const stray = (e: DragEvent) => {
    // A file input takes a drop by itself.
    if (!e.defaultPrevented && files(e) && !(e.target as Element | null)?.closest?.("input[type=file]")) refuse(e);
  };
  const ends = ["dragend", "pointermove", "pointerdown"] as const;
  document.addEventListener("dragstart", start, true);
  for (const type of ends) document.addEventListener(type, end, true);
  window.addEventListener("dragover", stray);
  window.addEventListener("drop", stray);
  return () => {
    end();
    document.removeEventListener("dragstart", start, true);
    for (const type of ends) document.removeEventListener(type, end, true);
    window.removeEventListener("dragover", stray);
    window.removeEventListener("drop", stray);
  };
}

/** `zone` takes the files dropped anywhere on it. True while files are over it and `accepts` them. While it does not, a
 * drop is still stopped. */
export function useFileDrop(zone: HTMLElement | null, { accepts = true, onFiles }: { accepts?: boolean; onFiles(files: FileList): void }): boolean {
  const [over, setOver] = useState(false);
  const now = useRef({ accepts, onFiles });
  now.current = { accepts, onFiles };
  useEffect(() => {
    if (!zone) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hideIn = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => setOver(false), ms);
    };
    // A dragged text goes to a field, as usual.
    const mine = (e: DragEvent) => !e.defaultPrevented && files(e) && !ownDrag;
    const drag = (e: DragEvent) => {
      if (!mine(e)) return;
      if (!now.current.accepts) return refuse(e);
      e.preventDefault();
      setOver(true);
      hideIn(SILENT_MS);
    };
    const leave = (e: DragEvent) => {
      if (!zone.contains(e.relatedTarget as Node | null)) hideIn(LEAVE_MS);
    };
    const drop = (e: DragEvent) => {
      clearTimeout(timer);
      setOver(false);
      if (!mine(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (now.current.accepts && e.dataTransfer!.files.length) now.current.onFiles(e.dataTransfer!.files);
    };
    zone.addEventListener("dragover", drag);
    zone.addEventListener("dragleave", leave);
    zone.addEventListener("drop", drop);
    return () => {
      clearTimeout(timer);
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
