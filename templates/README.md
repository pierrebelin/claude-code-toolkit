# templates

What a plugin cannot set itself. `/cctoolkit:kit-init` merges these into the repo's `.claude/`; from then on they are the repo's own, never read from here.

Under OpenCode, `settings.json`'s `permissions` are the source `cctoolkit opencode-config` translates into the repo's `opencode.json` (`scripts/README.md`); its `env` and the startup trim are Claude Code's only.

| File | Role |
|------|------|
| `settings.json` | permissions, env — merged into the repo's. Its `extraKnownMarketplaces` and `enabledPlugins` show what the project-scope install writes and are never merged: `claude plugin marketplace add … --scope project` and `claude plugin install … --scope project` write them (`INSTALL.md`) |
| `claude.gitignore` | the runtime files the hooks write inside `.claude/`, and `.claude/worktrees/` (batch worktrees, `cctoolkit batch-worktree`) |
| `claude.gitattributes` | LF for any shell script under `.claude/`, whatever `core.autocrlf` says: a CRLF checkout on Windows breaks it on its first line |
| `settings.local.json` | startup trim, opt-in — see below |

`settings.json` is a shareable template: no one-off session grant, no machine path. Its `allow` list covers the strict minimum (`WebSearch`, `cctoolkit`, `dotnet`, `rtk`, `gh pr`, `git check-ignore`). Broad grants are deliberately excluded: `Bash(rm *)`, `Bash(cd *)`, and any grant that runs an arbitrary command or edits any file — `Bash(xargs *)`, `Bash(python3 *)`, a bare `Edit` — since the file is committed and binds every clone. `/cctoolkit:kit-init` adds `Edit` scoped to the repo's code, tests, knowledge base and plans (`skills/kit-init/SKILL.md` § 5); `.claude/` stays behind a prompt. Tools specific to a repo go into that repo's `permissions.allow`.

No statusline: a plugin cannot set `statusLine`, and the `context-band` mod (`mods/README.md`) draws the kit's line under the prompt.

## Startup trim

Merge the three keys of `settings.local.json` into `<repo>/.claude/settings.local.json` (create it if missing; it is gitignored). Use the `Edit` tool, never a script: the auto-mode classifier refuses a script on that file. The `syncClaudeAi*` keys are never read from `.claude/settings.json`, only from `settings.local.json` or the user settings.

| Key | Drops | Keep it off when |
|---|---|---|
| `disableClaudeAiConnectors` | every claude.ai MCP connector — all or nothing | the repo relies on one of them |
| `syncClaudeAiSkills: false` | the synced `anthropic-skills:*` (docx, pdf, xlsx, pptx, browser…) — `skillOverrides` does not reach them | a skill or spec flow produces or reads those formats |
| `syncClaudeAiPlugins: false` | the synced plugins (`cowork-plugin-management`) | a workflow uses them |
| `disableWorkflows: true` — not in the template | the `Workflow` tool (~5k tokens), and with it `/cctoolkit:run-lot` — the default batch path — and the `ultracode` keyword | always: every autonomous run of the kit is a Workflow script (`workflows/README.md`) |

Check usage before cutting: a key whose feature the repo depends on stays out. Measure from the repo root before and after, then validate the file with `python3 -m json.tool .claude/settings.local.json`:

```bash
claude -p "ok" --output-format json --max-turns 1 </dev/null \
  | python3 -c "import json,sys;u=json.load(sys.stdin)['usage'];print(u.get('input_tokens',0)+u.get('cache_creation_input_tokens',0)+u.get('cache_read_input_tokens',0))"
```

Measured on a .NET repo of this shape: 35.4k → 22.6k tokens per `claude -p` startup (−36 %), reloaded on every `/clear`.
