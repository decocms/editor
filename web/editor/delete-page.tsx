// Delete a page: the "⋯" menu of a page (Content's list, the Editor's panel) and the confirmation, as deco Studio's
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { cn } from "@decocms/ui/lib/utils.ts";
import { DotsHorizontal, Trash01 } from "@untitledui/icons";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { blockLabel, CmsError, pagesOf, type Change, type ContentIndex } from "./cms";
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

/** The "⋯" menu of a page. Nothing for a person who can't write, or before the draft is open. */
export function PageMenu({ page, onDelete, className }: { page: PageToDelete; onDelete(page: PageToDelete): void; className?: string }) {
  const ed = useEditor();
  if (!ed.canWrite || !ed.draft || !ed.index) return null;
  const home = page.path === "/" && isLastHome(pagesOf(ed.index, ed.meta), page.name);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`More for ${page.label}`} className={className}>
          <DotsHorizontal size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem variant="destructive" disabled={home} onSelect={() => onDelete(page)} className={cn(home && "items-start")}>
          <Trash01 size={14} className={cn(home && "mt-0.5")} />
          <span>
            Delete
            {home && <span className="block text-xs">The site needs a home page.</span>}
          </span>
        </DropdownMenuItem>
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
      toast.success(`Deleted "${page.label}"`);
      onDeleted(page.name);
      onClose();
    } catch (e) {
      const conflict = e instanceof CmsError && e.code === -32002;
      setError({ conflict, message: conflict ? "Someone else changed this page in the same draft. Delete it anyway?" : e instanceof Error ? e.message : String(e) });
    } finally {
      setPending(false);
    }
  };
  const used = facts.usedBy.map((n) => blockLabel(n, ed.blocks[n]?.body));
  return (
    <AlertDialog open={!!page} onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete page?</AlertDialogTitle>
          <AlertDialogDescription>
            "{shown?.label}" ({shown?.path}) will be removed from your draft.{" "}
            {facts.neverPublished
              ? "It was never published, so nothing changes on the live site, and once removed it can't be brought back."
              : "Nothing goes live until you publish, and until then you can bring it back by discarding this change in Publish."}
            {facts.unpublishedEdits && " Its unpublished edits are lost."}
            {facts.hasVariants && " Its variants go with it; the campaigns and experiments they use stay."}
            {used.length > 0 && ` It is used by ${used.slice(0, 3).join(", ")}${used.length > 3 ? ` and ${used.length - 3} more` : ""}.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {pending && <Spinner className="size-3.5" />}
            {pending ? "Deleting…" : error?.conflict ? "Delete anyway" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
