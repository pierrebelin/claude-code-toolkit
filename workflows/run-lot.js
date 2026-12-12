export const meta = {
  name: 'run-lot',
  description: 'FX batch under strict TDD, autonomous: cycles from the sheet, RED/GREEN per behaviour, global green, pre-audit, audit',
  whenToUse: 'Implement a plan batch without human intervention. Argument: path of the batch sheet, `todo/<code>/<CODE>-PLAN-FX.md`; plan, batch and run folder are derived from it.',
  phases: [
    { title: 'Design', detail: 'cycle index of the sheet; design writes the `## Cycles` block only when absent or invalid; declaratives' },
    { title: 'RED · GREEN', detail: 'one tdd-cycle agent per cycle writes its RED, passes the checkpoint the hook checks, then its GREEN and the handler CLAUDE.md; a cycle starts once every earlier cycle it meets is done, run.parallelCycles at once; rejected → one retry, then a diagnosis and one on opus, then stop; a failing run is rerun by the TDD scope hook and its failures handed to both' },
    { title: 'Global green', detail: 'beside the pre-audit gate: suites run on haiku as cctoolkit suites-plan resolves them; red → suites repair, first on sonnet then on the session model, its writes under the test roots checked against testEdits; closing level full or light read off the batch diff' },
    { title: 'Closing', detail: 'cctoolkit pre-audit and what it lists, one pass beside global green; what stays red goes to the audit' },
    { title: 'Audit', detail: 'beside it, every closing: one security pass (security-reviewer) on the batch diff, findings to the review, never the fix; full: cctoolkit audit-capture, then two ddd-tdd-auditors in parallel, code axes and plan axes; light: one review of the diff on Correctness and Scope; GAPS → one fix, a second review only after a Blocking on Correctness' },
    { title: 'Report', detail: 'run/batches/FX.md, written even on stop; DONE: batch committed, its lines reduced to the cycle states' },
  ],
}

// On Windows a path may come with `\` (Python, the engine, an agent): Git Bash eats an unquoted one, and
// the regexes below split on `/`. Paths are carried with `/`.
const slashed = p => String(p || '').replace(/\\/g, '/')

const sheet = slashed(typeof args === 'string' ? args : (args && args.sheet) || '').trim().replace(/^@/, '')
const naming = /^(.*)-(F\d+)\.md$/.exec(sheet)
if (!naming) throw new Error('expected argument: path of the batch sheet, `todo/<code>/<CODE>-PLAN-FX.md`')
const plan = `${naming[1]}.md`
const batch = naming[2]
// A batch run in a git worktree of its own, beside another batch (run-plan, `run.parallelBatches`), or in the
// plan's other repository its `Repo` column names (run-plan, `cctoolkit batch-repo carry`: the plan folder
// copied there): `root` = that tree, absolute — sheet, plan, source and test paths resolve under it; `run` = the run
// folder of the session's checkout, absolute — work file, questions and report stay where the session reads them.
const opts = args && typeof args === 'object' ? args : {}
const root = slashed(opts.root || '').trim().replace(/\/+$/, '')
const runRoot = opts.run ? slashed(opts.run).trim().replace(/\/+$/, '') : `${sheet.slice(0, sheet.lastIndexOf('/') + 1) || './'}run`
const workFile = `${runRoot}/.work.jsonl`
const reportPath = `${runRoot}/batches/${batch}.md`
const commitAtEnd = !(args && typeof args === 'object' && args.commit === false)
// Beside another batch: `lock` = solution builds, whole suites and the cycles' test-project builds
// (`commands.testFast`) under `cctoolkit build-lock`.
const lock = opts.lock === true
// A batch consuming another repository's batch as a package (run-plan, `F1(package)`): `packages` = `{ from, version,
// feed }`, the prerelease run-plan packed into the local feed. Pinned once the snapshot is taken, before the first
// cycle: the change is the batch's own — in its diff, its commit, restored when it is set aside.
const pin = opts.packages && typeof opts.packages === 'object' && opts.packages.version ? opts.packages : null
const tmpCommand = `cctoolkit run-work tmp ${batch}`
const TMP = `\`<tmp>\` = the folder \`${tmpCommand}\` prints (system temp, never under run/)`
// A cycle ending on a failing GREEN or a BLOCKED RED: the TDD scope hook reruns its last test command and keeps the
// failures there (lib/tdd_scope.py `save_failure`, docs/FROZEN-LITERALS.md) — the retry and the diagnosis read the
// output, not a bare exit code.
const failuresOf = c => `\`<tmp>/failures/${c.id}.txt\` (\`<tmp>\` = the folder \`${tmpCommand}\` prints)`
const ranAndFailed = reasons => reasons.some(r => /^(GREEN not observed|BLOCKED)/.test(r))
const failureHint = c => `\n\nThe failing test runs of the earlier attempts, rerun by the TDD scope hook: ${failuresOf(c)}, one block per attempt, the last at the bottom; the whole output of the last run beside it, \`${c.id}.log\`. Read that file before writing: it names the failing tests and their assertions.`

const BLOCKED = 'BLOCKED'
const DONE = 'DONE'
const GAPS = 'GAPS'
const AUDIT_PENDING = 'to redo'
const GAPS_CARRIED = 'GAPS carried'
const TO_REVIEW = 'user decision to validate'
const IRREVERSIBLE_HEADING = '## Irreversible choices'

const str = { type: 'string' }
const int = { type: 'integer' }
const bool = { type: 'boolean' }
const arr = items => ({ type: 'array', items })
const obj = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(k => !optional.includes(k)),
})

const CYCLE = obj({
  id: str,
  wave: int,
  behaviour: str,
  rmcu: str,
  steps: arr(str),
  refactor: bool,
  guard: bool,
  methods: arr(str),
  decisions: str,
  files: arr(str),
  tests: arr(str),
  reads: arr(str),
  redContract: str,
}, ['files', 'tests', 'reads', 'redContract'])

// The closing level, `full` or `light` (lib/closing_level.py): planned by `sheet-cycles --index`,
// read off the batch diff by `cctoolkit closing-level` once the suites are green.
const FULL = 'full'
const LIGHT = 'light'
const LEVEL = obj({ level: { type: 'string', enum: [FULL, LIGHT] }, reasons: arr(str), production: int }, ['production'])

const INDEX = obj({ ok: bool, missing: bool, errors: arr(str), declaratives: arr(str), closing: LEVEL, count: int, parallel: int, cycles: arr(CYCLE) }, ['closing', 'count', 'parallel'])

const DIAGNOSIS = obj({ cause: str, fix: str })

const DESIGN = obj({ blocked: bool, reason: str, review: arr(str) }, ['review'])

const RED = obj({
  status: { type: 'string', enum: ['RED', 'ALREADY_GREEN', 'BLOCKED'] },
  tests: arr(str),
  command: str,
  exit: int,
  productionDiff: arr(str),
  stubs: arr(str),
  expectedFailure: str,
  table: arr(obj({ test: str, case: str })),
  removed: arr(str),
  unreachable: arr(obj({ method: str, site: str, why: str })),
  pendingRipple: arr(str),
  diagnostic: str,
}, ['diagnostic', 'unreachable', 'pendingRipple'])

const GREEN = obj({
  status: { type: 'string', enum: ['GREEN', 'BLOCKED'] },
  production: arr(str),
  command: str,
  exit: int,
  testsDiff: arr(obj({ path: str, why: str })),
  cost: str,
  independentOf: str,
  removed: str,
  flagged: str,
  diagnostic: str,
}, ['diagnostic'])

const OK = obj({ ok: bool, detail: str }, ['detail'])
// A move the declaratives step split in two: the old file kept, its deletion moved into the ripple of `cycle`.
const DECLARED = obj({ ok: bool, detail: str, deferred: arr(obj({ path: str, cycle: str })) }, ['detail', 'deferred'])

// A file the global green repair wrote under the test roots: the only two it may write are an
// approved snapshot a sheet decision changes and a shared double a value of the batch requires.
const SNAPSHOT_PROMOTED = 'snapshot-promoted'
const TEST_DOUBLE = 'test-double'
const TEST_CODE = 'test-code'
const TEST_EDIT = obj({ path: str, kind: { type: 'string', enum: [SNAPSHOT_PROMOTED, TEST_DOUBLE, TEST_CODE] }, why: str })

const SUITES = obj({
  green: bool,
  suites: arr(obj({ name: str, exit: int, scope: str, count: int })),
  fixes: arr(str),
  testEdits: arr(TEST_EDIT),
  diagnostic: str,
  closing: str,
}, ['diagnostic', 'closing'])

// The first pass of the global green, run as `cctoolkit suites-plan` resolves it, nothing fixed.
const SUITES_RUN = obj({
  build: obj({ exit: int, output: str }),
  suites: arr(obj({ name: str, exit: int, scope: str, count: int, run: str, output: str, failed: arr(str) })),
  unresolved: arr(obj({ name: str, why: str })),
  notRun: arr(obj({ name: str, why: str })),
  closing: str,
}, ['closing'])

const TESTS_CHANGED = obj({ read: bool, changed: arr(obj({ path: str, shared: bool })), closing: str }, ['closing'])

const CYCLE_RESULT = obj({ red: RED, green: GREEN, decisions: arr(str) }, ['green', 'decisions'])

const CLOSING = obj({ ok: bool, files: arr(str), preauditGreen: bool, failures: arr(str), diagnostic: str }, ['diagnostic'])

const GAP = obj({ severity: { type: 'string', enum: ['Blocking', 'Major', 'Minor'] }, axis: str, gap: str, evidence: str, closure: str, fix: str })

const VERDICT = obj({
  verdict: { type: 'string', enum: ['VALID', 'GAPS'] },
  gaps: arr(GAP),
  minors: arr(str),
  validations: arr(str),
  hypotheses: arr(str),
  block: str,
})

const FIX = obj({ fixed: arr(str), files: arr(str), validations: arr(str), objections: arr(str), extensions: arr(obj({ file: str, why: str })) })


const REPORT = obj({ path: str, commit: str }, ['commit'])

const LOADED = obj({
  cycles: arr(obj({ behaviour: str, rmcu: str, steps: arr(str), red: RED, green: GREEN }, ['green'])),
  index: INDEX,
  resume: str,
  kit: str,
  repo: str,
  build: str,
  testFast: str,
}, ['resume', 'kit', 'repo', 'build', 'testFast'])

// An agent's shell starts in the session's checkout and goes back there after each call: in a worktree, every
// call opens with this prefix, so relative paths and `cctoolkit` (kit_config.project_root()) resolve there —
// and the TDD scope hook (lib/tdd_scope.py) takes the agent's tree from it.
const AT_ROOT = root ? `cd '${root}' && export CLAUDE_PROJECT_DIR='${root}' &&` : ''
const ROOT_LINE = root
  ? `Batch worktree: \`${root}\`, a git worktree of the repo or the plan's other repository, not the session's checkout. Every Bash call opens with \`${AT_ROOT}\` (the shell goes back to the session's checkout after each call): the relative paths below resolve in that tree. Read, Edit and Write take absolute paths, \`${root}/<path>\` for a sheet, plan, source or test path; no file of the session's checkout is yours, save under the run folder \`${runRoot}\`.`
  : ''
const FRAME = [
  `Workflow run-lot, batch ${batch}. Global plan: ${plan}. Batch sheet: ${sheet}. Run work file: ${workFile}.`,
  'Autonomous mode: nobody answers. Never AskUserQuestion, never a Git command that writes: the batch commit is `cctoolkit batch-baseline commit`, run only where a step gives it.',
  'Return the result through the structured output; prose written into repo files follows `language.docs` of `kit.config.json`.',
  `A file to put back as it was at batch start: \`cctoolkit batch-baseline put-back ${workFile} ${batch} <path>…\` (a cycle agent: the \`tdd-scope restore\` its contract names), then \`git status --porcelain -- <those paths>\` empty; never rewritten by hand, never \`git show\` copied into it: the checkout's line endings would not survive.`,
  '`<kit>` below = the cctoolkit plugin directory, printed by `cctoolkit root`; kit scripts run as `cctoolkit <script>`.',
  ...(root ? [ROOT_LINE] : []),
].join('\n')

