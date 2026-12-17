# Spike — cctoolkit on OpenCode V2 (2026-12-17)

OpenCode v2.5.1, `@opencode/plugin` / `@opencode/client` 2.6.0, a non-Claude model.
Code: `spike/plugin.ts` (server plugin, bridge to `hooks/read-bounds.sh`, `workflow_result` tool), `spike/runner.mjs` (Workflow-like shim on `@opencode/client` against `opencode serve`). Set `CCTOOLKIT_DIR` to this checkout before loading the plugin.

| # | Question | Result |
|---|----------|--------|
| T1 | `tool.execute.before` fires in the main session and in a `subagent` child | YES — payload carries `tool`, `agent` (`build` / `tdd-cycle`), `sessionID`, `codemode`, mutable `input` |
| T2 | A throw blocks the call, its reason reaches the model | YES — main and subagent |
| T3 | Input rewrite (`updatedInput`) | YES — mutate `e.input`; the permission check then sees the rewritten command |
| T4 | Context injection (`additionalContext`) | YES — `session.hook("context")`, `e.system.push`, in subagents too |
| T5 | Structured output | Not native — rebuilt: plugin tool `workflow_result`, schema in session `metadata.workflowSchema`, validated, result written to `metadata.workflowResult`, one nudge when missing |
| T6 | Bypass through `batch` / Code Mode | No `batch` tool in V2. Code Mode (`execute`) exposes no `read`/`shell`/`edit`; plugin and MCP tools called from it do fire `execute.before` (`codemode: true`) |
| T7 | Bridge: an unchanged kit hook (`hooks/read-bounds.sh`) fed a Claude-format payload | YES — deny with the frozen literal, in subagent `tdd-cycle`; `agent_type` from `e.agent`, `agent_id` = child sessionID, `session_id` = parent's |
| T8 | Stop-like hook | `session.hook("experimental.idle")` — runs before idle, lists background work (`subagent` with `childSessionID` and `agent`), may admit a synthetic message |
| T9 | Workflow runner | `session.create({agent, model, metadata})`, `prompt`, `experimental.session.wait`, `get` — two agents in parallel, both results schema-valid |

## Gotchas

- A local plugin must be a **directory** listed in `opencode.json` `plugins` (`file://<absolute dir>`), with `package.json` `exports`. Loaded lazily per location: `opencode plugin list` does not show it.
- `@opencode/plugin` has no runtime `define` export: `export default { id, setup }`.
- The embedded SDK (`@opencode/sdk` `OpenCode.create`) did not see the provider credentials ("Model unavailable"): use the client against a server, or `ctx.session.*` from inside the plugin.
- `read` takes `path` (relative or absolute), not `file_path`; tools are named `shell`, `subagent`, `edit`, `write`, `glob`, `grep`.
- `subagent` always returns at once; the parent is woken by a notice when the child goes idle.
- `session.wait`, `idle` and `step` are `experimental`.
- The model tried to evade a string-matching guard (obfuscated path, read the plugin source and its log): guards must check resolved paths, and the kit's agents need `permissions` keeping them out of `.opencode/` and the bridge's logs.
- (S1) Besides `edit`/`write`, OpenCode registers a `patch` tool (`patchText`, add/update/delete of several files in one call): a guard on edit/write alone is bypassed through it.
- (S1) `ctx.tool.list()` gives every tool's input as an Effect schema: `Schema.toJsonSchemaDocument` (effect 4.1) turns it into JSON Schema. Tool paths are relative to the session directory.
- (S1) The `define` of `@opencode/plugin`'s types has no runtime export: type the plugin `Plugin.Plugin` instead.
- (S2) Node 26 runs `.ts` by type stripping only: no parameter properties, no enums (`erasableSyntaxOnly` in tsconfig).
- (S2) `opencode-go/*` models hit a 5-hour usage cap; `opencode/deepseek-v4.1-flash-free` runs the fixture.
- (S2) `subagent` requires `description` (explore-guard's no-description deny cannot fire) and its schema tells the model never to set `model`; `subagent` returns at once, the parent waits for a background notice.
- (S2) `opencode session export <childID>` shows a child's prompt: how to check an `updatedInput` reached the subagent.
- (S3) The `context` hook's `messages` are the whole request history: enough to write a Claude-format transcript, but the answer a tool call belongs to is not in it yet — `execute.before` adds the call.
- (S3) Instruction sources are `{ key, text }` with keys like `core/instructions`; the files sit in that text, each after a line `Instructions from: <absolute path>`. OpenCode loads `~/.claude/CLAUDE.md` besides `AGENTS.md`.
- (S3) A subagent's first user message opens with `You are a subagent spawned by another session.` before the prompt the parent wrote.
- (S3) A custom agent is a key of `opencode.json` `agents` (`description`, `mode: "subagent"`, `system`, `model`, `permissions[{action, resource, effect}]`).
- (S4) `skill.transform`: `add({id, name, description, autoinvoke, path, content})`; the `skill` tool takes the id, colons allowed (`cctoolkit:ask`). The editor lists only the built-in skills: `~/.claude/skills` is read apart, a repo's `.claude/skills` not at all.
- (S4) `agent.transform` has no `add`: `update(id)` on an unknown id creates the agent from OpenCode's defaults (permissions `* allow` and the `.env` asks). Permissions: the last matching rule wins; a denied tool is absent from the agent's tool list. Colons allowed in the id.
- (S4) `command.transform` `add({name, description, execute})`: `execute` gets `{sessionID, prompt: {text: <arguments>}, delivery}` and sends what it wants (`ctx.session.prompt` with `skills: [{id}]` attaches a skill as `<skill_content>`). `opencode run "/x"` does not run a plugin command: the server API's `session.command` does (`opencode api session.command --param sessionID=… -d '{"name","text"}'`). Colons allowed in the name.
- (S4) Code Mode now exposes the built-in tools (`execute` → `tools.shell`, `tools.read`): their calls do fire `execute.before`, a hook's deny throws inside the program (guard-git proven). The session's messages keep only the `execute` call.
- (S4) The background service imports a plugin module once: after changing the adapter, `opencode service restart` (or `--standalone` runs).
- (S4) `process.env.PATH` set in a plugin's `setup` reaches the shell tool's commands.
- (S4) A `subagent` call with `model: "haiku"` dropped by the bridge runs the child on the session's model; with the model in its input, OpenCode does not refuse the call before `execute.before`.
- (S5) `opencode.json` top-level `permissions` (`{action, resource, effect}`, last match wins) reach the main agent: a `read` resource is a path glob relative to the repo (`node_modules/**`), a `shell` resource a command glob (`echo *`). `write` and `patch` are checked under the action `edit` (a denied `write` says `Permission denied: edit`).
- (S5) `instructions` takes globs (`.claude/rules/*.md`); OpenCode reads the repo's `CLAUDE.md` by itself, no `.claude/rules/`.
- (S5) The default agent permissions are `* * allow` plus `.env` read asks: an allow rule changes nothing until a deny or ask precedes it.
- (S5) `opencode run` reads its message on stdin; `--format json` prints JSON lines (`step_start`, `text` with `part.text`, `tool_use`, `step_finish` with `part.tokens` and `part.cost`, `error` with `error.message`), exit 1 after an `error` event. `--archived` keeps the session out of the lists. No system-prompt flag.
- (S5) `opencode api session.command` returns at once; `opencode api experimental.session.wait --param sessionID=…` blocks until the session is idle.
- (S5) Free models share one account-wide quota (`provider.free-limit`, `retryAfterMs` about an hour), `opencode-go/*` a five-hour one: a fixture session of a long skill (`kit-init`) can exhaust both.
