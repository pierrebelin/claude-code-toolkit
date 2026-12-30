# Claude Code Toolkit

**From a business need to tested, audited code — Claude Code does the work, you make the decisions.**

`cctoolkit` is a Claude Code plugin for DDD / clean-architecture repos. You describe a feature; Claude writes the spec with you, plans it, then builds it batch by batch under strict TDD and audits the result before you commit. What the product does is kept in a business knowledge base beside the code, so every new spec starts from it.

.NET first; Python, Java/Kotlin and TypeScript repos work through their layout and test tags.

## Quick start

```bash
claude plugin marketplace add pierrebelin/claude-code-toolkit --scope project
claude plugin install cctoolkit@cctoolkit --scope project
```

Restart Claude Code, then run **`/cctoolkit:kit-init`**: it reads your repo, asks a few questions and sets everything up.

Requirements, options and what `kit-init` writes: **[INSTALL.md](INSTALL.md)**. The kit also runs under OpenCode, its hooks, skills, agents and workflows unchanged: [INSTALL.md § OpenCode](INSTALL.md#opencode).

## What you can do

Every entry point of the kit, and where it hands the decision to you. Yellow: you answer or review. Blue: it runs alone, nothing asked.

```mermaid
flowchart TB
  classDef you fill:#fde68a,stroke:#b45309,color:#000
  classDef auto fill:#dbeafe,stroke:#1d4ed8,color:#000

  U((you))
  U --> KI["/kit-init — once per repo<br/>a few questions, never overwrites"]:::you

  U --> BS["/business-spec — one decision per question,<br/>then the holes a reviewer found"]:::you
  BS --> PI["/plan-implementation — the technical choices,<br/>then a quiz on the plan, optional"]:::you
  PI --> RP["/run-plan — every batch"]:::auto
  PI --> RL["/run-lot — one batch"]:::auto
  RL --> RV1["you review the batch, then the next one"]:::you
  RV1 --> RL
  RV1 -->|plan done| KM["/knowledge-merge — on your confirmation"]:::you
  RP --> RV["you read the run report:<br/>irreversible choices first, what was built,<br/>what to validate; plan archived and committed"]:::you

  U --> FB["/fix-bug — one stop, only for what the diagnosis<br/>leaves open: verdict, approach, business"]:::you
  FB --> RC["run-change on the fix plan"]:::auto
  U --> RCH["/run-change 'the change' — sized first,<br/>too big or ambiguous: stops and says why"]:::auto
  RC & RCH --> RVC["you read the result: one commit made —<br/>code, knowledge base, plan archived"]:::you

  U --> KS["/knowledge-sync — no question"]:::auto --> RS["run-sync"]:::auto
  U --> QR["/quality-report — the Stryker mode"]:::you --> RA["run-audit"]:::auto
  U --> ASK["/ask, /quiz — questions on the product"]:::you
```

## How it works

Three commands, one per step. Each one writes a file the next one reads.

```mermaid
flowchart LR
    S["<b>1. Spec</b><br/>/business-spec"] -->|SPEC.md| P["<b>2. Plan</b><br/>/plan-implementation"]
    P -->|"PLAN.md + one sheet per batch"| R["<b>3. Build</b><br/>/run-plan or /run-lot"]
    R -->|"code, tests, report"| C(["you review and commit"])
```

1. **`/cctoolkit:business-spec`** — Claude asks you one question at a time, then writes a short business spec: rules, use cases, no technical detail. A second agent tries to poke holes in it.
2. **`/cctoolkit:plan-implementation`** — turns the spec into a technical plan, split into small batches. It then offers a short quiz (**`/cctoolkit:quiz`**) to check you understand what the run will do before you validate it; the same quiz works on any feature of the base.
3. **Build** — each batch on its own: tests first, then code, then an audit. Two ways to go through the plan: all at once, or one batch at a time.

### The whole plan, or batch by batch

| | Whole plan | Batch by batch |
|---|---|---|
| Command | `/cctoolkit:run-plan <plan>` | `/cctoolkit:run-lot <sheet>` |
| Runs | every batch, in dependency order | one batch |
| You step in | once, at the end | after each batch: review, `/clear`, next |
| Stops | a batch that cannot pass is set aside, only its dependents wait; batches set aside for one shared cause stop the plan | the batch comes back `DONE`, or with what needs your eyes |
| Fits | a plan you trust, a run over lunch or overnight | a new plan, a tricky batch, a team that reviews every commit |

**Whole plan** runs the batches in the order the plan allows. An ambiguity is decided by the agent that meets it, and what was decided without you opens the run report, to read after the plan. A batch that still cannot pass asks you on the plan page, its partial work saved, while the batches that do not depend on it carry on; your answer resumes it in the same run, or in the next one if nobody answered in time. Each batch that passes gets its own commit; you review them together at the end.

**Batch by batch** keeps you in the loop: each batch ends on a report and its own commit, you read it and start the next one with a clean context.

On a new plan, or a batch you are unsure of, go batch by batch until the first ones come back clean.

Inside `run-lot`, each behaviour of the batch is one loop:

```mermaid
flowchart LR
    I["run-lot"] --> R
    I -->|"compact contract:<br/>RM/CU, scenario, signatures,<br/>invariants, expected cost"| A["tdd-cycle subagent"]
    A --> R["RED<br/>writes the red test"]
    R --> K["checkpoint<br/>the hook checks the disk:<br/>red, on an assertion"]
    K --> G["GREEN + REFACTOR<br/>writes the production code"]
    G -->|"green + cost stated<br/>or BLOCKED"| I
    I -.->|"next behaviour"| A
    I ==>|"whole batch green"| V["audit<br/>ddd-tdd-auditor + security pass"]
```

The orchestrator writes neither tests nor code: it splits the work, checks the reports and settles the design. One agent per behaviour writes the failing test, passes a checkpoint read off the disk, then makes it pass; a test it changes after that checkpoint is recorded with its assertions and judged by the audit. Other agents audit the batch and look for the security defects it brings. Every step, the audit's included, is drawn in [`workflows/README.md`](workflows/README.md).

A batch that stops short says what to do: its report names the one action the stop calls for and the exact command to run again, which resumes from the cycles already done. Each report also lists what every behaviour built, and why, before you read the diff. `/cctoolkit:verify-ddd-tdd` audits a batch on demand — `diff` audits any change on its diff alone.

**A bug?** `/cctoolkit:fix-bug <ticket>` checks it is not already fixed, diagnoses the cause in a read-only agent and asks you, once, only what it cannot settle: bug, rule to correct or spec gap (→ `/business-spec`) when it is not sure, and where the fix goes when it could sit elsewhere (a check, a dependency between contexts, stored data). Then the `run-change` workflow, given that fix plan, writes the failing test, the fix, audits the diff, updates the knowledge base from the validated cause and commits it all at once, the fix plan archived under `docs/archives/`.

**A small change?** `/cctoolkit:run-change "<the change>"` skips the spec → plan → run-plan chain when the change fits one batch: a rule changed or added, a use case adjusted, a field on an existing request. One agent first judges its size, then writes the delta, a one-batch plan and its sheet, settling an open point on what the code already does elsewhere; a design choice the code has no precedent for stops it with the question, before any code. The same run then writes the failing tests, the change, audits the diff, updates the base and commits it all in one commit, without a question. Too big (a new aggregate, use case or migration, two contexts, more than one batch) stops before any code and points to `/business-spec`.

Want to see the files? **[`examples/`](examples/README.md)** walks one small feature from spec to report.

## A business knowledge base beside the code

What the product does and why lives in the repo, under `docs/business/` by default: one folder per bounded context, one file per use case with its rules, the business decisions, the ADRs, and a history of every change. Each use case, rule and decision has a global id (`CAT-RM-003`) that the specs and plans cite.

```mermaid
flowchart LR
    K[("knowledge base")] -->|read by levels| S["/business-spec<br/>writes a delta"]
    S --> P["plan, build"]
    P -->|"plan delivered:<br/>delta merged by the run"| K
    F["/fix-bug, /run-change"] -->|"rule corrected or changed:<br/>merged by the run"| K
    H["code changed<br/>outside the kit"] -->|"/knowledge-sync"| K
```

- **`/cctoolkit:knowledge-sync`** builds the base from your code the first time, then catches up with what changed outside the kit: only the contexts changed since their last sync are read, the code taken as the truth, in the background — a new context gets the prefix drawn from its name, nothing asked, and it ends on a report of the rules added, changed and removed, to review in `git diff` before committing.
- **`/cctoolkit:business-spec`** reads the base first and writes the spec as a delta: what the feature adds, changes or retires.
- When a whole plan is delivered, `run-plan` writes the spec's delta into the base itself: the spec was validated before the plan, you review the base's diff with the code before committing. A merge it could not write stays staged for **`/cctoolkit:knowledge-merge`**.
- **`/cctoolkit:ask`** answers how the product behaves, or why, from the base, each fact cited by its id.

The base is plain Markdown, so you can review and commit it like code. The worked example is under [`examples/docs/business/`](examples/docs/business/INDEX.md).

## Watch it run

A batch takes tens of minutes and a dozen agents, a whole plan several times that. Two ways to follow it, side by side if you like: a page in your browser, and a pane inside Claude Code.

### In your browser: the plan page

Nothing to install: `/plan-implementation`, `/run-plan`, `/run-lot` and `/run-change` start it and give its address. At any other time, ask Claude to run `cctoolkit plan-review`: the page opens in your browser.

![The plan page during a run: four figures, one segment per batch, a blocked batch with its question and two answers to pick, the gaps and decisions to judge, the running batch with its behaviours](docs/screenshots/plan-page-overview.png)

1. **Before the run**, read the plan batch by batch: what each one will do, and the tests that will prove it.
2. **During the run**, see what each batch is on, and send it a message without stopping it. When a batch is blocked, pick an answer or write your own: it resumes by itself.
3. **After**, open a behaviour to read its tests and their diffs, then keep, reject or amend what the run decided without you.

A tour of each view: [`scripts/README.md`](scripts/README.md#the-plan-page).

### In Claude Code: the `run-lot-pane` mod

The mod shows the agents at work. On a plan, it opens on the plan: each batch with its state, time and tokens, and the supervisor checking between batches.

![run-lot-pane following a whole plan](docs/screenshots/demo-plan-running.png)

Open a batch and it shows each phase, which agent is working, the tests going red then green, the tokens spent, and the final verdict. The pane also steers the run: review what it decided without you, leave a note for a batch's agents ([keys](mods/README.md#run-lot-pane--follow-an-autonomous-batch)).

![run-lot-pane during a batch](docs/screenshots/demo-running.png)

```bash
claude plugin install run-lot-pane@cctoolkit --scope project
```

Two more mods — a browser of the knowledge base that spends no model context and shows the spec live as it's written, and a context meter telling you when to `/clear`: [`mods/README.md`](mods/README.md).

## Opinionated by design

This kit encodes one way of working. It will:

- write the test before the code, every time;
- keep changes surgical — no drive-by refactors;
- tie every business rule to the tests that cover it;
- **one commit per `DONE` batch, nothing else** — the workflow commits the batch files only, your earlier changes stay out; never a push.

If your team works differently, half of it will feel like noise. Full list: [`skills/README.md`](skills/README.md#what-the-kit-imposes-on-the-repo).

## Learn more

| | |
|---|---|
| Install, update, dependencies | [INSTALL.md](INSTALL.md) |
| A feature from spec to report | [`examples/`](examples/README.md) |
| The knowledge base's format | [`knowledge-format.md`](skills/knowledge-sync/references/knowledge-format.md) |
| Every skill and agent | [`skills/README.md`](skills/README.md) |
| What each workflow runs, step by step | [`workflows/README.md`](workflows/README.md) |
| The plan page, view by view | [`scripts/README.md`](scripts/README.md#the-plan-page) |
| Layouts and configuration | [`presets/README.md`](presets/README.md) |

## Licence

[MIT](LICENSE). Take what you want, closed-source projects included.