const list = xs => (xs && xs.length ? xs.map(x => `\`${x}\``).join(', ') : 'none')

const attemptLine = (step, n, reason) => `cctoolkit run-work append ${workFile} <<'ATTEMPT_LINE'\n${JSON.stringify({ kind: 'attempt', batch, step, n, reason })}\nATTEMPT_LINE`
const retryHead = (step, n, reason) => `\n\nBefore anything else, one call: \`${attemptLine(step, n, reason)}\`.`
const fileName = line => line.replace(/`/g, '').trim().replace(/^[ MADRCU?!]{1,2}\s+/, '').split(/\s+/)[0] || ''
const short = (text, n = 40) => (text.length > n ? text.slice(0, n - 1) + '…' : text)

// Files the global green repair wrote under the test roots, read off the tree by `suites-plan
// --tests-changed`, against its `testEdits`: an undeclared write is rejected, a declared one outside
// the two exceptions of test-scope.md §6 is a BLOCKED. Tree unread: nothing to check here.
function testWrites(tree, declared) {
  if (!tree || !tree.read) return null
  const key = p => relative(p) || slashed(p)
  const edits = new Map(declared.map(e => [key(e.path), e]))
  const undeclared = tree.changed.filter(f => !edits.has(key(f.path))).map(f => f.path)
  if (undeclared.length) return `files written under the test roots without a \`testEdits\` entry: ${list(undeclared)} — put each back as it was, or declare it`
  const written = new Map(tree.changed.map(f => [key(f.path), f.shared]))
  const unquoted = declared.filter(e => e.kind === SNAPSHOT_PROMOTED && written.has(key(e.path)) && !e.why.trim())
  if (unquoted.length) return `snapshot promoted without the sheet line it follows from: ${list(unquoted.map(e => e.path))} — quote it in \`why\`, or put the snapshot back`
  const outside = declared.filter(e => written.has(key(e.path)) && (e.kind === TEST_CODE || (e.kind === TEST_DOUBLE && !written.get(key(e.path)))))
  if (outside.length) return `BLOCKED — test writes outside the two global green exceptions (test-scope.md §6): ${outside.map(e => `${e.path} (${e.kind === TEST_DOUBLE ? 'double outside layout.tests.shared' : e.kind})`).join(', ')}`
  return null
}

const history = { cycles: [], suites: null, gate: null, verdicts: [], fixes: [], audit: null, toReview: [], closing: null }
// `info`: decided alone, nothing for the user to do (a compile ripple, a choice of the smallest change,
// a gap fixed): `## Decided alone` of the batch report, out of `## To validate`.
// `irreversible`: also listed at the head of the batch report, under `## Irreversible choices`.
const toReview = (step, text, why = '', info = false, irreversible = false) => history.toReview.push({ step, text, why, ...(info ? { info: true } : {}), ...(irreversible ? { irreversible: true } : {}) })
// A test helper written to follow a signature (fixture, builder, double): never an assertion.
const TEST_HELPER = /(^|[\/._-])(fixtures?|builders?|databuilders?|doubles?|mocks?|fakes?|stubs?)([\/._-]|$)|(Fixture|Builder|Mock|Fake|Stub|Double)s?\.[A-Za-z]+$/i
const helperOnly = path => TEST_HELPER.test(path) && !/\.(verified|approved|received)\./i.test(path)
// The prefix a cycle agent puts on a decision a user or a client of the product sees.
// `irreversible: ` is the stronger one: a choice that transforms or deletes persisted data, or takes something out of a public contract.
const PREFIXED = /^(visible|irreversible):\s*/i
const IRREVERSIBLE = /^irreversible:\s*/i
// A decision line of a cycle or of the design, routed by its prefix.
const decided = (step, line) => toReview(step, line.replace(PREFIXED, ''), '', !PREFIXED.test(line), IRREVERSIBLE.test(line))
// run-change hands the irreversible assumptions of its draft: they head the batch report with the run's own.
for (const line of Array.isArray(opts.irreversible) ? opts.irreversible : []) toReview('Draft', line.replace(PREFIXED, ''), '', false, true)
const USER = 'user decision'

// lib/tdd_scope.py writes this at the head of a BLOCKED diagnostic, from the tree it checks.
const RED_ON_STUB = 'RED on stub: '
const COST_CLEAR = ['Infrastructure in loop or in-memory filter: none', 'Infrastructure en boucle ou filtre mémoire : aucun']

// Nobody answers a run: an ambiguity is decided by the agent that meets it, listed for the review after the plan.
const AMBIGUITY = `An ambiguity of the sheet or the contract → never stop on it: pick the option the spec, the rules, the handler \`CLAUDE.md\` or an earlier \`Hn\` favour, else the smallest one keeping every RM/CU; one line in \`decisions\` (question → choice → why), opened by \`irreversible: \` when the choice transforms or deletes data already persisted, or removes or renames anything of a public contract (a response field, an endpoint, a status code, a published event), else by \`visible: \` when it changes what a user or a client of the product sees (a message, a response field, a status code, a rule kept or dropped) — the user validates those, the irreversible ones first; the others are the run's log. A compile ripple, a stub shape or a parameter position is no decision: no line. Never copy it into the sheet.`

const slug = text => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)

const contractCommand = (c, phaseFlag) => `cctoolkit sheet-cycles ${sheet} --cycle ${c.id} ${phaseFlag}`

// The `--red` contract `sheet-cycles --index` relayed (`redContract`), pasted: the cycle never runs it.
// The command stays named: lib/tdd_scope.py reads the sheet and the cycle off it.
const pastedRed = c => ['```text', c.redContract.trim(), '```'].join('\n')

function redContract(c, declaratives) {
  return [
    c.redContract
      ? `RED phase, cycle ${c.id}. Your contract, no plan attached, as \`${contractCommand(c, '--red')}\` printed it — never run it again, never read the sheet itself:\n${pastedRed(c)}`
      : `RED phase, cycle ${c.id}. Your contract, no plan attached: first call, \`${contractCommand(c, '--red')}\` — it prints the contract lines (RM/CU, behaviour, level and skill, test class and fixture, methods, \`Rewritten by you (read in full)\`, \`Read bounded (context only)\`, scenarios, expected observation). Never read the sheet itself.`,
    '',
    '```text',
    ...(c.refactor ? [
      'Refactor under safety net: write no test. Run the filtered command on the methods above, existing and unchanged.',
      'Green net (exit 0) = RED of the refactor: `status: RED`, `table` = one row per method run, `tests` = their paths, `stubs` and `productionDiff` empty. Red net = `red.status: BLOCKED`.',
    ] : []),
    ...(c.guard ? [
      'Guard test: the sheet declares it green at once on the current code (architecture or convention guard, no production code drives it). Write it, run it filtered: exit 0 expected, `status: RED` with `exit` 0, `stubs` and `productionDiff` empty.',
      'A red guard = the code already breaks it: `red.status: BLOCKED` with the violations listed.',
    ] : []),
    'An existing assertion on a literal or contract this behaviour changes is listed in `Rewritten by you`: rewrite it to the new expected value, never into a negative assertion (does-not-contain, not-equal) that would pass whatever the code does.',
    `Behaviour already in place on disk → \`status: ALREADY_GREEN\`, \`table\` = the methods run, \`stubs\` and \`productionDiff\` empty, \`pendingRipple\` = the lines of \`cctoolkit sheet-cycles ${sheet} --cycle ${c.id} --pending ${workFile}\` (files of the ripple and creations the batch has not changed; a hook checks the list): the GREEN still runs on them.`,
    ...(declaratives.length ? [
      `Declarative artefacts already written by the orchestrator (common-rules §4.5, neither yours nor stubs): ${declaratives.join(' ; ')}`,
    ] : []),
    '```',
    '',
    'Your `## RED` report: `tests` = test paths, `exit` = code of the filtered command,',
    '`productionDiff` = `src/` files you created or modified yourself, no annotation (display only: a hook compares the tree to your start), `stubs` = paths only of the stubs written, no annotation — every source file you changed must be listed there, the hook refuses the checkpoint otherwise, `table` = one row per method written or modified',
    '(`test` = `Class.Method`), `removed` = tests removed because already covered, `unreachable` = contract methods not written, site unreachable. Cannot complete it → `red.status: BLOCKED` + `diagnostic` (six RTK lines at most), no `green`.',
  ].filter(l => l !== '').join('\n')
}

// An ALREADY_GREEN whose ripple or creations are absent from the batch diff (sheet-cycles --pending):
// the tests cover none of them, so only this GREEN lands them.
const rippleOnly = files => (files.length
  ? `The red test already passes: no test covers the files below, which the batch diff does not hold yet. Your GREEN is them, per the \`Signature ripple\` and \`To create\` lines of your contract: ${list(files)}. The filtered test stays green.`
  : '')

// The filtered test builds its test project alone: a production file it does not reference (an adapter, an
// endpoint) first compiled at the global green (2026-10-26: a wave-2 RED blocked on wave 1's adapter, then the
// batch's solution build red, an opus repair). The cycle that wrote it compiles it, the solution build once.
function greenContract(c, ripple = [], locked = false) {
  return [
    `GREEN + REFACTOR phase, once the checkpoint passed: your contract is \`${contractCommand(c, '--green')}\` (out of scope, to create, production you may fill, signature ripple, read bounded, elements, applied ids, invariants, expected cost). Never read the sheet itself.`,
    c.refactor
      ? 'Safety net, green and kept green — behaviour unchanged: the tests of your RED report, untouched.'
      : 'Red tests: those of your RED report; the stubs it lists are bodies to fill (read in full).',
    rippleOnly(ripple),
    `Once the filtered test is green, the solution build: ${cycleEnv.kit ? 'the build command above (none → skip this step)' : '`cctoolkit config command build` prints it (nothing printed → skip this step)'}, run it literally${locked ? ' as `cctoolkit build-lock -- <printed command>`, the command as words, never quoted' : ''}, never \`eval\`. An error in a file of your \`production\` → fix it, then the filtered test and this build again; errors only in files you did not change → another cycle's work in flight, leave them.`,
    `\`Cost\` line from \`cctoolkit access-cost --base ${workFile} ${batch} <production files>\`: lines this batch added flagged, earlier ones listed pre-existing.`,
    'Your `## GREEN` report: `production` = paths modified or created (handler `CLAUDE.md` included), `exit` = code of the final filtered test,',
    '`testsDiff` = each test file you changed after the checkpoint, `path` and `why` (a test changes only when it is wrong: fixture, compile ripple, a value a shared helper normalises — never an assertion of the behaviour removed or loosened; a hook records each one for the audit), `cost` = last line of `cctoolkit access-cost` verbatim, a flagged line included (the audit judges it),',
    '`independentOf` = the input the cost is independent of. Cannot reach green → `green.status: BLOCKED` + `diagnostic`.',
  ].filter(l => l !== '').join('\n')
}

// The `cycle` line of the work file, its `red` and `green` added by the TDD scope hook (lib/tdd_scope.py
// save_cycle_state) from the report it checked: an agent copying them dropped tables, read back as tests never written.
const cycleStateLine = c => `Cycle state: ${JSON.stringify({ kind: 'cycle', batch, slug: slug(c.behaviour), state: { behaviour: c.behaviour, rmcu: c.rmcu, steps: c.steps } })}`

// One tdd-cycle agent per cycle, every closing: its RED, the checkpoint the TDD scope hook checks on the
// tree (agents/tdd-cycle.md), then its GREEN. `red`: a RED already accepted (saved by an earlier run, or by
// an earlier attempt whose GREEN was rejected) — the agent re-arms the checkpoint with it and writes the GREEN.
// A batch run beside another, or cycles of one wave run side by side in one checkout (measured downstream:
// four cycles building the same test project fought over `obj/`, 2 min of `file in use` retries each): the
// test project's build of `commands.testFast` waits for the other builds.
const LOCKED_FAST = 'Other builds run beside this one (another batch, or the cycles of this wave): every filtered test command, RED and GREEN, starts with `cctoolkit build-lock -- ` then the printed command as words, never quoted — it waits for the other builds, then builds and runs; never a retry loop around a build.'

