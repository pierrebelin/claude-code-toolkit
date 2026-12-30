# Workflows

The kit's autonomous runs are Workflow scripts: `run-lot`, `run-plan`, `run-change`, `run-merge`, `run-sync`, `run-audit`. Each is launched by a skill, or typed as `/cctoolkit:<name>`, and spawns agents; none asks the user anything once started. This file shows what each does, in order, from its script. Why the chain delegates the way it does — contracts, who judges: [`skills/README.md`](../skills/README.md) § How `run-lot` delegates. The hooks that watch every agent: [`hooks/README.md`](../hooks/README.md).

Every node names the agent and its model (`agents/*.md` frontmatter, or the `model` the script passes); a `haiku` agent only runs `cctoolkit` commands and reads their output. Nesting goes one level deep: a nested workflow calls none, but a script may call several, one after the other — `run-plan` calls `run-lot` per batch then `run-merge`, `run-change` calls `run-lot` then `run-merge`.

## A feature: spec → plan → `run-plan`

`business-spec` and `plan-implementation` are interactive skills; `run-plan` takes over from the plan and runs to the end.

```mermaid
flowchart TB
  U((user)) --> BS["/business-spec — interactive<br/>reads the base: ask --context / --id / --impact, next-id"]
  BS -->|"SPEC with its delta: kit:new / modified / retired"| AR1["adversarial-reviewer · opus<br/>Blocking questions put to the user"]
  AR1 --> PI["/plan-implementation — interactive<br/>Explore · ask · next-id ADR"]
  PI -->|"PLAN.md + one PLAN-FX sheet per batch, its ## Cycles block"| AR2["adversarial-reviewer · opus, one per sheet"]
  AR2 --> QZ["quiz offered"]
  QZ --> P0
  subgraph RP["run-plan"]
    direction TB
    P0["Preflight · haiku<br/>plan check, doctor, docker, build green, run stamp,<br/>plan-review page started"] --> P1
    P1["Batch: plan-next-batch, then run-lot with commit:false<br/>run.parallelBatches 2: a second batch in its own worktree"] --> P2
    P2{"Gate · haiku<br/>report status, build green, one repair"}
    P2 -->|DONE| P3["batch-baseline commit, journal"]
    P2 -->|stopped| P4["Aside: work kept under refs/cctoolkit/aside/…,<br/>tree restored, dependents skipped, the user asked on the plan page;<br/>from the second, an arbiter looks for a shared cause and may hold the plan"]
    P4 -->|"answered (run.answerWait):<br/>written into the sheet, batch resumed"| P1
    P3 --> P1
    P4 --> P1
    P1 -->|no runnable batch left| P5["Final check: every suite whole, never blocking"]
    P5 --> P7{"whole plan delivered?"}
    P7 -->|yes| P8["Merge: run-merge — knowledge-merger · sonnet, prepare included<br/>→ knowledge-write apply --merge · haiku"]
    P7 -->|"no: a batch aside, --until, --only"| P9
    P8 --> P9["Report · haiku → run/stamp.md<br/>decisions taken without the user first, ## Built"]
    P9 -->|"whole plan delivered"| P10["Close · haiku: plan-archive --commit --knowledge<br/>archive + base in one commit, todo/ emptied"]
  end
  P8 --> KB[(knowledge base)]
  P8 -->|apply refused| ST[".merge/CODE stays staged → /knowledge-merge"]
```

Sources: `skills/business-spec/SKILL.md` (reading the base, `next-id`, the review), `skills/plan-implementation/SKILL.md` (one review per sheet, the quiz), `run-plan.js` — its `meta.phases`, the nested `workflow('cctoolkit:run-lot', …)`, the Gate's `commit FX` agent, the Aside arbiter, the `Merge` phase and its nested `workflow('cctoolkit:run-merge', …)`, the `Close` agent after the report (`cctoolkit plan-archive --commit`); `run-merge.js`. Security is reviewed per batch, at each closing (next sections): the end-of-plan pass is gone (`docs/BRICKS.md` § Simplification log). Batch by batch (`/cctoolkit:run-lot <sheet>`), no merge is written: `/cctoolkit:knowledge-merge` writes it once the plan is done.

