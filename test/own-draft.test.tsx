// Whose draft is whose (`isOwnDraft`), and that the editor never opens another person's by itself.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { FakeCms, tick } from "./editor-harness";
import type { CmsClient } from "../web/editor/cms";
import { EditorProvider, isOwnDraft, useEditor, usualDraft, type EditorState } from "../web/editor/store";

useDom();
afterEach(() => localStorage.clear());

const row = (name: string, createdBy: string, createdAt = "2026-01-01T00:00:00Z") => ({ name, createdBy, createdAt, slug: name, via: "studio", previewUrl: null, etag: null, pointer: null });
const ANA = { userId: "u-ana", prefix: "ana" };

describe("isOwnDraft", () => {
  test("the creator says it, whatever the name is", () => {
    expect(isOwnDraft(row("ana-aaaaaaaa", "u-ana"), ANA)).toBe(true);
    // Studio names a draft from the person's display name, and the CLI takes any name.
    expect(isOwnDraft(row("ana-maria-souza-z9x1cbam", "u-ana"), ANA)).toBe(true);
    expect(isOwnDraft(row("release-1", "u-ana"), ANA)).toBe(true);
    // A longer name, and the same name at another email domain.
    expect(isOwnDraft(row("ana-silva-bbbbbbbb", "u-silva"), ANA)).toBe(false);
    expect(isOwnDraft(row("ana-bbbbbbbb", "u-other-ana"), ANA)).toBe(false);
  });
  test("with no creator, or a person whose id is not known: the exact shape of the name", () => {
    for (const [createdBy, me] of [["", ANA], ["u-ana", { userId: null, prefix: "ana" }]] as const) {
      expect(isOwnDraft(row("ana-z9x1cbam", createdBy), me)).toBe(true);
      for (const name of ["ana-silva-z9x1cbam", "ana-silva", "ana-", "ana", "anabel-z9x1cbam", "ana-Z9X1CBAM"]) expect(isOwnDraft(row(name, createdBy), me)).toBe(false);
    }
    // In an MCP host the email is not known: no name says that a draft is the person's.
    expect(isOwnDraft(row("sites-z9x1cbam", ""), { userId: null, prefix: null })).toBe(false);
  });
});