// What a cycle would look up at its first turns, read once by the resume state agent: the kit directory, the
// repo root, the build and fast test commands. Unread (that agent failed): the cycle looks them up itself.
let cycleEnv = {}
const envLines = () => {
  const e = cycleEnv
  if (!e.kit) return ''
  return [
    `Kit directory (\`<kit>\`): \`${e.kit}\`. Repo root: \`${root || e.repo}\`. Never run \`cctoolkit root\` nor \`cctoolkit config\`: the commands are below.`,
    `Build command: ${e.build ? `\`${e.build}\`` : 'none (`commands.build` unset)'}.`,
    `Fast test command: ${e.testFast ? `\`${e.testFast}\`, \`{suite}\` = the suite of your test level, narrowed to \`*<Class>Tests\` with the runner's class filter, run literally, never through \`eval\`` : 'none (`commands.testFast` and `commands.test` unset): `<kit>/skills/implement-tdd/references/test-scope.md` § Runner'}.`,
  ].join('\n')
}

function cycleContract(c, red = null, together = false) {
  const ripple = red && red.status === 'ALREADY_GREEN' ? red.pendingRipple || [] : []
  const noGreenAfter = c.guard
    ? 'A guard writes no GREEN: the output carries `red` alone.'
    : 'No GREEN for an `ALREADY_GREEN` with an empty `pendingRipple` or a RED that wrote no test: the output carries `red` alone. An `ALREADY_GREEN` with files in `pendingRipple`: those files are your GREEN, per the `Signature ripple` and `To create` lines of your contract, the filtered test kept green.'
  return [
    FRAME,
    envLines(),
    '',
    red
      ? `Cycle ${c.id}: its RED was accepted earlier, its GREEN is yours (agents/tdd-cycle.md). Run no test before the checkpoint. ${c.redContract ? `Its RED contract, as \`${contractCommand(c, '--red')}\` printed it (context only, write no test, never run it again):\n${pastedRed(c)}\nFirst call: the checkpoint re-armed` : `First calls, in one message: \`${contractCommand(c, '--red')}\` (context only, write no test) and the checkpoint re-armed`} with that RED, verbatim: \`cctoolkit tdd-scope red <<'RED_JSON'\` then the line \`${JSON.stringify(red)}\` then \`RED_JSON\`. Refused → the tree no longer matches that RED: fix it per the RED contract and run the checkpoint again with the corrected report.`
      : `Cycle ${c.id}: you write its RED, then its GREEN, in this one agent (agents/tdd-cycle.md). The RED part:`,
    ...(red ? [] : [
      redContract(c, lotIndex.declaratives),
      '',
      `RED checkpoint, before any production beyond the stubs: \`cctoolkit tdd-scope red <<'RED_JSON'\` then your RED report as one JSON line, then \`RED_JSON\`. Refused → fix what it names and run it again.`,
      noGreenAfter,
    ]),
    '',
    ...(c.guard ? [] : [greenContract(c, ripple, lock || together), '']),
    ...(lock || together ? [LOCKED_FAST, ''] : []),
    AMBIGUITY,
    'Structured output: `red` = the report the checkpoint accepted, unchanged; `green` = your `## GREEN` report (`production`, `command`, `exit`, `testsDiff`, `cost`, `independentOf`, `removed`, `flagged`); `decisions` = your ambiguity lines, empty when none.',
    'The cycle state is saved for you, from the checkpoint and the structured output: never append it to the work file.',
    cycleStateLine(c),
  ].filter(l => l !== '').join('\n')
}

// What a RED or GREEN wrote and how its RED fails is checked on the tree by the hook (lib/tdd_scope.py):
// it refuses the checkpoint until the tree matches, or lets a BLOCKED through whose diagnostic starts with
// the reason it found. That reason is returned as is, so the retry reads the hook's words, never the agent's.
const mechanical = r => (r && r.status === 'BLOCKED' && String(r.diagnostic || '').startsWith(RED_ON_STUB) ? r.diagnostic.trim() : null)

// A RED report saved by a run before the hook wrote the state can lack its lists: reread, it is a RED to redo.
const redIncomplete = r => {
  const absent = ['table', 'removed', 'stubs'].filter(k => !Array.isArray(r[k]))
  return absent.length ? `RED report without ${absent.join(', ')}` : null
}
// An empty `table` means no test written only when `removed` or `unreachable` says why: never the mere loss of a table.
const noTestWritten = r => !r.table.length && (r.removed.length > 0 || (r.unreachable || []).length > 0)

function checkRed(c, r) {
  if (!r) return 'RED agent without result'
  if (mechanical(r)) return mechanical(r)
  if (r.status === 'BLOCKED') return `BLOCKED — ${r.diagnostic || r.expectedFailure}`
  if (redIncomplete(r)) return redIncomplete(r)
  if (r.status === 'ALREADY_GREEN') {
    if (c.refactor || c.guard) return `ALREADY_GREEN on a ${c.refactor ? 'refactor' : 'guard'} cycle`
    if (r.exit !== 0) return `ALREADY_GREEN with exit ${r.exit} on \`${r.command}\``
    if (r.stubs.length) return `ALREADY_GREEN with stubs written: ${r.stubs.join(', ')}`
    if (!r.table.length) return 'ALREADY_GREEN without the methods run'
    return null
  }
  const unreachable = (r.unreachable || []).map(u => u.method)
  if (noTestWritten(r)) return null
  if (!r.table.length) return 'RED table empty, with nothing in `removed` or `unreachable`'
  if (c.refactor && r.exit !== 0) return `safety net red: exit ${r.exit} on \`${r.command}\``
  if (c.guard && r.exit !== 0) return `guard red on the current code: exit ${r.exit} on \`${r.command}\``
  if (c.guard && r.stubs.length) return `guard with stubs: ${r.stubs.join(', ')}`
  if (!c.refactor && !c.guard && r.exit === 0) return `RED not observed: exit 0 on \`${r.command}\` — already in place on disk → status ALREADY_GREEN`
  const sameMethod = (a, b) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)
  const missing = c.methods.filter(m => {
    const name = fileName(m)
    return !r.table.some(l => sameMethod(fileName(l.test), name)) &&
      !r.removed.some(s => s.includes(name)) &&
      !unreachable.some(u => sameMethod(fileName(u), name))
  })
  if (missing.length) return `contract methods missing from the table: ${missing.join(', ')}`
  return null
}

// A flagged `Cost` line is no rejection: it goes to `### Reported without fixing` and to the audit (Cost axis).
function checkGreen(r) {
  if (!r) return 'GREEN missing from the cycle agent\'s output'
  if (r.status === 'BLOCKED') return `BLOCKED — ${r.diagnostic || r.cost}`
  if (r.exit !== 0) return `GREEN not observed: exit ${r.exit} on \`${r.command}\``
  return null
}
const costFlagged = r => !!r && !!r.cost && !COST_CLEAR.some(x => r.cost.includes(x))

const LAST_MODEL = 'opus'
const RETRY_EMPTY = 'Previous attempt ended without structured output, most likely out of turns. Its files may already be on disk: before writing, Read the contract paths in one message and keep what is done, never rewrite from scratch. Finish what is missing, run the filtered command once, then return the report at once.'

const retryText = reason => (reason.endsWith('without result') || reason.endsWith('output')
  ? `\n\n${RETRY_EMPTY}`
  : `\n\nPrevious attempt rejected by the orchestrator: ${reason}. Fix this point and return a new report.`)

function escalation(reasons, diagnosis = null) {
  return [
    '',
    '',
    `Last attempt at this step, after ${reasons.length} rejected one(s). Earlier attempts may have left files on disk: Read the contract paths in one message first, keep what is right, never rewrite from scratch.`,
    `Why each earlier attempt was rejected, in order: ${reasons.map((r, i) => `${i + 1}. ${r}`).join(' ; ')}.`,
    diagnosis
      ? `A read-only diagnosis of these rejections, made on the tree they left: cause — ${diagnosis.cause} ; what to do differently — ${diagnosis.fix}. Check it against the code, then fix that cause. Same contract, same report.`
      : 'Diagnose the common cause of these rejections before writing, then fix that cause. Same contract, same report.',
  ].join('\n')
}

// Before the last attempt of a cycle (2026-11: one RED rejected three times in a row, ~17 min, twice): one
// agent reads the two rejections and the tree they left, writes nothing, and hands the cause to the last attempt.
const diagnose = (c, reasons) => agent(
  [
    FRAME,
    '',
    `Diagnosis of cycle ${c.id} (${c.behaviour}), rejected twice by the orchestrator. Read only, write nothing, no build: the next attempt fixes.`,
    `Rejections, in order: ${reasons.map((r, i) => `${i + 1}. ${r}`).join(' ; ')}.`,
    `In one message: \`${contractCommand(c, '--red')}\` and \`${contractCommand(c, '--green')}\`, then the test and production files they name, as the tree holds them now (the attempts left their writes).`,
    ...(ranAndFailed(reasons) ? [`What the failing runs printed, rerun by the TDD scope hook: ${failuresOf(c)}, one block per attempt (whole output of the last: \`${c.id}.log\` beside it). Read it: the code shows what was written, this file what ran.`] : []),
    'Find the cause the two rejections share, or why the second repeated the first: a contract the code cannot meet, a test asserting the wrong thing, a file the attempts never touched, a command failing for another reason.',
    '`cause` = that cause in at most two sentences, citing `path:line`; `fix` = what the last attempt must do differently, at most two sentences.',
  ].join('\n'),
  { schema: DIAGNOSIS, phase: 'RED · GREEN', label: `diagnose ${c.id}`, model: 'sonnet', effort: 'medium' },
).catch(() => null)

// A step attempted once, retried once with the reason; still rejected, the run stops on it.
async function withRetry(step, launch, check) {
  const attempt = (suffix, options = {}) => launch(suffix, options).catch(() => null)
  let result = await attempt('')
  let reason = check(result)
  if (!reason) return { result, reason }
  result = await attempt(retryHead(step, 2, reason) + retryText(reason))
  reason = check(result)
  return { result, reason }
}

const cycleLabel = (c, model) => `RED ${c.id} w${c.wave} ${short(c.behaviour)} +GREEN${model ? ` ${model}` : ''}`
const needsGreen = (c, red) => !c.guard && red.table.length > 0 && !(red.status === 'ALREADY_GREEN' && !(red.pendingRipple || []).length)

