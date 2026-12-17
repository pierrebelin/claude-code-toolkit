# opencode/ — the kit under OpenCode V2

An OpenCode V2 server plugin that runs the kit as it is: the bash hooks of `hooks/hooks.json`, the skills, the agents and the Workflow scripts, unchanged, translated on load. Nothing under the kit's other folders depends on it. Work in progress on the `opencode` branch: the plan and its sessions are `dev/opencode-port/PLAN.md`.

| File | What |
|------|------|
| `index.ts` | the plugin (`export default { id, setup }`): wires the bridge on `execute.before`, `execute.after` and `context`, and the catalog on `skill`, `agent` and `command` `transform`; registers `cctoolkit:bulk-read`, the tool-less agent `cctoolkit bulk-read` runs |
| `src/bridge/transcript.ts` | the Claude-format transcript behind `transcript_path` |
| `src/bridge/` | the hook bridge (below) |
| `src/catalog/` | the catalog (below): `frontmatter.ts`, `vocabulary.ts` (Claude names → OpenCode's), `models.ts` (model aliases), `catalog.ts` (skills, agents, permissions, commands) |
| `harness.json` | the one mapping table between Claude Code and OpenCode: § `tools` maps each OpenCode tool to its Claude name and input fields (`input`: Claude field → OpenCode field; `extra`: OpenCode fields with no Claude counterpart); § `agents` maps OpenCode's built-in agents to Claude's `subagent_type`; § `models` maps each Claude model alias to `<provider>/<model>`, empty = the session's model; § `events` says where each Claude hook event fires; § `private`, the paths no agent reads or edits (the bridge's state); a tool's `permission`, the action OpenCode checks it under when it is not its name (`write`, `patch`: `edit`) |
| `test/bridge.test.ts` | the bridge's tests: OpenCode events → Claude payload, hook output → effect, and the kit's own hooks run through it |
| `test/catalog.test.ts` | the catalog's tests: every kit skill and agent, and the preset's test skills, loaded with no Claude tool, agent or field name left |
| `test/fixture/` | a reduced repo, `clean-architecture` layout, product `Acme`, built from `examples/` |
| `test/fixture-up.sh` | copies the fixture to a new git repo and installs the kit there with `cctoolkit opencode-config --write` |

## Hook bridge

`hooks/hooks.json` is read at load; its hooks run unchanged (`bash -c` on the command, `CLAUDE_PLUGIN_ROOT` = the kit, `CLAUDE_PROJECT_DIR` = the repo and the hooks' working directory, payload on stdin).

- **Tool calls.** On `execute.before` an OpenCode call becomes the Claude call it stands for (`harness.json` § tools: names, fields, relative paths made absolute, `shell.workdir` as a `cd <dir> && ` prefix); `patch` becomes one Edit or Write per file it touches. Every `PreToolUse` hook whose matcher (a whole-name regex) selects the Claude name runs; the strictest decision wins. Deny, or exit 2: the call throws, its reason verbatim. Ask: `permission.assert`. `updatedInput`: mapped back to OpenCode fields, only the fields the hook changed (never for `patch`). `additionalContext`: appended to the call's result in a `<system-reminder>`, or, the call having failed, pushed into the session's next request. On `execute.after` the `PostToolUse` hooks run the same way, `tool_response` the result's text.
- **Identity.** `session_id` is the root session's; in a child session `agent_id` is its sessionID and `agent_type` its agent (`harness.json` § agents for the built-ins).
- **Lifecycle.** On a session's first `context` (its first request): `SessionStart` for a root session (`source: startup`, `CLAUDE_ENV_FILE` = `.opencode/cctoolkit/env/<session>.sh`), `SubagentStart` for a child, then `InstructionsLoaded` once per instruction file (the `Instructions from: <path>` lines of OpenCode's `core/instructions` source). The context these hooks give is pushed into every request of their session, as Claude Code keeps it in history. A non-empty env file is sourced before every shell command of the session tree, once the hooks have seen the command.
- **`transcript_path`.** `.opencode/cctoolkit/transcripts/<root session>.jsonl`, and `<root session>/subagents/agent-<child>.jsonl` for each child, in Claude Code's JSONL shape: user text, assistant text and `tool_use` (Claude names), no tool results. Rewritten at each request from its messages, a call appended at its `execute.before` before the hooks read it; files of sessions older than two days swept at `SessionStart`.

### Coverage of `hooks/hooks.json`

| Event | Matcher | Hook | Under OpenCode |
|-------|---------|------|----------------|
| PreToolUse | Bash | `bash-dispatch.sh` | covered: `shell`, `workdir` as a `cd` prefix, also called from Code Mode (`execute` → `tools.shell`: the hooks fire, a deny throws inside the program); its `batching-nudge` reads the bridge's transcript, where a Code Mode call shows as one `execute` |
| PreToolUse | Agent | `explore-guard.sh` | covered: `subagent`; judges the model alias as the kit's texts write it, which the bridge then resolves (§ Catalog, Models) |
| PreToolUse | Read | `read-bounds.sh` | covered: `read` |
| PreToolUse | Edit\|Write | `tdd-scope-guard.sh` | covered: `edit`, `write`, `patch` split per file (patch: unit test only, the free model is not offered it) |
| PreToolUse | StructuredOutput | `tdd-scope-guard.sh` | degraded until S6: no structured-output tool yet, a `tdd-cycle`'s final check does not run; S6's `workflow_result` maps to `StructuredOutput` |
| PostToolUse | Edit\|Write | `handler-claude-md-check.sh` | covered: its reminder on the call's result |
| SessionStart | — | `session-cleanup.sh` | covered; `source` is always `startup` (a resumed or compacted session is not told apart — the hook keeps the batching mark either way) |
| SessionStart | — | `tools/doctor --quick --quiet` | covered: `CCTOOLKIT_HARNESS=opencode` makes it check `opencode.json` (`plugin enabled`, `rules loaded`) |
| SessionStart | — | `windows-env.sh` | covered by `CLAUDE_ENV_FILE`; Windows itself out of scope until S8 |
| SubagentStart | — | `tdd-scope-guard.sh` | covered: a `tdd-cycle` child's snapshot taken at its first request |
| InstructionsLoaded | — | `context-log.sh` | covered at each session's first request; `load_reason` always `session_start` (OpenCode loads no nested instruction file later) |

