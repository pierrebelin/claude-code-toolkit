# Hooks

Wired in `hooks.json`, every command written `bash "${CLAUDE_PLUGIN_ROOT}/hooks/x.sh"`. The modules these hooks call live in [`lib/`](../lib/README.md).

```mermaid
flowchart LR
  subgraph BASH["PreToolUse:Bash — bash-dispatch.sh, the first module that answers wins"]
    direction TB
    B1["guard-git · deny or ask"] --> B2["guard-cat-stdin · deny"] --> B3["guard-tdd-scope · tdd-cycle only:<br/>deny a write, add the agent id to tdd-scope red"]
    B3 --> B4["guard-cat-bounds · deny"] --> B5["guard-diff-bounds · deny"] --> B6["guard-integration-filter · deny"]
    B6 --> B7["guard-auditor · ddd-tdd-auditor only: deny"] --> B8["rewrite-piped-filter · rewrite"] --> B9["rewrite-rtk · rewrite"]
    BX["grafted on the answer: batching-nudge (main chain), run-notes (agents) — never on a deny or an ask"]
  end
  AG["PreToolUse:Agent — explore-guard<br/>deny: no description, no model · rewrite: report contract appended"]
  RD["PreToolUse:Read — read-bounds<br/>deny: unbounded past the bar, a knowledge-base rules, decisions or HISTORY file"]
  EW["PreToolUse:Edit|Write — tdd-scope-guard<br/>write logged · a run-lot-pane note grafted"]
  SO["PreToolUse:StructuredOutput — tdd-scope-guard<br/>deny: RED and GREEN checks on the tree · failing run rerun"]
  ST["SubagentStart — tdd-scope-guard · snapshot"]
  PE["PostToolUse:Edit|Write — handler-claude-md-check · reminder injected"]
  SS["SessionStart — session-cleanup · doctor --quick · windows-env"]
  IL["InstructionsLoaded — context-log · observes"]
```

Where they fire inside a batch: [`workflows/README.md`](../workflows/README.md).

