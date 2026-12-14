# Presets, `kit.config.json`, rules and test skills

Everything a repo has of its own lives in `<repo>/.claude/kit.config.json`, `<repo>/.claude/rules/` or the preset's skills in `<repo>/.claude/skills/`; the core files stay identical to the kit's. All are written by `/cctoolkit:kit-init`.

## Presets

One folder per layout. `preset.json` pre-fills `layout`, `testTag`, `commands` and `tdd` of `kit.config.json`.

| Preset | Shape |
|--------|-------|
| `clean-architecture` | the default, the kit's original shape: projects per layer. Ships a layer pack in `rules/`: `domain`, `application-cqrs`, `infrastructure-ef`, `webapi-endpoints`, `tests`, `csharp` (language conventions), and the test skills in `skills/`: `tests-unit-tests`, `tests-integration-tests`, `tests-contract-tests`, `tests-e2e-tests` |
| `vertical-slices` | one folder per feature under `src/Features`, holding handler, sheet and unit tests; markers for C#, Python, Java/Kotlin, TypeScript, Rust |
| `hexagonal` | `src/domain`, `src/application`, `src/adapters`; same markers. Rust: one test crate per suite, `tests/unit/main.rs` declaring its modules, the tests in a folder below it (`tests/unit/catalog/create_product.rs`) — a file at a suite's root is never checked for its tag —, `commands.test` `cargo test --test {suite}` |

Only `clean-architecture` ships a layer pack and test skills today. A repo's own preset goes in `<repo>/.claude/presets/<name>/` and wins over a shipped one of the same name.

## Rules

