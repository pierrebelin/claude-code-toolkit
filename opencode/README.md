# opencode/ — the kit under OpenCode V2

An OpenCode V2 server plugin that runs the kit as it is: the bash hooks of `hooks/hooks.json`, the skills, the agents and the Workflow scripts, unchanged, translated on load. Nothing under the kit's other folders depends on it. Work in progress on the `opencode` branch: the plan and its sessions are `dev/opencode-port/PLAN.md`.

| File | What |
|------|------|
| `index.ts` | the plugin (`export default { id, setup }`); finds the kit one directory up |
| `harness.json` | the one mapping table between Claude Code and OpenCode: § `tools` maps each OpenCode tool to its Claude name and input fields (`input`: Claude field → OpenCode field; `extra`: OpenCode fields with no Claude counterpart) |
| `test/fixture/` | a reduced repo, `clean-architecture` layout, product `Acme`, built from `examples/` |
| `test/fixture-up.sh` | copies the fixture to a new git repo with an `opencode.json` loading this plugin from the checkout |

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

With `CCTOOLKIT_OPENCODE_DEBUG` set, the plugin appends to `<repo>/.opencode/cctoolkit/debug.jsonl`: its setup, every registered tool's input schema (`kind: tool`), every tool call's input (`kind: before`). Off by default.

`npm run typecheck` checks the plugin against `@opencode/plugin`'s types.
