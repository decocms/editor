// "New organization" / "New site": a name, the slug it will get, and Create. The caller does the call and the
// navigation; a failure is a toast (the dialog stays open with the name).
import { tr } from "@/i18n/use-t.ts";
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ORG_SLUG_MAX, SITE_SLUG_MAX, slugify } from "../src/slug";

export type CreateKind = "org" | "site";

const COPY = {
  org: { get title() {
      return tr("common.newOrganization");
    }, get body() {
      return tr("createDialog.youBecomeItsOwnerInvitePeople");
    }, placeholder: "Acme", max: ORG_SLUG_MAX },
  site: { get title() {
      return tr("common.newSite");
    }, get body() {
      return tr("createDialog.aNewProjectInDecoStudio");
    }, placeholder: "Acme Store", max: SITE_SLUG_MAX },
} as const;

export function CreateDialog({
  kind,
  open,
  onOpenChange,
  where,
  create,
}: {
  kind: CreateKind;
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The organization a site goes in, for the description. */
  where?: string;
  /** Creates it (and navigates to it). Throws on failure. */
  create(name: string): Promise<void>;
}) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const copy = COPY[kind];
  const slug = slugify(name, copy.max);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || pending) return;
    setPending(true);
    try {
      await create(name.trim());
      setName("");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tr(kind === "org" ? "createDialog.couldNotCreateOrganization" : "createDialog.couldNotCreateSite"));
    } finally {
      setPending(false);
    }
  };
  const id = `new-${kind}-name`;
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>{kind === "site" && where ? tr("createDialog.in", { where, body: copy.body }) : copy.body}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 py-4">
            <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
              {tr("common.name")}
            </label>
            <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder={copy.placeholder} maxLength={255} autoFocus disabled={pending} />
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {name.trim() && !slug ? (
                <>{tr("createDialog.slugARandomOneTheName")}</>
              ) : (
                <>
                  Slug: <span className="font-mono text-foreground">{slug || "…"}</span>
                  {slug && <span> {tr("createDialog.aShortRandomSuffixIsAdded")}</span>}
                </>
              )}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {tr("common.cancel")}
            </Button>
            <Button type="submit" disabled={!name.trim() || pending}>
              {pending ? (
                <>
                  <Spinner className="size-3.5" />
                  {tr("common.creating")}
                </>
              ) : (
                tr("common.create")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
