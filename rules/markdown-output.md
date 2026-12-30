---
paths:
  - "todo/**/*.md"
  - "src/**/CLAUDE.md"
  - "docs/**/*.md"
  - ".claude/rules/**/*.md"
---

# Markdown files — produced vs. instruction

- **Produced** — specs, plans under `todo/`, handler and feature `CLAUDE.md` under `src/`, `docs/`, quality reports, verdicts, PR comments, user summaries: deliverables the team proofreads.
- **Instruction** — the kit's `skills/` and `agents/`, `.claude/rules/`: prompts, not deliverables.
- **Overrides both: anchors and contracts stay verbatim.** An instruction file quotes an output as is: hooks and scripts match exact strings. Skill template blocks (spec, plan, handler sheet, report) are produced text: structure copied verbatim, every `<!-- kit:… -->` anchor kept.

## Language

`.claude/kit.config.json` key `language`, read once before writing a produced file; missing = `en`.

- `docs` — prose and headings of produced files. Translate a template heading, keep its anchor: `## Business rules <!-- kit:rules -->` → `## Règles métier <!-- kit:rules -->` under `"docs": "fr"`.
- `code` — test names, code comments, identifiers the model chooses. Words filling a naming pattern follow it; the pattern's keywords (`Should…_When…`) and the layer conventions stay as in `.claude/rules/`.
- Never moved by `language`: instruction files, anchors, the contracts below, id prefixes, values quoted verbatim (`Blocking`, `Major`).

## Frozen literals

Parsed by exact match by hooks, scripts, workflows and mods: copy character for character, never translate, compress nor reword. Parsers: the kit's `docs/FROZEN-LITERALS.md` (`cctoolkit root`).

- **Anchors** — every template `<!-- kit:… -->` (`kit:rules`, `kit:flow`, `kit:events`, `kit:none`, `kit:applied-rules`, `kit:na-rules`, `kit:open-questions`, `kit:new` / `kit:modified` / `kit:retired`, `kit:handlers`, `kit:observed high|medium|low`, `kit:supersedes`, `kit:relations`, `kit:context-map`, `kit:cols <columns>` above a table…). The title before a heading anchor is prose in `language.docs`; a section named by its English template title (`## TDD sequence`) is the one carrying that anchor. `DDD-05 → DDD-08` in an applied or non-applicable list = every id between.
- **Headings and markers** — `## Cycles` and its single ```json block; sheet title `# <CODE>-PLAN-FX — <title>`, ` — ✅ DONE (<date>)` once done; `Correction Cn — <finding>`; `Integration test waiver: <reason>`; assumption rows `| H<n> | <text> | <validated by> |`, markers `user decision to validate` / `user decision`; global plan `### Batch execution`, columns `Batch` / `Depends on` / `Repo`, `### Batch FX — <title> — ⬜`; object heading `<id> — <title>` (em dash only, never `–` nor `-`); `### ADR-nnn — …` with its `Consequences` line and, replacing one, its line ending `<!-- kit:supersedes -->`.
- **Verdicts and reports** — `## Verdict — VALID|GAPS`, severities `Blocking` / `Major` / `Minor`, axes `Correctness` / `Reuse` / `Simplification` / `Cost` / `Placement` / `Comments` / `Test` / `Plan` / `Scope`, GAPS columns `Severity` / `Axis` / `Gap` / `Evidence` / `Closure` / `Expected fix`, contest answers `Accept` / `Counter` / `Refute` / `Escalate`; `## Review — GAPS|CLEAR`; `## BLOCKED`; `## STATUS — DONE|BLOCKED|GAPS`, `Verdict:`, `Reason:`, `## To validate`, `## Audit gaps`, `## Irreversible choices`, `## Built`, `## Planned tests not written`, prefixes `visible: ` / `irreversible: ` opening a decision line; `## EXTRACTED — <Context>`, `## MERGE STAGED — <CODE>` and their lines; `→ Batch FX complete — manual validation required`.
- **Tags and ids** — rule tag `{HandlerFolder}/{RM|RL-xx}` in its test carrier; knowledge-base ids `<PREFIX>-CU-nn`, `<PREFIX>-RM-nnn`, `<PREFIX>-D-nnn`, `ADR-nnn`, provisional `<PREFIX>-CU-?n` (`~` for `?` in a file name); trailer `Kit-Batch: <plan folder>/FX`.
- **Files** — `todo/<code>/<CODE>-PLAN.md`, `<CODE>-PLAN-F<n>.md`, `SPEC-<slug>.md`, everything under `<plan folder>/run/`, `docs/metrics/quality-report-YYYY-MM-DD.{md,json}`, the knowledge base's layout and its `INDEX.md`, context map included.
- **Tool output** — `cctoolkit` output lines and JSON fields: quote them as printed, never paraphrase what another step parses.
- **Worktree prefix** — a batch in its own worktree hands its agents `cd '<worktree>' && export CLAUDE_PROJECT_DIR='<worktree>' &&`: every Bash call opens with it, verbatim; the TDD scope hook reads the agent's tree from it.

Id prefixes are language-neutral: `RM-xx` business rule, `RL-xx` rule local to a handler, `CU-xx` use case, `D-xx` business decision, `Tn` technical point of a spec, `Hn` assumption of a batch sheet, `DDD-nn`, `APP-nn`, `PERF-nn`, the knowledge base's global ids (`CAT-RM-012`, `ADR-007`).

Documents written in French before the kit spoke English (no anchors, French titles and verdicts) are read as they are, never converted; the kit's templates and agents write the English literals.
