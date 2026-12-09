// "New organization" / "New site": a name, the slug it will get, and Create. The caller does the call and the
// navigation; a failure is a toast (the dialog stays open with the name).
import { Button } from "@decocms/ui/components/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@decocms/ui/components/dialog.tsx";
import { Input } from "@decocms/ui/components/input.tsx";
import { Spinner } from "@decocms/ui/components/spinner.tsx";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ORG_SLUG_MAX, SITE_SLUG_MAX, slugify } from "../src/slug";

export type CreateKind = "org" | "site";

const COPY = {
  org: { title: "New organization", body: "You become its owner. Invite people and add sites from deco Studio or here.", placeholder: "Acme", max: ORG_SLUG_MAX },
  site: { title: "New site", body: "A new project in deco Studio, opened in the editor once created.", placeholder: "Acme Store", max: SITE_SLUG_MAX },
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
    if (!name.trim() || !slug || pending) return;
    setPending(true);
    try {
      await create(name.trim());
      setName("");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not create the ${kind === "org" ? "organization" : "site"}.`);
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
            <DialogDescription>{kind === "site" && where ? `In ${where}. ${copy.body}` : copy.body}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 py-4">
            <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
              Name
            </label>
            <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder={copy.placeholder} maxLength={255} autoFocus disabled={pending} />
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {name.trim() && !slug ? (
                <span className="text-destructive">Use at least one letter or digit.</span>
              ) : (
                <>
                  Slug: <span className="font-mono text-foreground">{slug || "…"}</span>
                  {slug && <span> (a number is added if it is taken)</span>}
                </>
              )}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!slug || pending}>
              {pending ? (
                <>
                  <Spinner className="size-3.5" />
                  Creating…
                </>
              ) : (
                "Create"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
