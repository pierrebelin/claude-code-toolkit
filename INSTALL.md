# Installing cctoolkit

## Requirements

- Claude Code with plugin support
- `jq` and Python 3.10+ (`python3`) — a `python3` older than 3.10 (macOS `/usr/bin/python3`): export `CCTOOLKIT_PYTHON` with the path of a 3.10+ interpreter, the kit uses it in place of `python3`
- on Windows: Git for Windows — Claude Code runs the hooks in its Git Bash — see [Windows](#windows)
- the `Workflow` tool (`disableWorkflows` absent or `false`): `/cctoolkit:run-lot`, `/cctoolkit:run-plan`, `/cctoolkit:run-change` and the kit's other runs are Workflow scripts, there is no manual implementation path

## 1. Install the plugin

From the root of your repo, in your terminal — type it yourself, the auto-mode classifier refuses an agent enabling plugins:

```bash
claude plugin marketplace add pierrebelin/claude-code-toolkit --scope project
claude plugin install cctoolkit@cctoolkit --scope project
```

Project scope writes the marketplace (`extraKnownMarketplaces`) and the plugin (`enabledPlugins`) into the committed `.claude/settings.json`: every clone and worktree gets it, and a teammate opening the repo is offered the install.

Other ways:
- inside a session: `/plugin marketplace add pierrebelin/claude-code-toolkit`, then `/plugin install cctoolkit@cctoolkit`, scope picked in the dialog;
- `--scope local` keeps it to your checkout; a worktree then needs `cctoolkit install-git-hooks` ([`scripts/README.md`](scripts/README.md));
- a local checkout of this repo works as the marketplace too.

## 2. Run `/cctoolkit:kit-init`

Restart Claude Code, `/clear`, then run **`/cctoolkit:kit-init`** from the repo root.

This step is the one that matters. The plugin brings skills, agents and hooks, but a plugin cannot ship config, rules or settings: without `kit-init` the repo has no `kit.config.json`, no rules, no permissions, and the hooks assume the `clean-architecture` layout, whatever yours is. Don't set the repo up by hand.

| Step | What happens |
|------|--------------|
| Detect | `cctoolkit detect-stack` and `cctoolkit doctor`: manifests, test framework, product name guess, use-case folders each preset recognises in your tree |
| Choose | one round of questions: the preset (ranked on your real folders), the documents' language, the code language, the product when ambiguous |
| Config | writes `.claude/kit.config.json` — only what differs from the preset — and validates it |
| Rules | copies the universal rules and the preset's layer rules into `.claude/rules/`, `{{PRODUCT}}` substituted, dead `paths:` globs rewritten from your layout. **No preset fits?** It drafts one rule per layer from your most-changed files, each convention cited `file:line`, marked "review before trusting" |
| Skills | copies the preset's test skills (`tests-*`) into `.claude/skills/`, `{{PRODUCT}}` substituted; a local copy that differs is shown and kept unless you choose otherwise |
| Settings | merges permissions and env into `.claude/settings.json` — `Edit` scoped to your code, tests, knowledge base and plans —, completes `.claude/.gitignore` |
| Report | applies the doctor's mechanical fixes, re-runs `cctoolkit doctor`, prints one summary table and the next step — `/cctoolkit:knowledge-sync` first when the repo has no knowledge base yet |

It **never overwrites** a file that differs: it shows the difference and asks keep / replace / merge. It **never commits**. Re-run it whenever you want to change the preset or the language, or pull a rule changed by a release. Configuration keys: [`presets/README.md`](presets/README.md).

## 3. Optional

- **Mods** — the in-terminal panes: [`mods/README.md`](mods/README.md).
- **Knowledge base location**: `docs/business/` by default; to put it elsewhere, set `knowledge.root` in `.claude/kit.config.json` before the first `/cctoolkit:knowledge-sync` ([`presets/README.md`](presets/README.md)).
- **Pre-commit reminder**: `cctoolkit install-git-hooks --pre-commit` prints, at each commit, the use cases the staged changes touch and the sync to run; it never blocks ([`scripts/README.md`](scripts/README.md)).
- **Startup trim**: [`templates/README.md`](templates/README.md#startup-trim).

## OpenCode

The kit also runs under OpenCode V2 (tested version: `opencode` in [`opencode/harness.json`](opencode/harness.json)), through the adapter in [`opencode/`](opencode/README.md): the same hooks, skills, agents, commands and workflows, `/cctoolkit:<name>` included. OpenCode installs it from this Git repository at a release tag (the root `package.json`, the whole kit inside) — no npm registry.

1. Put the kit in the repo's `opencode.json`, either way:
   - **from Claude Code**, the kit installed ([step 1](#1-install-the-plugin)): **`/cctoolkit:kit-init`** at the repo root, and pick OpenCode when it asks which harness — Claude Code too for a team using both. It writes `opencode.json` through `cctoolkit opencode-config` (step 2 below), the plugin pinned to the tag of the installed kit's version;
   - **by hand**, OpenCode alone: in `opencode.json` (create it if there is none)
     ```json
     { "$schema": "https://opencode.ai/v2/cli.json", "plugins": ["git+https://github.com/pierrebelin/claude-code-toolkit.git#cctoolkit--v<version>"] }
     ```
     `<version>`: the latest of the [releases](https://github.com/pierrebelin/claude-code-toolkit/releases).
2. Start OpenCode at the repo root — it installs the plugin itself — then run **`/cctoolkit:kit-init`**, as in [step 2](#2-run-cctoolkitkit-init) (after `/cctoolkit:kit-init` from Claude Code, only to review: it changes nothing more): it asks which harness, OpenCode preselected, and writes through `cctoolkit opencode-config` — merged into `opencode.json`, never removing anything: the plugin pinned to the kit's tag, the template's permissions translated (`templates/settings.json`) plus the stack's, `.claude/rules/*.md` in `instructions`, the bridge's state (`.opencode/cctoolkit/`) denied to every agent and git-ignored.
3. `cctoolkit doctor` → no `FAIL` line: it checks `opencode.json` (`plugin enabled`, `rules loaded`) and the `opencode` version. Commit `opencode.json`: every clone and worktree gets the kit.

**Updating**: change the tag in `plugins` (or re-run `/cctoolkit:kit-init` from an updated Claude Code install, OpenCode picked), restart OpenCode, then re-run `/cctoolkit:kit-init` when the [CHANGELOG](CHANGELOG.md) lists **Rules changed** or **Skills changed**.

**From a checkout** (to work on the kit): `<checkout>/bin/cctoolkit opencode-config --write` from the repo's root puts `file://<checkout>/opencode` in `plugins`, then steps 2 and 3. Nothing to install: the adapter imports only Node's own modules.

Claude model aliases (`haiku`, `sonnet`, `opus`) of the agents and skills run on your session's model until `kit.config.json` `opencode.models` maps them ([`presets/README.md`](presets/README.md)). `cctoolkit bulk-read` goes through `opencode run`. What still differs from Claude Code: [`opencode/README.md`](opencode/README.md).

## Dependencies

`jq` and `python3` are required. The rest degrades cleanly — every hook exits 0 when its tool is missing, except the guards that block by design ([`hooks/README.md`](hooks/README.md)).

| Tool | Used for | If missing |
|------|----------|------------|
| `perl` | `evals/run.sh` timer; `cctoolkit doctor` reports it `FAIL` | no latency budget in the evals |
| `rtk` | output compression of Bash commands | drop the `rtk ` prefix from `kit.config.json` `commands` |
| `ast-grep` | `cctoolkit access-cost`: the COST axis read off the syntax tree (`brew install ast-grep`, or `npm install -g @ast-grep/cli`) | `cctoolkit access-cost` exits 3, the cost is stated by hand; `cctoolkit doctor` reports it `WARN` |
| `caveman` plugin | terse output, per repo through `.caveman.json` when `/cctoolkit:kit-init` writes one | no effect |

## Windows

Native Windows works through Git Bash, which Claude Code uses for hooks and the Bash tool once Git for Windows is installed. Without Git Bash, Claude Code falls back to PowerShell and no hook runs.

- **Python**: the python.org installer (`python`, `py`) or the Store one. The kit takes the first of `python3`, `python`, `py` that really runs Python 3.10+, so the Store's `python3` stub, which only prints an install hint, is skipped.
- **jq**: `winget install jqlang.jq`, or Scoop or Chocolatey. The kit passes `-b` to it, because a native jq otherwise writes CRLF.
- **Symlinks** (optional): with Developer Mode on, a worktree gets a real link to `.claude/settings.local.json`. With it off, the file is copied instead of linked.
- **Line endings**: the plugin and the `.claude/` scripts check out as LF whatever `core.autocrlf` says (`.gitattributes`), so the hooks still run on a CRLF clone.
- **Git Bash elsewhere**: Claude Code looks for Git Bash where Git for Windows installs it. A portable or custom install → set `CLAUDE_CODE_GIT_BASH_PATH` to its `bash.exe` before starting Claude Code.

Desktop notifications at the end of a batch use `osascript` on macOS. On Windows the batch finishes without one.

### Check it works

After `/cctoolkit:kit-init` and a restart, in a session at the repo root:

1. `cctoolkit doctor` → no `FAIL` line, `ok   binary python3` and `ok   binary jq` among the first.
2. `type python3 jq` through the Bash tool → `python3 is a function`, `jq is a function`: the `SessionStart` hook handed `lib/platform.sh` to the Bash tool. A path instead → that hook did not run.
3. No `hook error` line at session start or on the first edit. If one shows up, `claude --debug` names the hook and its error.

Step 2 or 4 failing: the hooks do not run. Report it with the output of `cctoolkit doctor` and `claude --debug` before going further: without the hooks, the guards and the TDD scope are not enforced.

## Updating

```bash
claude plugin marketplace update cctoolkit
claude plugin update cctoolkit@cctoolkit
```

Restart Claude Code, then `cctoolkit doctor`. Nothing in the repo changes: `kit.config.json`, `.claude/rules/`, `.claude/skills/` and the settings stay as they are. What each release brings: [CHANGELOG.md](CHANGELOG.md). A release listing **Rules changed** or **Skills changed** → re-run `/cctoolkit:kit-init` to pull them: it shows each difference and asks.

Updates are **not automatic** for this marketplace — Claude Code turns auto-update on only for Anthropic's own. To have them, toggle **Enable auto-update** on `cctoolkit` under `/plugin` → Marketplaces, or add `"autoUpdate": true` to its entry under `extraKnownMarketplaces` in `.claude/settings.json`, which turns it on for the whole team.

Never edit the plugin cache (`cctoolkit root`): the next update replaces it. A change to the kit itself goes into a checkout of this repo, then reaches every repo through the update.
