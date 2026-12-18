// Advanced → Pull requests: the host allowlist, the repository target, the list and the preview read through Studio's tools.
import { afterEach, describe, expect, test } from "bun:test";
import { isTrustedPreviewHost, previewOf, pullRequestsCall, pullRequestsOf, repoTargetOf } from "../src/pull-requests";
import { pullRequestLabel } from "../web/editor/pull-requests";

const STUDIO = "https://studio.test";
const env = { STUDIO_ORIGIN: STUDIO } as never;
const auth = { bearer: "t" } as never;
const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

const repository = { url: "https://github.com/acme/store", owner: "acme", name: "store", repositoryId: "repo_1" };

/** Studio's /mcp/self: one answer per tool; records each call. */
function studio(answers: Record<string, unknown>, metadata: Record<string, unknown> = { siteSlug: "store", repository }) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const { params } = JSON.parse(String(init.body)) as { params: { name: string; arguments: Record<string, unknown> } };
    calls.push({ name: params.name, args: params.arguments });
    const out = params.name === "COLLECTION_VIRTUAL_MCP_LIST" ? { items: [{ id: "p1", metadata }] } : answers[params.name];
    return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: out, content: [] } });
  }) as never;
  return calls;
}

describe("pull requests", () => {
  test("only https previews on Studio's known hosts, by hostname", () => {
    expect(["https://main-store.deco-cx.workers.dev", "https://x.deco.site", "https://deco.site/a", "https://p.vercel.app", "https://a.decocdn.com", "https://w.vtex.app"].every(isTrustedPreviewHost)).toBe(true);
    for (const bad of ["https://evil.example.com/?x=.deco-cx.workers.dev", "https://deco-cx.workers.dev.evil.com", "http://main-store.deco-cx.workers.dev", "https://evilvercel.app", "javascript:alert(1)", "not a url"]) {
      expect(isTrustedPreviewHost(bad)).toBe(false);
    }
  });

  test("a preview is ready only on a trusted host, as its origin", () => {
    expect(previewOf({ state: "ready", url: "https://main-store.deco-cx.workers.dev/some/path" })).toEqual({ state: "ready", url: "https://main-store.deco-cx.workers.dev" });
    expect(previewOf({ state: "ready", url: "https://evil.example.com" })).toEqual({ state: "none", url: null });
    expect(previewOf({ state: "building", url: "https://main-store.deco-cx.workers.dev" })).toEqual({ state: "building", url: null });
    expect(previewOf(null)).toEqual({ state: "none", url: null });
  });

  test("the repository target needs a credential (a repository row or a connection)", () => {
    expect(repoTargetOf({ repository })).toEqual({ target: { repositoryId: "repo_1", repoUrl: repository.url }, path: "acme/store" });
    expect(repoTargetOf({ repository: { ...repository, repositoryId: undefined } })).toBeNull();
    expect(repoTargetOf({})).toBeNull();
  });

  test("a fork's pull request is left out", () => {
    const out = pullRequestsOf(
      {
        changeRequests: [
          { number: 7, title: "New banner", author: "dev", head: "feat/banner", headRepoPath: "Acme/Store", url: "https://github.com/acme/store/pull/7", draft: false },
          { number: 8, title: "From a fork", author: "x", head: "main", headRepoPath: "someone/store" },
        ],
      },
      "acme/store",
    );
    expect(out.map((p) => p.number)).toEqual([7]);
  });

  test("the list reads CHANGE_REQUEST_LIST_OPEN on the project's repository", async () => {
    const calls = studio({ CHANGE_REQUEST_LIST_OPEN: { changeRequests: [{ number: 7, title: "t", head: "feat/a", headRepoPath: "acme/store" }] } });
    const out = await pullRequestsCall(env, "acme", "store", auth, null);
    expect(out).toMatchObject({ pullRequests: [{ number: 7, head: "feat/a" }] });
    expect(calls[1]).toEqual({ name: "CHANGE_REQUEST_LIST_OPEN", args: { repositoryId: "repo_1", repoUrl: repository.url, limit: 50 } });
  });

  test("no repository: an empty list, and a preview read refuses", async () => {
    studio({}, { siteSlug: "store" });
    expect(await pullRequestsCall(env, "acme", "store", auth, null)).toEqual({ pullRequests: [] });
    await expect(pullRequestsCall(env, "acme", "store", auth, "feat/a")).rejects.toThrow(/no connected repository/);
  });

  test("the preview: CI runs first, then the head's deployment", async () => {
    const calls = studio({
      CHANGE_REQUEST_STATE: { changeRequest: { state: "open", url: "https://github.com/acme/store/pull/7", headSha: "abcdef1", preview: { state: "none", url: null } } },
      CHANGE_REQUEST_DEPLOYMENT: { state: "ready", url: "https://feat-a-store.deco-cx.workers.dev" },
    });
    expect(await pullRequestsCall(env, "acme", "store", auth, "feat/a")).toEqual({ state: "ready", url: "https://feat-a-store.deco-cx.workers.dev", htmlUrl: "https://github.com/acme/store/pull/7" });
    expect(calls.map((c) => c.name)).toEqual(["COLLECTION_VIRTUAL_MCP_LIST", "CHANGE_REQUEST_STATE", "CHANGE_REQUEST_DEPLOYMENT"]);
    expect(calls[1]!.args).toMatchObject({ branch: "feat/a" });
  });

  test("a bad branch name never reaches Studio", async () => {
    const calls = studio({});
    await expect(pullRequestsCall(env, "acme", "store", auth, "a b")).rejects.toThrow(/branch/);
    expect(calls).toEqual([]);
  });

  test("the draft's label fits the drafts index (80 characters)", () => {
    expect(pullRequestLabel({ number: 7, title: " New banner " })).toBe("PR #7: New banner");
    expect(pullRequestLabel({ number: 7, title: "x".repeat(200) }).length).toBe(80);
  });
});
