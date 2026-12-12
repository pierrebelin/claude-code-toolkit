---
name: handoff
disable-model-invocation: true
description: "Brief of 25 to 30 lines to resume a free session in a fresh one, after /clear, instead of letting /compact fire."
argument-hint: "[what the next session should focus on]"
---

# Handoff

A `/compact` summary weighs ~60k tokens and is replayed on every turn until the session ends; `/clear` followed by a short brief costs less (`docs/CONTEXT-COST.md` § Session hygiene in the kit). This skill writes that brief. It is for free sessions — maintenance, debugging, exploration — where the state lives only in the conversation.

$ARGUMENTS

Inside a kit workflow (`run-lot`, `run-plan`, `run-change`, `run-merge`, `run-sync`) the run folder already holds the state: give the command that relaunches it on its plan or sheet, and stop.

## 1. State

One message, nothing else read: `git status --short`, `git diff --stat`, `git log --oneline -5`. No file is re-read: what the conversation established is enough.

## 2. Brief

25 to 30 lines, in the language of the conversation, addressed to an agent that knows nothing of this session:

- **Goal** — what the user wants in the end, in one or two lines; the argument, when given, narrows it.
- **Done** — what is finished, by file or commit; never what `git status` or `git log` already shows line by line.
- **Decisions** — each choice the user made or confirmed, with its reason: the part a summary loses first.
- **Ruled out** — what was tried or rejected, and why, so it is not tried again.
- **Constraints** — what the user asked for along the way (wording, version, scope, what not to touch).
- **Next** — the exact next action: a command, a file and its section, a question still open for the user.
- **Read first** — the files to open, each with its line range or section; never their content.

Point, never copy: a fact a file or git holds is named, not restated. Nothing the repo's `CLAUDE.md` already says.

## 3. Output

The brief in a single fenced block, then one line: run `/clear`, then paste the block. Write nothing to disk.