// One cycle: an attempt, one retry carrying the reason, one last attempt on opus with every reason. A RED
// accepted on the way is kept: the next attempt re-arms it and writes the GREEN only. Still rejected: a
// refactor or guard cycle is left out and listed to validate, any other stops the batch. The stop reason, or null.
async function runCycle(c, together = false) {
  const resumed = c.resume ? savedOf(c) : null
  let red = resumed && resumed.red && !checkRed(c, resumed.red) ? resumed.red : null
  if (c.resume && !red) log(`${c.behaviour}: saved RED ${resumed && resumed.red ? 'rejected' : 'missing'}, RED rerun`)
  const reasons = []
  for (let n = 1; n <= 3; n++) {
    const step = `${red ? 'GREEN' : 'RED'} ${short(c.behaviour, 60)}`
    const model = n === 3 ? LAST_MODEL : null
    if (model) log(`${step}: last attempt on ${LAST_MODEL} — ${short(reasons[reasons.length - 1], 60)}`)
    const diagnosis = model ? await diagnose(c, reasons) : null
    if (diagnosis) log(`${step}: diagnosis — ${short(diagnosis.cause, 80)}`)
    const suffix = n === 1 ? '' : retryHead(step, n, reasons[reasons.length - 1]) + (model ? escalation(reasons, diagnosis) : retryText(reasons[reasons.length - 1])) + (ranAndFailed(reasons) ? failureHint(c) : '')
    const x = await agent(cycleContract(c, red, together) + suffix, { agentType: 'cctoolkit:tdd-cycle', schema: CYCLE_RESULT, phase: 'RED · GREEN', label: cycleLabel(c, model), ...(model ? { model } : {}) }).catch(() => null)
    const redWhy = red ? null : x ? checkRed(c, x.red) : 'cycle agent without result'
    if (redWhy) {
      reasons.push(redWhy)
      continue
    }
    if (!red) red = x.red
    const greenWhy = !x ? 'cycle agent without result' : needsGreen(c, red) ? checkGreen(x.green) : null
    if (!greenWhy) {
      for (const d of x.decisions || []) decided(`Cycle ${c.id}`, d)
      accepted(c, red, x.green || null)
      return null
    }
    reasons.push(greenWhy)
  }
  const reason = reasons[reasons.length - 1]
  if (c.refactor || c.guard) {
    log(`${c.behaviour}: left out after ${reasons.length} attempts, settled after the plan`)
    toReview(`Cycle ${c.id}`, `${c.refactor ? 'refactor' : 'guard'} cycle left out, still rejected after ${reasons.length} attempts: ${reason}`, c.behaviour)
    return null
  }
  return `${red ? 'GREEN' : 'RED'} ${c.behaviour} — ${reason}`
}

// The trace of a cycle the run accepts, and what it hands to the review after the plan.
function accepted(c, red, green) {
  const trace = { behaviour: c.behaviour, rmcu: c.rmcu, red, green, ...(c.resume ? { resumed: true } : {}) }
  history.cycles.push(trace)
  for (const u of red.unreachable || []) toReview(`RED ${c.behaviour}`, `unreachable guard, test not written, removal proposed: \`${u.method}\` — ${u.site}`, u.why)
  if (!red.table.length) {
    log(`${c.behaviour}: no test written (already covered or unreachable) — no GREEN`)
    trace.green = { ...noGreen(''), removed: (red.unreachable || []).length ? 'unreachable sites' : 'tests already covered' }
    return
  }
  const ripple = red.status === 'ALREADY_GREEN' ? red.pendingRipple || [] : []
  if (ripple.length) toReview(`RED ${c.behaviour}`, `ALREADY_GREEN refused, ripple not in the batch diff: GREEN run on ${ripple.join(', ')}`)
  else if (red.status === 'ALREADY_GREEN') {
    log(`${c.behaviour}: already in place on disk — GREEN observed, no GREEN`)
    trace.green = noGreen('GREEN observed: behaviour already in place on disk at RED')
    toReview(`RED ${c.behaviour}`, 'behaviour already in place on disk at RED: GREEN observed without a RED observed in this run', red.table.map(l => l.test).join(', '))
    return
  }
  if (c.guard) {
    trace.green = noGreen('guard green at once, no GREEN')
    return
  }
  for (const t of green.testsDiff || []) toReview(`GREEN ${c.behaviour}`, `test changed at GREEN: \`${t.path ?? t}\``, t.why || '', helperOnly(t.path ?? t))
  if (costFlagged(green)) trace.green = { ...green, flagged: [green.flagged, `${short(c.behaviour, 60)}: ${green.cost}`].filter(Boolean).join(' ; ') }
}

const NO_ACCESS = /^(Cost: 0 read \+ 0 write outside loop; Infrastructure in loop or in-memory filter: none|Coût : 0 lecture \+ 0 écriture hors boucle ; Infrastructure en boucle ou filtre mémoire : aucun)/
const noGreen = flagged => ({ status: 'GREEN', production: [], command: '', exit: 0, testsDiff: [], cost: '', independentOf: '', removed: '', flagged })

let saved = { cycles: [] }
let lotIndex = null
const savedOf = c => saved.cycles.find(x => x.behaviour === c.behaviour) || null

const cell = text => String(text ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim()
const relative = p => slashed(fileName(p)).replace(/^.*?(?=(src|tests|todo)\/)/, '')
const projectOf = p => (/^(src|tests)\/([^/]+)\//.exec(p) || [])[2] || ''
const withinLayer = p => p.replace(/^(src|tests)\/[^/]+\//, '')
function sharedPrefix(projects) {
  const names = projects.map(n => n.split('.'))
  let k = names.length ? Math.min(...names.map(n => n.length - 1)) : 0
  while (k > 0 && !names.every(n => n.slice(0, k).join('.') === names[0].slice(0, k).join('.'))) k--
  return k
}
const tableOf = (head, rows) => rows.length
  ? [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.map(cell).join(' | ')} |`)]
  : ['None.']
const bullets = xs => (xs.length ? xs.map(x => `- ${cell(x)}`) : ['None.'])

function renderReport(status, reason, verdict) {
  const cycles = history.cycles
  const reviewLine = x => `- ${cell(x.step)} — ${cell(x.text)}${x.why ? ` (${cell(x.why)})` : ''}`
  const toAct = history.toReview.filter(x => !x.info)
  const logged = history.toReview.filter(x => x.info)
  const irreversible = history.toReview.filter(x => x.irreversible)
  const files = new Set([
    ...(lotIndex?.declaratives ?? []),
    ...cycles.flatMap(c => [...(c.red?.tests ?? []), ...(c.red?.stubs ?? []), ...(c.red?.productionDiff ?? []), ...(c.green?.production ?? []), ...(c.green?.testsDiff ?? []).map(t => t.path ?? t)]),
    ...(history.gate?.files ?? []),
    ...history.fixes.flatMap(f => f.files),
  ].map(relative).filter(Boolean))
  const prefix = sharedPrefix([...new Set([...files].map(projectOf).filter(Boolean))])
  const layerOf = f => projectOf(f).split('.').slice(prefix).join('.') || 'Other'
  const byLayer = new Map()
  for (const f of [...files].sort()) {
    const key = `${f.startsWith('tests/') ? 'Tests ' : ''}${layerOf(f)}`
    byLayer.set(key, [...(byLayer.get(key) ?? []), withinLayer(f)])
  }
  const flagged = cycles.map(c => c.green?.flagged).filter(Boolean)
  const gapsOf = v => v.gaps.filter(g => g.severity !== 'Minor')
  const auditGaps = history.verdicts.flatMap((v, i) => gapsOf(v).map(g =>
    `- ${g.severity} — ${g.axis} — ${cell(g.gap)} (evidence: ${cell(g.evidence)}). Fix: ${cell(g.fix)}${history.fixes[i] ? `; applied in round ${i + 1}: ${cell(history.fixes[i].fixed.join('; '))}` : '; not applied'}.${g.closure ? ` Closure: ${cell(g.closure)}.` : ''}`))
  const tests = new Map()
  for (const c of cycles) {
    for (const t of c.red?.table ?? []) {
      const parts = t.test.replace(/`/g, '').split('.')
      const klass = parts.length > 1 ? parts[parts.length - 2] : (fileName((c.red.tests ?? [])[0] || '').split(/[\\/]/).pop() || '').replace(/\.cs$/, '')
      tests.set(klass, [...(tests.get(klass) ?? []), [`\`${parts[parts.length - 1]}\``, c.rmcu, short(t.case, 50)]])
    }
  }
  const finalVerdict = history.audit === AUDIT_PENDING ? AUDIT_PENDING
    : verdict ? (verdict.verdict === GAPS && status === DONE ? GAPS_CARRIED : verdict.verdict)
    : 'none'
  return [
    `## STATUS — ${status}`,
    '',
    `Reason: ${cell(reason)}`,
    '',
    `Verdict: ${finalVerdict}`,
    '',
    ...(history.closing ? [`Closing: ${history.closing.level} — ${cell(history.closing.reasons.join('; ') || 'no file on authorisation, migration or public contract')}`, ''] : []),
    ...(irreversible.length ? [IRREVERSIBLE_HEADING, '', ...irreversible.map(reviewLine), ''] : []),
    `## Closing summary — batch ${batch}`,
    '',
    `${cycles.length} TDD cycle(s)${cycles.some(c => c.resumed) ? `, ${cycles.filter(c => c.resumed).length} resumed from an earlier run` : ''}.`,
    '',
    '### Files',
    '',
    ...tableOf(['Layer', 'Files'], [...byLayer].map(([layer, xs]) => [layer, xs.map(x => `\`${x}\``).join(', ')])),
    '',
    '### Access cost per behaviour',
    '',
    ...tableOf(['Behaviour', 'Cost', 'Independent of'], cycles.filter(c => c.green && c.green.cost && !NO_ACCESS.test(c.green.cost)).map(c => [short(c.behaviour, 60), c.green.cost, c.green.independentOf])),
    '',
    '### Assumptions `Hn`',
    '',
    ...bullets(verdict ? verdict.hypotheses : []),
    '',
    '### Reported without fixing',
    '',
    ...bullets([...flagged, ...(verdict ? verdict.minors.map(m => `Audit minor: ${m}`) : [])]),
    '',
    '### Audit',
    '',
    ...(history.verdicts.length
      ? history.verdicts.map((v, i) => `- ${i ? 'After the fix' : history.closing && history.closing.level === LIGHT ? 'Light review (Correctness, Scope)' : 'Initial'}: ${v.verdict}${gapsOf(v).length ? ` (${gapsOf(v).map(g => g.severity).join(', ')})` : ''}`)
      : ['No audit.']),
    ...history.fixes.flatMap(f => f.objections.map(o => `- Fix objection, gap left as it was: ${cell(o)}`)),
    '',
    '### Validations',
    '',
    ...tableOf(['Suite', 'Exit', 'Scope', 'Tests'], (history.suites?.suites ?? []).map(s => [s.name, s.exit, s.scope, s.count])),
    ...(verdict && verdict.validations.length ? ['', 'Final audit:', ...bullets(verdict.validations)] : []),
    ...(history.fixes.length ? ['', 'Audit fixes:', ...bullets(history.fixes.flatMap(f => f.validations))] : []),
    '',
    '## Test recap',
    '',
    ...(tests.size
      ? [...tests].flatMap(([klass, rows]) => [`**${klass}**`, '', ...tableOf(['Test', 'RM/CU', 'Use case verified'], rows), ''])
      : ['No test written.', '']),
    '## To validate',
    '',
    ...(toAct.length ? toAct.map(reviewLine) : ['None.']),
    '',
    '## Decided alone',
    '',
    ...(logged.length ? logged.map(reviewLine) : ['None.']),
    '',
    '## Audit gaps',
    '',
    ...(auditGaps.length ? auditGaps : ['None.']),
    ...(status === DONE
      ? []
      : ['', '## Resume', '', `Stop on a blocked design or declaratives, a cycle still rejected after its retry and its \`${LAST_MODEL}\` attempt, a global green not reached or a Blocking on Correctness after the fix: fix the cause, write the decision into the \`decisions\` field of the cycles it touches in the \`## Cycles\` block of \`${sheet}\` (and as \`Hn\` marked \`${USER}\` under \`## Assumptions\`), then launch a new \`/run-plan\` or \`/run-lot ${sheet}\`: cycles already through (\`cycle\` lines of \`${workFile}\`) are not redone. Under \`/run-plan\`, the batch was set aside: tree put back to its start state, partial work in \`<stamp>-aside-${batch}.patch\` of the run folder, cycles cleared, the batch starts over.`]),
  ].join('\n') + '\n'
}

