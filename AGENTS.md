# AGENTS.md

- This repo is the `sites` Worker (sites.decocms.com). Read README.md first.
- Team room: vibebook c520c345ecef (https://chat.decocms.com/b/c520c345ecef). Post progress there (vibebook CLI).
- Never store orgs, members or permissions here: ask deco Studio (`src/studio.ts`).
- The UI is React; `web/editor.tsx` is shared by the standalone app and the MCP app. Only the `Host` transport differs.
- Before pushing: `bun test`, `bun run check`, `bun run build`.