| Hook | Event | Role | Blocking |
|------|-------|------|----------|
| `bash-dispatch.sh` | `PreToolUse:Bash` | single entry point: parses the payload once, then runs `lib/guard-git.sh`, `lib/guard-cat-stdin.sh`, `lib/guard-tdd-scope.sh`, `lib/guard-cat-bounds.sh`, `lib/guard-diff-bounds.sh`, `lib/guard-integration-filter.sh`, `lib/guard-auditor.sh`, `lib/rewrite-piped-filter.sh` and `lib/rewrite-rtk.sh` in that order. Each `MODULES` entry carries its filter — a regex on the command or on `agent_type` — tested before the module is forked: a module whose filter fails costs nothing (a fork is ~20 ms on Windows). First module that answers wins, so a rewrite is never rewrapped by the RTK rewrite; the two output filters sit before the RTK rewrite because `rtk hook claude` has no rewrite of its own for `git grep`. `lib/batching-nudge.sh` runs outside that chain, on the main chain with a transcript only: it decides nothing, and its advice is grafted onto whatever the chain answers. In an agent, a note the user left for its batch in the `run-lot-pane` mod (`run/.pane.jsonl`) is grafted the same way, once, never onto a `deny` or an `ask` (it waits for the next call): `lib/run-notes.sh`, its cached state read without a fork, `lib/run_notes.py` only while the pane file holds a note | depends on the module |
| `explore-guard.sh` | `PreToolUse:Agent` | delegation guard, two checks in cost order: every `Agent` call carries a `description`; the model is chosen rather than inherited — explicit on `Explore` and `general-purpose`, `haiku` by default but never forced (required on `Explore` until 2026-10-09). Since 2026-09-17 the check reaches every spawn: a call with no `subagent_type` is read as `general-purpose` — it used to fall through the type filter and inherit Opus, which is where the mechanical refactors were billed — and a custom agent is asked for a model unless its own file pins `model:` in frontmatter. A `fork` passes untouched: it runs on the caller's model whatever the parameter, and carries the caller's context. When both pass it appends the report contract to `tool_input.prompt` (caveman-ultra, 20-line cap, 40 for `Plan`; a prompt stating its own size — `60 lines max` — keeps it): `additionalContext` would land in the caller's context, only the prompt reaches the agent. Own hook: a spawn costs ~55k startup tokens, a grep ~300, and the agent's final report is re-injected whole into the caller | yes |
| `read-bounds.sh` | `PreToolUse:Read` | denies a `Read` with no `offset`/`limit` on a file past 120 lines or 8 kB (`CLAUDE_READ_BOUNDS_THRESHOLD`, `CLAUDE_CAT_BOUNDS_BYTES`) — 400 lines or 24 kB in a subagent since 2026-10-09 (`CLAUDE_READ_BOUNDS_SUBAGENT_THRESHOLD`, `CLAUDE_READ_BOUNDS_SUBAGENT_BYTES`) — and records the denial per agent. Re-issuing the identical `Read` passes through — that is how a full read is forced; the pass applies to the agent that asked for it, not to its siblings or its parent. Skips images, PDFs and notebooks. A numeric `offset` or `limit` leaves at a regex on stdin, before `lib/platform.sh` and jq. A context's `rules.md`, `decisions.md` and `HISTORY.md` in the knowledge base are denied a whole `Read` whatever their size: [`lib/README.md`](../lib/README.md) § `bounds-common.sh`. | yes, once per file and agent |
| `handler-claude-md-check.sh` | `PostToolUse:Edit\|Write` | the reminder of a use-case folder (`layout.useCase.marker`) holding no rule sheet (`layout.ruleSheet`): a source file edited there gets one line of `additionalContext` asking for the sheet. Leaves in bash, before any Python, on a file outside every use-case root or beside its sheet (scope cache, `lib/scope-cache.sh`): about 150 ms per edit instead of 320. The rules ↔ tests report it used to give on every edit (540 injections in 60 days, effect not measured) is `cctoolkit traceability`, run once by `cctoolkit pre-audit` on the batch's files | no |
| `tdd-scope-guard.sh` | `SubagentStart` + `PreToolUse:Edit\|Write` + `PreToolUse:StructuredOutput` | what the `tdd-cycle` agent writes, checked on the tree, never on their report (`lib/tdd_scope.py`): a snapshot at start; a `tdd-cycle` agent is an author until its RED checkpoint (`cctoolkit tdd-scope red`: the RED checks below, then a new snapshot), an implementer after it, and its structured output must carry the checkpointed `red` unchanged; under `run-lot` the checkpoint and that output each write the cycle's `cycle` line of the work file, from the prompt's `Cycle state:` line, and each attempt a `cycle-agent` line, `started` at the agent's first event where its prompt is on disk, `refused` on a `BLOCKED` RED or a failing GREEN; every write logged per agent; at the structured output, the tree since the snapshot minus what other agents wrote — at GREEN never refused: each changed test file is a `test-edit` line of the run work file its prompt names (`evidence.jsonl` without one), its `tdd.assertion` lines removed and added, judged by the audit; at RED a changed source file absent from `stubs`, an `ALREADY_GREEN` whose `pendingRipple` is not the cycle's `sheet-cycles --pending` list (cycle and work file read off its prompt), a RED test failing on the stub when its command is rerun — refused with the exact reason the agent restores, fixes, or carries as the `diagnostic` of a `BLOCKED`. Under `run-lot`, a `tdd-cycle` output carrying a failing GREEN (`exit` not 0, or `BLOCKED`) or a `BLOCKED` RED gets its last test command rerun: the failures appended to `failures/<cycle>.txt` of the batch's tmp folder, the whole output in `<cycle>.log`, read by the retry and the diagnosis. On an agent's Edit or Write it also delivers a note of the `run-lot-pane` mod for its batch, as `bash-dispatch.sh` does on Bash (`lib/run-notes.sh`), grafted onto its answer, never onto a refusal. The structured output of any agent of a run, once it passes, writes the `ended` line of its `agent` record in the work file (`run_agent_end`), read by the plan page. The main thread leaves at a string match, every other agent at its event or, on an Edit, a Write or its structured output, at its cached note state. `timeout` 300 on `StructuredOutput` (the rerun) | yes |
| `session-cleanup.sh` | `SessionStart` | drops this session's per-session state under `/tmp` — read-denial memories, once-per-session markers (glob, subagents included) —, purges what is older than two days. A `SessionStart` of the same session (compact, resume) keeps the batching reminder's mark: one reminder per session | no |
| `windows-env.sh` | `SessionStart` | Windows only: appends one line sourcing `lib/platform.sh` to `$CLAUDE_ENV_FILE`, so the Bash tool's commands get the same `python3`, `jq` and Python as the hooks. Exits at once elsewhere | no |
| `context-log.sh` | `InstructionsLoaded` | logs every instruction file entering the context (path, bytes, ~tokens, load reason) into `.claude/context-log.tsv` | no, observes only |