async function report(status, reason, verdict) {
  const path = reportPath
  const r = await agent(
    [
      FRAME,
      '',
      'You are a scribe. The markdown below was rendered by the orchestrating workflow from the structured results of the agents that ran this batch (cycles, suites, audit); you are not asked to vouch for it, verify it or reproduce it, only to persist it verbatim.',
      `\`mkdir -p ${runRoot}/batches\`, then write \`${path}\` in a single Write, content exactly the markdown between the \`~~~~\` fences below, nothing added, removed or reformatted.`,
      ...(status === DONE
        ? [`Then in \`${plan}\`, on the heading line starting \`### Batch ${batch} \` (or \`### Lot ${batch} \`): replace a trailing \`⬜\` with \`✅ DONE ($(date +%Y-%m-%d))\`, or append \` — ✅ DONE (<that date>)\` when it carries neither; and in \`${sheet}\`, append \` — ✅ DONE (<that date>)\` to its first \`# \` line unless it already carries \`✅ DONE\`. One Edit per file, nothing else moves.`]
        : []),
      ...(status === DONE
        ? [commitAtEnd
            ? `Then one call: \`cctoolkit batch-baseline commit ${workFile} ${batch} --sheet ${sheet} && cctoolkit run-work drop ${workFile} --batch ${batch} --kind preexisting,question,answer; cctoolkit run-work rm-tmp ${batch}\`. \`commit\` = the line the commit printed (stderr included on failure). The commit holds the files of the batch only, the user's earlier changes left out; the \`cycle\` lines stay as the TDD evidence a later correction resumes from. This is the intended end of every finished batch.`
            : `Then one call: \`cctoolkit run-work drop ${workFile} --batch ${batch} --kind question,answer; cctoolkit run-work rm-tmp ${batch}\`. The run-plan gate commits the batch after its build check. \`commit\` empty.`]
        : [`Then one call: \`cctoolkit run-work drop ${workFile} --batch ${batch} --kind question,answer\`: the \`preexisting\` and \`cycle\` lines stay for the resume.`]),
      'Return the written path.',
      '',
      '~~~~markdown',
      renderReport(status, reason, verdict),
      '~~~~',
    ].join('\n'),
    { schema: REPORT, phase: 'Report', label: 'report', model: 'haiku', effort: 'low' },
  ).catch(() => null)
  return r || null
}

async function finish(status, reason, verdict) {
  const written = await report(status, reason, verdict)
  return {
    status,
    reason,
    irreversible: history.toReview.filter(x => x.irreversible).map(x => `${x.step} — ${x.text}`),
    verdict: verdict ? verdict.verdict : 'none',
    gaps: verdict ? verdict.gaps.filter(e => e.severity !== 'Minor') : [],
    hypotheses: verdict ? verdict.hypotheses : [],
    minors: verdict ? verdict.minors : [],
    audit: history.audit,
    toReview: history.toReview,
    report: written ? written.path : null,
    commit: written && written.commit ? written.commit : null,
  }
}

phase('Design')
const indexCommand = target => `cctoolkit sheet-cycles ${target} --index`
const loading = agent(
  [
    FRAME,
    '',
    `First, one call: \`cctoolkit run-work drop ${workFile} --batch ${batch} --kind question,answer; cctoolkit run-validate apply ${workFile}; cctoolkit batch-baseline resume ${workFile} ${batch} --sheet ${sheet}; cctoolkit batch-baseline snapshot ${workFile} ${batch}\` — questions of an earlier run never answer this one; run-validate writes the answers given in the run-lot-pane mod into the sheets; resume puts back the work of a batch set aside by run-plan, \`resume\` = the line it printed, verbatim; the snapshot records the files already modified, left out of the batch diff and commit (kept when it exists).`,
    `Then in one message: \`cctoolkit sheet-cycles ${sheet} --states ${workFile}\`, \`${indexCommand(sheet)}\` and \`${AT_ROOT ? `${AT_ROOT} ` : ''}printf 'kit=%s\\nrepo=%s\\nbuild=%s\\ntestFast=%s\\n' "$(cctoolkit root)" "$(git rev-parse --show-toplevel)" "$(cctoolkit config command build)" "$(cctoolkit config command testFast)"\`.`,
    '`cycles` = the JSON array `--states` printed, each object as-is, no field changed (`[]` when no cycle was saved).',
    '`kit`, `repo`, `build`, `testFast` = what the `printf` printed after each `=`, verbatim, `{suite}` left as is (empty when nothing follows the `=`).',
    '`index` = the JSON line `sheet-cycles` printed, verbatim, whatever its exit code (0 valid, 1 invalid, 2 no block).',
  ].join('\n'),
  { schema: LOADED, phase: 'Design', label: 'resume state', model: 'haiku', effort: 'low' },
).catch(() => null)

const readIndex = (target, phaseName) => agent(
  `${FRAME}\n\nRun \`${indexCommand(target)}\` once. Return the JSON line it printed, verbatim, whatever its exit code.`,
  { schema: INDEX, phase: phaseName, label: `index ${fileName(target).split(/[\\/]/).pop()}`, model: 'haiku', effort: 'low' },
).catch(() => null)

function designPrompt(target, targetBatch) {
  return [
    FRAME,
    '',
    `You are the design of batch ${targetBatch}, without delegation: you write the \`## Cycles\` block of its sheet \`${target}\`; other agents write tests and code from that block alone.`,
    `First call: \`${indexCommand(target)}\`. Exit 0 → the block is already valid: return \`blocked: false\` at once, nothing else.`,
    'Otherwise read, in one message: `<kit>/skills/implement-tdd/references/design.md`, `test-scope.md` and `parallelism.md` of the same folder, then analyse the batch per `design.md`.',
    `Earlier batches and sheet paths in one call: \`cctoolkit plan-next-batch ${plan} --context ${targetBatch}\` prints the \`## Audit gaps\` of the earlier batches' reports, the \`${USER}\`/GAPS lines of the sheets, saved cycles, and the source and test paths the sheet cites that do not exist. Never reread those reports nor grep those sheets.`,
    'A choice an earlier audit rejected or a recorded user decision overrides a contrary line of the sheet (test level, double, exception "carried over"): design per the source, one `review` line citing it. Never design a choice already rejected.',
    'An absent cited path is either a file the batch creates (`toCreate`) or a stale anchor: fix the stale one in the block, never search for it twice.',
    `Ambiguity → decide, never stop: the option the spec, the rules, the handler \`CLAUDE.md\` or an earlier decision favour, else the smallest one keeping every RM/CU; one line in \`review\` (question → choice → why). A choice that changes scope or an RM/CU also gets one line under \`## Decisions\`, marked \`${TO_REVIEW}\`, and its \`review\` line opens with \`visible: \` — the user validates those, the other lines are the run's log. A choice that transforms or deletes data already persisted, or removes or renames anything of a public contract (a response field, an endpoint, a status code, a published event), opens with \`irreversible: \` instead. \`blocked: true\` only when no option is defensible (options of comparable weight on behaviour a customer sees, data loss, security, contract of an external system) or the sheet cannot be implemented at all.`,
    `A \`${USER}\` of the sheet overriding a contract → its text in \`decisions\` of each cycle it touches.`,
    'Saved cycles listed by `--context`: keep their `behaviour` verbatim in the block, the run reuses them by that key.',
    '',
    'Write the block per `design.md` § "The `## Cycles` block": one `## Cycles` section before `## Assumptions`, one ```json fence. It replaces `## TDD sequence` and `## Ancrages`: delete those sections once their content is in the block, and the `TDD:` lines with them.',
    'Declarative artefacts are never written by you: list them in `declaratives`, the run writes them before the first RED.',
    `Last: \`${indexCommand(target)}\` until exit 0, fixing what it lists; still exit 1 after three rounds → \`blocked: true\`, \`reason\` = its errors.`,
    '`review` = one line per choice made in place of the user (empty when none).',
  ].filter(l => l !== '').join('\n')
}

const designAgent = (target, targetBatch, suffix = '') => agent(
  designPrompt(target, targetBatch) + suffix,
  { schema: DESIGN, phase: 'Design', label: 'design' },
)

async function designed(suffix) {
  const d = await designAgent(sheet, batch, suffix)
  if (!d || d.blocked) return { design: d, index: null }
  return { design: d, index: await readIndex(sheet, 'Design') }
}

const designRejected = x => (!x || !x.design ? 'design agent without result'
  : x.design.blocked ? `BLOCKED — ${x.design.reason}`
  : !x.index ? 'index agent without result'
  : !x.index.ok ? `\`## Cycles\` still invalid — ${x.index.errors.join(' ; ')}: fix the block, then rerun \`${indexCommand(sheet)}\` until exit 0`
  : !whole(x.index) ? `index relayed with ${x.index.cycles.length} of its ${x.index.count} cycle(s)`
  : null)

// An agent relays the index: a copy short of cycles would run none of them (2026-10-21: `cycles: []` relayed
// for a 7-cycle block, the run went straight to the global green). `count` is printed by `sheet-cycles --index`.
const whole = x => !x || !x.ok || !Number.isInteger(x.count) || x.cycles.length === x.count

const loaded = await loading
saved = loaded || { cycles: [] }
if (loaded && loaded.kit) cycleEnv = { kit: loaded.kit.trim(), repo: (loaded.repo || '').trim(), build: (loaded.build || '').trim(), testFast: (loaded.testFast || '').trim() }
if (!loaded) log('resume state agent without result — no cycle reused')
const resumeLine = loaded && loaded.resume ? loaded.resume.trim() : ''
if (/^resume: (conflict|sheet changed)\b/.test(resumeLine)) toReview('Start', resumeLine.replace(/^resume: /, 'work set aside not put back: '))
else if (/^resume: \d+ file/.test(resumeLine)) log(resumeLine)
if (pin) {
  const at = AT_ROOT ? `${AT_ROOT} ` : ''
  const pinned = await agent(
    [
      FRAME,
      '',
      `Batch ${batch} consumes batch ${pin.from} of another repository as a package: point it at the prerelease \`${pin.version}\` of the local feed before its first cycle. In this order, stop at the first failure:`,
      `1. One call: \`${at}cctoolkit config command usePackage --version ${pin.version} --feed '${pin.feed}'\` → the pin command. Nothing printed → \`ok\` false, \`detail\` \`commands.usePackage unset\`.`,
      `2. One call (timeout 600000), the printed command run literally, never through \`eval\`: \`${at}f=$(mktemp); <printed command> > "$f" 2>&1; echo "use=$?"; tail -3 "$f"; rm -f "$f"\`. \`use\` other than 0 → \`ok\` false, \`detail\` = \`use=<code>\` followed by the lines printed.`,
      `3. One call: \`${at}cctoolkit batch-package note ${sheet} --work ${workFile} --batch ${batch} --from ${pin.from} --version ${pin.version} --feed '${pin.feed}'\` → \`files\` = the lines it printed (the files the pin changed, now a row of the sheet's assumptions). \`ok\` true, \`detail\` empty.`,
    ].join('\n'),
    { schema: obj({ ok: bool, files: arr(str), detail: str }), phase: 'Design', label: 'package pin', model: 'haiku', effort: 'low' },
  ).catch(() => null)
  if (!pinned || !pinned.ok) return await finish(BLOCKED, `package pin of ${pin.from} (${pin.version}) — ${pinned ? pinned.detail : 'agent without result'}`)
  toReview('Package', `pointed at ${pin.from}'s prerelease ${pin.version} on the local feed ${pin.feed}: ${list(pinned.files)} — switch back to the published version once its CI passes`)
  log(`package pin: ${pin.from} ${pin.version} — ${pinned.files.join(', ') || 'no file changed'}`)
}
lotIndex = loaded ? loaded.index : null
if (!whole(lotIndex)) {
  log(`resume state relayed ${lotIndex.cycles.length} of ${lotIndex.count} cycle(s) — index read again`)
  lotIndex = await readIndex(sheet, 'Design')
  if (!whole(lotIndex)) return await finish(BLOCKED, `cycle index relayed incomplete twice (${lotIndex.cycles.length} of ${lotIndex.count} cycles): rerun the batch`)
}
if (!lotIndex || !lotIndex.ok) {
  log(!lotIndex ? 'cycle index unread — design writes the block' : lotIndex.missing ? 'no `## Cycles` block — design writes it' : `\`## Cycles\` invalid — design fixes it: ${short(lotIndex.errors.join(' ; '), 80)}`)
  const { result, reason } = await withRetry('Design', designed, designRejected)
  if (reason) return await finish(BLOCKED, `design — ${reason}`)
  for (const line of result.design.review || []) decided('Design', line)
  lotIndex = result.index
}

