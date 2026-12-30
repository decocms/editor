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