## Catalog

Read at load from the kit's `skills/` and `agents/`, unchanged on disk, translated in memory. Names stay Claude Code's, so a kit text means the same under both harnesses: skill and agent `cctoolkit:<name>`, command `/cctoolkit:<name> <arguments>`.

- **Vocabulary.** Derived from `harness.json` § tools and § agents, no table of its own (`src/catalog/vocabulary.ts`): a CamelCase tool name (`AskUserQuestion`) becomes its OpenCode tool wherever it stands; a tool name that is also an English word (`Read`, `Write`, `Bash`, `Agent`…) only in backticks, before "tool" or "call", and `Skill` before its id — "Read what the mode names" stays prose; a renamed snake_case field (`subagent_type`, `run_in_background`, `file_path`…) everywhere; a built-in agent (`Explore`) in backticks or after `agent: `. Each text opens on a glossary of the same pairs, for the files a skill or agent reads later (`references/`, rule sheets), which are not translated.
- **Skills.** Each `skills/<name>/SKILL.md`: its body translated, `path` the file (its `references/` resolve beside it), `disable-model-invocation: true` → `autoinvoke: false`. The repo's own `.claude/skills/<name>/SKILL.md` — the preset's test skills `/cctoolkit:kit-init` copies — load under their bare name, translated too: OpenCode reads `~/.claude/skills`, not a repo's.
- **Commands.** One per kit skill: `/cctoolkit:<name> <arguments>` sends the command line as the user's message with the skill attached (`session.prompt` with `skills`), as Claude Code expands a skill command.
- **Agents.** Each `agents/<name>.md` as a `subagent`-mode agent: `system` its translated body, `maxTurns` → `steps`, `model` (an alias) → § models, unmapped = the session's model. `tools` → `permissions`: OpenCode's defaults, then everything denied, then each OpenCode tool standing for a listed Claude tool (`patch` with `Edit` or `Write`), then the defaults' `.env` asks again, `external_directory` for an agent that reads (the kit's references sit outside the repo), and last read and edit denied on § private. A tool is allowed under its name and under its § tools `permission` (`write` and `patch` are checked as `edit`). A tool denied is absent from the agent's tool list.
- **Models.** § models, overridden per repo by `kit.config.json` `opencode.models` (`presets/README.md`). A `subagent` call's `model` alias (`model: haiku` in a skill) is judged as written by `explore-guard`, then replaced by its model, or dropped — the child runs on the session's model.
- **`cctoolkit`.** The kit's `bin/` is put on the plugin process's `PATH` at load: the shell commands of the skills and agents find `cctoolkit <name>`, as in a Claude Code plugin. `CCTOOLKIT_HARNESS=opencode` is set beside it: `doctor`, `bulk-read` and `detect-stack` (hence `/cctoolkit:kit-init`) read it to take their OpenCode path.

Not translated yet: `context: fork` + `agent:` (`verify-ddd-tdd`) runs inline in the calling session, not in its agent; the `Skill` call of a workflow (`cctoolkit:run-change`, `run-sync`, `run-audit`…) finds no skill until S6; an agent's `effort` (S6, model variant), a skill's `model:` (`quality-report`), `omitClaudeMd` (`knowledge-merger`: OpenCode gives every agent the instruction files).

## Install

`INSTALL.md` § OpenCode. `cctoolkit opencode-config --write` writes the repo's `opencode.json` (`scripts/README.md`): the plugin — a local plugin is a directory with a `package.json` `exports`, `file://<checkout>/opencode` until it is published —, the permissions of `templates/settings.json` translated, `.claude/rules/*.md` in `instructions` (OpenCode loads no `.claude/rules/` by itself, and every rule at session start: a `paths:` rule is not conditional here), § private denied to the main agent too. Run `npm install` here once. OpenCode loads the plugin lazily, per directory: `opencode plugin list` does not show it.

## Fixture and debug log

```bash
bash opencode/test/fixture-up.sh /tmp/fx
cd /tmp/fx && CCTOOLKIT_OPENCODE_DEBUG=1 opencode run --standalone --auto -m <provider/model> "…"
```

A command runs through the server API (`opencode run` sends `/cctoolkit:…` as plain text): `opencode api session.create -d '{"location":{"directory":"<repo>"}}'`, `opencode api session.switchModel --param sessionID=<id> -d '{"model":{"providerID":…,"id":…}}'`, `opencode api session.command --param sessionID=<id> -d '{"name":"cctoolkit:ask","text":"<arguments>"}'`, then `opencode session export <id>`. The background service keeps the plugin module it first imported: `opencode service restart` after changing the adapter.

With `CCTOOLKIT_OPENCODE_DEBUG` set, the plugin appends to `<repo>/.opencode/cctoolkit/debug.jsonl`: its setup, the catalog it loaded (`kind: catalog`), every registered tool's input schema (`kind: tool`), every tool call's input (`kind: before`), every hook the bridge ran with its payload, output and decision (`kind: hook`). Off by default.

`npm run typecheck` checks the plugin against `@opencode/plugin`'s types; `npm test` runs `test/*.test.ts` (Node's type stripping: no parameter properties, no enums — `erasableSyntaxOnly`).