const settledGreen = r => r.status === 'ALREADY_GREEN' && !(r.pendingRipple || []).length
const redTrusted = r => !redIncomplete(r) && (r.table.length > 0 || noTestWritten(r))
const finishedAtStart = (c, s) => !!(s && s.red && redTrusted(s.red) && (settledGreen(s.red) || c.guard || noTestWritten(s.red) ||
  (s.green && s.green.status === 'GREEN' && s.green.exit === 0)))
const pending = []
for (const c of lotIndex.cycles) {
  const s = savedOf(c)
  if (finishedAtStart(c, s)) {
    history.cycles.push({ behaviour: c.behaviour, rmcu: c.rmcu, red: s.red, green: s.green || noGreen('resumed without GREEN'), resumed: true })
    continue
  }
  pending.push(s && s.red ? { ...c, resume: true } : c)
}
log(`${new Set(pending.map(c => c.wave)).size} wave(s), ${pending.length} behaviour(s)${history.cycles.length ? `, ${history.cycles.length} already done` : ''}`)
if ((lotIndex.parallel || 1) > 1) log(`up to ${lotIndex.parallel} cycles at once`)

if (lotIndex.declaratives.length) {
  // A declarative creates; it never deletes nor moves a file that still has usages (common-rules §4.5). A sheet
  // that does anyway (2026-11-23: two events moved, their usages migrated by C1's ripple, the build broke and the
  // batch was set aside before its first cycle) is split here: old file kept, its deletion deferred to the ripple.
  const { result, reason } = await withRetry(
    'Declaratives',
    suffix => agent(
      [
        FRAME,
        '',
        'Write the declarative artefacts below before any RED, per `<kit>/skills/implement-tdd/references/common-rules.md` §4 point 5, that paragraph only: each mirrors the existing file it names, a registry entry goes after the neighbour entry it names; one already on disk with that content stays as is. No test, no signature stub, no logic.',
        ...lotIndex.declaratives.map(d => `- ${d}`),
        'Then the solution build once: `cctoolkit config command build` prints it, run it literally (never `eval`); nothing printed → `ok: true`. Exit 0 → `ok: true`; otherwise fix what you wrote, at most twice — only the files listed above: a file that uses them is never yours —, then `ok: false`, `detail` = the first error line.',
        `An entry that deletes or moves a file (\`moved from\`, \`deleted\`, \`removed\`, the old path gone) breaks the build while its usages wait for a cycle's \`ripple\`. When the build fails only on those usages: put the old file back (\`batch-baseline put-back\` above), keep the new one beside it, touch no usage; in the \`## Cycles\` block of \`${sheet}\`, drop the deletion from that \`declaratives\` entry and add \`<old path> — delete once its usages are migrated (move deferred from declaratives)\` to the \`ripple\` of the first cycle (lowest \`wave\`, then block order) whose \`ripple\` names a file the build errors name; one \`deferred\` item \`{path: <old path>, cycle: <its id>}\`. Two files declaring one type (same name and namespace): the old one goes, never the new one. Then build again: it alone checks the repair.`,
        ...(lock ? ["Another batch builds beside this one: run each solution build as `cctoolkit build-lock -- <printed command>`, the command as words, never quoted: it waits for the other's build to end and keeps the exit."] : []),
      ].join('\n') + suffix,
      { schema: DECLARED, phase: 'Design', label: 'declaratives', model: 'sonnet', effort: 'low' },
    ),
    x => (!x ? 'declaratives agent without result' : !x.ok ? `declaratives — ${x.detail || ''}` : null),
  )
  if (reason) return await finish(BLOCKED, `declaratives — ${reason}`)
  const deferred = (result && result.deferred) || []
  if (deferred.length) {
    for (const d of deferred) toReview('Declaratives', `${d.path}: kept beside its new copy, its deletion moved to the \`ripple\` of ${d.cycle} — a declarative never deletes a file still used`)
    const again = await readIndex(sheet, 'Design')
    if (!again || !again.ok || !whole(again)) return await finish(BLOCKED, `declaratives — \`## Cycles\` invalid after the deferred deletion: ${again ? short(again.errors.join(' ; '), 160) : 'index unread'}`)
    const byId = new Map(again.cycles.map(c => [c.id, c]))
    for (const [i, c] of pending.entries()) if (byId.has(c.id)) pending[i] = { ...byId.get(c.id), ...(c.resume ? { resume: true } : {}) }
    lotIndex = { ...again }
  }
}

// Two cycles meet when one writes a file the other writes, or a file a later wave reads bounded; a cycle
// without `files` meets every other. A cycle starts once every earlier cycle it meets is done, `parallel`
// at most side by side (run.parallelCycles through `sheet-cycles --index`, 1 when the index has none): no
// barrier between waves, `wave` only orders them. A stop lets the cycles already running end, starts no other.
const meets = (p, c) => {
  const [pf, cf] = [p.files || [], c.files || []]
  if (!pf.length || !cf.length) return true
  return pf.some(f => cf.includes(f)) || (p.wave < c.wave && pf.some(f => (c.reads || []).includes(f)))
}

async function runCycles(cycles, cap) {
  const order = [...cycles].sort((a, b) => a.wave - b.wave)
  const after = new Map(order.map((c, i) => [c.id, order.slice(0, i).filter(p => meets(p, c)).map(p => p.id)]))
  const together = cap > 1 && order.length > 1
  const done = new Set()
  const running = new Map()
  let stop = null
  for (;;) {
    for (const c of stop ? [] : order) {
      if (running.size >= cap) break
      if (done.has(c.id) || running.has(c.id) || !after.get(c.id).every(id => done.has(id))) continue
      if (running.size) log(`${c.id} starts beside ${[...running.keys()].join(', ')}`)
      running.set(c.id, runCycle(c, together).then(reason => ({ id: c.id, reason })))
    }
    if (!running.size) return stop
    const { id, reason } = await Promise.race(running.values())
    running.delete(id)
    done.add(id)
    if (reason && !stop) stop = reason
  }
}

const planned = lotIndex.closing && lotIndex.closing.level === LIGHT ? LIGHT : FULL
log(`closing planned ${planned}${lotIndex.closing && lotIndex.closing.reasons.length ? ` — ${short(lotIndex.closing.reasons.join(' ; '), 100)}` : ''}`)

{
  const stop = await runCycles(pending, Math.max(1, Math.min(3, lotIndex.parallel || 1)))
  if (stop) return await finish(BLOCKED, stop)
}

phase('Global green')
// Two agents (2026-10-20: one agent on the session model took 9 min 53 s, 4 min 50 s of it the repair;
// resolving, building, running and reading exits is mechanical): `suites run` on haiku runs what
// `cctoolkit suites-plan` resolves, `suites repair` only when a suite is red or a scope unresolved.
// The repair's first attempt runs on sonnet, its retry on the session model: of 52 repairs (2026-10-20 to
// 12-12), 27 changed no code (environment, a scope to choose) and 7 promoted a snapshot; 12 needed reasoning.
const closingCommand = `cctoolkit closing-level ${sheet} ${workFile} --record`
const planCommand = `cctoolkit suites-plan ${workFile} ${batch}${lock ? ' --lock' : ''}`

const runSuites = (suffix = '') => agent(
  [
    FRAME,
    '',
    'Global green, first pass: you run commands and report their exits. Never edit a file, never diagnose, never fix, never read a test or production file.',
    `First call: \`${planCommand}\`. It prints one JSON object: \`build\`, \`suites\` (each with its \`run\` line, \`scope\` and \`output\`), \`unresolved\`, \`notRun\`. Copy each line literally, never rebuild nor \`eval\` one.`,
    'Then `build.run` alone (skip it when empty, `build.exit` 0). Exit not 0 → stop there: `build` = its exit and output, `suites` empty.',
    'Then every `suites[].run` line in a single message, one Bash call each.',
    'Each suite: `exit` read off its `exit=` line, `count` = the total the tail prints (0 when none), `name`, `scope`, `run` and `output` from the plan. `failed` = for a suite whose exit is not 0, the lines `cctoolkit suites-plan --failed <output>` prints, those calls in one message; empty on exit 0.',
    '`unresolved` and `notRun` = the plan\'s, verbatim.',
    `Build exit 0, every suite exit 0 and \`unresolved\` empty → last call: \`${closingCommand}\`; \`closing\` = the JSON line it printed, verbatim. Otherwise no closing call, \`closing\` empty.`,
  ].join('\n') + suffix,
  { schema: SUITES_RUN, phase: 'Global green', label: 'suites run', model: 'haiku', effort: 'low' },
).catch(() => null)

const ranGreen = r => !!r && r.build.exit === 0 && r.suites.length > 0 && r.suites.every(s => s.exit === 0) && !r.unresolved.length
const asSuites = r => ({ green: true, suites: r.suites.map(({ name, exit, scope, count }) => ({ name, exit, scope, count })), fixes: [], testEdits: [], closing: r.closing || '' })

function repairPrompt(ran) {
  const red = ran ? ran.suites.filter(s => s.exit !== 0) : []
  return [
    FRAME,
    '',
    ran
      ? 'Global green repair of the batch. A first pass ran the suites below: start from their output files, never rerun a suite before you have fixed something.'
      : `Global green repair of the batch. No first pass reached a result: first call \`${planCommand}\` and run its \`build.run\` line, then every \`suites[].run\` line in one message, each copied literally.`,
    ran && ran.build.exit !== 0 ? `Build: exit ${ran.build.exit}, output \`${ran.build.output}\`. No suite ran.` : '',
    ...red.map(s => `- ${s.name} — exit ${s.exit}, scope ${s.scope}, output \`${s.output}\`${s.failed.length ? `, failed: ${s.failed.join(', ')}` : ''}`),
    ran && ran.unresolved.length ? `Scope left to you, per \`<kit>/skills/implement-tdd/references/test-scope.md\` §2-3 (Runner for the command and filter): ${ran.unresolved.map(u => `${u.name} — ${u.why}`).join(' ; ')}.` : '',
    'Red → fix production code until green; never weaken nor remove a test to pass.',
    `Never write under the test roots (\`layout.tests.roots\`), save two cases, each listed in \`testEdits\` (test-scope.md §6): \`${SNAPSHOT_PROMOTED}\` — an approved snapshot promoted from its received file only when the difference follows directly from a decision of the sheet, \`why\` quoting that sheet line; \`${TEST_DOUBLE}\` — a shared double under \`layout.tests.shared\` only when a value the batch adds requires it (a constant, a permission), \`why\` naming that value. Any other test write — a test, a fixture, a double outside the shared roots, a snapshot no sheet line decides — is not yours: \`green\` false, \`diagnostic\` \`BLOCKED — <test> — <why>\`. A test file an earlier attempt wrote outside these two is listed \`${TEST_CODE}\`.`,
    'Once fixed: rerun each red suite once, filtered to its failing classes (the runner filter of test-scope.md Runner), in one message; then once, in one message, every suite of the first pass with its `run` line verbatim, and the unresolved ones with the scope you chose. Return each suite of that last run with its exit, scope and test count; `green` = all exit 0.',
    '`fixes` = one line per production change, `testEdits` = every file you wrote under the test roots, empty when none.',
    'Never call `cctoolkit closing-level`: the run records it once it has read the test tree.',
  ].filter(l => l !== '').join('\n')
}

// Reads the test tree the repair left and records the closing level: never the repair's own report.
const readTests = () => agent(
  [
    FRAME,
    '',
    `Two calls in a single message, nothing else: \`${planCommand} --tests-changed\` and \`${closingCommand}\`.`,
    '`read` = the first exited 0, `changed` = the `changed` array it printed, verbatim (empty when it failed); `closing` = the JSON line the second printed, verbatim.',
  ].join('\n'),
  { schema: TESTS_CHANGED, phase: 'Global green', label: 'suites tests', model: 'haiku', effort: 'low' },
).catch(() => null)

