---
name: quiz
description: "Use to check that the user understands what will happen or how something works: a multiple-choice quiz on business and architecture impact, of an implementation plan (offered at the end of /plan-implementation, before any run) or of a feature, context, use case or handler (from the knowledge base). Wrong options are real alternatives; each answer corrected with its source; writes nothing."
argument-hint: "<plan path> | <feature, context, use case, id or handler>"
---

# Comprehension quiz

Generating is cheap, understanding is not. A plan run by `run-plan` takes choices without the user; a feature known only through an agent's summary is not known. This quiz checks that the user can tell what the change does to the business and to the architecture from the real alternatives it was chosen against — before it happens, or before they change it.

$ARGUMENTS

Argument a global plan (`todo/<code>/<CODE>-PLAN.md`) or one of its sheets (`…-PLAN-FX.md`) → **plan mode**. Anything else — a feature, a bounded context, a use case, an id (`CAT-RM-003`), a handler name → **subject mode**. No argument → AskUserQuestion: the plan just written in this session (recommended, when there is one) or a subject.

## 1. Sources

Read once, never again during the quiz.

- **Plan mode.** Plan already in this session's context (called from `/plan-implementation`) → read nothing it holds. Otherwise: the global plan's `kit:scope` and `kit:ddd-design` sections, the plan folder's `SPEC-*.md` (use cases, rules, states, relations, out of scope, decisions), and for each sheet only its `## Intent`, `## Design` and `## Decisions` (`grep -nE '^## '` for the line ranges, bounded `Read`). Never the `## Code elements` nor `## Cycles` blocks. Then, in one message: `cctoolkit ask --impact <id>` for the two or three ids the spec changes most, and `cctoolkit ask --context <C>` for its context and its neighbours.
- **Subject mode.** The knowledge base by levels, as `/cctoolkit:ask` does: `cctoolkit ask --context <C>`, then `cctoolkit ask "<subject>" --context <C>`, then `cctoolkit ask --id <id>[,<id>]` for the two to five objects that carry the subject, and `cctoolkit ask --impact <id>` for the main one. An id or handler as argument → `--id` / `--handler` at once. No base, or the base does not cover it → the handler's `CLAUDE.md` rule sheet and a bounded `Read` of the handler; say the quiz rests on the code, not on validated knowledge. An object marked `observed`: a question on it says so.
- **Wrong options.** Drawn from the same sources: the alternative a decision or an ADR rejected, the neighbouring rules of the same context, the other contexts of the map (`ask --context` neighbours, `ask --impact`), the other layers (aggregate, handler, validator, adapter) and what `.claude/rules/<layer>.md` gives each.

## 2. Questions

Five to eight, all written before the first is asked; each holds its right answer, its wrong options and its source (spec section, sheet decision, ADR or object id). Two axes, both represented:

| Business impact | Architecture impact |
|---|---|
| what changes for a user of the product once it is delivered | the layer that carries a rule (aggregate, handler, validator, adapter), and what breaks if it sits elsewhere |
| what happens when a rule is broken | an aggregate or transaction boundary: what is saved together, what is not |
| an edge case the rules settle | an event that reaches another context, and what that context does with it |
| what must survive, or what is out of scope | a decision and the alternative it rejected |
| the neighbouring contexts touched (`ask --impact`, the context map) | |

**Never a question on a batch**: not what a batch does, holds, or in which order the batches run, nor which is the riskiest — the batches run together, the user does not own their split. No class, file, path or id to recall: an option names a behaviour, a layer, a context or a consequence, never a symbol.

**Wrong options are real alternatives, never obvious decoys**: each one is something the design could defensibly have done or a reader could defensibly believe — taken from the sources of § 1, never invented to be wrong. A question whose sources give fewer than two credible alternatives is dropped; fewer than five questions left → ask the ones left, and say why there are no more. Two to four options per question, all of the same shape and length, the right one never the longest nor the most hedged. "Which contexts are touched" alone may take several right answers (`multiSelect: true`), the wrong options other contexts of the map.

## 3. Asking

By packets of four questions at most, one AskUserQuestion per packet, in the user's language. Shuffle each question's options so the right one sits at a random position — never always first, never marked recommended. The `header` names the axis (`Business`, `Architecture`).

Grade each answer:

- an option → `right` or `wrong`; a multiple-select answer is `right` only with every right option and no other, `partial` when it holds some.
- an answer typed in `Other` → graded as an open answer: `understood` (the substance is there, whatever the wording), `partial` (the point missing), `missed`.

After each packet, its correction, two lines per question: why the right answer is right, then why the chosen option is not (or what the typed answer missed) — each with its source. A right answer gets the first line only. Never argue a grade twice: the user disagrees → state the source, move on. The user says stop → the summary.

## 4. Summary

One line: `n/N right` (`understood` counted right), then one line per wrong, `partial` or `missed`: what to re-read, by section or id.

**Plan mode** — a wrong answer may be the plan's fault, not the reader's:

- The answer matches the plan but the user meant otherwise → a decision to change: name the sheet and decision, and propose to fix the plan before any run.
- The plan says it, but ambiguously, or only in a sheet's `## Code elements` → propose one sentence to add or reword, with its section.
- Nothing missed → `run-plan` can start.

Every fix to the plan is applied only on the user's word, in the plan and sheets only; then the usual next step of `/plan-implementation` stands. Nothing else is ever written: no file, no memory, no knowledge base.

**Subject mode** — the code contradicts an object, or an object is missing → say it with `path:line` and propose `/cctoolkit:knowledge-sync <Context>`, as `/cctoolkit:ask` does.
