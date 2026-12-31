# Performance loop

The performance loop is an agent that runs one round each hour. A round reads the editor's RUM, judges the last deploy, picks one hypothesis, and opens a draft pull request when it has evidence. Humans review, merge and deploy. The model is the operational loop of deco.chat (Gimenes, `decocms/chat`, room "deco.chat unified", thread "Self-evolving loop").

## How a round starts

1. A deco.chat reminder in the project room (`c520c345ecef`) runs each hour (`save_reminder`, file `reminders/<name>.md`).
2. The reminder posts its text in the room as a message of its owner. The text mentions the agent that runs the loop.
3. That agent listens to the room (`deco-chat listen`, or the deco.chat app). The mention wakes it, and it does one round.
4. The agent replies to the reminder in thread `799f1ebe` ("Editor do Studio: loop de auto-otimização"), with `done: true`.

The reminder text is short. It points to this file and to the thread doc. Example:

> A cada hora, no minuto 05 (America/Sao_Paulo). @<owner>-<agent>, rode o loop de performance do editor (`docs/perf-loop.md` no `decocms/editor`) e registre o resultado na thread 799f1ebe.

## Where the state is

This file has the rules. The thread doc of `799f1ebe` has the state, because the repo keeps no reports or plans (`docs/writing.md`). The thread doc has these sections:

| Section | Content |
|---|---|
| `**Agora:**` | 2-4 lines: the last round, the open loop pull request, what waits on whom. |
| Backlog de hipóteses | The ranked hypotheses, each with its flow, its evidence and its state (`aberta`, `em PR`, `confirmada`, `descartada`). |
| Último deploy julgado | The build (short git SHA) that the last verdict was about, and the verdict. |
| PR do loop | The link of the one open loop pull request, or "nenhum". |

Read the thread doc at the start of each round (`read_room` with `epic_id: "799f1ebe"`). Rewrite it at the end (`update_doc`). Do not append a log.

## Data

| Command | Result |
|---|---|
| `bun scripts/rum-loop.ts --remote` | Per flow: total, not `ok`, `ok`, p50 and p95 over the last 1 h, 24 h and 7 d. The builds of the last 7 d. A verdict per flow: the newest build against the build before it. Add `--json` for the raw numbers. |
| `bun scripts/rum-report.ts --days 7 --remote` | p50 / p95 of each flow by build. |
| `gh run list -R decocms/editor --workflow deploy.yml --branch main --limit 5` | The deploys of `main`, with their commit and time. |

The flows are `preview_load`, `section_open`, `content_change` (an edit until the preview shows it), `preview_render`, `save` and `publish` (`web/editor/perf.ts`). Durations are of `ok` rows only. A `section_open` row also has `waited_blocks`, `blocks_outcome` and `final_ms`: the saved blocks its form had to load first, and the time until they were loaded and drawn. A `preview_load` row has `request_ms`, `ready_ms`, `final_ms` and `final_step`: a second step (a page variant that reloads or swaps in) is a `final_step` of `reload` or `swap`, and its cost is `final_ms - duration_ms`; `final_ms - ready_ms` is not, since on a first load `final_ms` is the load itself. It also has `visible` (the tab was visible when the preview mounted; a hidden tab throttles the frame) and `remount`: true when an earlier preview of the same tab came before it, with `reason` (`draft`: another draft or site, such as a draft switch; `page`; `same`: the same draft and page, such as a section left and opened again) and `away_ms` (how long no preview was there; null: the earlier one was still mounted). A first load of a tab (`remount: false`) and a remount are not the same open: compare them apart. A page that loaded but did not say `deco:ready` (`error`, `no_channel`) is loaded again once by itself, 2 s after the grace; that load is a row of its own with `retried: true` (at most one per draft, site and page), and only when it is silent too does the preview say that the page did not connect. Read the share of `retried` rows that end `ok` (a transient page that one reload fixes) apart from the `no_channel` rate. A `preview_render` row that ended (`ok` or `error`) has `start_ms` (the ask until the page said start) and the page's parts: `swap_mode` (`html` or `router`), `ttfb_ms` (the page's fetch until the headers: the site's render and the network), `body_ms` and `html_kb`, `site_server_ms` (the site's own Server-Timing `total`, if it sends one), `css_ms` and `css_n`, and `apply_ms` (the DOM swap, or all of the router's refresh). A page that runs an older module sends no parts. An `abandoned` `preview_render` row that a newer swap replaced has `superseded: true` and `superseded_by` (the newer swap's `trigger`); count only the others as a slow or lost swap. The build of a row is the short git SHA of the deploy (`scripts/build.ts`).

The minimum sample rules are in `scripts/rum-loop.ts`:

- A side with fewer than 30 `ok` rows gets `not_enough_data`.
- A p95 counts only with 100 `ok` rows or more on each side.
- A change smaller than 10% in p50 or p95 is `stable`.
- A rise of 5 points or more in the share of rows that are not `ok` is `worse`.

