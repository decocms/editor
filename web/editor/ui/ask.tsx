// A question before something that cannot wait for "Undo": it changes the live site, or it deletes for good. A dialog, or
// the drawer of the bar on a phone. A "no" (Cancel, Escape, a tap outside) gives the focus back to the button that asked.
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@decocms/ui/components/alert-dialog.tsx";
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { tr } from "@/i18n/use-t.ts";
import { BigButton, PillOver, usePill } from "../pill";

/** The button that says yes does nothing for this long after the question opened. */
export const ANSWER_AFTER_MS = 600;

/** Around that button: the drawer can open with it under the finger that asked, and then a double tap answers too. A
 * press counts only when it starts here after the wait; a key has no press, only the wait. */
function AfterReading({ open, children }: { open: boolean; children: ReactNode }) {
  const since = useRef(Infinity);
  const pressed = useRef(false);
  useLayoutEffect(() => {
    since.current = open ? performance.now() : Infinity;
    pressed.current = false;
  }, [open]);
  const ready = () => performance.now() - since.current >= ANSWER_AFTER_MS;
  return (
    <div
      className="contents"
      onPointerDownCapture={() => void (pressed.current = ready())}
      onClickCapture={(e) => {
        if (ready() && (pressed.current || e.detail === 0)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

/** What is asked. `destructive`: what it takes away does not come back. */
export interface Question {
  title: string;
  text: ReactNode;
  action: string;
  destructive?: boolean;
}

/** `question` null: closed. `onYes` runs once per question; the caller closes it. */
export function Ask({ question, onClose, onYes }: { question: Question | null; onClose(): void; onYes(): void }) {
  const phone = usePill() !== null;
  const textId = useId();
  const open = !!question;
  // The text stays while it closes.
  const last = useRef(question);
  if (question) last.current = question;
  const q = last.current;
  // One answer per question: a second tap on the closing drawer, which still shows it, is not a second yes.
  const waiting = useRef(open);
  waiting.current = open;
  const yes = () => {
    if (!waiting.current) return;
    waiting.current = false;
    onYes();
  };
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement as HTMLElement | null;
  }, [open]);
  const focusBack = () => opener.current?.isConnected && opener.current.focus({ preventScroll: true });
  useEffect(() => {
    if (!phone || !open) return;
    return () => void setTimeout(focusBack);
  }, [phone, open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (phone)
    return (
      <PillOver open={open} onClose={onClose} title={q?.title ?? ""} describedBy={textId} end={null} size="fit">
        <h2 className="px-1 pt-2 text-xl leading-[26px] font-bold tracking-[-0.015em] break-words">{q?.title}</h2>
        <div id={textId} className="px-1 pt-1.5 pb-4 text-[15px] leading-[21px] break-words text-muted-foreground">{q?.text}</div>
        <div className="flex flex-col gap-2">
          <AfterReading open={open}>
            <BigButton onClick={yes} className={q?.destructive ? "bg-destructive text-white" : undefined}>
              {q?.action}
            </BigButton>
          </AfterReading>
          <BigButton quiet onClick={onClose}>
            {tr("common.cancel")}
          </BigButton>
        </div>
      </PillOver>
    );
  return (
    <AlertDialog open={open} onOpenChange={(on) => !on && onClose()}>
      <AlertDialogContent
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focusBack();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{q?.title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{q?.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr("common.cancel")}</AlertDialogCancel>
          <AfterReading open={open}>
            <AlertDialogAction variant={q?.destructive ? "destructive" : undefined} onClick={yes}>
              {q?.action}
            </AlertDialogAction>
          </AfterReading>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
