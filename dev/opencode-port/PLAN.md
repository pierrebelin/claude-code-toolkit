# Plan — cctoolkit on OpenCode V2, alongside Claude Code

Maintainer working document, not shipped. Spike: `FINDINGS.md`. One session = one line of § Sessions; each session ends on a green commit on the `opencode` branch and ticks its box here.

## Architecture

**No kit file moves.** The current layout (`skills/`, `agents/`, `hooks/`, `workflows/` at the root) is what a Claude Code plugin requires: it stays the shared core as is. One adapter is added:

```
opencode/                 npm package, same version as every plugin.json
  package.json  index.ts  V2 server plugin (export default { id, setup })
  src/bridge/             hooks/hooks.json read at run time → unchanged bash hooks, Claude-format payload
  src/catalog/            skills, agents, commands ← the kit's files (ctx.skill/agent/command.transform)
  src/workflow/           runner of the Workflow API (agent, parallel, pipeline, phase, shell, log, workflow)
  src/result.ts           workflow_result tool (validated structured output, schema in session metadata)
  harness.json            the one mapping table: tools, events, models, skill vocabulary
  test/                   mapping unit tests (recorded OpenCode events → expected payload)
```

Consequences:
- nothing changes on the Claude Code side: `bash evals/run.sh` stays the proof;
- every harness difference lives once, in `opencode/harness.json`;
- skills and agents keep their Claude Code wording; the adapter translates them on load (deterministic substitution table, e.g. `AskUserQuestion` → tool `question`, `run_in_background` → `background: true`).

## Invariants (every session)

1. `bash evals/run.sh` green; no core file changed except for a reason of the kit's own.
2. `CLAUDE.md` rules apply to `opencode/` too: anonymisation, English, frozen literals.
3. One version: `dev/bump.sh` also writes `opencode/package.json`.
4. A hook or guard is never rewritten in TS: the bridge calls the `.sh`.
5. Work on the `opencode` branch, merged into `main` once green; nothing published before S8.

## Mapping established by the spike

| Claude Code | OpenCode V2 |
|---|---|
| `PreToolUse` deny / `updatedInput` | `ctx.tool.hook("execute.before")`: throw / mutate `e.input` |
| `PostToolUse` | `ctx.tool.hook("execute.after")` |
| `additionalContext` | appended to the call's result in `execute.after` (`<system-reminder>`); a failed call's goes to a per-session queue, drained in `ctx.session.hook("context")` (`e.system.push`) |
| `agent_type` / `agent_id` / `session_id` | `e.agent` / child sessionID / the session's `parentID` (`ctx.session.get`) |
| `SubagentStart` | first `context` of a session with a `parentID` |
| `SessionStart` | first `context` of a session without parent |
| `InstructionsLoaded` | first `context` (instructions in `e.system[].metadata.experimental.instructions`) |
| `StructuredOutput` matcher | `workflow_result` tool |
| tools `Read Bash Edit Write Agent Glob Grep` | `read shell edit write subagent glob grep` (`read.path`, not `file_path`); fields in `opencode/harness.json` § tools |
| `Edit` / `Write`, one file each | also `patch` (`patchText`, several files per call) |
| Workflow tool | runner on `ctx.session.create/prompt/wait`, inside the plugin (no server, no password) |
| skills, agents, `/cctoolkit:x` commands | `ctx.skill.transform` `add`, `ctx.agent.transform` `update` (creates an unknown id), `ctx.command.transform` `add` → `session.prompt` with the skill attached; same names, colons included |
| `model: haiku\|sonnet\|opus` | `harness.json` § models, overridden by `kit.config.json` `opencode.models`; unmapped = the session's model |
| `claude -p` (bulk-read) | `opencode run --agent … -m …` through `CLAUDE_BULK_READ_BIN` |

## Sessions

