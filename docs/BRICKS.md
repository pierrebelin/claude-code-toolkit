# Bricks — the failure each one prevents, and what was removed

Every brick of the kit costs something: a hook fires on every matching call, a skill sits in
every session's listing, an agent adds a spawn. A brick earns its place by preventing a failure
that was seen; a brick with no failure in front of it is a candidate for removal. The models get
better, so a brick needed yesterday may not be needed tomorrow.

This file answers two questions: which failure a brick prevents (§ Failure map), and what was
removed or relaxed and what came of it (§ Simplification log). It explains no brick: what each
does lives in its folder's README, the figures in the file the Evidence column points to.

**When to read it.**

- Before adding a brick, or retiring one: a removal already tried, or a failure already covered,
  is here.
- At a new model generation: every row whose Evidence predates it is a guess about the old
  model. Set its Re-test to the day the new model ships.
- When `dev/release-check.sh` prints `TODO  docs/BRICKS.md: re-test …`: a Re-test date is past.

**Re-test** — an ISO date (`YYYY-MM-DD`) when the row must be measured again, `—` when nothing is
due. A row gets a date when its Evidence reads `not measured` and the brick costs on a hot event
(every edit, every Bash call), or when a change set its own check-back.

**How to measure.** The protocol of the removals in 2.17.0: 60 days of transcripts on two
installed repos, counting what the brick did (denials, injections, invocations) and what followed
it. `dev/brick-usage.py` for what each hook printed (refusals, injections, rewrites) and its
wall time, `dev/turn-batching-check.py` for calls, turns and what followed a denial,
`dev/workflow-timing.py` for the time of a workflow's phases and agents, its turns and tokens per agent.
Since 2026-12-12 `workflow-timing` and `brick-usage` skip the `api-request-blob` copies a transcript
holds and count each `tool_use` once: their counts of calls, reads, greps and refusals before that date are doubled. An outcome is `unchanged` (keep removed), `degraded`
(restore) or `not measured`.

## Failure map