| Source | Copied to | Content |
|--------|-----------|---------|
| `rules/` (kit root) | `.claude/rules/`, always | the 3 universal rules, whatever the stack: `cctoolkit` (how to read the kit's instructions: `{{PRODUCT}}`, `cctoolkit`, kit paths, namespacing), `markdown-output` (produced vs. instruction files, language, the bare list of frozen literals) and `context-discipline` (bounds, subagents, scoped grep — loaded in every session, no `paths:`) |
| `presets/<preset>/rules/` | `.claude/rules/`, when the preset has a pack | the layer conventions, each loaded when a file matching its `paths:` is opened |

A plugin cannot load rules: `/cctoolkit:kit-init` copies them with `{{PRODUCT}}` substituted, rewrites a `paths:` glob that matches nothing from `layout` — or, when no preset fits, drafts one `.claude/rules/<layer>.md` per code folder from what the files actually share, to review. Once copied, `.claude/rules/` is the repo's own: rewritten freely, never parsed by the core. They are the single source of the layer conventions — naming tables live in the rule of the layer that owns the artefact, nowhere else.

`rules/` holds no README: `/cctoolkit:kit-init` copies every `rules/*.md` into the repo.

## Test skills

`presets/<preset>/skills/<name>/` holds the skills that write tests (xUnit, Verify, Testcontainers, Aspire for `clean-architecture`): bound to a layout and a test stack, they cannot ship in the plugin, which every repo shares. `/cctoolkit:kit-init` copies each folder into `.claude/skills/<name>/`, `{{PRODUCT}}` substituted; a local copy that differs is shown file by file and kept unless the user picks replace or merge. Once copied they are the repo's own, invoked without prefix (`rules/cctoolkit.md`): the sheets' `skill` field and `tdd-cycle` name them bare. Their examples use neutral names (`ApiApplicationFixture`, `DatabaseContainerPool`); the runner goes through `commands.test`.

## `kit.config.json`

One file, one user per repo — no `.local` variant. Missing file or key = the preset's value — `knowledge.*` excepted, the same in every preset, whose defaults live in `lib/kit_config.py`; missing `preset` = `clean-architecture`.

```json
{
  "language": { "docs": "fr", "code": "en" },
  "preset": "clean-architecture",
  "product": "MyProduct"
}
```

A repo of another shape names its preset and overrides only what differs — objects merge key by key, a list or a string replaces the preset's:

```json
{
  "preset": "vertical-slices",
  "testTag": { "framework": "pytest" },
  "layout": { "tests": { "bound": ["src/Features"] } },
  "commands": { "test": "pytest {suite}" }
}
```

| Key | Default | Governs | Never moves |
|---|---|---|---|
| `language.docs` | `en` | prose and headings of what the skills write for people: specs, plans, batch sheets, handler and feature `CLAUDE.md`, reports, summaries | the `<!-- kit:… -->` anchors, ids (`RM-xx`, `DDD-nn`…), status tokens, values quoted verbatim (`Blocking`) |
| `language.code` | `en` | test names, code comments, identifiers the model chooses | the keywords of a naming pattern (`Should…_When…`) and the layer conventions of `rules/` |
| `preset` | `clean-architecture` | which `presets/<name>/preset.json` pre-fills `layout`, `testTag`, `commands`, `tdd`, `closing` | — |
| `product` | unset | `{product}` in every path and command below. Unset, it expands to `*`: `src/*.Application` finds the one Application project a repo usually has — set it as soon as there are two | — |
| `layout.sources` | `src`, `.cs`, `//`, a `using` line; no `languageGuard` | `roots`, `extensions`, comment prefix (`comment`: a string, or one per extension) and import line (`imports`: a regex, or one per extension — the lines `cctoolkit knowledge-scan` drops from the diff it hands the sync, with the comments and whitespace) of production code — the scope of `pre-audit.sh`'s comment and scope checks. Optional `languageGuard`, `{"file": "<architecture test>", "skip": ["<glob>"]}`, turns on its gate 8 (production messages stay in English): `file` is the architecture test that already fails an accented literal in production code — French written without accents slips past it — and the production files it quotes (its own exclusions) are left out; `skip` lists further globs of production files to leave alone. The gate lists every string literal added under the source roots that holds two French function words (`le`, `des`, `pas`, `l'`…). No `languageGuard`, or its file absent: the gate does not run | — |
| `layout.aggregate` | `*/*.Domain/*/Aggregates/*.cs`, `…/ValueObjects/*.cs` | where an aggregate and its value objects live — shell-`case` patterns on the full path, read by `knowledge-scan` (the knowledge reminder) | — |
| `layout.useCase` | `src/{product}.Application`, `*Handler.cs` holding a `class …Handler` | `roots` where use cases live, `marker` (`file` glob + `contains` regex) recognising a use-case folder at any depth, `label` naming them in the reports, `contextDepth` (1) the depth of the bounded-context folder under a use-case root — `Application/Catalog/Products/ArchiveProduct/` is `Catalog` at 1; 0 = the repo is one context. The knowledge base's scripts read a handler's context there; any other file's from a path segment naming a known context | — |
| `layout.ruleSheet` | `CLAUDE.md` | the rule sheet's file name, in the use-case folder | its `kit:rules` / `kit:flow` / `kit:events` anchors |
| `layout.tests` | `tests`; bound `tests/{product}.UnitTests`; interaction `tests/*.UnitTests`, `tests/*.CoreTests`; shared `tests/*.CoreTests` | `roots` scanned for tests, `bound` suites where every test cites a rule (`UNBOUND TEST`), `interaction` suites checked for spy assertions by `pre-audit.sh`, `shared` (optional) test infrastructure a `## Cycles` cycle may touch beyond its one test project and 4 test files (`sheet-cycles.py`) | — |
| `layout.integrationGuard` | none | optional `{"sources": ["<glob>"], "tests": ["<glob>"]}`, segment globs: turns on `pre-audit.sh` gate 9 — a file changed under `sources` (persistence code) needs a changed file under `tests` (integration suite) or an `Integration test waiver: <reason>` line in the sheet (`Dérogation TI : <raison>` read too). Absent: the gate does not run | — |
| `layout.skipDirs` | `bin`, `obj`, `Properties`… | folders never walked | — |
| `testTag.framework` | `xunit` | the carrier of the rule tag: `xunit` `[Trait("RM", "F/RM-01")]`, `pytest` `@pytest.mark.rm("F/RM-01")`, `junit` `@Tag("RM:F/RM-01")`, `jest` `[RM F/RM-01]` in an `it`/`test`/`describe` title (a `describe` tag covers its tests), `rust` `[RM F/RM-01]` in a `///` or `//` comment above `#[test]`, `#[tokio::test]` or `#[rstest]` | the value `<SheetFolder>/<RM\|RL-xx>` |
| `testTag.regex`, `testTag.files` | the adapter's | carrier regex (one capture group: the value), test file globs | — |
| `commands.build`, `commands.architectureTest` | `rtk dotnet build {product}.sln --no-restore`; the `ArchitectureTests` run and its `when` path regex | what `audit-capture.sh` runs; empty = section reported "not run" | — |
| `tdd.failedTest`, `tdd.stubFailure`, `tdd.stubLogic`, `tdd.assertion` | .NET: a `failed`/`Failed`/`[FAIL]` line naming the test; `NotImplementedException`; `if`/`switch`/loop/`catch`/`??` at line start; `Assert.`, `Should(`/`Should.`, `Verify(`/`VerifyAsync(`, `.Received(`. The other presets: the same failed line or cargo's `---- <test> stdout ----` block, `NotImplementedError`/`UnsupportedOperationException`/`not implemented`/`not yet implemented` (`todo!()`), branches of each stack; the assertion calls of xUnit, pytest, JUnit/AssertJ, Jest, Moq and NSubstitute | the RED check of `lib/tdd_scope.py`: it reruns the RED's test command, reads each failed test's block, and refuses a test whose block holds `stubFailure` (a RED fails on its assertion, never on the stub); `stubLogic` marks a stub's added lines as evidence for the audit, never a refusal. `stubFailure` unset: no rerun. `assertion`: the lines `lib/tdd_scope.py` records of a test file a GREEN changed (a `test-edit` line of the work file); one removed or rewritten is a `gap` of the mechanical audit. Unset: every changed line counts | — |
| `commands.test` | `rtk dotnet test --project tests/{product}.{suite}/…` | the suite command template, `{suite}` = the suite's name; the skills and agents resolve it with `kit_config.py command test <suite>` and append the runner's filter; empty = suite reported "not run" | — |
| `tdd.setupFailure`, `tdd.summaryFailed`, `tdd.summaryTotal` | .NET: a fixture that threw (`Class`/`Collection`/`Assembly fixture type`, `threw in InitializeAsync`), a test class cleanup failure, a missing environment variable; `failed: <n>` and `total: <n>` of the runner's summary. The other presets: the same, plus the setup hooks of pytest, JUnit and Jest and `<n> failed`, `<n> total` | `cctoolkit suites-plan --failures`, run-plan's final check: `setupFailure` tells a test that never ran from one failing on an assertion, in the first lines of its failure block; `summaryFailed` and `summaryTotal` give the number the report states, the last match of the log, in whichever group matched. Unset: every failure counts as an assertion, and the number is what the log lists | — |
| `commands.testFast` | `rtk dotnet build tests/{product}.{suite}/….csproj --no-restore && dotnet tests/{product}.{suite}/bin/Debug/net*/{product}.{suite}.dll` | what RED and GREEN run, the runner's filter appended: the suite's test project built alone, then its test assembly run directly — the solution build is the global green's. Unset or empty: `commands.build && commands.test`. `cctoolkit doctor` warns on a project path that does not exist or an assembly glob matching several files | — |
| `commands.finalCheck` | `{"env": "DOTNET_CLI_UI_LANGUAGE=en", "args": "--output Detailed --no-ansi --progress off --long-running 300"}` (`clean-architecture`); unset in the others | what the final check of `run-plan` adds to `commands.test`, run without `rtk` — `env` ahead of it, `args` after it: one line per test in the log, in English for `tdd.failedTest`, a test running 5 min flagged; a suite stopped at its ceiling leaves the test it stopped on. Unset: `commands.test` without `rtk` | — |
| `commands.suites` | `UnitTests` always; `ArchitectureTests` on a handler, endpoint, repository, DI or `DbContext`; `ContractTests` on an `.Api`/`.Abstractions` project or an `Endpoints/` folder; `IntegrationTests` on `src/*.Infrastructure/`, filtered `--filter-class "*.{namespace}.*"` by namespace of `tests/{product}.IntegrationTests`, `requires` docker, and again on a `Migrations/` folder, filtered `--filter-method "*Migration*"` (the tests that migrate a base up or down). The other presets: unset | the suites the global green of `run-lot` runs, resolved by `cctoolkit suites-plan` off the batch diff — `[{"name", "when": "<path regex>", "filter": "<runner filter, {namespace} expanded>", "project": "<test project>", "env": "VAR=value", "requires": ["docker"]}]`: no `when` = always, `filter` = a filtered suite (its `project` required for a `{namespace}` filter, a filter without it run as written), a suite named in two entries run once per entry that matches, `env` a prefix of its command line — the global green's and the final check's —, the integration suite's test-mode variable for one (`APP_TEST_MODE=true`, the name the repo documents), `requires` docker = the engine started and waited for before the suite (`cctoolkit docker-up`), a red suite saying so instead of a Testcontainers run hanging. A repo setting `commands.suites` replaces the whole list: it copies the preset's entries it keeps. Unset: the repair agent picks the suites per `test-scope.md` §2 | — |
| `closing.maxProductionFiles`, `closing.full` | 0 (no cap); `authorisation` (authori[sz]e, permission, policy, security, claims, access control or provider, grant), `migration` (`migrations/`) on any change, `public contract` on a modified or deleted file (`.Abstractions…/` for `clean-architecture`, `api/`, `contracts/`, `openapi/` for the others), `approved snapshot` (`.verified.*` modified or deleted, `clean-architecture`) | the closing level of `run-lot` (`lib/closing_level.py`): `full` when a batch file matches a rule — `{"name", "path": "<regex on the repo path>", "changes": "AMD", "scope": "sources" (production files, the default) or "all"}` —, or past the cap of production files (0 = none); `light` otherwise: one review of the diff on Correctness and Scope instead of the audit. A list given by the repo replaces the preset's | — |
| `run.parallelBatches` | `1` | how many independent batches of a plan `run-plan` runs at once, capped at 2; stack-neutral, so its default lives in `lib/kit_config.py`. At 2, the next runnable batch runs in the checkout beside the one `cctoolkit plan-next-batch --parallel` pairs with it (no dependency between them, the paths of their `## Cycles` blocks disjoint), the second in a worktree of its own (`cctoolkit batch-worktree`), their solution builds and whole suites one at a time (`cctoolkit build-lock`); each is then gated and committed, the worktree's batch landed on the checkout — a conflict or a red build once landed runs it again alone. A plan or sheet differing from HEAD keeps the pair serial | — |
| `run.parallelCycles` | `2` | how many cycles of one batch `run-lot` runs at once, 1 to 3; stack-neutral, its default in `lib/kit_config.py`. A cycle starts once every earlier cycle sharing a code file with it, or writing a file it reads bounded, is done (`skills/implement-tdd/references/parallelism.md`); side by side, their builds go through `cctoolkit build-lock`. Past 3 the builds of one checkout queue behind each other. `1` runs the cycles one by one. |
| `run.archive` | `docs/archives` | where a delivered plan folder goes: `run-change` at its close and `run-plan` once the whole plan is done move its `.md` (spec, plans, sheets) to `<run.archive>/<code>/`, its run folder (reports, work file, patches) deleted, and commit them with a `<run.archive>/.ignore` (`*`) that keeps them out of Grep and Glob, `todo/` keeping only what is in flight (`cctoolkit plan-archive`). `""` keeps the folder in `todo/`, the knowledge-base update still committed by the run. Stack-neutral, its default in `lib/kit_config.py` | — |
| `git.mutations` | `deny` | what `lib/guard-git.sh` answers to a mutating Git command typed in Bash (`commit`, `push`, `branch`, `worktree add`…): `deny` refuses it, the user runs it with `!`; `ask` turns it into a permission prompt; `allow` lets the agent run any Git command, the worktree hand-back (`add -N`, `apply`) included, the guard answers nothing (a command RTK rewrites to `rtk git …` then matches the `Bash(rtk *)` allow rule of the settings template). Stack-neutral, read by the guard itself; a worktree without its own `kit.config.json` reads the main checkout's | — |
| `commands.worktreeSetup` | `rtk dotnet restore {product}.sln` (`clean-architecture`); unset in the others | what makes a fresh batch worktree buildable, run there by `cctoolkit batch-worktree create`: the builds pass `--no-restore`. Unset: nothing run | — |
| `commands.pack` | `rtk dotnet pack {product}.sln -c Release -o "{feed}" -p:Version={version}` (`clean-architecture`); empty in the others | producer side of a package dependency (`F1(package)` in a plan's `Depends on`): what `run-plan` runs in the producer's repository once its batch passed its gate, before its commit — `{version}` the run's prerelease (`cctoolkit batch-package version`: `<latest vX.Y.Z tag, patch + 1>-kit.<run stamp>.<batch number>`), `{feed}` the checkout's `packages.feed`. A failed pack sets the batch aside, its dependents held. `cctoolkit doctor` fails a command without `{version}` | — |
| `commands.usePackage` | `cctoolkit batch-package nuget --property {property} --version {version} --feed "{feed}" && rtk dotnet restore {product}.sln` (`clean-architecture`: the build property set in the tracked `.props`/`.targets`/project files, the feed added to `nuget.config`, then a restore); empty in the others | consumer side: what `run-lot` runs before the first cycle of a batch consuming another repository's package, right after its snapshot — the files it changes are the batch's (its diff, its commit, restored when it is set aside, noted in the sheet's `## Assumptions` and listed under `## To validate`: back to the published version once its CI passes). `{property}` = `packages.versionProperty`; `cctoolkit doctor` fails a command without `{version}` | — |
| `packages.feed` | unset | the local package feed folder, read from the checkout that runs the plan: the producer packs into it, the consumer restores from it. Stack-neutral, its default in `lib/kit_config.py`; `run-plan`'s preflight stops when a plan with a package dependency finds it unset or absent | — |
| `packages.versionProperty` | unset | the consumer's build property its package version is read from — central package management, `<PackageVersion Include="Acme.Shared" Version="$(AcmeSharedVersion)" />` → `AcmeSharedVersion`: `{property}` of `commands.usePackage`. One per repository, so one package dependency per batch (`plan-next-batch --check`) | — |
| `git.defaultBranches` | `["main", "master", "develop"]` | the branches a batch of the plan's other repository is never committed on: `run-plan` puts that repository on the checkout's branch (`cctoolkit batch-repo branch`), and refuses at its preflight a checkout on one of these, on a detached HEAD, or on either repository's `origin/HEAD`. Stack-neutral, read from the checkout's `kit.config.json` | — |
| `knowledge.root` | `docs/business` | the business knowledge base, one folder per bounded context (`skills/knowledge-sync/references/knowledge-format.md`); the same in every preset, so its defaults live in `lib/kit_config.py` | — |
| `knowledge.contexts` | `{}` | id prefix per context, `{"Catalog": "CAT"}` — the folder name, kept as is, maps to the prefix of its ids; the name follows the stack's folder convention, read from `testTag.framework`: snake_case under `rust` (`{"catalog": "CAT"}`), PascalCase otherwise — `cctoolkit config validate` fails any other; `cctoolkit next-id` refuses a context or prefix absent from it, `cctoolkit doctor` warns on a context folder without one | an id already given |
| `knowledge.overviewBudget` | `1500` | the ceiling, in tokens, of each context's `OVERVIEW.md` | — |
| `knowledge.ruleBudget` | `400` | the ceiling, in characters, of a rule's body (heading and `kit:` marker lines excluded); `cctoolkit knowledge-write apply` refuses a rule above it written (new or changed), the writing agent rewrites it as a business rule | — |
| `knowledge.dupThreshold` | `0.8` | above 0 up to 1: a new rule whose BM25 score against another rule (the scorer of `cctoolkit ask`), relative to its score against itself, reaches it is refused as a near-duplicate, naming the other id — `<!-- kit:distinct <id> -->` says the two differ on purpose | — |
| `knowledge.askBudget` | `1500` | what one `cctoolkit ask` answer may print, in tokens (characters / 4); the first item always shows, the rest are counted in `shown N of M` | — |
| `knowledge.syncBudget` | `12000` | the packet of one context `cctoolkit knowledge-scan` hands the sync agent, in tokens (diffs plus the use-case files they reach); above it `/cctoolkit:knowledge-sync` asks between a whole-context scan and the diff as is | — |
| `security.guidance` | `.claude/claude-security-guidance.md` | the repo's own security rules, a path relative to the repo root, read by the security pass (`agents/security-reviewer.md`: every closing of `run-lot`, `/verify-ddd-tdd diff --axes Security`) beside the generic classes; absent file = generic classes only; stack-neutral, so its default lives in `lib/kit_config.py` (`cctoolkit config security-guidance`) | — |

Path patterns are segment globs relative to the repo root (`*` stays inside one folder), `layout.aggregate` excepted. `cctoolkit doctor` validates the file; a hook never reports a broken config — it exits 0 in silence.

Any language code works: the model reads the value through `rules/markdown-output.md`, no list to maintain. The kit's own instructions (`skills/`, `agents/`, `rules/`) and the contracts between agents (`## RED`, `## Verdict — GAPS`…) stay English whatever the setting.

**Why anchors.** A parsed heading ends with an invisible HTML comment — `## Règles métier <!-- kit:rules -->` under `"docs": "fr"`, `## Business rules <!-- kit:rules -->` under `"en"`. Hooks and scripts match the anchor, never the title, so a translated document stays machine-readable. A document written without anchors — a French repo's older sheets — is still read by its exact English or French title (`docs/FROZEN-LITERALS.md` § French aliases). Parsed tables carry a schema anchor (`<!-- kit:cols id,rule,outcome -->`) and are read by position, or by their header row when the anchor is absent. The list of anchors and of their parsers: `docs/FROZEN-LITERALS.md`.

## What the config cannot express yet

Paths, markers, the tag carrier and the build and test commands are `kit.config.json`; the layer conventions are the repo's `.claude/rules/`. Everything else ships in the plugin: changing it means changing the kit — in a fork of this repo, published as your own marketplace — never the plugin cache.

| File | What to change |
|------|----------------|
| `skills/implement-tdd/references/test-scope.md` | test environment variable, namespace roots, the runner's filter syntax (the illustrations are the `clean-architecture` preset's): suites actually present, integration test splitting |
| `skills/quality-report/commands-dotnet.md` | suite list, SonarQube project key, Stryker config names |
| `skills/*/SKILL.md`, `skills/*/references/*.md` | code examples: namespaces and aggregate names |
| `docs/CONTEXT-COST.md` | the measured figures — re-measure with `dev/turn-batching-check.py` of a kit checkout, then create `.claude/context-baseline.json` (`--until <date> --save-baseline`) |

Hooks, `lib/` and `scripts/` adaptation points: [`hooks/README.md`](../hooks/README.md), [`scripts/README.md`](../scripts/README.md).

## Anonymisation

The kit comes from a real repo. The product name has been replaced everywhere by the `{{PRODUCT}}` placeholder:

```
src/{{PRODUCT}}.Domain/          namespace {{PRODUCT}}.Application.Catalog.Products;
tests/{{PRODUCT}}.UnitTests/     dotnet test --project tests/{{PRODUCT}}.UnitTests/…
```

Hooks, `lib/` and `scripts/` read it from `kit.config.json` `product` and carry no placeholder. The skills, agents and references keep it — they live in the plugin cache, shared by every repo — and the universal rule `cctoolkit.md` tells the model to read `{{PRODUCT}}` as `product`. Only the rules and test skills copied into a repo by `/cctoolkit:kit-init` have it substituted.

`cctoolkit kit-diff` replays that substitution before comparing a manual copy, so it is not a drift. Before a change flows back from a repo into the kit, the same script flags any line naming the repo's product or vocabulary (use-case folders and their parents, aggregate and value-object names read through its `layout`).

The code examples rest on a neutral fictional domain — aggregates `Product` and `ModuleDiagram`, sub-entities `ProductItem` and `DiagramNode`, bounded contexts `Catalog` and `Studio`. Rewriting them with the target domain's vocabulary makes the examples more telling, but is not needed to make things work.
