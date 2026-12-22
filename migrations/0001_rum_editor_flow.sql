-- The editor's RUM (src/rum.ts): one row per finished editor flow (web/editor/perf.ts). No person: `sid` is a random
-- page session id, `org` and `site` are slugs, `props` is JSON of short identifiers and numbers (src/rum-schema.ts).
CREATE TABLE IF NOT EXISTS rum_editor_flow (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,          -- when the flow ended, ms since the epoch (the Worker's clock)
  sid TEXT NOT NULL,            -- the page session
  org TEXT,                     -- the site's org slug (null before a site is open)
  site TEXT,                    -- the site slug
  build TEXT NOT NULL,          -- the editor build (git commit)
  flow TEXT NOT NULL,
  outcome TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  props TEXT NOT NULL           -- JSON
);
CREATE INDEX IF NOT EXISTS rum_editor_flow_ts ON rum_editor_flow (ts);
CREATE INDEX IF NOT EXISTS rum_editor_flow_flow_ts ON rum_editor_flow (flow, ts);
