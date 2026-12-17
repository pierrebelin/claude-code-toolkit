# opencode/ — the kit under OpenCode V2

An OpenCode V2 server plugin that runs the kit as it is: the bash hooks of `hooks/hooks.json`, the skills, the agents and the Workflow scripts, unchanged, translated on load. Nothing under the kit's other folders depends on it. Work in progress on the `opencode` branch: the plan and its sessions are `dev/opencode-port/PLAN.md`.

| File | What |
|------|------|
| `index.ts` | the plugin (`export default { id, setup }`): wires the bridge on `execute.before`, `execute.after` and `context` |
| `src/bridge/` | the hook bridge (below) |
| `harness.json` | the one mapping table between Claude Code and OpenCode: § `tools` maps each OpenCode tool to its Claude name and input fields (`input`: Claude field → OpenCode field; `extra`: OpenCode fields with no Claude counterpart); § `agents` maps OpenCode's built-in agents to Claude's `subagent_type` |
| `test/bridge.test.ts` | the bridge's tests: OpenCode events → Claude payload, hook output → effect, and the kit's own hooks run through it |
| `test/fixture/` | a reduced repo, `clean-architecture` layout, product `Acme`, built from `examples/` |
| `test/fixture-up.sh` | copies the fixture to a new git repo with an `opencode.json` loading this plugin from the checkout |

## Hook bridge

`hooks/hooks.json` is read at load; its hooks run unchanged (`bash -c` on the command, `CLAUDE_PLUGIN_ROOT` = the kit, `CLAUDE_PROJECT_DIR` = the repo and the hooks' working directory, payload on stdin).

- **Tool calls.** On `execute.before` an OpenCode call becomes the Claude call it stands for (`harness.json` § tools: names, fields, relative paths made absolute, `shell.workdir` as a `cd <dir> && ` prefix); `patch` becomes one Edit or Write per file it touches. Every `PreToolUse` hook whose matcher (a whole-name regex) selects the Claude name runs; the strictest decision wins. Deny, or exit 2: the call throws, its reason verbatim. Ask: `permission.assert`. `updatedInput`: mapped back to OpenCode fields, only the fields the hook changed (never for `patch`). `additionalContext`: appended to the call's result in a `<system-reminder>`, or, the call having failed, pushed into the session's next request. On `execute.after` the `PostToolUse` hooks run the same way, `tool_response` the result's text.
- **Identity.** `session_id` is the root session's; in a child session `agent_id` is its sessionID and `agent_type` its agent (`harness.json` § agents for the built-ins).

## Local install

A local plugin is a directory with a `package.json` `exports`, listed in the repo's `opencode.json`:

```json
{ "$schema": "https://opencode.ai/v2/cli.json", "plugins": ["file:///<absolute path to this checkout>/opencode"] }
```

Run `npm install` here once. OpenCode loads the plugin lazily, per directory: `opencode plugin list` does not show it.

## Fixture and debug log

```bash
bash opencode/test/fixture-up.sh /tmp/fx
cd /tmp/fx && CCTOOLKIT_OPENCODE_DEBUG=1 opencode run --standalone --auto -m <provider/model> "…"
```

With `CCTOOLKIT_OPENCODE_DEBUG` set, the plugin appends to `<repo>/.opencode/cctoolkit/debug.jsonl`: its setup, every registered tool's input schema (`kind: tool`), every tool call's input (`kind: before`), every hook the bridge ran with its payload, output and decision (`kind: hook`). Off by default.

`npm run typecheck` checks the plugin against `@opencode/plugin`'s types; `npm test` runs `test/*.test.ts` (Node's type stripping: no parameter properties, no enums — `erasableSyntaxOnly`).