A hook on a hot event (`Edit|Write`, `SubagentStart`) may read stdin and leave on a plain string match before sourcing `lib/platform.sh`, the Windows rerun line still first: `tdd-scope-guard.sh` and `handler-claude-md-check.sh` do. No hook is wired on `PostToolUse` of every tool: a note for a batch's agents rides on the Bash and Edit|Write hooks already running there (2.27.0). Nothing before the source may call `kit_path`, `python3` or `jq` — the functions it defines on Windows.

`tools/doctor` also runs on `SessionStart` (`--quick --quiet`: plugin enablement, settings files, rules, `kit.config.json`, knowledge `INDEX.md`): see [`tools/README.md`](../tools/README.md).

## Dependencies

What each tool is used for and what is lost without it: [`INSTALL.md`](../INSTALL.md#dependencies).

Every hook exits 0 when its dependency is missing, except `lib/guard-git.sh`, `explore-guard.sh` and `read-bounds.sh` which block by design (`lib/guard-git.sh` asks instead when the repo sets `git.mutations` to `ask`, and lets the command through with `allow`). Removing `read-bounds.sh` from `hooks.json` (in a fork) leaves a coherent kit; `bash-dispatch.sh` keeps working with any subset of its modules present.

## Adapting

| File | What to change |
|------|----------------|
| `lib/guard-integration-filter.sh` | `dotnet test`, `IntegrationTests`: the slow suite and its filter flags — inert on another stack |

Every hook and script resolves the repo through `lib/project-root.sh` / `kit_config.project_root()` — `$CLAUDE_PROJECT_DIR`, else the git top level of the working directory — never from its own location.

A hook judging a path follows the tree it lies in: a batch run beside another works in a linked worktree of the checkout (`cctoolkit batch-worktree`, `run.parallelBatches`) while `$CLAUDE_PROJECT_DIR` stays the checkout. `tdd-scope-guard.sh` (`lib/tdd_scope.py`) moves an agent's snapshot to that worktree on its first Edit or Write there, or its first Bash call opening with `cd <worktree> &&`, and checks that tree from then on; `handler-claude-md-check.sh` and the knowledge-base guard of `read-bounds.sh` load the worktree's config for a file under it (`kit_config.root_of`); `lib/guard-auditor.sh` reads the worktree's `suites-green` marker for a call opening with `cd <worktree> &&`. A batch of the plan's other repository (`cctoolkit batch-repo carry`) is followed the same way while it runs: that repository is listed in `<checkout>/.git/cctoolkit-linked-repos`. Only a linked worktree of the checkout's own repository, or a repository so registered, is followed: any other path is judged as before.

A hook change comes with a case in [`evals/`](../evals/README.md).
