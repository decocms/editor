// Delete a page: the "⋯" menu of a page (with its settings in the Editor) (Content's list, the Editor's panel) and the confirmation, as deco Studio's
// editor does it. The page leaves the draft only: the live site changes with the next publish, and until then
// discarding the change in Publish brings a published page back.
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@decocms/ui/components/alert-dialog.tsx";
import { Button } from "@decocms/ui/components/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { Code01, DotsHorizontal, Link01, Settings01, Trash01 } from "@untitledui/icons";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { tr } from "@/i18n/use-t.ts";
import { blockLabel, CmsError, pagesOf, type Change, type ContentIndex } from "./cms";
import { useFocus } from "./focus";
import { useEditor } from "./store";

/** The page to delete, as its row shows it. */
export interface PageToDelete {
  name: string;
  label: string;
  path: string;
}

/** Whether the page is the only one that answers `/`: without it the store has no home page. */
export function isLastHome(pages: Array<{ name: string; path: string }>, name: string): boolean {
  return pages.some((p) => p.name === name && p.path === "/") && !pages.some((p) => p.name !== name && p.path === "/");
}

const MULTIVARIATE = /multivariate/i;

/** Whether a page body has variants, of the page or of a section, at any depth. */
export function hasVariants(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some(hasVariants);
  const o = v as Record<string, unknown>;
  return (typeof o.__resolveType === "string" && MULTIVARIATE.test(o.__resolveType) && Array.isArray(o.variants)) || Object.values(o).some(hasVariants);
}

/** What the person has to know before they delete the page, from the draft's index and changes, and the page's body. */
export function deletePageFacts(name: string, index: Pick<ContentIndex, "entries" | "draft"> | null, change: Change | undefined, body: unknown) {
  const entries = index?.entries ?? {};
  return {
    neverPublished: !!change && change.baseVersion === null,
    unpublishedEdits: change?.kind === "set" && change.baseVersion !== null,
    hasVariants: hasVariants(body),
    usedBy: Object.keys(entries).filter((n) => n !== name && index?.draft[n]?.operation !== "delete" && entries[n]!.meta?.refs?.includes(name)),
  };
}

/** The "⋯" menu of a page: its settings, its link and its JSON (each when it is given) and delete. Delete is only for a person who can
 * write, once the draft is open; with neither item there is no menu. */
export function PageMenu({ page, onDelete, onSettings, onCopyLink, onJson, className }: { page: PageToDelete; onDelete(page: PageToDelete): void; onSettings?(): void; onCopyLink?(): void; onJson?(): void; className?: string }) {
  const ed = useEditor();
  const canDelete = ed.canWrite && !!ed.draft && !!ed.index;
  const touch = useFocus().on && "min-h-11";
  if (!canDelete && !onSettings) return null;
  const home = canDelete && page.path === "/" && isLastHome(pagesOf(ed.index!, ed.meta), page.name);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={tr("deletePage.moreFor", { name: page.label })} className={className}>
          <DotsHorizontal size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onSettings && (
          <DropdownMenuItem onSelect={onSettings} className={cn(touch)}>
            <Settings01 size={14} />
            <span>{tr("content.pageSettings")}</span>
          </DropdownMenuItem>
        )}
        {onCopyLink && (
          <DropdownMenuItem onSelect={onCopyLink} className={cn(touch)}>
            <Link01 size={14} />
            <span>{tr("contentLink.copyLink")}</span>
          </DropdownMenuItem>
        )}
        {onJson && (
          <DropdownMenuItem onSelect={onJson} className={cn(touch)}>
            <Code01 size={14} />
            <span>JSON</span>
          </DropdownMenuItem>
        )}
        {onSettings && canDelete && <DropdownMenuSeparator />}
        {canDelete && (
          <DropdownMenuItem variant="destructive" disabled={home} onSelect={() => onDelete(page)} className={cn(touch, home && "items-start")}>
            <Trash01 size={14} className={cn(home && "mt-0.5")} />
            <span>
              {tr("common.delete")}
              {home && <span className="block text-xs">{tr("deletePage.needsHome")}</span>}
            </span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The confirmation. `page` null: closed. `onDeleted` runs after the page left the draft. */
export function DeletePageDialog({ page, onClose, onDeleted }: { page: PageToDelete | null; onClose(): void; onDeleted(name: string): void }) {
  const ed = useEditor();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);
  // The text stays while the dialog closes.
  const last = useRef<PageToDelete | null>(null);
  if (page) last.current = page;
  const shown = page ?? last.current;
  useEffect(() => {
    setError(null);
    // A page not opened yet has no body here: read it, to say whether it has variants.
    if (page) void ed.load([page.name]).catch(() => {});
  }, [page]);
  const facts = deletePageFacts(shown?.name ?? "", ed.index, shown ? ed.changes?.[shown.name] : undefined, shown ? ed.blocks[shown.name]?.body : undefined);
  const confirm = async () => {
    if (!page) return;
    setPending(true);
    setError(null);
    try {
      await ed.remove(page.name);
      toast.success(tr("deletePage.deleted", { name: page.label }));
      onDeleted(page.name);
      onClose();
    } catch (e) {
      const conflict = e instanceof CmsError && e.code === -32002;
      setError({ conflict, message: conflict ? tr("deletePage.conflict") : e instanceof Error ? e.message : String(e) });
    } finally {
      setPending(false);
    }
  };
  const used = facts.usedBy.map((n) => blockLabel(n, ed.blocks[n]?.body));
  return (
    <AlertDialog open={!!page} onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("deletePage.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr("deletePage.willBeRemoved", { name: shown?.label ?? "", path: shown?.path ?? "" })}{" "}
            {facts.neverPublished
              ? tr("deletePage.neverPublished")
              : tr("deletePage.untilPublish")}
            {facts.unpublishedEdits && ` ${tr("deletePage.editsLost")}`}
            {facts.hasVariants && ` ${tr("deletePage.variantsGo")}`}
            {used.length > 0 && ` ${used.length > 3 ? tr("deletePage.usedByMore", { names: used.slice(0, 3).join(", "), count: used.length - 3 }) : tr("deletePage.usedBy", { names: used.join(", ") })}`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{tr("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {pending && <Spinner className="size-3.5" />}
            {pending ? tr("deletePage.deleting") : error?.conflict ? tr("deletePage.deleteAnyway") : tr("common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