async function globalGreen() {
  let ran = await runSuites()
  if (!ran) ran = await runSuites('\n\nA previous attempt ended without structured output: run the plan again, then return the report at once.')
  if (ranGreen(ran)) return { result: asSuites(ran), reason: null }
  log(`global green: ${ran ? `${ran.build.exit ? 'build red' : ran.suites.filter(s => s.exit).map(s => s.name).concat(ran.unresolved.map(u => `${u.name} unresolved`)).join(', ') || 'no suite run'}` : 'first pass without result'} — repair`)
  const declared = []
  let attempts = 0
  const repair = async (suffix, options) => {
    const first = attempts++ === 0 ? { model: 'sonnet' } : {}
    const r = await agent(repairPrompt(ran) + suffix, { schema: SUITES, phase: 'Global green', label: 'suites repair', ...first, ...options })
    for (const e of (r && r.testEdits) || []) if (!declared.some(d => d.path === e.path)) declared.push(e)
    if (!r || !r.green) return r
    const tree = await readTests()
    return { ...r, testEdits: [...declared], closing: tree ? tree.closing || '' : '', tree }
  }
  return withRetry('Global green', repair, x => (
    !x ? 'suites agent without result'
      : !x.green ? (/^BLOCKED/.test(x.diagnostic || '') ? x.diagnostic : `global green not reached — ${x.diagnostic || ''}`)
      : testWrites(x.tree, x.testEdits)
  ))
}

const runGate = (suffix = '') => agent(
  [
    FRAME,
    '',
    'Another agent runs the global green suites at the same time: never build nor run tests, never touch production code under the source roots.',
    `Run \`cctoolkit pre-audit ${batch} ${sheet}\`. RED → fix what it lists per \`<kit>/skills/implement-tdd/references/closing.md\` §3 (handler \`CLAUDE.md\` row or trait, sheet line), then rerun; three rounds at most.`,
    'A `DEAD REFERENCE` is fixed in the handler table only: add the row from the draft the pre-audit prints, reworded as a rule. Never retarget, rename nor delete an `RM` trait, never edit a test file to turn the gate green.',
    'Run the pre-audit in the foreground: it takes seconds, never poll a background output.',
    'A sheet line is never added to cover a rule of the repo tests rule (`.claude/rules/tests.md`: a test calling an aggregate directly, a hand-written registry count): such a test goes into `failures`.',
    '`ok` = pre-audit run, `files` = files written, `preauditGreen` = last pre-audit exit 0, `failures` = its remaining failures.',
  ].join('\n') + suffix,
  { schema: CLOSING, phase: 'Closing', label: 'pre-audit', model: 'sonnet', effort: 'low' },
).catch(() => null)

const [{ result: suites, reason: greenStop }, { result: gated }] = await Promise.all([
  globalGreen(),
  // One pass, its own three rounds inside: what it leaves red goes to the audit, never a rerun.
  runGate().then(result => ({ result })),
])
history.suites = suites
history.gate = gated
// Every test file the repair wrote goes to the user's review and to the audit, as a point to check.
for (const e of (suites && suites.testEdits) || []) toReview('Global green', `test file written to reach green, ${e.kind}: ${e.path}`, e.why, helperOnly(e.path))
const testEditsToCheck = () => (history.suites && history.suites.testEdits && history.suites.testEdits.length
  ? `Test files the global green repair wrote, each a point to verify: a promoted snapshot against the sheet line its \`why\` quotes, a shared double against the value of the batch it names; anything else, or a reason that does not hold, is a Test gap (test-scope.md §6): ${history.suites.testEdits.map(e => `\`${e.path}\` (${e.kind}) — ${e.why}`).join(' ; ')}.`
  : '')
if (suites && suites.green && 'tree' in suites && !(suites.tree && suites.tree.read)) toReview('Global green', 'test tree not read after the repair: its writes under the test roots are unchecked')
if (!suites || !suites.green || greenStop) return await finish(BLOCKED, greenStop && greenStop.startsWith('global green') ? greenStop : `global green not reached — ${greenStop || (suites ? suites.diagnostic || '' : 'agent without result')}`)

// The level the diff earns decides the closing, whatever the plan said; unread, the closing is full.
function closingOf(text) {
  try {
    const c = JSON.parse(String(text || '').trim())
    if (c && (c.level === FULL || c.level === LIGHT) && Array.isArray(c.reasons)) return { review: true, reviewWhy: '', ...c }
  } catch (e) { /* unread */ }
  return null
}
history.closing = closingOf(suites.closing) || { level: FULL, reasons: ['closing level unread — full by default'], review: true, reviewWhy: '' }
const light = history.closing.level === LIGHT
log(`closing ${history.closing.level}${history.closing.reasons.length ? ` — ${short(history.closing.reasons.join(' ; '), 100)}` : ''}`)
if (!gated || !gated.ok) toReview('Closing', `pre-audit not run, the audit judges it: ${gated ? gated.diagnostic || '' : 'agent without result'}`, '', true)
else if (!gated.preauditGreen) toReview('Closing', `pre-audit RED, the audit judges it: ${gated.failures.join(' ; ')}`, '', true)
const gateToCheck = () => (!gated || !gated.ok
  ? `The pre-audit gate did not run (${gated ? gated.diagnostic || '' : 'agent without result'}): run \`cctoolkit pre-audit ${batch} ${sheet}\` once, each failure it lists is a gap of its axis.`
  : !gated.preauditGreen
    ? `Failures the pre-audit gate left after its rounds, each a gap of its axis unless the code shows it settled: ${gated.failures.join(' ; ')}.`
    : '')

const capture = `<tmp>/audit-${batch}.txt`
const greenSuites = (history.suites?.suites ?? []).filter(x => x.exit === 0).map(x => x.name)
const captureCommand = `cctoolkit audit-capture ${batch} ${sheet} "$(${tmpCommand})/audit-${batch}.txt" --base ${workFile}${greenSuites.length ? ` --suites-green ${greenSuites.join(',')}` : ''}`

// A full closing is audited by two auditors in parallel, one per group of axes, on one shared capture
// (2026-10-14: a 27-cycle batch, a 5584-line diff, one auditor out of turns after 5.6 min, its retry
// 13.6 min; the split then applied from 12 cycles, now every full closing: the wall time is the slower half).
// Both read the whole capture: its mechanical section and its diff hold what the other group's traces need
// (the plan auditor traces a hunk to an RM/CU from the capture, never from the code auditor's findings).
const PARTS = [
  { key: 'code', scope: 'Audit only the code axes of §2 — Correctness, Reuse, Simplification, Cost, Placement, Comments — over the production hunks of the diff. Coverage (§1.2), the Test, Plan and Scope axes and the validations (§3) belong to a second auditor running beside you: leave them out, `validations` empty. Rows of the capture\'s `## Mechanical audit` section belong to the axis they name: take those of the code axes only.' },
  { key: 'plan', scope: 'Audit only §1 (scope, id coverage, every hunk traced to an RM/CU or step) and the Test, Plan and Scope axes of §2, TDD evidence included, then the validations (§3). The code axes (Correctness, Reuse, Simplification, Cost, Placement, Comments) belong to a second auditor running beside you: read a production hunk only to trace it. Rows of the capture\'s `## Mechanical audit` section: take those of your axes only.' },
]

const notesOf = key => `<tmp>/audit-${batch}.${key}.notes.md`

// Cost lines a GREEN reported flagged: never a rejection, the audit judges each on the Cost axis.
const costsToCheck = () => {
  const flagged = history.cycles.filter(c => costFlagged(c.green))
  return flagged.length
    ? `\`Cost\` lines a GREEN reported flagged, each judged on the Cost axis (a flagged call this batch wrote in a loop or over an unbounded input is a gap; one already there, or bounded by an input the sheet fixes, is not): ${flagged.map(c => `${short(c.behaviour, 60)} — ${c.green.cost}`).join(' ; ')}.`
    : ''
}

function audit(retry, again = false, part = null, captured = false) {
  const notes = notesOf(part ? part.key : retry ? 'resume' : 'all')
  const previous = retry
    ? [
        '',
        'Mode `resume`, after the fix of a Blocking on Correctness. Gap table of the previous verdict:',
        retry.verdict.gaps.map(e => `| ${e.severity} | ${e.axis} | ${e.gap} | ${e.evidence} | ${e.closure} | ${e.fix} |`).join('\n'),
        retry.fix.objections.length ? `Objections of the fix, gaps left as they were, judge each: ${retry.fix.objections.join(' ; ')}.` : '',
        `Files the fix declared: ${list(retry.fix.files)} — diff from: \`git diff -- <these files>\`. Read only these files and that diff: a finding whose evidence lies outside them was not touched by the fix.`,
        retry.fix.extensions && retry.fix.extensions.length ? `Files the fix declared beyond the findings, with why — judge each: a reason a finding's closure required holds; otherwise Scope Major: ${retry.fix.extensions.map(x => `\`${x.file}\` — ${x.why}`).join(' ; ')}.` : '',
        `Validations the fix reran: ${list(retry.fix.validations)}.`,
      ].join('\n')
    : ''
  const alreadyRun = retry
    ? '\nThe fix changed code after the global green and ran only filtered tests: run once, in a single message, the suites `<kit>/skills/implement-tdd/references/test-scope.md` requires for the whole batch diff.'
    : part && part.key === 'code'
      ? ''
      : [
          '',
          'Suites the global green ran after the last production change, the pre-audit gate touched no production code since: read these exit codes, never rerun them (verify-ddd-tdd §3); a guard refuses the rerun. A scope you judge too narrow is a Test gap carrying the filtered command, the fix runs it; run only a suite missing here.',
          history.suites.suites.map(x => `- ${x.name} — exit ${x.exit}, scope ${x.scope}, ${x.count} tests`).join('\n'),
        ].join('\n')
  return agent(
    [
      FRAME,
      '',
      `Read \`<kit>/skills/verify-ddd-tdd/SKILL.md\` and follow it as if the skill were invoked with the argument \`batch ${batch}${retry ? ' resume' : ''}\`, fast mode.`,
      retry || again || captured
        ? `Capture: \`${capture}\` (to read, already written: never rerun it), ${TMP}. Section ${batch} of the sheet: \`${sheet}\`.`
        : `First run \`${captureCommand}\`, then read the capture \`${capture}\`, ${TMP}. Section ${batch} of the sheet: \`${sheet}\`.`,
      part ? part.scope : '',
      again
        ? `A previous attempt ended without structured output, most likely out of turns: the capture is written, never rerun it nor a suite it already holds. Read \`${notes}\` first: the findings and validations that attempt settled, never re-establish them; finish what they leave uncovered, then return the verdict at once.`
        : `Notes: \`${notes}\`. Empty it first (\`: > <path>\`), then append each finding the moment you settle it, one line \`severity | axis | gap | evidence | closure | fix\`, and each validation read or run. Your turns are bounded: these notes are what a second attempt starts from.`,
      'Search with `git grep -n -e <pattern> -- <paths>`, never a recursive grep; every command in the foreground.',
      alreadyRun,
      history.toReview.length ? `Decisions the run took without the user, each listed for the user review after the plan — never a \`Plan\` gap for being absent from the sheet: ${history.toReview.map(x => `${x.step}: ${x.text}`).join(' ; ')}` : '',
      part && part.key === 'code' ? '' : testEditsToCheck(),
      part && part.key === 'plan' ? '' : costsToCheck(),
      part && part.key === 'code' ? '' : gateToCheck(),
      previous,
      '',
      'Structured output: `block` = the markdown verdict block verbatim (fixed format of the skill), `gaps` = its Blocking/Major rows,',
      '`minors` = its minors one line each, `validations` = its Validations lines, `hypotheses` = the Hn.',
    ].join('\n'),
    { agentType: 'cctoolkit:ddd-tdd-auditor', schema: VERDICT, phase: 'Audit', label: `${retry ? 'audit retry' : 'audit'}${part ? ` ${part.key}` : ''}${again ? ' again' : ''}` },
  ).catch(() => null)
}

