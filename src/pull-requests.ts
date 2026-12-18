// A site's open pull requests and their deploy previews, read with Studio's own change-request tools as the person
// (CHANGE_REQUEST_LIST_OPEN, CHANGE_REQUEST_STATE, CHANGE_REQUEST_DEPLOYMENT on /mcp/self). The drafts menu's
// Advanced → Pull requests opens one as a draft previewed on its deploy (`update_draft` previewServerUrl): the CMS
// draft on top of the pull request's code, as Studio's v7 branch picker did (its "PRs" tab). No Studio change.
import type { Env } from "./env";
import { rawProject } from "./cms/studio-drafts";
import { selfTool, StudioError, type StudioAuth } from "./studio";

/** Studio's `isTrustedPreviewHost` (apps/api/src/git-providers/preview-url.ts): a strict hostname check, never a substring. */
export function isTrustedPreviewHost(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  return h === "deco.site" || [".decocdn.com", ".deco-cx.workers.dev", ".deco.site", ".vercel.app", ".vtex.app"].some((s) => h.endsWith(s));
}

/** Which repository the change-request tools read (Studio's `repoToolTarget`), from the project's `metadata.repository`. */
export function repoTargetOf(metadata: Record<string, unknown>): { target: { repositoryId?: string; repoUrl?: string; connectionId?: string }; path: string } | null {
  const r = metadata.repository as Record<string, unknown> | null | undefined;
  const s = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  if (!r || !s(r.url) || !s(r.owner) || !s(r.name)) return null;
  // Without a repository row or a connection, Studio has no credential to read it (`hasRepoCredential`).
  if (!s(r.repositoryId) && !s(r.connectionId)) return null;
  const target = { repositoryId: s(r.repositoryId), repoUrl: s(r.url), connectionId: s(r.connectionId) };
  return { target: Object.fromEntries(Object.entries(target).filter(([, v]) => v)), path: `${r.owner}/${r.name}`.toLowerCase() };
}

export interface PullRequest {
  number: number;
  title: string;
  author: string;
  head: string;
  url: string;
  draft: boolean;
}

/** The open pull requests of the site's own repository; a fork's is left out (its branch is not here), as in Studio. */
export function pullRequestsOf(out: unknown, repoPath: string): PullRequest[] {
  const rows = (out as { changeRequests?: unknown } | null)?.changeRequests;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r: Record<string, unknown>) =>
    typeof r?.number === "number" && typeof r.head === "string" && typeof r.headRepoPath === "string" && r.headRepoPath.toLowerCase() === repoPath
      ? [{ number: r.number, title: String(r.title ?? ""), author: String(r.author ?? ""), head: r.head, url: String(r.url ?? ""), draft: r.draft === true }]
      : [],
  );
}

export type PreviewState = "ready" | "building" | "failed" | "none";
export interface PullRequestPreview {
  state: PreviewState;
  /** The deploy preview's origin, only on a trusted host and only when `ready`. */
  url: string | null;
  /** The pull request on its provider. */
  htmlUrl: string | null;
}

/** A preview as Studio answers it, with a URL only on a trusted host (anything else counts as no preview). */
export function previewOf(p: unknown): { state: PreviewState; url: string | null } {
  const o = (p ?? {}) as { state?: unknown; url?: unknown };
  const state: PreviewState = o.state === "ready" || o.state === "building" || o.state === "failed" ? o.state : "none";
  if (state !== "ready") return { state, url: null };
  return typeof o.url === "string" && isTrustedPreviewHost(o.url) ? { state, url: new URL(o.url).origin } : { state: "none", url: null };
}

const BRANCH = /^[\w./+@-]{1,255}$/;

/** Max open pull requests listed (Studio's picker shows the same). */
const LIMIT = 50;

/** Without `branch`: the open pull requests. With it: that pull request's deploy preview (CI runs, then the head's deployment). */
export async function pullRequestsCall(env: Env, org: string, site: string, auth: StudioAuth, branch: string | null): Promise<{ pullRequests: PullRequest[] } | PullRequestPreview> {
  if (branch !== null && !BRANCH.test(branch)) throw new StudioError(400, "branch must be a git branch name.");
  const repo = repoTargetOf((await rawProject(env, org, site, auth)).metadata);
  if (!repo) {
    if (branch === null) return { pullRequests: [] };
    throw new StudioError(409, "This site has no connected repository in Studio.");
  }
  if (branch === null) return { pullRequests: pullRequestsOf(await selfTool(env, org, auth, "CHANGE_REQUEST_LIST_OPEN", { ...repo.target, limit: LIMIT }), repo.path) };
  const { changeRequest: cr } = (await selfTool(env, org, auth, "CHANGE_REQUEST_STATE", { ...repo.target, branch })) as {
    changeRequest?: { state?: string; url?: string; headSha?: string; preview?: unknown } | null;
  };
  if (!cr || cr.state !== "open") return { state: "none", url: null, htmlUrl: cr?.url ?? null };
  let preview = previewOf(cr.preview);
  // A host that reports its preview only as a deployment (Studio's pullRequestHasPreview reads it next).
  if (preview.state === "none" && cr.headSha) preview = previewOf(await selfTool(env, org, auth, "CHANGE_REQUEST_DEPLOYMENT", { ...repo.target, sha: cr.headSha }));
  return { ...preview, htmlUrl: cr.url ?? null };
}
