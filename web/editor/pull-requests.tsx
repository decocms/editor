// Advanced → Pull requests in the drafts menu: the CMS draft on top of a pull request's code, as Studio's v7 branch
// picker did (Advanced → PRs). Picking one opens the person's draft "PR #N: title" previewed on the pull request's deploy
// preview (the draft's own previewServerUrl); with no preview yet, a toast says so and links the pull request.
import { tr } from "@/i18n/use-t.ts";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@decocms/ui/components/dropdown-menu.tsx";
import { GitPullRequest } from "@untitledui/icons";
import { createContext, useContext, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { PullRequest, PullRequestPreview } from "../../src/pull-requests";
import { useEditor } from "./store";

export type PullRequestsAnswer = { pullRequests: PullRequest[] } | PullRequestPreview;
export type PullRequestsTransport = (org: string, site: string, branch?: string) => Promise<PullRequestsAnswer>;

type Api = { call(branch?: string): Promise<PullRequestsAnswer>; openLink(url: string): void };
const Ctx = createContext<Api | null>(null);
export const PullRequestsProvider = ({ value, children }: { value: Api; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;

/** The draft's display name: at most 80 characters (the drafts index's limit). */
export const pullRequestLabel = (pr: Pick<PullRequest, "number" | "title">) => `PR #${pr.number}: ${pr.title.trim()}`.slice(0, 80).trim();

const NOT_READY: Record<Exclude<PullRequestPreview["state"], "ready">, () => string> = {
  building: () => tr("pullRequests.building"),
  failed: () => tr("pullRequests.failed"),
  none: () => tr("pullRequests.noPreview"),
};

/** The "Advanced" sub menu; it reads the list each time it opens. */
export function PullRequestsMenu() {
  const api = useContext(Ctx);
  const ed = useEditor();
  const [list, setList] = useState<{ prs: PullRequest[] | null; error: string | null }>({ prs: null, error: null });
  if (!api) return null;
  const load = (open: boolean) => {
    if (!open) return;
    setList({ prs: null, error: null });
    api.call().then(
      (r) => setList({ prs: "pullRequests" in r ? r.pullRequests : [], error: null }),
      (e) => setList({ prs: [], error: e instanceof Error ? e.message : String(e) }),
    );
  };
  const pick = async (pr: PullRequest) => {
    const id = toast.loading(tr("pullRequests.opening", { number: String(pr.number) }));
    try {
      const p = (await api.call(pr.head)) as PullRequestPreview;
      if (p.state !== "ready" || !p.url) {
        const link = p.htmlUrl || pr.url;
        toast.info(NOT_READY[p.state === "ready" ? "none" : p.state](), { id, action: link ? { label: tr("pullRequests.openOnGit"), onClick: () => api.openLink(link) } : undefined });
        return;
      }
      const ok = await ed.openPreviewDraft(pullRequestLabel(pr), p.url);
      if (ok) toast.success(tr("pullRequests.opened", { number: String(pr.number) }), { id });
      else toast.warning(tr("pullRequests.opened", { number: String(pr.number) }), { id, description: tr("pullRequests.hostsPending") });
    } catch (e) {
      toast.error(tr("pullRequests.couldNotOpen"), { id, description: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <DropdownMenuSub onOpenChange={load}>
      <DropdownMenuSubTrigger className="text-xs text-muted-foreground">{tr("pullRequests.advanced")}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-[60vh] w-80 overflow-auto">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{tr("pullRequests.title")}</DropdownMenuLabel>
        {list.prs === null && <p className="px-2 py-1 text-xs text-muted-foreground">{tr("pullRequests.loading")}</p>}
        {list.error && <p className="px-2 py-1 text-xs text-destructive">{tr("pullRequests.couldNotLoad")}</p>}
        {list.prs?.length === 0 && !list.error && <p className="px-2 py-1 text-xs text-muted-foreground">{tr("pullRequests.none")}</p>}
        {list.prs?.map((pr) => (
          <DropdownMenuItem key={pr.number} onSelect={() => void pick(pr)} className="items-start py-2">
            <GitPullRequest size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{pr.title}</span>
              <span className="truncate text-xs text-muted-foreground">{[`#${pr.number}`, pr.head, pr.author].filter(Boolean).join(" · ")}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