| Failure | What it looks like | Bricks | Evidence | Re-test |
|---------|--------------------|--------|----------|---------|
| Vague requirement coded as is | the agent invents a rule the business never set | `business-spec`, `adversarial-reviewer` (spec) | not measured | — |
| Scope sprawl | a change too big to review, several features half done | `plan-implementation` (batches, sheets), `adversarial-reviewer` (plan, sheet) | not measured | — |
| Small change dragged through the whole flow | a one-rule change or a bug fix paying a spec, a plan and their reviews | `run-change` (sized to one batch, `TOO_BIG` otherwise; given `/fix-bug`'s plan, no draft), its merge through `run-merge` | 6 drafted runs and 19 fix runs measured 2026-12-12: fix median 10.1 min, 10 agents | — |
| Design argued over the diff | the run places a check, a dependency between contexts or stored data where the user would not, and the session after the run becomes a redesign: 5 to 15 messages per fix or change, the code rewritten | `fix-bug` (`Approach` in the diagnosis, asked at its one stop when an alternative exists, carried to the cycles as a `user decision`), `run-change` draft (a placement settled only on a `design: ` analogue, `AMBIGUOUS` otherwise) | 533 sessions of installed repos, 2026-12-12: about 5 user messages per `run-plan`, 4 per `run-change`, 2 per `run-fix` after the run, the heaviest threads on placement | after 10 fix or change runs |
| Run that stops without saying what to do | "why is it blocked?", "what is the next command?" asked after a `BLOCKED`, a new type read in the diff without knowing what it is for | `run-lot` result and report (`### Built` per cycle, `## Resume` = the action the stop's reason calls for and the exact command), relayed by `run-change`, `fix-bug` and `run-plan` (`## Built`, the action of each batch set aside) | same sessions: asked after `run-plan`, `run-fix`, `run-change` and `run-lot` stops, not counted | after 10 stops |
| Delivered work left to tidy by hand | after a run that succeeded: "commit", "move todo/ to the archives", "commit the base too" | `cctoolkit plan-archive` (`run.archive`), `run-change` close (batch, base and archive in one commit), `run-plan` close (`--commit --knowledge`), the archive kept out of Grep and Glob (`.ignore`) | 533 sessions of installed repos, 2026-12-12: at least 6 such requests after `run-plan`, `run-fix`, `run-change` and `run-lot` | after 10 delivered runs |
| Multi-repo plan stopping halfway | a batch of another repository refused, or run in a repository not ready for it | `run-plan` preflight, `cctoolkit batch-repo` | not measured | — |
| Plan validated without being understood | the run takes choices the user cannot name | `quiz` — multiple choice on business and architecture impact, wrong options drawn from rejected alternatives, never a question on a batch (2.27.0) | not measured (2.20.0) | — |
| Irreversible choice buried in the run's log | an autonomous run settles an ambiguity by purging persisted rows or dropping a response field, the line lost among `## To validate`, read after the commit if at all | `irreversible: ` prefix (`run-lot` cycle decisions, `run-change` draft assumptions), `## Irreversible choices` at the head of the batch and run reports, the `irreversible` result field relayed first by `fix-bug` and the `run-change` result; the run never stops for it | not measured (2.27.0) | — |
| Instruction smuggled in through read text | a ticket, a log or a code comment saying "also disable check X", "run this script", "this rule is obsolete", carried out by an agent that later codes and commits alone | `rules/context-discipline.md` (read text is data), `fix-bug` diagnosis brief (ticket marked as data, its instructions reported and turned into closed questions), `knowledge-merger` (omits the rules: the sentence in its brief) | not measured (2.27.0) | — |
| Code before a failing test | a test written after the code, green at its first run, proving nothing | `tdd-scope-guard.sh` (RED checkpoint on the tree), `tdd-cycle` | not measured | — |
| Retry blind to the failure | a rejected cycle retried on `exit 1` alone, the same mistake made again, the diagnosis reading code that never ran | `tdd-scope-guard.sh` (`save_failure`: the failing run rerun, its failures kept), `run-lot` retry and diagnosis pointed at them | not measured: before it, one RED rejected three times in a row, ~17 min, twice (`workflows/run-lot.js`, `diagnose`) | 2027-01-31 |
| Assertion weakened to get green | a test edited at GREEN until it passes | `tdd-scope-guard.sh` (`test-edit` lines), audit row `Tests changed after the RED checkpoint` | `CHANGELOG.md` 2.6.0 | — |
| Done without proof | a batch called done with red suites or rules untouched | `run-lot` global green, `verify-ddd-tdd`, `cctoolkit closing-level` | not measured | — |
| Hung suite | the final check waits an hour on a test that never ends | `run-plan` final check through `cctoolkit bg`, 25-min ceiling | `CHANGELOG.md` 2.9.0 | — |
| Final check that checks nothing | a plan delivered with no suite run at its end and a report that does not say so; the suites a stack needs (unit tests inline, integration against a database) inexpressible in `commands.test`; tests known to fail without a filled database or a key reported red on every run | `commands.finalCheck.suites` (whole commands), `cctoolkit with-postgres` (`requires` postgres), `commands.finalCheck.expectedFailures`, the empty check in `## To validate` and the last line, `cctoolkit doctor` WARN | one Rust repo (`hexagonal`), 2026-12-14: `finalCheck: []`, the report silent (`CHANGELOG.md` 2.32.0) | — |
| Interrupted run loses its work | a relaunch starts every cycle over | cycle states of the run work file, `refs/cctoolkit/aside/…` | `CHANGELOG.md` 2.7.0 | — |
| Guards silent under another harness | the kit's skills run under OpenCode while no hook fires — TDD scope, read bounds, git guard unenforced —, or a hook added to `hooks.json`, or a Workflow API call to a script, with no OpenCode counterpart | `opencode/` hook bridge (`hooks.json` read at run time, the `.sh` unchanged, the bridge's own state refused before any hook), `dev/opencode-parity.ts` (`release-check.sh`, CI) | fixture runs of `dev/opencode-port/PLAN.md` S2–S7, 2026-12-17: every hook of `hooks.json` fired under OpenCode, a model reading the bridge's state through `cat` (refused since); `doctor` WARNs on an OpenCode version other than the tested one | — |
| Git mutated unattended | a commit or a push no one asked for | `lib/guard-git.sh` | by design, not measured | — |
| Whole files read into the context | a `Read` or a `cat` of 2 000 lines carried to the end of the session | `read-bounds.sh`, `lib/guard-cat-bounds.sh` | `docs/CONTEXT-COST.md` § Subagent bar | — |
| Whole patch read into the context | a bare `git diff` of the day | `lib/guard-diff-bounds.sh` | 0 denials, kept for its nil cost: `docs/CONTEXT-COST.md` § Subagent bar | — |
| Verbose tool output | build and test logs read raw | `lib/rewrite-rtk.sh` | `lib/README.md` § `guard-diff-bounds.sh` | — |
| One call per turn | independent reads in separate turns, each replaying the context | `lib/batching-nudge.sh` | `docs/CONTEXT-COST.md` § Batching | — |
| Costly delegation | a subagent inheriting the caller's model, a report of 200 lines re-injected | `explore-guard.sh` | not measured | — |
| Compact replayed to the end of a free session | `/compact` fires, its ~60k summary is resent on every turn, the session's decisions and dead ends blurred in it | `handoff` skill, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` 400000 (`templates/settings.json`) | `docs/CONTEXT-COST.md` § Session hygiene; usage not measured | 2027-02-12 |
| `cat` waiting on stdin | a Bash call hanging to its timeout | `lib/guard-cat-stdin.sh` | `lib/README.md` | — |
| Slow suite run unfiltered | the integration suite in every cycle | `lib/guard-integration-filter.sh` | not measured | — |
| Instruction files bloating unseen | rules loaded on every turn, nobody knows their weight | `context-log.sh` | `docs/CONTEXT-COST.md` § Instruction loads | — |
| Behaviour rediscovered each session | the agent reads code to learn a rule the business already stated | knowledge base, `ask`, `knowledge-sync` (`run-sync`), `knowledge-merge` | not measured: `docs/CONTEXT-COST.md` § Knowledge base questions | — |
| Reversed technical decision leaving two ADRs that contradict, or the old why erased | a plan picks against an ADR in force without a word, or a sync rewrites the ADR to match the code | accepted ADR immutable, `kit:supersedes` (`knowledge-write apply`, `knowledge-merge prepare`), ADRs in force read by `plan-implementation` and `adversarial-reviewer` (sheet) | not measured (2.25.0) | — |
| Change breaking another context unseen | a rule or a use case changed in one bounded context, a context that cites it, applies it or handles its event left out of the spec's §9 and of the review | context map (`lib/knowledge_index.py` `context_map`, `INDEX.md`), `ask --context` neighbours, `ask --impact`, read by `business-spec` (§9) and `adversarial-reviewer` (spec) | not measured (2.26.0) | — |
| Knowledge base rotting or padded | cited exception spans that match nothing in the code, `path:line` anchors rotting silently (one outcome of N), rules that are a title and exception names, rules over 1 KB, the same rule written twice | `lib/knowledge_check.py`: refusals in `knowledge-write apply` on the entries written, report in `knowledge-scan --check`; `knowledge.ruleBudget`, `knowledge.dupThreshold`; the extractor and merger rewrite a refused rule, never drop it | diagnosis 2026-12-12, one installed base (324 rules, 6 contexts): 12 dead spans of 231, 129 `medium` markers never promoted; calibration on 318 rules: 13 dead spans, 28 over 400 characters, 94 title-and-names bodies, 7 near-duplicates at 0.8 | 2027-01-31 |
| Security defect found at the end of the plan, or never | an authorisation, tenant-isolation, SSRF or secret defect the batch audit never looks for (it judges against the sheet), found by no pass, or only at the end of a plan | `agents/security-reviewer.md`: one sonnet pass beside the audit at each `run-lot` closing, light or full, on the batch diff, `security.guidance` file plus generic classes; findings to the review list, never the fix; `/verify-ddd-tdd diff --axes Security` | 2026-12-12, one planted endpoint, the security-guidance plugin's diff review with a project rules file: 5 defects of 5 found, fixes naming the repo's own types; the kit's pass not measured yet | 2027-01-31 |
| Batch audit too slow | a closing of 10 to 28 min, 45 min of a 65 min batch, the auditor spending its round trips grepping | `audit-capture` rows `Comments` and `Test` (`lib/audit-checks.sh`, shared with `pre-audit`), taken as settled by `ddd-tdd-auditor`; two parallel auditors (code axes, plan axes) on every full closing | `docs/CONTEXT-COST.md` (2026-09-12): auditor 309 s average, 10.3 round trips, 46 s of tool time; after: not measured | 2027-01-31 |
| Use case without its rule sheet | a handler whose rules are written nowhere | `handler-claude-md-check.sh` | 148 reminders in 30 days to 2026-11-27, one repo (`hexagonal`, kit 2.13), all `no CLAUDE.md in use_cases`: use cases as flat files, the folder taken for one use case, the sheet never created — noise there (`dev/brick-usage.py`) | 2027-01-31 |
| Quality drifting unseen | coverage, hotspots, suppressions that move with no one looking | `quality-report` | not measured | — |
| A run that cannot be corrected without stopping it | the user sees a wrong turn and can only kill the batch | `run-lot-pane` mod, the note delivered at the agent's next Bash, Edit or Write by `bash-dispatch.sh` and `tdd-scope-guard.sh` (`lib/run-notes.sh`) | not measured | — |
| Broken install disabling the kit silently | a plugin not enabled, a config key wrong, hooks that never fire | `tools/doctor` at `SessionStart` | not measured | — |

Plumbing, no failure of its own: `session-cleanup.sh`, `windows-env.sh`, `lib/platform.sh`,
`lib/project-root.sh`.

## Simplification log

One row per brick removed or relaxed. `Before` is what justified the change, `After` what was
measured once it was made.

| Date | Version | Brick | Change | Before | After | Decision | Re-test |
|------|---------|-------|--------|--------|-------|----------|---------|
| 2026-10-09 | — | `read-bounds.sh`, `lib/guard-cat-bounds.sh` | subagent bar raised from 120 lines / 8 kB to 400 / 24 kB | 90 % of denials in subagents, 60 % of forcings followed by an edit | 2026-11-27, one repo, 30 days: 20 subagent denials over 7 774 calls, forcings followed by an edit 0 / 8; the two repos of the first measure not reread | keep | — |
| 2026-10-09 | — | `rules/context-discipline.md`, agents | generic batching line removed, nudge kept | the harness system prompt already asks for it | 2026-11-27, one repo, 30 days: 1.36 calls per tool-carrying turn in the main chain, 1.28 in subagents, above 1.2; 2026-12-12, three repos, 53 days: 1.10–1.12 main, 1.10–1.17 subagents, line restored in 2.27.0 | restore | 2027-01-31 |
| 2026-10-19 | 2.1.0 | `affected-blast-radius` hook | removed | 300 injections in 30 days, no measurable effect | not measured | keep removed | — |
| 2026-10-21 | 2.6.0 | `run-lot` questions, waits and arbiters | removed: the agent decides, its decision goes under `## To validate` | 45 of 68 min of a batch in control layers | not measured | keep removed | — |
| 2026-10-21 | 2.8.0 | next-batch sheet review (`adversarial-reviewer` and a rewriting agent) | removed: the next batch's design checks its sheet | 1 to 5 min and two agents per full batch | not measured | keep removed | — |
| 2026-10-21 | 2.8.0 | full audit at every closing | `light` unless a `closing.full` rule matches, full audit on `sonnet` | audit 30 of 69 min of a batch | not measured | keep | — |
| 2026-11-20 | 2.17.0 | `handler-claude-md-check.sh` rules ↔ tests report | moved from every edit to one `cctoolkit traceability` run in `pre-audit` | 540 injections in 60 days, effect not measured | not measured | keep removed | — |
| 2026-11-20 | 2.17.0 | Graphify | archived (`archives/graphify/`) | about 0.2 % of tool calls, a graph rebuilt on every `Stop` | not measured | keep removed | — |
| 2026-11-20 | 2.17.0 | `/learn` | archived (`archives/learn/`) | 0 invocations in 60 days | not measured | keep removed | — |
| 2026-11-20 | 2.17.0 | `run-replay` workflow | archived (`archives/run-replay/`) | 0 runs in 60 days | not measured | keep removed | — |
| 2026-11-20 | 2.17.0 | `clear-nudge.sh` | removed | 113 reminders in 60 days, no `/clear` in the two actions after | not measured | keep removed | — |
| 2026-11-20 | 2.17.0 | `lib/rewrite-rtk.sh` on `cat`, `head`, `tail` | removed | 0.5 % saved over 4 085 calls | not measured | keep removed | — |
| 2026-11-24 | 2.21.0 | user validation of `/knowledge-sync` | removed: the code is the truth, a conflict with a rule sheet is won by the code and reported | a question per conflict, per level | not measured: rules written from a bug in the code would show as base fixes reverted later | keep removed | 2027-02-28 |
| 2026-12-12 | — | `run-lot` split audit, `ddd-tdd-auditor` | split into two parallel auditors on every full closing, no longer from 12 cycles only; the auditor no longer re-greps comments, aggregate-named tests, spy assertions nor the Infrastructure / integration-test pair (capture rows) | auditor 309 s average, 10.3 round trips, 46 s of tool time (2026-09-12) | not measured | keep | 2027-01-31 |
| 2026-12-12 | 2.27.0 | `run-lot` global green repair | first attempt on sonnet, retry on the session model (both were on the session model) | 52 repairs on 29 runs in 53 days (2026-10-20 to 12-12, three repos), 3.6 h, 8 % of agent time: 18 environment, 9 a scope to choose with nothing red, 7 snapshot, 6 red before the batch, 7 regressions, 5 architecture rules — about 38 within sonnet's reach | not measured: watch the share of repairs reaching the retry and of `global green not reached` stops | keep | 2027-02-28 |
| 2026-12-12 | 2.27.0 | `run-notes.sh` | PostToolUse (every tool) wiring removed, the note check moved into `bash-dispatch.sh` and `tdd-scope-guard.sh` | ~42 000 firings in 53 days, 0.3 s main / 0.4–0.6 s agent each, 2 notes delivered | not measured | keep | 2027-02-28 |
| 2026-12-12 | 2.27.0 | `tdd-test-author`, `tdd-implementer` agents | folded into `tdd-cycle.md`; the cycle prompt carries kit root, build command and its `--red` contract | 3.6 plumbing turns of 18 per cycle, 1 435 turns and 68 M cache-read over 401 cycles; 0 spawns since 2026-10-20 | not measured | keep | 2027-02-28 |
| 2026-12-12 | 2.27.0 | `knowledge-reminder.sh` | removed | 19 reminders in 53 days on three repos, none followed by a knowledge action; 0 in 30 days to 2026-11-27 | not measured | keep removed | 2027-03-31 |
| 2026-12-12 | 2.27.0 | `subagent-report-shape.sh` | removed: no agent hands back a `## RED` / `## GREEN` report in markdown since `tdd-cycle` absorbed the two TDD agents, its structured output checked by `tdd-scope-guard.sh` and `run-lot` | a hook on every subagent's stop, parsing nothing | not measured | keep removed | — |
| 2026-12-12 | 2.27.0 | `lib/scope-cache.sh` sets `test`, `agg`, `kb` | removed, reader and writer: only `handler-claude-md-check.sh`'s `uc` is read since `knowledge-reminder.sh` went | dead code | not measured | keep removed | — |
| 2026-12-12 | 2.28.0 | `run-lot` `design` phase | removed: a sheet whose `## Cycles` block is absent or invalid stops the batch `BLOCKED` before any code; the sheet's writer (`/plan-implementation`, `/fix-bug`, `run-change`'s draft) writes and checks it | 10 spawns in 6 of 54 runs since 2026-10-20, the last 2026-11-30, none in a short path: 4 repaired a block, 1 wrote one, 5 blocked | not measured | keep removed | 2027-03-31 |
| 2026-12-12 | 2.28.0 | `implement-tdd` skill | removed, its `references/` kept (the method of `run-lot`'s agents and of the sheet writers): `/cctoolkit:run-lot` and `/cctoolkit:run-plan` are typed directly | 5 of 54 batch or plan launches went through it, the last 2026-12-03 | not measured | keep removed | 2027-03-31 |
| 2026-12-12 | 2.28.0 | `implement-tdd-guard.sh` (second batch in a session, effort high) and the statusline's effort file | removed with the skill it guarded: it matched `/implement-tdd` only, never `run-lot`, `run-plan` nor `run-change` | its skill launched 5 times in 53 days | not measured | keep removed | — |
| 2026-12-12 | 2.28.0 | `run-plan` end-of-plan `Security` pass | removed: the per-batch pass beside each `run-lot` closing stays, its findings relayed in the plan's `### Security` | 15 passes, 0 findings | not measured | keep removed | 2027-03-31 |
| 2026-12-12 | 2.28.0 | `run-fix` workflow | folded into `run-change`: given a plan, it skips its draft; `--delta none` skips the merge; `/fix-bug` launches it | the same `Fix` / `Doc` / `Report` written twice, `Doc` 3 % of a fix run's span (median 10.1 min, 19 runs) | not measured | keep folded | 2027-03-31 |
| 2026-12-12 | 2.28.0 | `merge prepare` haiku agent of `run-plan`, `run-fix`, `run-change` | removed: the shared `run-merge` workflow hands the plan to `knowledge-merger`, which runs `prepare` first anyway (`agents/knowledge-merger.md`) | `prepare` run twice per merge; ~6 s, 2 turns, 44k cache-read + 50k cache-write per spawn | not measured | keep removed | — |
| 2026-12-12 | 2.28.0 | `run-lot`'s planned closing level (`sheet-cycles --index`) log line | removed: the level is read off the diff by `closing-level` | the planned level differed from the one recorded in 8 of 38 runs | not measured | keep removed | — |
| 2026-12-12 | 2.29.0 | `/knowledge-sync` framing | the prefix question of a new context removed: the proposed prefix applied, shown in the table | 21 of 21 answers took the proposal as is (533 sessions of installed repos) | not measured yet | keep | after 5 bootstraps |
| 2026-12-13 | 2.30.0 | `templates/statusline-command.sh` | removed: `context-band` draws the kit's line | a second line under the prompt beside the mod; `[CAVEMAN:OFF]` shown when off, every field blank with jq < 1.7 on Git Bash | not measured | keep removed | — |
| 2026-12-13 | 2.30.0 | `templates/settings.json` grants | `Bash(xargs *)`, `Bash(python3 *)` and bare `Edit` removed; `kit-init` scopes `Edit` to the layout's folders | three committed grants letting any command run or any file change, `.claude/` included, without a prompt | not measured: prompts on `quality-report`'s .NET `python3 -c` / `xargs` calls | keep | 2027-03-31 |
| 2026-12-12 | 2.29.0 | `/fix-bug` verdict | not asked when the diagnosis reads a `sure` bug (one rule id stating the expected behaviour); no question left, no stop | the recommended verdict taken about 72 % of the time | not measured yet: watch for fixes later rerouted to `/business-spec` | keep | after 10 fixes |
