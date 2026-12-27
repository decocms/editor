// What the MCP app tells the host's model about the open draft (`ui/update-model-context`). deco Studio puts this text
// into the system prompt of the chat next to the app ("App Context"), so the chat edits content in the draft that the
// person has open, through the same CMS tools as this UI, instead of in the repository's `.deco/blocks` files.

export interface OpenDraft {
  org: string;
  site: string;
  /** The draft's own name (the `draft` argument of the CMS tools); null when the site has no draft open yet. */
  draft: string | null;
  /** The draft's display name ("Draft 2", "Black Friday"). */
  label?: string | null;
  previewUrl?: string | null;
  canWrite: boolean;
}

/** A label is text that people type: one line, short, and quoted, so it cannot pass as an instruction. */
const LABEL_MAX = 60;
const quoted = (s: string) => JSON.stringify(s.replace(/\s+/g, " ").trim().slice(0, LABEL_MAX));

/** The context text for the host's model. Only slugs, the draft's name, its quoted label and its preview address. */
export function draftModelContext(o: OpenDraft): { text: string; structured: Record<string, unknown> } {
  const where = `org \`${o.org}\`, site \`${o.site}\``;
  const lines = [`deco Editor is open on ${where}.`];
  if (o.draft) {
    lines.push(`Open draft: \`${o.draft}\`${o.label ? ` (shown to the person as ${quoted(o.label)})` : ""}.`);
    if (o.previewUrl) lines.push(`Draft preview: ${o.previewUrl}`);
    if (o.canWrite) {
      lines.push(
        `Content changes (texts, images, sections, pages) go to this draft: call the editor tool \`content_rpc\` with { org: "${o.org}", site: "${o.site}", draft: "${o.draft}" }.`,
        "Read with `cms.index` and `cms.blocks`; write with `blocks.apply` (send `ifMatch`, the draft's version of each block). The open editor and its preview show each save.",
        "Do not edit `.deco/blocks` files in the repository for content: this site's content lives in the editor's drafts.",
      );
    } else lines.push("The person may only read this site: do not write to the draft.");
  } else lines.push("No draft is open yet. Create one with `create_draft` only when the person asks for a content change.");
  lines.push("Do not call `publish` or `rollback` unless the person explicitly says so in this chat.");
  return {
    text: lines.join("\n"),
    structured: { org: o.org, site: o.site, draft: o.draft, label: o.label ?? null, previewUrl: o.previewUrl ?? null, canWrite: o.canWrite },
  };
}

/**
 * Sends the context only when its text changed, and clears it (empty content) when the editor closes. `send` is the
 * App SDK's `updateModelContext`; a refusal or a host without the capability only loses the hint.
 */
export function modelContextSender(send: (params: { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown> }) => Promise<unknown>) {
  let last: string | null = null;
  return {
    set(o: OpenDraft) {
      const { text, structured } = draftModelContext(o);
      if (text === last) return;
      last = text;
      send({ content: [{ type: "text", text }], structuredContent: structured }).catch(() => {});
    },
    clear() {
      if (last === null) return;
      last = null;
      send({ content: [] }).catch(() => {});
    },
  };
}
