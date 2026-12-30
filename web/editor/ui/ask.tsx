// A question before something that cannot wait for "Undo": it changes the live site, or it deletes for good. A dialog, or
// the drawer of the bar on a phone. A "no" (Cancel, Escape, a tap outside) gives the focus back to the button that asked.
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@decocms/ui/components/alert-dialog.tsx";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { tr } from "@/i18n/use-t.ts";
import { BigButton, PillOver, usePill } from "../pill";
import { useOpener } from "./opener";
import { Settled } from "./settled";

/** What is asked. `destructive`: what it takes away does not come back. */
export interface Question {
  title: string;
  text: ReactNode;
  action: string;
  destructive?: boolean;
  /** What takes the focus when it closes (a field: only after a "no"), when it is not the button that asked: the field someone was typing in. */
  backTo?: HTMLElement | null;
}

/** `question` null: closed. A yes closes it (`onClose`) and then runs `onYes`, once per question. */
export function Ask({ question, onClose, onYes }: { question: Question | null; onClose(): void; onYes(): void }) {
  const phone = usePill() !== null;
  const textId = useId();
  const open = !!question;
  // The text stays while it closes.
  const last = useRef(question);
  if (question) last.current = question;
  const q = last.current;
  // One answer per question: a second tap on the closing drawer, which still shows it, is not a second yes.
  // It counts from the opening, not from a render: the caller may render while its answer runs.
  const waiting = useRef(false);
  const agreed = useRef(false);
  useLayoutEffect(() => {
    waiting.current = open;
    if (open) agreed.current = false;
  }, [open]);
  const yes = () => {
    if (!waiting.current) return;
    waiting.current = false;
    agreed.current = true;
    onClose();
    onYes();
  };
  // A field does not get it after a yes: its form saves, or goes.
  const backTo = !open && agreed.current && q?.backTo?.matches("input,textarea,select") ? null : q?.backTo;
  const focusBack = useOpener(open, backTo);
  if (phone)
    return (
      <PillOver open={open} onClose={onClose} title={q?.title ?? ""} describedBy={textId} backTo={backTo} end={null} size="fit">
        <h2 className="px-1 pt-2 text-xl leading-[26px] font-bold tracking-[-0.015em] break-words">{q?.title}</h2>
        <div id={textId} className="px-1 pt-1.5 pb-4 text-[15px] leading-[21px] break-words text-muted-foreground">{q?.text}</div>
        <div className="flex flex-col gap-2">
          <Settled at={String(open)}>
            <BigButton onClick={yes} className={q?.destructive ? "bg-destructive text-white dark:bg-[oklch(0.56_0.21_27)]" : undefined}>
              {q?.action}
            </BigButton>
          </Settled>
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
          <Settled at={String(open)}>
            <AlertDialogAction variant={q?.destructive ? "destructive" : undefined} onClick={yes}>
              {q?.action}
            </AlertDialogAction>
          </Settled>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