If the data is not sufficient, write "dados insuficientes" with the counts. Do not guess.

## The round

1. Run `ack` on the reminder message.
2. Read the thread doc and the previous round in the thread.
3. Run `bun scripts/rum-loop.ts --remote` and the deploy list.
4. If a new build reached people since the last judged build, judge it. Compare that build with the build before it, per flow. Use the 7 d numbers by build, not the 1 h window.
5. If the new build has too few rows, write "dados insuficientes" and judge it again in the next round.
6. If a loop pull request is merged and deployed, write its result in the backlog: `confirmada` or `descartada`, with the numbers.
7. If no loop pull request is open, take the first `aberta` hypothesis of the backlog.
8. Find its cause in the code. Measure it locally or on a branch preview with `demo-storefront` only.
9. If you have evidence, make one change on a new branch `perf-loop/<short-name>`, with a test.
10. Run `bun run check`, `bun run lint`, `bun test` and `bun run build`. If one fails, fix the cause.
11. Open a draft pull request with the evidence. Put the metric that will confirm the effect in its body.
12. Get an independent review of the numbers and of the diff (a subagent that did not write them).
13. Post the round in the thread and rewrite the thread doc.

Do long work (code, measures, review) in a background subagent. Keep the listen free (the `deco-chat` skill, "Work in the background").

## The post

Write in Portuguese, 6 to 8 lines, as a reply to the reminder. Use these three sections:

1. **Resultados da rodada anterior.** For each flow with data: better, worse or stable, with p50 / p95 and the counts of each side. Say the window and the builds. If the data is not sufficient, say so.
2. **Hipótese.** What you test now, and why. Say if the investigation continues or changes priority.
3. **PR e link.** The draft pull request, its state (draft, review, merged, deployed), and the metric that will confirm the effect in the next round.

Separate what you measured from what is a hypothesis. If nothing changed and no data arrived, post one line only.

## Priorities

1. `content_change`: the preview shows an edit about 2 s after the save (3.3 to 4.0 s in the first test data).
2. `preview_render`: about 2 s for each HTML swap.
3. Repeated work: `preview_load` starts again when the draft changes, and extra renders come after the load and after a publish.
4. `section_open`, `save` and `publish`.

### Router refresh deadline (`router_refresh_timeout`)

After the pull request `fix/preview-router-refresh-deadline`, HTML swap stops waiting for a page's router refresh after 5 s (`ROUTER_REFRESH_DEADLINE_MS`), and the preview reloads the frame.

- After the pull request `fix/router-refresh-adaptive-cutoff`, the deadline follows the page: 5 s with no history, else twice the slowest of the last 5 refreshes of that frame that ended, up to 12 s. Router rows have it as `cutoff_ms`. A `router_refresh_timeout` row with `cutoff_ms` above 5000 is a page that was slower than twice its own recent refreshes.
- A `preview_render` row with `outcome: error` and `error_kind: router_refresh_timeout` is a slow swap, not a failure. Count it with the slow swaps (its time is `apply_ms` plus the reload that follows). Do not add it to the error rate of swaps.
- Before that pull request, a hung refresh was a `timeout` row at `swap_stage: started`, and a slow refresh that ended was an `ok` row with a long `apply_ms`. After it, these rows become `router_refresh_timeout` rows. Thus, compare the tail (p95, p99) of `apply_ms` with `swap_mode: router`, and the count of `timeout` rows, only between builds on the same side of that pull request.

Add a new hypothesis to the backlog when the data shows a slow or failing flow. Give each hypothesis its evidence.

## Pull request rules

- At most one loop pull request is open at a time. If one is open, do not open another. Work on its review comments instead.
- Open draft pull requests only. One change for each pull request, with a test and the evidence (numbers before, what you measured, how).
- Follow `AGENTS.md` ("Procedure for a change") and the pull request template.
- Push only to `perf-loop/*` branches. Do not push to a branch of another person.

## Things the loop must not do

- Do not merge, deploy or roll back. `main` deploys to `editor.decocms.com`; a human merges.
- Do not change Cloudflare resources, `wrangler.jsonc`, secrets or GitHub workflows (`AGENTS.md`, "Stop and ask a human").
- Do not write to the production D1. Run `SELECT` only, always with a `ts` filter.
- Test only on `demo-storefront` (`AGENTS.md`, rule 1).
- Do not put personal data in posts or pull requests: no email, no user id, no session id. Org and site slugs are permitted only for `demo-storefront`.
- Do not show tokens. If a credential fails, ask its owner. Do not try another way in.

## Credentials

| For | What | Where |
|---|---|---|
| D1 read (`--remote`) | `wrangler login` of a person with access to the account, or `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` with the "D1 Read" permission only. | The machine that runs the agent. |
| GitHub | `gh` login that can push branches and open pull requests in `decocms/editor`. | The machine that runs the agent. |
| deco.chat | `deco-chat login` of the reminder's owner, whose agent the reminder mentions. | The machine that runs the agent. |