describe("the draft that opens by itself", () => {
  const drafts = [row("ana-maria-aaaaaaaa", "u-ana", "2026-01-01T00:00:00Z"), row("ana-silva-bbbbbbbb", "u-silva", "2026-02-01T00:00:00Z"), row("blog-draft-ana-cccccccc", "u-ana", "2026-03-01T00:00:00Z")];
  test("the person's newest, not a newer one of someone else, nor a draft of Studio's Blog", () => {
    expect(usualDraft(drafts, { stored: null, me: ANA, canWrite: true })?.name).toBe("ana-maria-aaaaaaaa");
    expect(usualDraft(drafts.slice(1), { stored: null, me: ANA, canWrite: true })).toBeUndefined();
    expect(usualDraft(drafts, { stored: "ana-silva-bbbbbbbb", me: ANA, canWrite: true })?.name).toBe("ana-silva-bbbbbbbb");
  });

  test("not one that an automation made with the person's key: it is theirs, and it opens only when they pick it", async () => {
    const pr = row("pr-13", "u-ana", "2026-04-01T00:00:00Z");
    expect(isOwnDraft(pr, ANA)).toBe(true);
    for (const name of ["pr-13", "release-1", "ana-maria", "preview-ABCDEFGH"]) expect(usualDraft([row(name, "u-ana")], { stored: null, me: ANA, canWrite: true })).toBeUndefined();
    expect(usualDraft([pr, ...drafts], { stored: null, me: ANA, canWrite: true })?.name).toBe("ana-maria-aaaaaaaa");
    expect(usualDraft([pr, ...drafts], { stored: "pr-13", me: ANA, canWrite: true })?.name).toBe("pr-13");
    const at = await open({ person: "ana@example.com", userId: "u-ana" }, [pr]);
    expect(at.ed().draft).toBeNull();
    expect(at.ed().isMine(pr)).toBe(true);
    await at.close();
  });

  const open = async (props: { person?: string; userId?: string }, list = [drafts[1]!]) => {
    const got: string[] = [];
    const client = Object.assign(Object.create(null), new FakeCms({}, null).client(), {
      listDrafts: async () => list,
      getDraft: async (name: string) => (got.push(name), list.find((d) => d.name === name)!),
      deleteDraft: async () => ({ discarded: true }),
      createDraft: async (name: string) => (got.push(`new ${name.replace(/[a-z0-9]{8}$/, "*")}`), row(name, props.userId ?? "u-ana")),
      labelDraft: async () => ({ labels: [] }),
    }) as CmsClient;
    const ref: { ed: EditorState | null } = { ed: null };
    const Grab = () => ((ref.ed = useEditor()), null);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<EditorProvider org="acme" site="shop" client={client} {...props} children={<Grab />} />));
    await tick();
    return { got, ed: () => ref.ed!, close: () => act(async () => root.unmount()) };
  };

  test("a person with no draft gets a new one, also when a colleague's name starts with theirs", async () => {
    for (const props of [{ person: "ana@example.com", userId: "u-ana" }, { person: "ana@example.com" }]) {
      const at = await open(props);
      expect(at.ed().draft).toBeNull();
      await act(() => at.ed().ensureDraft());
      expect(at.got).toEqual(["new ana-*"]);
      await at.close();
      localStorage.clear();
    }
  });

  test("the preview's address, which has the draft's grant, is never on another site", async () => {
    const at = await open({ person: "ana@example.com", userId: "u-ana" }, [{ ...row("ana-aaaaaaaa", "u-ana"), previewUrl: "https://shop.example.com/?__draft=p%401" } as never]);
    const of = (path: string) => at.ed().previewOf(path);
    expect(of("/shoes/p?size=1")).toBe("https://shop.example.com/shoes/p?size=1&__draft=p%401");
    expect(of("https://shop.example.com/a")).toBe("https://shop.example.com/a?__draft=p%401");
    for (const bad of ["//evil.example/x", "/\\evil.example/x", "\\\\evil.example", "https://evil.example/", "/\t/evil.example", "http://shop.example.com/", "javascript:alert(1)", "data:text/html,x", "http://["]) expect(of(bad)).toBeNull();
    await at.close();
  });

  test("a browser with no URL.canParse (Safari 16) still has the preview", async () => {
    const at = await open({ person: "ana@example.com", userId: "u-ana" }, [{ ...row("ana-aaaaaaaa", "u-ana"), previewUrl: "https://shop.example.com/?__draft=p" } as never]);
    const has = URL.canParse;
    try {
      (URL as { canParse?: unknown }).canParse = undefined;
      expect(at.ed().previewOf("/a")).toBe("https://shop.example.com/a?__draft=p");
      expect(at.ed().previewOf("//evil.example/x")).toBeNull();
    } finally {
      URL.canParse = has;
    }
    await at.close();
  });

  test("in an MCP host the drafts of everyone start with the same word: the creator tells them apart", async () => {
    const list = [row("sites-aaaaaaaa", "u-ana", "2026-01-01T00:00:00Z"), row("sites-bbbbbbbb", "u-silva", "2026-02-01T00:00:00Z")];
    const at = await open({ userId: "u-ana" }, list);
    expect(at.ed().draft?.name).toBe("sites-aaaaaaaa");
    expect(list.map(at.ed().isMine)).toEqual([true, false]);
    await at.close();
  });

  test("after a delete, the person's own draft opens", async () => {
    const at = await open({ person: "ana@example.com", userId: "u-ana" }, [row("ana-aaaaaaaa", "u-ana", "2026-03-01T00:00:00Z"), row("ana-silva-bbbbbbbb", "u-silva", "2026-02-01T00:00:00Z"), row("ana-maria-cccccccc", "u-ana")]);
    expect(at.ed().draft?.name).toBe("ana-aaaaaaaa");
    await act(() => at.ed().deleteDraft("ana-aaaaaaaa"));
    expect(at.ed().draft?.name).toBe("ana-maria-cccccccc");
    await at.close();
  });
});