- [x] **S1 — Skeleton and loading.** `opencode/` (package.json, tsconfig, an index.ts that only logs), fixture `opencode/test/fixture/` (a reduced copy of `examples/`), local install `plugins: ["file://…/opencode"]` documented. Record the exact input shapes of `edit`, `write`, `shell`, `subagent`, `glob`, `grep` (log `e.info.input`) → `harness.json` § tools. Start from `spike/`. *Done when*: the plugin loads in the fixture and the tool table is complete.
  *Done 2026-12-17.* `opencode/` (package.json 2.32.0, tsconfig, `index.ts` logging setup, every tool's input schema and every call under `CCTOOLKIT_OPENCODE_DEBUG`), `test/fixture/` (product `Acme`, from `examples/`) and `test/fixture-up.sh`, local install in `opencode/README.md`, `harness.json` § tools from a real run (deepseek-v4.1-flash). Found: a `patch` tool (`patchText`, several files per call) offered beside `edit`/`write` — S2 must split it per file and run the Edit|Write hooks on each; all paths relative to the session directory — the bridge makes `file_path` absolute; `shell.workdir` has no Claude field. `evals/run.sh` here: 33 failures, the same without `opencode/` — this machine has only `/bin/bash` 3.2 (`declare -A`); CI's bash is the proof.
- [x] **S2 — Hook bridge, tool calls.** Read `hooks/hooks.json` (regex matchers), build the Claude payload, env (`CLAUDE_PLUGIN_ROOT`, `CLAUDE_PROJECT_DIR`, `CLAUDE_ENV_FILE`), run, translate decisions (deny, updatedInput, additionalContext, the plain text of `batching-nudge`). Unit tests: recorded OpenCode events → expected payload, hook output → expected effect. *Done when*: `read-bounds`, `bash-dispatch` (rtk, guard-git) and `explore-guard` deny or rewrite in the fixture, main session and subagent.
  *Done 2026-12-17.* `src/bridge/` (`hooks.ts` matchers, `payload.ts` OpenCode ↔ Claude input with `patch` split per file, `decision.ts` Claude's exit/JSON contract and the merge of several hooks, `run.ts`, `bridge.ts`), wired in `index.ts` on `execute.before`/`execute.after`/`context`; PostToolUse runs through the same path (S3 only has to prove `handler-claude-md-check`). `test/bridge.test.ts` (`npm test`, 15 tests, the kit's real hooks included). Fixture, `opencode/deepseek-v4.1-flash-free`: main — read-bounds deny, guard-git deny, `git status` → `rtk git status`; subagent `general` — read-bounds deny at the subagent bar (400 lines), guard-git deny, `agent_type: general-purpose`, `session_id` the root's; explore-guard deny without model, contract appended with one, seen in the child's prompt (`session export`). Changed in the plan: `additionalContext` rides on the call's result (`execute.after`, `<system-reminder>`), the `context` queue only for a failed call — persistent in history, as in Claude Code; `batching-nudge` needs no bridge case (`bash-dispatch` grafts it into its JSON), it waits on S3's `transcript_path`; `CLAUDE_ENV_FILE` left to S3 (SessionStart writes it); hook "ask" → `permission.assert`; `harness.json` § agents (`general`, `explore`); `erasableSyntaxOnly` (Node runs the tests by type stripping). For S4: OpenCode's `subagent` says "NEVER set model" while `explore-guard` demands one and its deny names `haiku`/`sonnet` — S4's § models must translate the aliases in the `subagent` input (before the hooks) and decide whether `explore-guard`'s model rule holds under OpenCode. `patch` not offered by the free model: proven by unit test only, S3 to see it live with `tdd-scope-guard`.
- [x] **S3 — Hook bridge, lifecycle.** SessionStart (`session-cleanup`, `doctor --quick`, `windows-env`), SubagentStart and PreToolUse Edit|Write of `tdd-scope-guard` end to end with a real `tdd-cycle`, PostToolUse `handler-claude-md-check`, InstructionsLoaded `context-log`. `transcript_path`: a JSONL file the bridge writes from `session export`, or a documented degradation. *Done when*: every hook of `hooks.json` has a "covered / degraded" line in `opencode/README.md`.
  *Done 2026-12-17.* `Bridge.context` on a session's first request: SessionStart (root, `CLAUDE_ENV_FILE` per session tree, sourced before each shell command once the hooks have seen it), SubagentStart (child), InstructionsLoaded per instruction file; their context stands in every request of the session. `src/bridge/transcript.ts`: `transcript_path` written by the bridge in Claude's JSONL shape from the `context` hook's messages plus the calls `execute.before` has seen since — not from `session export` (a process per request); both readers proven on it (`batching-nudge`, `tdd_scope.prompt_of`). `harness.json` § events. `npm test` 19 tests. Fixture, `opencode/deepseek-v4.1-flash-free`, agent `tdd-cycle` declared in the fixture's `opencode.json` (S4 generates it): SessionStart's three hooks, SubagentStart snapshot, the agent's `write` logged in `.writes`, its `echo x > src/…` denied by `guard-tdd-scope`, the rule-sheet reminder on the main `write`'s result, `context-log.tsv` lines for `~/.claude/CLAUDE.md` and `AGENTS.md`. Changed in the plan: PreToolUse StructuredOutput stays degraded until S6 (`workflow_result` → `StructuredOutput` in § tools then; the `tdd-cycle` final check does not run before); `doctor --quick` runs at SessionStart but FAILs `plugin enabled` under OpenCode — S5 must make doctor harness-aware before anything is installed for real; `source` is always `startup` (no resume/compact signal used); `InstructionsLoaded` reads the paths from the `Instructions from:` lines (the source keys are not paths). For S4: OpenCode prefixes a subagent's prompt with `You are a subagent spawned by another session.` — `run_notes.FRAME` matches multiline, but any kit parser anchored at the prompt's start must allow it; OpenCode also loads `~/.claude/CLAUDE.md`.
- [x] **S4 — Skills, agents, commands.** `ctx.skill.transform` from `skills/` (the preset's test skills stay copied into the repo by `kit-init`), `ctx.agent.transform` from `agents/*.md` (frontmatter `tools` → `permissions`, `model: sonnet|haiku|opus` → `harness.json` § models, overridable by a `kit.config.json` key), commands `/cctoolkit:<skill>` → `/cctoolkit/<skill>`. Vocabulary substitution table. Test: no untranslated Claude tool name left in the loaded text. *Done when*: `/cctoolkit/kit-init` (dry) and `/cctoolkit/ask` run in the fixture.
  *Done 2026-12-17.* `src/catalog/` (`frontmatter.ts`, `vocabulary.ts`, `models.ts`, `catalog.ts`), wired in `index.ts`: 11 kit skills `cctoolkit:<name>` (translated body, `disable-model-invocation` → `autoinvoke: false`), the repo's `.claude/skills` under their bare names (OpenCode does not read them: the preset's test skills would be missing to `tdd-cycle`), 6 agents `cctoolkit:<name>` (`system`, `steps`, `model`, `permissions` from `tools`), one command per skill. Kit's `bin/` on the process `PATH`. Bridge: a `subagent` call's model alias resolved after the hooks (set or dropped). `kit.config.json` `opencode.models` (`lib/kit_config.py`: key, validation, `opencode-models`; `presets/README.md`; eval case). `npm test` 29 tests — every kit skill and agent and the preset's test skills loaded with no Claude tool, agent or field name left. Fixture, service API (`session.command`), `opencode/deepseek-v4.1-flash-free`: `/cctoolkit:ask` answers from the base through `cctoolkit ask` with cited ids; `/cctoolkit:kit-init` dry run goes through detect-stack, doctor, preset and templates, writes nothing; `cctoolkit:security-reviewer` spawned, its toolset `glob grep read shell`, no `write`; `explore` with `model: haiku` passes explore-guard, contract appended, runs on the session's model; repo skill `tests-probe` loaded (standalone run). Changed in the plan: commands are `/cctoolkit:<skill>`, not `/cctoolkit/<skill>` — OpenCode accepts colons, so skill, agent and command names are Claude Code's and no kit text needs a rename; no substitution table in `harness.json`: the vocabulary derives from § tools and § agents, plus a glossary opening each text for the files read later (`references/`, untranslated); `harness.json` § models defaults empty (no provider assumed); a core change for the override key. Code Mode now exposes `tools.shell`/`tools.read`, their calls fire the hooks (guard-git proven; FINDINGS). For S5: `kit-init` under OpenCode still targets Claude Code (`plugin enabled` FAIL, settings.json), the `.opencode/` deny in agent permissions still to add (`permissions()` is the place). For S6: `effort` → variant, `context: fork` skills (`verify-ddd-tdd`) run inline, the workflows called as `Skill cctoolkit:run-*` must be registered as skills and commands by the runner, a skill's `model:` (`quality-report`); `omitClaudeMd` has no OpenCode counterpart.
- [ ] **S5 — Install and config.** `cctoolkit opencode-config` (a script under `scripts/`): `templates/settings.json` → `opencode.json` (`permissions`, pinned plugin), one source. `kit-init` detects the harness (`.opencode/` or an argument) and writes one or the other; `doctor` checks the OpenCode side; `bulk-read` goes through `opencode run`. `INSTALL.md` § OpenCode. Agent permissions keep them out of `.opencode/` and the bridge's logs. *Done when*: a fresh fixture repo installs under OpenCode, doctor without FAIL.
- [ ] **S6 — Workflow runner I.** The API the scripts use: `agent(prompt, {label, phase, schema, model, effort, agentType})`, `parallel`, `pipeline`, `phase`, `log`, `shell`, nested `workflow()`, `args`, `meta`. Runs inside the plugin (`ctx.session.*`), results through `workflow_result`, one retry on a missing or invalid result, `effort` → model variant. `run-merge` and `run-sync` first (the shortest), their `.js` unchanged. *Done when*: both run on the fixture and give the same report as under Claude Code.
- [ ] **S7 — Workflow runner II.** Background launch (a tool that starts a job and returns, a synthetic message at the end), positional cache and resume, the worktrees of `run.parallelBatches`. `run-lot`, `run-change`, `run-plan`, `run-audit` end to end on the fixture. *Done when*: `run-change` delivers a real batch on the fixture.
- [ ] **S8 — Release and CI.** `dev/bump.sh` + `opencode/package.json`; `dev/release-check.sh`: FAIL when `opencode/` changes without a bump, when an event or matcher of `hooks.json` is missing from `harness.json`, when a Workflow API call is not implemented by the runner; `dev/release.sh`: `npm publish` after CI; CI: typecheck and tests of `opencode/`. `CHANGELOG`, `docs/BRICKS.md` (the bridge's row), `README.md` (one line: also runs under OpenCode). *Done when*: a published release installs and passes S5 from npm.
- [ ] **S9 — Mods as TUI plugins (optional).** `context-band`, `run-lot-pane`, `knowledge-pane` as `./tui` plugins (`sidebar.content`, `session.panel`), same data source (`lib/pane_file.py`).

## Risks tracked

- `experimental` API (`wait`, `idle`, `step`, instructions): `doctor` pins the supported OpenCode version, re-test at each upgrade.
- Double upkeep: S8's parity checks (`hooks.json` ↔ `harness.json`, Workflow API ↔ runner) make any omission blocking.
- Non-Claude models are less disciplined (evasion seen in the spike): guards on resolved paths, strict agent permissions.
- Windows: out of scope until S8, to reassess.

## Starting a session

> Read `dev/opencode-port/PLAN.md` and `FINDINGS.md`, then do the next unticked session on the `opencode` branch. Tick it and note what changed in the plan at the end of the session.
