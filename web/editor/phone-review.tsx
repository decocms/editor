// Review and publish on a phone (web/editor/focus.tsx): the pill's panels over the same logic as the publish dialog
// (web/editor/publish-dialog.tsx, `usePublish`). The list of changes; one change, before and after; then the pill itself
// shows the publish while it runs, and its result.
import { tr, trn } from "@/i18n/use-t.ts";
import { Skeleton } from "@decocms/ui/components/skeleton.tsx";
import { Textarea } from "@decocms/ui/components/textarea.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { AlertCircle, CheckCircle, LinkExternal01 } from "@untitledui/icons";
import { useRef, useState } from "react";
import { useCurrentDraft, useFocus } from "./focus";
import { BigButton, Group, Label, PillOver, PillPanel } from "./pill";
import { changeDigest, MAX_NOTE, PublishCompare, STATUS_LABEL, usePublish, type PublishChange } from "./publish-dialog";

const SMALL = "h-11 shrink-0 rounded-xl px-2.5 text-[15px] active:bg-foreground/6 disabled:opacity-40 focus-ring";
const DOT = { new: "bg-success", edited: "bg-warning", removed: "bg-destructive" } as const;

/** Mounted from the first look at the changes until the result is closed: a publish goes on under the bar. */
export function PhoneReview({ onReleases }: { onReleases(): void }) {
  const f = useFocus();
  const { nav, send } = f;
  const lock = useRef(false);
  const p = usePublish(lock);
  const { ed, changes, count, failure } = p;
  const draft = useCurrentDraft();
  // Cut off: it may be live. The message says to look at Releases before another try, so that is the button.
  const unsure = failure?.code === "publish_unknown";
  const ended = p.done ? tr("common.published") : unsure ? tr("pill.publishUnsure") : tr("pill.couldNotPublish");
  /** The change that is open, and the one (or "all") whose discard waits for a yes. */
  const [seen, setSeen] = useState<PublishChange | null>(null);
  const [asking, setAsking] = useState<string | null>(null);

  const publish = async () => {
    f.setPublishing(count);
    send({ type: "close" });
    const end = await p.publish();
    f.setPublishing(null);
    // Blocks that live changed: the conflict dialog asks about each one, over the list to publish again from.
    f.open(end === "conflict" ? "review" : "result");
  };
  const run = () => void publish();

  const group = (label: string, list: PublishChange[]) =>
    list.length > 0 && (
      <>
        <Label>{label}</Label>
        <Group>
          {list.map((c) => (
            <Change
              key={c.name}
              change={c}
              lines={changeDigest(c, p.sides[c.name])}
              reading={p.sidesPending && c.status === "edited" && !p.sides[c.name]}
              asking={asking === c.name}
              busy={p.busy}
              onOpen={() => setSeen(c)}
              onAsk={(v) => setAsking(v ? c.name : null)}
              onDiscard={() => {
                setAsking(null);
                void p.discard([c.name]);
              }}
            />
          ))}
        </Group>
      </>
    );

  return (
    <>
      <PillPanel
        id="review"
        nav={nav}
        send={send}
        title={count ? trn("pill.changes", count) : tr("common.publish")}
        subtitle={draft?.label}
        back={{ label: tr("pill.menu"), go: () => send({ type: "back" }) }}
        footer={
          count > 0 && (
            <>
              {failure && (
                <p role="alert" className="pb-2.5 text-[15px] leading-5 text-destructive">
                  {failure.message}
                </p>
              )}
              <BigButton onClick={run} disabled={p.busy}>
                {p.title}
              </BigButton>
            </>
          )
        }
      >
        {count === 0 ? (
          <div className="flex flex-col items-center gap-1 px-4 pt-3 pb-5 text-center">
            <CheckCircle size={32} className="mb-1 text-success" />
            <p className="text-xl font-bold">{tr("publishDialog.everythingIsPublished")}</p>
            <p className="text-[15px] text-muted-foreground">{tr("publishDialog.yourLatestChangesAreAlreadyLive")}</p>
          </div>
        ) : (
          <>
            {p.subLine && <p className="px-1 text-[13px] leading-[18px] text-muted-foreground">{p.subLine}</p>}
            {group(tr("publishDialog.pages"), p.summary.pages)}
            {group(tr("publishDialog.blocks"), p.summary.blocks)}
            <label className="mt-4 block">
              <span className="block px-1 pb-1.5 text-[13px] leading-[18px] text-muted-foreground">{tr("publishDialog.releaseNote")}</span>
              <Textarea value={p.note} onChange={(e) => p.setEditedNote(e.target.value)} placeholder={tr("publishDialog.describeThisUpdate")} rows={2} maxLength={MAX_NOTE} className="resize-none rounded-[14px] bg-card text-base" />
            </label>
            {count > 1 && (
              <div className="mt-2 flex min-h-11 items-center justify-center">
                {asking === "all" ? (
                  <>
                    <span className="min-w-0 flex-1 pl-1 text-[15px]">
                      {tr("publishDialog.discardAllChanges")} <span className="text-muted-foreground">{tr("publishDialog.thisCantBeUndone")}</span>
                    </span>
                    <button type="button" className={SMALL} onClick={() => setAsking(null)}>
                      {tr("pill.keep")}
                    </button>
                    <button
                      type="button"
                      className={cn(SMALL, "font-semibold text-destructive")}
                      disabled={p.busy}
                      onClick={() => {
                        setAsking(null);
                        void p.discard(changes.map((c) => c.name));
                      }}
                    >
                      {tr("publishDialog.discard")}
                    </button>
                  </>
                ) : (
                  <button type="button" className={cn(SMALL, "text-destructive")} disabled={p.busy} onClick={() => setAsking("all")}>
                    {tr("publishDialog.discardAll")}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </PillPanel>
      <PillOver
        open={!!seen && nav.panel === "review"}
        onClose={() => setSeen(null)}
        title={seen?.label ?? ""}
        subtitle={seen && STATUS_LABEL[seen.status]}
        back={{ label: trn("pill.changes", count), go: () => setSeen(null) }}
        size="tall"
        bare
      >
        {seen && <PublishCompare key={`${seen.name} ${seen.pagePath}`} change={seen} sides={p.sides[seen.name]} sidesPending={p.sidesPending} phone />}
      </PillOver>
      <PillPanel id="result" nav={nav} send={send} title={ended} end={null} footer={p.done ? <Published url={ed.productionUrl} /> : <Failed onRetry={run} onReleases={unsure ? onReleases : undefined} />}>
        <div role={p.done ? "status" : "alert"} className="flex flex-col items-center gap-1 px-3 pt-4 pb-2 text-center">
          {p.done ? <CheckCircle size={32} className="mb-1.5 text-success" /> : <AlertCircle size={32} className="mb-1.5 text-destructive" />}
          <p className="text-xl leading-[26px] font-bold tracking-[-0.01em]">{ended}</p>
          <p className="max-w-full text-[15px] leading-[21px] break-words text-muted-foreground">
            {p.done ?? failure?.message}
          </p>
          {!p.done && !unsure && <p className="text-[15px] leading-[21px] text-muted-foreground">{tr("pill.changesStayInTheDraft")}</p>}
        </div>
      </PillPanel>
    </>
  );
}

function Published({ url }: { url: string | null }) {
  const { send } = useFocus();
  return (
    <div className="flex gap-2">
      {url && (
        <BigButton quiet href={url}>
          {tr("pill.seeTheSite")} <LinkExternal01 size={18} />
        </BigButton>
      )}
      <BigButton onClick={() => send({ type: "close" })}>{tr("common.done")}</BigButton>
    </div>
  );
}

function Failed({ onRetry, onReleases }: { onRetry(): void; onReleases?(): void }) {
  const { send } = useFocus();
  return (
    <div className="flex gap-2">
      <BigButton quiet onClick={() => send({ type: "close" })}>
        {tr("pill.notNow")}
      </BigButton>
      {onReleases ? (
        <BigButton
          onClick={() => {
            send({ type: "close" });
            onReleases();
          }}
        >
          {tr("editor.releases")}
        </BigButton>
      ) : (
        <BigButton onClick={onRetry}>{tr("pill.tryAgain")}</BigButton>
      )}
    </div>
  );
}

function Change({ change, lines, reading, asking, busy, onOpen, onAsk, onDiscard }: { change: PublishChange; lines: string[]; reading: boolean; asking: boolean; busy: boolean; onOpen(): void; onAsk(v: boolean): void; onDiscard(): void }) {
  const detail = change.kind === "page" ? change.pagePath : tr("publishDialog.globalSection");
  return (
    <div data-change-id={change.name} className="flex min-h-15 items-center pr-1">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 self-stretch py-2 pl-3.5 text-left active:bg-accent focus-visible:bg-accent focus-visible:outline-none">
        <span className={cn("size-2 shrink-0 rounded-full", DOT[change.status])} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base leading-[21px]">{change.label}</span>
          {reading ? <Skeleton className="my-0.5 h-3 w-32" /> : <span className="truncate text-[13px] leading-[17px] text-muted-foreground">{[STATUS_LABEL[change.status], ...(lines.length ? lines : []), detail].filter(Boolean).join(" · ")}</span>}
        </span>
      </button>
      {asking ? (
        <>
          <button type="button" className={SMALL} onClick={() => onAsk(false)}>
            {tr("pill.keep")}
          </button>
          <button type="button" className={cn(SMALL, "font-semibold text-destructive")} disabled={busy} onClick={onDiscard}>
            {tr("publishDialog.discard")}
          </button>
        </>
      ) : (
        <button type="button" className={cn(SMALL, "text-muted-foreground")} aria-label={tr("pill.discardChange", { name: change.label })} disabled={busy} onClick={() => onAsk(true)}>
          {tr("publishDialog.discard")}
        </button>
      )}
    </div>
  );
}