async function audited(retry, part = null, captured = false) {
  const verdict = await audit(retry, false, part, captured)
  if (verdict) return verdict
  log(`audit${part ? ` ${part.key}` : ''} without result — one more attempt on the same capture`)
  return audit(retry, true, part, captured)
}

function merged(verdicts) {
  return {
    verdict: verdicts.some(v => v.verdict === GAPS) ? GAPS : verdicts[0].verdict,
    gaps: verdicts.flatMap(v => v.gaps),
    minors: verdicts.flatMap(v => v.minors),
    validations: verdicts.flatMap(v => v.validations),
    hypotheses: verdicts.flatMap(v => v.hypotheses),
    block: verdicts.map(v => v.block).join('\n\n'),
  }
}

async function firstAudit() {
  const captured = await agent(
    [FRAME, '', `Run \`${captureCommand}\` in the foreground, ${TMP}. Read nothing else. \`ok\` = exit 0, \`detail\` = on failure, its last 6 lines.`].join('\n'),
    { schema: OK, phase: 'Audit', label: 'capture', model: 'haiku', effort: 'low' },
  ).catch(() => null)
  if (!captured || !captured.ok) {
    log(`capture failed${captured ? ` — ${captured.detail || ''}` : ''}: one auditor captures and audits alone`)
    return audited(null)
  }
  const parts = await parallel(PARTS.map(part => () => audited(null, part, true)))
  if (parts.some(v => !v)) return null
  return merged(parts)
}

function auditPending() {
  history.audit = AUDIT_PENDING
  toReview('Audit', `audit of batch ${batch} without result after two attempts: ${AUDIT_PENDING} (\`/verify-ddd-tdd batch ${batch}\`)`)
}

// One line per cycle for the fix brief: its id, its behaviour, the files its RED and GREEN reported.
function cycleFiles() {
  return (lotIndex?.cycles ?? []).map(c => {
    const t = history.cycles.find(x => x.behaviour === c.behaviour)
    const files = [...new Set([...(t?.red?.tests ?? []), ...(t?.red?.stubs ?? []), ...(t?.green?.production ?? []), ...(t?.red?.pendingRipple ?? [])].map(relative).filter(Boolean))]
    return `- ${c.id} — ${short(c.behaviour, 60)} — ${list(files)}`
  })
}

// Security pass of every closing, light or full: one sonnet agent (agents/security-reviewer.md, the prompt the
// run-plan end-of-plan pass uses too) reads the batch diff beside the auditors, so it adds no wall time. Its
// findings go to the user's review like run-plan's, never to the fix agent: the fix runs without a second
// review of a security change, and a finding of a pass that reads the diff only is a lead to validate.
const SECURITY = obj({ findings: arr(obj({ severity: { type: 'string', enum: ['Blocking', 'Major'] }, finding: str, evidence: str, fix: str })) })
const securityDiff = `<tmp>/security-${batch}.diff`

const securityPass = () => agent(
  [
    FRAME,
    '',
    `Security pass of batch ${batch}, run beside the audit. The diff: one call, \`mkdir -p "$(${tmpCommand})" && cctoolkit batch-baseline diff ${workFile} ${batch} --code > "$(${tmpCommand})/security-${batch}.diff"\`, then read \`${securityDiff}\` (${TMP}). That diff is all you review; the suites are green, never build nor run one.`,
    'Return the findings through the structured output.',
  ].join('\n'),
  { agentType: 'cctoolkit:security-reviewer', schema: SECURITY, phase: 'Audit', label: 'security', model: 'sonnet', effort: 'medium' },
).catch(() => null)

// Started with the audit, settled before the batch ends (every finish below waits for it).
let securityRun = null
const securitySettled = async () => {
  const r = await securityRun
  if (!r) toReview('Security', 'security pass without result: `/verify-ddd-tdd diff --axes Security` on the batch diff')
  for (const f of r ? r.findings : []) toReview('Security', `${f.severity} — ${f.finding}`, `${f.evidence} ; proposed fix: ${f.fix}`)
  securityRun = Promise.resolve({ findings: [] })
}

// One fix of the verdict's Blocking and Major gaps. `reaudit`: a second review follows (a Blocking on
// Correctness), so the fix runs filtered tests only; otherwise it reruns the global green's suites itself.
function fixGaps(verdict, diff, reaudit) {
  return agent(
    [
      FRAME,
      '',
      'Fix the Blocking and Major gaps of the verdict below, per `<kit>/skills/implement-tdd/references/closing.md` §3 (verdict GAPS).',
      'Each gap is closed when its `Closure` holds; `Expected fix` is one way there, not an order.',
      'Touch only the files a finding cites as evidence and their tests; a file beyond them goes in `extensions` with the closure that required it.',
      'Apply every gap. One whose closure would do named harm — a behaviour it breaks, an invariant it violates, a cost it adds — is left as is, one line in `objections` with that harm; the user reviews it. "Complex", "out of scope", "not needed" are no harm: apply the gap.',
      'A fix that adds a rule or a branch goes through a red test first.',
      `The batch diff is already gathered in \`${diff}\` (${TMP}): read the hunks a gap cites there, open only the files its \`Evidence\` names, never \`git diff\` the batch again.`,
      `The sheet already holds the analysis of each cycle: for the cycle owning a file a gap cites, \`cctoolkit sheet-cycles ${sheet} --cycle <id> --green\` prints its production, signature ripple (each file with the call it needs), elements and invariants — read that, never re-derive it from the handlers. Cycles and the files each wrote:`,
      ...cycleFiles(),
      'Change code with Edit and Write only: never a script that rewrites files through Bash (python, sed, a heredoc), never a `/tmp` path. Bash builds, runs tests and reads.',
      reaudit
        ? 'Run only the filtered tests of the classes you touch (filtered command of `<kit>/skills/implement-tdd/references/test-scope.md`), never a whole suite: the review that follows reruns the suites. Return them with exit and scope.'
        : `No review follows this fix: once fixed, run in one message the suites the global green ran, same scope (\`<kit>/skills/implement-tdd/references/test-scope.md\`): ${history.suites.suites.map(x => `${x.name} (${x.scope})`).join(', ')}. Red → fix production, never a test. Return them with exit and scope.`,
      '',
      verdict.block,
    ].filter(l => l !== '').join('\n'),
    { schema: FIX, phase: 'Audit', label: 'fix', model: 'sonnet' },
  ).catch(() => null)
}

const wrongProduction = v => v.gaps.some(g => g.severity === 'Blocking' && /correct/i.test(g.axis))

// Light closing: one review of the batch diff on the Correctness and Scope axes, no capture.
const lightDiff = `<tmp>/light-${batch}.diff`

function lightReview(retry, again = false) {
  const notes = notesOf(retry ? 'light-resume' : 'light')
  return agent(
    [
      FRAME,
      '',
      `Light review of batch ${batch} (closing level light: ${history.closing.reasons.length ? history.closing.reasons.join(' ; ') : 'no file on authorisation, migration or public contract'}). Two axes only, Correctness and Scope.`,
      `Follow \`<kit>/skills/verify-ddd-tdd/SKILL.md\` in mode \`diff --axes Correctness,Scope\`: read its § Modes, then only what the Diff mode names. Intent = the batch's cycles below; the diff is handed below. No validation run — the suites are green (${history.suites.suites.map(x => `${x.name} exit ${x.exit}, ${x.scope}`).join('; ')}).`,
      retry
        ? `Mode resume: the Blocking gaps below were fixed. Read only the files the fix declared — ${list(retry.fix.files)}, diff from \`git diff -- <these files>\` — and judge each gap closed or not, plus Scope on those files. Gaps:\n${retry.verdict.gaps.filter(g => g.severity !== 'Minor').map(e => `| ${e.severity} | ${e.axis} | ${e.gap} | ${e.evidence} | ${e.closure} | ${e.fix} |`).join('\n')}`
        : `The diff: ${again ? `already in \`${lightDiff}\`, never rerun it` : `one call, \`mkdir -p "$(${tmpCommand})" && cctoolkit batch-baseline diff ${workFile} ${batch} --code > "$(${tmpCommand})/light-${batch}.diff"\`, then read \`${lightDiff}\``} (${TMP}). Walk it hunk by hunk: tie each to a cycle's behaviour or a step of \`${sheet}\`, judge Correctness on the production hunks. A cycle's contract: \`cctoolkit sheet-cycles ${sheet} --cycle <id> --green\`. Cycles and the files each wrote:`,
      ...(retry ? [] : cycleFiles()),
      again ? `A previous attempt ended without structured output: read \`${notes}\` first, never re-establish what it settled.` : `Notes: \`${notes}\`. Empty it first (\`: > <path>\`), then append each finding the moment you settle it, one line \`severity | axis | gap | evidence | closure | fix\`.`,
      'Search with `git grep -n -e <pattern> -- <paths>`, never a recursive grep; every command in the foreground.',
      history.toReview.length ? `Decisions the run took without the user, listed for the user review — never a gap for being absent from the sheet: ${history.toReview.map(x => `${x.step}: ${x.text}`).join(' ; ')}` : '',
      testEditsToCheck(),
      gateToCheck(),
      '',
      'Structured output: `block` = the markdown verdict block (fixed format of the skill), `gaps` = its Blocking/Major rows, `minors` = its minors, `validations` = empty, `hypotheses` = the Hn.',
    ].filter(l => l !== '').join('\n'),
    { agentType: 'cctoolkit:ddd-tdd-auditor', schema: VERDICT, phase: 'Audit', label: `review light${retry ? ' retry' : ''}${again ? ' again' : ''}` },
  ).catch(() => null)
}

async function reviewedLight(retry) {
  const verdict = await lightReview(retry)
  if (verdict) return verdict
  log('light review without result — one more attempt')
  return lightReview(retry, true)
}

// `fixed`: a gap the fix closed without a second review stays to validate when Blocking, the others are logged.
const toValidate = (gaps, why, fixed = false) => {
  for (const g of gaps.filter(g => g.severity !== 'Minor')) toReview('Audit', `${g.severity} — ${g.axis} — ${g.gap}`, `${g.evidence} ; ${why(g)}`, fixed && g.severity !== 'Blocking')
}

// One audit pass: the audit (full) or the light review, one fix when GAPS, a second review only after a
// Blocking on Correctness — still one after it, the batch ends GAPS. Every other gap fixed goes to review.
phase('Audit')
securityRun = securityPass()
let verdict = light ? await reviewedLight(null) : await firstAudit()
if (!verdict) auditPending()
else {
  history.verdicts.push(verdict)
  if (verdict.verdict === GAPS) {
    const reaudit = wrongProduction(verdict)
    const fix = await fixGaps(verdict, light ? lightDiff : capture, reaudit)
    if (fix) {
      history.fixes.push(fix)
      for (const o of fix.objections) toReview('Audit', `fix objection, gap left as it was: ${o}`)
    }
    if (!fix) {
      history.audit = GAPS_CARRIED
      toValidate(verdict.gaps, g => `not fixed (fix agent without result) ; proposed fix: ${g.fix}`)
    } else if (!reaudit) {
      history.audit = GAPS_CARRIED
      toValidate(verdict.gaps, () => `fixed without a second review: ${fix.fixed.join('; ')}`, true)
    } else {
      const retry = { verdict, fix }
      const next = light ? await reviewedLight(retry) : await audited(retry)
      if (!next) auditPending()
      else {
        verdict = next
        history.verdicts.push(verdict)
        if (verdict.verdict === GAPS) {
          if (wrongProduction(verdict)) return (await securitySettled(), await finish(GAPS, 'Blocking on the Correctness axis after the fix: production is wrong', verdict))
          history.audit = GAPS_CARRIED
          toValidate(verdict.gaps, g => `proposed fix: ${g.fix}`)
        }
      }
    }
  }
}

await securitySettled()
return await finish(DONE, '—', verdict)