## A batch: `run-lot`

```mermaid
flowchart TB
  S[/"PLAN-FX.md and its ## Cycles block"/] --> D
  subgraph Design
    D["resume state · haiku: run-validate apply, batch-baseline resume + snapshot,<br/>sheet-cycles --states / --index, kit root, repo root, build, fast test"]
    D -->|"## Cycles absent or invalid"| DB["BLOCKED before any code:<br/>the sheet's writer fixes the block"]
    D -->|declaratives| DD["declaratives · sonnet"]
  end
  D --> C1
  subgraph CY["RED · GREEN — by wave; a cycle waits for every earlier one it shares a file with; at most 3 side by side"]
    C1["tdd-cycle · sonnet — RED: tests and signature stubs<br/>prompt: kit, repo, build, fast test, its --red contract"]
    C1 -->|"cctoolkit tdd-scope red"| K{{"RED checkpoint, on the tree:<br/>red on an assertion, stubs only"}}
    K --> C2["same agent — GREEN + REFACTOR + Cost line"]
    C2 --> F{{"structured output checked on the tree:<br/>red unchanged, test edits recorded, failing run rerun"}}
    F -->|rejected| RT["retry tdd-cycle; third attempt:<br/>diagnose · sonnet, then tdd-cycle · opus"]
  end
  F -->|accepted| CL["Closing — next section"]
  CL --> R["report · haiku → run/batches/FX.md: ### Built per cycle,<br/>## Resume = action + exact command after a stop;<br/>✅ in plan and sheet, batch-baseline commit unless commit:false"]
  WF[/"run/.work.jsonl"/]
  K -.->|cycle line| WF
  F -.->|"cycle, test-edit lines"| WF
  RT -.->|attempt line| WF
  PANE[/"run/.pane.jsonl — written by the run-lot-pane mod<br/>run/.page.jsonl — written by the plan-review page"/] -.->|"run-validate apply; a note → the agents, ack line"| WF
```

