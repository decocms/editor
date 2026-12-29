// Who else is here (presence.ts): the avatars beside the draft button, the note over a page that someone else has open,
// and the mark of a section that someone is in. Information only.
import { Popover, PopoverContent, PopoverTrigger } from "@decocms/ui/components/popover.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { tr } from "@/i18n/use-t.ts";
import { PersonAvatar } from "../avatars.tsx";
import { blockLabel } from "./cms";
import { useMonitorTransport } from "./monitor";
import { authorLabel, authorOf, usePeople, type Person } from "./people";
import { useRoom, type Other } from "./presence";
import { useStaleOf } from "./stale-notice";
import { useEditor } from "./store";

const SHOWN = 3;

/** The name of a person; a member that cannot be read is "Someone", never a raw id. */
const nameOf = (o: Other, people: Map<string, Person>) => authorLabel(o.user, people) ?? tr("stale.someone");
const firstName = (o: Other, people: Map<string, Person>) => nameOf(o, people).split(/\s+/)[0]!;

function Face({ other, people, size = "xs", className }: { other: Other; people: Map<string, Person>; size?: "2xs" | "xs" | "sm"; className?: string }) {
  const person = authorOf(other.user, people);
  if (!person) return <PersonAvatar image="icon://user" name="" muted size={size} className={className} />;
  return <PersonAvatar image={person.image} name={nameOf(other, people)} size={size} className={className} />;
}

/** Up to `shown` faces, then "+2". */
export function Faces({ others, people, size = "xs", shown = SHOWN, className }: { others: Other[]; people: Map<string, Person>; size?: "2xs" | "xs"; shown?: number; className?: string }) {
  const more = others.length - shown;
  return (
    <span className={cn("flex shrink-0 items-center", size === "2xs" ? "-space-x-0.5" : "-space-x-1", className)} aria-hidden>
      {others.slice(0, shown).map((o) => (
        <Face key={o.user} other={o} people={people} size={size} className="ring-2 ring-background" />
      ))}
      {more > 0 && <span className={cn("grid place-items-center rounded-full bg-muted font-medium text-muted-foreground ring-2 ring-background", size === "2xs" ? "size-4 text-[9px]" : "size-6 text-[10px]")}>+{more}</span>}
    </span>
  );
}

/** "Home Page, editing Hero", as far as the tab said. */
function placeOf(o: Other, body: unknown): string {
  if (!o.page) return tr("presence.inTheDraft");
  const page = blockLabel(o.page, body);
  return o.section ? tr(o.writes ? "presence.editing" : "presence.viewing", { page, section: o.section.name }) : page;
}

/** The other people in the open draft, beside its button; nothing when there is nobody. `phone`: one face and the count
 * in a 44px target, and nothing on the narrowest phones, where the site's name needs the room (the drafts drawer has them). */
export function DraftPeople({ phone }: { phone?: boolean }) {
  const ed = useEditor();
  const others = useRoom(ed.room).inDraft(ed.draft?.name ?? null);
  return others.length ? <PeoplePopover others={others} phone={phone} /> : null;
}

function PeoplePopover({ others, phone }: { others: Other[]; phone?: boolean }) {
  const ed = useEditor();
  const people = usePeople(useMonitorTransport());
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-testid="draft-people" className={cn("flex h-8 shrink-0 cursor-pointer items-center rounded-full px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50", phone && "h-11 max-[374px]:hidden")} aria-label={tr("presence.alsoHere", { names: others.map((o) => nameOf(o, people)).join(", ") })}>
          <Faces others={others} people={people} shown={phone ? 1 : undefined} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="w-72 p-1.5" data-testid="draft-people-list">
        <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">{tr("presence.inThisDraftNow")}</p>
        <ul className="max-h-72 overflow-y-auto">
          {others.map((o) => (
            <li key={o.user} className="flex items-center gap-2.5 px-2 py-1.5">
              <Face other={o} people={people} size="sm" className="text-[10px]" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm">{nameOf(o, people)}</span>
                <span className="truncate text-xs text-muted-foreground">{placeOf(o, o.page ? ed.blocks[o.page]?.body : undefined)}</span>
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The people in a draft, for its row in the drafts menu. */
export function RowPeople({ draft }: { draft: string }) {
  const ed = useEditor();
  const others = useRoom(ed.room).inDraft(draft);
  return others.length ? <RowFaces others={others} /> : null;
}
function RowFaces({ others }: { others: Other[] }) {
  const people = usePeople(useMonitorTransport());
  return (
    <>
      <Faces others={others} people={people} size="2xs" />
      <span className="sr-only">{tr("presence.alsoHere", { names: others.map((o) => nameOf(o, people)).join(", ") })}</span>
    </>
  );
}

/** Over a page that someone else has open in the same draft. Not while the page has the stale notice: one at a time. */
export function SamePageNote({ name, className }: { name: string; className?: string }) {
  const ed = useEditor();
  const others = useRoom(ed.room).onPage(ed.draft?.name ?? null, name);
  const stale = useStaleOf(name, true);
  return others.length && !stale.length ? <Note name={name} others={others} className={className} /> : null;
}
function Note({ name, others, className }: { name: string; others: Other[]; className?: string }) {
  const ed = useEditor();
  const people = usePeople(useMonitorTransport());
  const who = firstName(others[0]!, people);
  return (
    <div role="note" data-testid="same-page" className={cn("flex items-start gap-2.5 rounded-lg border border-border bg-muted px-3 py-2.5 text-xs", className)}>
      <Faces others={others} people={people} size="2xs" className="mt-px [&_[data-slot=avatar]]:ring-muted" />
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-foreground">{others.length === 1 ? tr("presence.alsoOnPage", { who }) : tr("presence.alsoOnPageMore", { who, count: others.length - 1 })}</p>
        {/* Only people who may both change it can meet in a conflict. */}
        {ed.canWrite && others.some((o) => o.writes) && <p className="text-muted-foreground">{tr("presence.sameTime", { page: blockLabel(name, ed.blocks[name]?.body) })}</p>}
      </div>
    </div>
  );
}

/** At the end of a section's row: who is in it. */
export function SectionPeople({ others }: { others: Other[] }) {
  const people = usePeople(useMonitorTransport());
  const who = firstName(others[0]!, people);
  return (
    <span data-testid="section-people" className="flex min-w-0 shrink-0 items-center gap-1.5 text-xs text-brand-purple-dark dark:text-brand-purple">
      <span className="truncate">{others.length > 1 ? tr("presence.peopleHere", { count: others.length }) : tr(others[0]!.writes ? "presence.isEditing" : "presence.isViewing", { who })}</span>
      <Faces others={others} people={people} size="2xs" />
    </span>
  );
}