Sources: `run-lot.js` — `meta.phases`, the `resume state` agent, `runCycles` (order and parallelism), `runCycle` (attempts, `diagnose`, `LAST_MODEL`), `cycleContract` and `redContract`, the `report` agent; `scripts/sheet-cycles.py` (`--index` relays `redContract`); `lib/tdd_scope.py` (`checkpoint`, `final`, `save_cycle_state`, `save_failure`, which keeps a failing run in `failures/<cycle>.txt` of the batch's shared folder); `lib/work_file.py` (line kinds); `lib/run-notes.sh` (notes). Hooks on the way: the RED checkpoint and the output check are `tdd-scope-guard.sh`; `guard-tdd-scope.sh` refuses a `tdd-cycle` write through Bash; `guard-git.sh` lets only `batch-baseline commit` commit.

## The closing: global green, gate, audit

Every batch closes the same way; only the audit's width depends on the closing level.

```mermaid
flowchart TB
  E([every cycle accepted]) --> GG & PA
  subgraph "1 · Global green, beside 2 · the pre-audit gate"
    GG["suites run · haiku — suites-plan: the build,<br/>then each suite the batch diff requires"]
    GG -->|red| GR["suites repair · sonnet, then the session model"]
    GG -->|green| LV["closing-level --record — full when a closing.full rule matches<br/>(preset: authorisation, migration, public contract, approved snapshot)"]
    PA["pre-audit · sonnet — cctoolkit pre-audit, three rounds at most:<br/>comments added, files outside the batch, RM traits against the handler tables,<br/>traceability, cycle lines and test methods on disk;<br/>opt-in: language guard, integration test or waiver"]
  end
  GR -->|still red| BL([BLOCKED])
  GR -->|green| LV
  LV --> SEC & LVL
  PA -.->|"what stays red goes to the audit"| LVL
  subgraph A["3 · Audit"]
    SEC["security-reviewer · sonnet — every closing<br/>the batch diff, security.guidance + generic classes<br/>findings to review, never fixed"]
    LVL{closing level}
    LVL -->|full| CAP["capture · haiku — audit-capture: diff, mechanical audit table,<br/>build and ArchitectureTests exits, access cost"]
    CAP --> AC["ddd-tdd-auditor · sonnet, 'code' — Correctness, Reuse,<br/>Simplification, Cost, Placement, Comments"]
    CAP --> AP["ddd-tdd-auditor · sonnet, 'plan' — scope and RM/CU coverage,<br/>Test, Plan, Scope, TDD evidence, validations"]
    LVL -->|light| AL["ddd-tdd-auditor · sonnet — the diff, Correctness and Scope"]
    AC & AP --> M["verdicts merged: GAPS when any holds one"]
    AL --> M
  end
  M -->|VALID| OK([DONE])
  M -->|"GAPS: Blocking or Major"| FX["fix · sonnet — one pass; a new rule goes through a red test"]
  FX -->|"no Blocking on Correctness"| CA(["DONE — gaps listed to validate"])
  FX -->|"a Blocking on Correctness"| RA["second review: resume, or light retry"]
  RA -->|"still Blocking on Correctness"| GP([stop GAPS])
  RA -->|otherwise| CA
```

Sources: `run-lot.js` — the `Promise.all` of the global green and the gate (`runGate`), the `suites run` / `suites repair` / `suites tests` agents, `securityPass`, `PARTS` (the two auditors' axes), `merged`, `lightReview`, `fixGaps`, `wrongProduction`; `scripts/pre-audit.sh` (its checks); `lib/closing_level.py` and the preset's `closing` (the level); `scripts/audit-capture.sh` (the capture); `skills/verify-ddd-tdd/SKILL.md` (axes, severities, verdict). The orchestrator waits for the security pass before any end of the batch, a stop included. `/cctoolkit:verify-ddd-tdd` audits by hand with one `ddd-tdd-auditor` in a fork: `full`, `resume`, or `diff --axes`. `guard-auditor.sh` keeps the auditor off background runs, recursive greps and suites the capture already ran green.

## A bug or a small change: `run-change`

```mermaid
flowchart LR
  U((user)) --> FB["/fix-bug — already fixed? diagnosis by Explore, its approach,<br/>one stop only for what it leaves open: verdict unless sure,<br/>approach, business — then a one-batch fix plan"]
  FB -->|"run-change PLAN.md, --delta none for a Bug"| L
  U --> RC0["/run-change 'the change'"] --> DR
  subgraph RC["Draft — skipped when the argument is a plan"]
    DR["one agent: sized → READY / TOO_BIG / AMBIGUOUS;<br/>a design choice settled only on the code's analogue;<br/>SPEC + PLAN + F1 from fix-template, closing light"]
  end
  subgraph TAIL["run-change, both ways"]
    L["run-lot on F1, commit:false"] --> DOC["Doc: run-merge — knowledge-merger · sonnet<br/>→ apply --merge · haiku, nobody asked;<br/>no agent when the spec carries no delta"] --> CLO["Close · haiku: plan-archive → run.archive,<br/>one commit — batch, base, archive —, purge"] --> REP["Report: one result — built,<br/>after a stop the action and the exact resume command"]
  end
  DR -->|READY| L
  DR -->|TOO_BIG| BS["→ /business-spec"]
  DR -->|"AMBIGUOUS: closed questions,<br/>a placement among them"| AQ(("answered in the request,<br/>/run-change again"))
  DOC --> KB[(knowledge base)]
```

Sources: `skills/fix-bug/SKILL.md` (§ 4, the launch); `run-change.js` (`planGiven` skips `Draft`, `noDelta` from `--delta none` or an empty draft delta skips `run-merge`, then `Change` with `commit: false`, `Doc`, `Close` — `cctoolkit plan-archive` then `batch-baseline commit`: the batch, the base and the archive in one commit —, `Report`); `run-merge.js`, the same merge `run-plan` runs. `closing: light` comes from the template; a `closing.full` rule still makes it full.

## The knowledge base caught up: `/knowledge-sync` → `run-sync`

For code changed outside the kit's flow: a hotfix, a refactor, another developer.

```mermaid
flowchart LR
  U((user)) --> KS["/knowledge-sync — nothing asked: a new context<br/>gets the prefix drawn from its name"] --> SC
  subgraph RS["run-sync"]
    SC["Scan · haiku — knowledge-write init, knowledge-scan --plan:<br/>each context changed since its sync mark, its mode and parts"]
    SC --> MX["mechanical: knowledge-write retire, rename"]
    SC --> EX["knowledge-extractor · sonnet, one per part<br/>drafts in .sync/Context — the code wins over the sheet"]
    EX --> V["knowledge-write validate --accept high --drop low<br/>→ apply --context"]
    V -->|refused| RP["extractor in repair mode → apply again"]
    SC --> MK["Close: knowledge-write mark on the contexts nothing touched"]
    V & MK --> R["Report: rules added, changed, removed"]
  end
  V --> KB[(knowledge base)]
```

Sources: `skills/knowledge-sync/SKILL.md`; `run-sync.js` (the `Scan` agent, one `knowledge-extractor` per part, `retire`, `validate`, `apply --context`, the repair, `mark`). A refused draft stays in `.sync/`: the next sync takes it up.

## Who writes the knowledge base, who reads it

`cctoolkit knowledge-write apply` is the only writer: it checks, writes, adds the `HISTORY.md` row and rebuilds `.index/` and `INDEX.md`. The agents write drafts only.

```mermaid
flowchart LR
  RP[run-plan Merge] & RC[run-change Doc] -->|unasked, through run-merge| MG
  KMS["/knowledge-merge — on the user's confirmation"] --> MG
  MG["knowledge-merger · sonnet<br/>drafts in .merge/CODE → knowledge-merge stage"] --> KW
  RS[run-sync] --> EX["knowledge-extractor · sonnet<br/>drafts in .sync/Context"] --> KW
  KW["knowledge-write apply"] --> KB[(knowledge.root)]
  KB --> ASK["cctoolkit ask: --context, --id, --impact, --handler"]
  ASK --> A["/ask"] & BS["/business-spec"] & PI["/plan-implementation"] & AR[adversarial-reviewer] & QZ["/quiz"] & FB["/fix-bug"]
  KB -.->|read only| KP[knowledge-pane mod]
  KB -.->|"INDEX.md stale, a merge staged"| DOC[doctor]
  G{{"read-bounds, guard-cat-bounds: a context's rules.md,<br/>decisions.md, HISTORY.md never read whole — extractor exempt"}} -.-> KB
```

Sources: `run-merge.js`, `scripts/knowledge-write.py` (`apply`), `scripts/knowledge-merge.py` (`prepare`, `stage`, `renumber`), `agents/knowledge-merger.md`, `agents/knowledge-extractor.md`, `scripts/ask.py`, the readers' `SKILL.md` and `agents/adversarial-reviewer.md`, `tools/doctor`, `lib/bounds-common.sh` (`bounds_knowledge_guarded`).

## The quality report: `/quality-report` → `run-audit`

```mermaid
flowchart LR
  Q["/quality-report — Stryker mode"] --> P["Preflight — throwaway worktree of the main branch"]
  P --> T["Tests — every suite with coverage"]
  T --> M["Measures in parallel — Sonar, audit-collect, inventory, git activity"]
  M --> S["Stryker, when asked"] --> AS["Assemble — risk-cross, report-assemble"]
  AS --> RW["Report · opus"] --> CK["Check — quality-report-check, two repairs, coherence"] --> CU["Cleanup"]
  RW --> OUT[("docs/metrics/quality-report-date .md + .json")]
```

Sources: `run-audit.js` (`meta.phases`, the parallel measures, the `report` agent); `skills/quality-report/SKILL.md`. No commit: the report is the user's to keep.
