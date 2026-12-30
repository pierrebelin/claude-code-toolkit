// Whole run-lot body driven by schema-shaped fake agents: a sheet with a valid `## Cycles` block runs no
// design, a sheet without it runs the design once, a resumed cycle carrying `green` is not redone, an
// unreachable method is listed for review instead of retried, the audit is handed the run's decisions,
// the next sheet is never reviewed, amended nor designed by this batch; past 12 cycles one capture
// feeds two auditors in parallel, the green suites marked for the rerun guard. No agent is ever an arbiter,
// a question or a wait, and every cycle is one tdd-cycle agent.
// retry: C1's RED is rejected twice — a retry carrying the reason, a read-only diagnosis, then a last attempt on
// opus handed that diagnosis, which passes. stop: C1's RED is rejected three times — the batch stops BLOCKED.
// dag: run.parallelCycles 2 — a cycle starts once every earlier cycle it meets is done (a file written by both,
// or one it reads bounded written by an earlier wave), never more than two at once, no barrier between waves. guardout: the guard C2 stays red — left
// out, listed to validate, the batch goes on. greenretry: C1's GREEN is rejected — the retry re-arms the
// accepted RED and writes the GREEN only. resumered: C1 saved with its RED only — one agent re-arms it.
// resumenotable, resumeempty: C1 saved with a RED whose table is absent, or empty for no reason — its RED runs again.
// triage: a fixture changed at GREEN, a plain decision and Majors the fix closed go to `## Decided alone`; a snapshot
// changed and a `visible:` decision stay under `## To validate`; an `irreversible:` one too, and heads the report
// under `## Irreversible choices`.
// testsdiff: a GREEN changed a test, took a decision and reported a flagged cost — each to validate, the
// cost handed to the audit, never a rejection.
// ripple: an ALREADY_GREEN leaving ripple files out of the batch diff still writes its GREEN on them.
// fullgaps: the audit finds Majors — one fix rerunning the suites, no second audit, each gap to validate.
// fullblock: a Blocking on Correctness — the fix, then a second audit on its declared files. wrong: the
// Blocking stays after the fix — STATUS GAPS. gatered: the pre-audit stays red — one pass, its failures to the audit.
// light: the block plans a light closing, the diff confirms it: one light review, its Majors fixed without a
// second review. lightblock: the light review finds a
// Blocking on Correctness — a second light review on the fix's files.
// shortindex: the resume agent relays the index without its cycles — read again alone, both cycles run;
// shortindex2: the second copy is short too — BLOCKED, nothing run.
// asideconflict: the work of a batch set aside does not merge back — the batch starts over, listed to validate.
// asidesheet: the sheet's `## Cycles` block changed since the batch was set aside — the work is not put back, listed to validate.
// deferred: the declaratives step kept a moved file and deferred its deletion to C1's ripple — listed to validate, the
// index read again before the first cycle.
// root: the batch runs in a worktree of its own beside another — every agent is handed it and the prefix of its Bash
// calls, the work file stays in the session's run folder, the suites run under the build lock.
// pin: the batch consumes another repository's batch as a package (run-plan's `packages`) — one haiku agent points it at
// the prerelease right after the snapshot, before the first cycle, through `commands.usePackage` run literally and
// `batch-package note`; the files it changed listed to switch back. pinfail: the pin fails — BLOCKED, no cycle run.
// Global green: a green first pass is one haiku agent; snapshot: a red suite → repair (default model), its promoted
// snapshot read off the tree, declared, listed for review and handed to the audit; undeclared: a write under the test
// roots without a `testEdits` entry is rejected, the retry declares it; blocked: a `test-code` write is a BLOCKED,
// retried once, then the batch stops.
// Usage: node run-lot-flow.js <run-lot.js> block|nodesign|resume|split|retry|stop|guardout|greenretry|resumered|testsdiff|ripple|fullgaps|fullblock|wrong|gatered|light|lightblock|shortindex|shortindex2|snapshot|undeclared|blocked|root|triage
const fs = require('fs')
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/^export const meta/m, 'const meta')
const variant = process.argv[3] || 'block'
const labels = []
let audits = 0
let reviews = 0
const isLight = variant.startsWith('light')
const GAPV = { verdict: 'GAPS', gaps: [{ severity: 'Major', axis: 'Reuse', gap: 'Second type of the same shape', evidence: 'src/X.cs:3', closure: 'one type left', fix: 'rename' }, { severity: 'Major', axis: 'Scope', gap: 'Hunk outside the batch', evidence: 'src/Y.cs:1', closure: 'hunk gone', fix: 'revert' }], minors: [], validations: [], hypotheses: [], block: '## Verdict — GAPS' }
const WRONGV = { ...GAPV, gaps: [{ severity: 'Blocking', axis: 'Correctness', gap: 'Null owner', evidence: 'src/X.cs:3', closure: 'owner checked', fix: 'guard' }] }
// block, resumered: the resume state agent relays the kit, repo and commands, the index each cycle's `--red` contract —
// pasted into the cycle's prompt, which then looks none of them up. The other variants: the cycle runs them itself.
const PASTE = variant === 'block' || variant === 'resumered'
const ENV = { kit: '/kit', repo: '/repo', build: 'dotnet build x.sln', testFast: 'dotnet test {suite}' }
const cyc = (id, wave, b) => ({ id, wave, behaviour: b, rmcu: 'RM-01', steps: ['1. Step'], refactor: false, guard: false, methods: ['A.ShouldX_WhenY', 'A.ShouldDead_WhenZ'], decisions: '', ...(PASTE ? { redContract: `RM/CU: RM-01\nBehaviour: ${b}\nMethods: \`A.ShouldX_WhenY\`` } : {}) })
const idx = { ok: true, missing: false, errors: [], declaratives: variant === 'block' || variant === 'deferred' ? ['src/X.cs — mirrors Y'] : [], cycles: variant === 'split' ? Array.from({ length: 13 }, (_, i) => cyc(`C${i + 1}`, 1, `B${i + 1}`)) : [cyc('C1', 1, 'One'), cyc('C2', 2, 'Two')] }
if (variant === 'guardout') idx.cycles[1] = { ...idx.cycles[1], guard: true }
if (variant === 'dag') {
  const at = (c, files, reads = []) => ({ ...c, files, reads })
  idx.parallel = 2
  idx.cycles = [
    at(cyc('C1', 1, 'One'), ['src/A.cs']), at(cyc('C2', 1, 'Two'), ['src/B.cs']), at(cyc('C3', 2, 'Three'), ['src/C.cs']),
    at(cyc('C4', 2, 'Four'), ['src/A.cs']), at(cyc('C5', 2, 'Five'), ['src/D.cs'], ['src/B.cs']),
  ]
  idx.count = 5
}
// dag: how long each cycle agent takes (ms), the order they start and end in, how many at once.
const SPAN = { C1: 60, C2: 500, C3: 30, C4: 30, C5: 30 }
const sched = []
let live = 0
let most = 0
const DIAGNOSIS = { cause: 'the test asserts 204, RM-01 answers 201 — tests/A/ATests.cs:12', fix: 'assert 201, keep the handler' }
if (isLight) Object.assign(idx, { closing: { level: 'light', reasons: [], production: 3 }, cycles: idx.cycles.map((c, i) => ({ ...c, files: [`src/C${i}.cs`, `tests/C${i}Tests.cs`] })) })
const REDOK = { status: 'RED', exit: 1, command: 'x', tests: ['t.cs'], stubs: [], productionDiff: [], table: [{ test: 'A.ShouldX_WhenY', case: '' }], removed: [], unreachable: [{ method: 'A.ShouldDead_WhenZ', site: 'src/X.cs:3', why: 'never reached' }], expectedFailure: '' }
const GREENOK = { status: 'GREEN', exit: 0, command: 'x', production: ['src/X.cs'], testsDiff: [], cost: 'Cost: 0 read + 0 write outside loop; Infrastructure in loop or in-memory filter: none', independentOf: 'x', removed: '', flagged: '' }
const FLAGGED = 'Cost: 1 read + 0 write outside loop; Infrastructure in loop or in-memory filter: 1 — design to revisit'
const VALIDV = { verdict: 'VALID', gaps: [], minors: [], validations: [], hypotheses: [], block: '## Verdict — VALID' }
const RUNOK = { build: { exit: 0, output: '/tmp/build.txt' }, suites: [{ name: 'UnitTests', exit: 0, scope: 'whole suite', count: 1, run: 'x', output: '/tmp/test-UnitTests.txt', failed: [] }], unresolved: [], notRun: [], closing: '' }
// split: suites an agent named with spaces — one quoted argument of the capture, never cut by the shell.
const SPACED = ['cargo test', "front's lint"]
const GREENTRAP = ['snapshot', 'undeclared', 'blocked']
const SNAP = 'tests/C/BTests.Get.verified.txt'
const green = []
const attempts = {}
let repairs = 0

function cycleAgent(prompt, o, l) {
  const own = /^RED (\S+)/.exec(l)[1]
  const n = (attempts[own] = (attempts[own] || 0) + 1)
  const rearmed = prompt.includes('its RED was accepted earlier')
  if (o.agentType !== 'cctoolkit:tdd-cycle' || !prompt.includes("cctoolkit tdd-scope red <<'RED_JSON'") || !prompt.includes(`--cycle ${own} --red`)) console.log('WARN cycle agent without its type, checkpoint or RED contract:', l)
  if (!(variant === 'guardout' && own === 'C2') && !prompt.includes(`--cycle ${own} --green`)) console.log('WARN cycle agent without its GREEN contract:', l)
  if (!prompt.includes('`decisions`')) console.log('WARN cycle agent not told to decide an ambiguity itself:', l)
  const pasted = prompt.includes('Behaviour: ') && prompt.includes('Kit directory (`<kit>`): `/kit`') && prompt.includes('Build command: `dotnet build x.sln`') && prompt.includes('Fast test command: `dotnet test {suite}`') && prompt.includes('never run it again')
  const looksUp = /First calls?, (in one message: )?`cctoolkit sheet-cycles|first call, `cctoolkit sheet-cycles/.test(prompt)
  if (PASTE && (!pasted || looksUp)) console.log('WARN cycle prompt without its pasted RED contract, kit or commands:', l)
  if (!PASTE && (pasted || !looksUp)) console.log('WARN cycle without a relayed contract not told to run it:', l)
  if (n > 1 && !prompt.includes('Before anything else, one call: `cctoolkit run-work append')) console.log('WARN retry without its attempt line:', l)
  if ((n === 3) !== (o.model === 'opus')) console.log('WARN opus not on the last attempt only:', l, o.model || 'default')
  if (n === 3 && !prompt.includes('Why each earlier attempt was rejected')) console.log('WARN last attempt without the reasons:', l)
  if (n === 3 && !prompt.includes(`cause — ${DIAGNOSIS.cause} ; what to do differently — ${DIAGNOSIS.fix}`)) console.log('WARN last attempt without the diagnosis:', l)
  const shouldRearm = (variant === 'greenretry' && own === 'C1' && n === 2) || (variant === 'resumered' && own === 'C1')
  if (shouldRearm !== rearmed) console.log('WARN re-arm prompt', rearmed ? 'unexpected' : 'missing', l)
  if (rearmed && !prompt.includes(JSON.stringify(REDOK))) console.log('WARN re-armed RED not handed verbatim:', l)
  if (variant === 'ripple') {
    if (!prompt.includes('--pending todo/x/run/.work.jsonl')) console.log('WARN cycle without the pending command')
    const red = { ...REDOK, status: 'ALREADY_GREEN', exit: 0, unreachable: [], pendingRipple: own === 'C1' ? ['src/R.cs'] : [] }
    return own === 'C1' ? { red, green: GREENOK } : { red }
  }
  if (variant === 'retry' && own === 'C1' && n < 3) return { red: { ...REDOK, exit: 0 } }
  if (variant === 'stop' && own === 'C1') return { red: { ...REDOK, exit: 0 } }
  if (variant === 'guardout' && own === 'C2') return { red: { ...REDOK, unreachable: [] } }
  if (variant === 'greenretry' && own === 'C1' && n === 1) return { red: REDOK, green: { ...GREENOK, exit: 1 } }
  if (variant === 'triage' && own === 'C1') return { red: REDOK, green: { ...GREENOK, testsDiff: [{ path: 'tests/Core/DataBuilder/XBuilder.cs', why: 'compile ripple' }, { path: 'tests/U/X.verified.txt', why: 'message the contract gives' }] }, decisions: ['stub returns an empty list → hook refuses NotImplementedException', 'visible: refusal message → the ADR wording', 'irreversible: archived rows purged at migration → RM-03 keeps none'] }
  if (variant === 'testsdiff' && own === 'C1') return { red: REDOK, green: { ...GREENOK, cost: FLAGGED, testsDiff: [{ path: 'tests/A/ATests.cs', why: 'fixture built the wrong id' }] }, decisions: ['empty name → refused, RM-01 says so'] }
  return { red: REDOK, green: GREENOK }
}

const agent = async (prompt, o) => {
  labels.push(o.label)
  const l = o.label
  if (/^(arbiter|question|wait|round|verify)/.test(l) || o.phase === 'Question' || o.phase === 'Arbiter') console.log('WARN control agent launched:', l)
  if (variant === 'root' && !(prompt.includes('Batch worktree: `/w/F3`') && prompt.includes("`cd '/w/F3' && export CLAUDE_PROJECT_DIR='/w/F3' &&`"))) console.log('WARN agent without its worktree:', l)
  if (variant === 'root' && prompt.includes('Run work file:') && !prompt.includes('Run work file: /m/todo/x/run/.work.jsonl.')) console.log('WARN work file outside the session run folder:', l)
  if (variant === 'root' && l === 'suites run' && !prompt.includes('cctoolkit suites-plan /m/todo/x/run/.work.jsonl F3 --lock')) console.log('WARN suites run without the build lock')
  if (/^diagnose \S+$/.test(l)) {
    const own = l.split(' ')[1]
    if (!prompt.includes(`--cycle ${own} --red`) || !prompt.includes(`--cycle ${own} --green`) || !prompt.includes('write nothing') || o.model !== 'sonnet') console.log('WARN diagnosis without its contracts, read-only rule or model:', l)
    if (!prompt.includes('Rejections, in order: 1. ')) console.log('WARN diagnosis without the rejections:', l)
    return DIAGNOSIS
  }
  if (/^RED \S+ w\d+ .* \+GREEN( opus)?$/.test(l) && variant === 'dag') {
    const own = /^RED (\S+)/.exec(l)[1]
    sched.push(`+${own}`)
    most = Math.max(most, (live += 1))
    await new Promise(done => setTimeout(done, SPAN[own] || 1))
    live -= 1
    sched.push(`-${own}`)
    if (!prompt.includes('Other builds run beside this one')) console.log('WARN cycle beside others not told to take the build lock:', l)
    return cycleAgent(prompt, o, l)
  }
  if (/^RED \S+ w\d+ .* \+GREEN( opus)?$/.test(l)) return cycleAgent(prompt, o, l)
  if (o.phase === 'Global green') green.push(`${l} ${o.model || 'default'}`)
  if (isLight && l === 'suites run') {
    if (!prompt.includes('cctoolkit closing-level todo/x/X-PLAN-F3.md todo/x/run/.work.jsonl --record')) console.log('WARN suites without the closing level')
    return { ...RUNOK, closing: JSON.stringify({ level: 'light', reasons: [], production: 3 }) }
  }
  if (l === 'suites run') {
    if (!prompt.includes('cctoolkit suites-plan todo/x/run/.work.jsonl F3') || prompt.includes('test-scope.md')) console.log('WARN suites run not handed the plan, or left to read test-scope.md')
    if (variant === 'split') return { ...RUNOK, suites: SPACED.map(name => ({ ...RUNOK.suites[0], name })) }
    return GREENTRAP.includes(variant) ? { ...RUNOK, suites: [RUNOK.suites[0], { name: 'ContractTests', exit: 1, scope: 'whole suite', count: 40, run: 'x', output: '/tmp/test-ContractTests.txt', failed: ['BTests.Get'] }] } : RUNOK
  }
  if (l === 'suites repair') {
    repairs += 1
    if (!prompt.includes('/tmp/test-ContractTests.txt') || !prompt.includes('BTests.Get') || prompt.includes('closing-level todo')) console.log('WARN repair without the first pass failures, or told to record the closing')
    if (variant === 'undeclared' && repairs === 2 && !prompt.includes('without a `testEdits` entry: `tests/Core/MockX.cs`')) console.log('WARN undeclared write not handed to the retry')
    const edits = variant === 'snapshot' ? [{ path: SNAP, kind: 'snapshot-promoted', why: 'F3 sheet, Decisions line 2: Get answers 201' }]
      : variant === 'undeclared' && repairs === 2 ? [{ path: 'tests/Core/MockX.cs', kind: 'test-double', why: 'permission Products.Archive the batch adds' }]
      : variant === 'blocked' ? [{ path: 'tests/U/ATests.cs', kind: 'test-code', why: 'expectation updated' }]
      : []
    return { green: true, suites: [{ name: 'UnitTests', exit: 0, scope: 'whole suite', count: 1 }, { name: 'ContractTests', exit: 0, scope: 'whole suite', count: 40 }], fixes: ['src/X.cs: status 201'], testEdits: edits }
  }
  if (l === 'suites tests') {
    const changed = variant === 'snapshot' ? [{ path: SNAP, shared: false }] : variant === 'undeclared' ? [{ path: 'tests/Core/MockX.cs', shared: true }] : [{ path: 'tests/U/ATests.cs', shared: false }]
    return { read: true, changed, closing: '' }
  }
  if (isLight && l.startsWith('review light')) {
    reviews += 1
    if (!prompt.includes('Correctness and Scope')) console.log('WARN light review beyond its two axes')
    if (reviews === 1 && !prompt.includes('cctoolkit batch-baseline diff todo/x/run/.work.jsonl F3 --code')) console.log('WARN light review without the batch diff')
    if (reviews === 2 && !prompt.includes('Read only the files the fix declared — `src/X.cs`')) console.log('WARN second light review without the fix files')
    if (variant === 'light') return GAPV
    if (variant === 'lightblock' && reviews === 1) return WRONGV
    return VALIDV
  }
  if (isLight && (l.startsWith('audit') || l === 'capture')) console.log('WARN full audit step in a light closing:', l)
  if (l === 'fix') {
    const reaudit = ['lightblock', 'fullblock', 'wrong'].includes(variant)
    if (isLight && !prompt.includes('light-F3.diff')) console.log('WARN fix without the light diff')
    if (!isLight && !prompt.includes('<tmp>/audit-F3.txt')) console.log('WARN fix without the capture')
    if (reaudit === prompt.includes('No review follows this fix')) console.log('WARN fix suites rerun not matching the second review')
    if (prompt.includes('contested')) console.log('WARN fix asked to contest')
    return { fixed: ['x'], files: ['src/X.cs'], validations: [], objections: variant === 'fullgaps' ? ['Hunk outside the batch — harm: drops the audit log'] : [], extensions: [] }
  }
  if (l === 'package pin') {
    if (!['pin', 'pinfail'].includes(variant)) console.log('WARN package pin without packages')
    if (labels.indexOf('resume state') < 0 || labels.indexOf('resume state') > labels.indexOf('package pin')) console.log('WARN package pin before the snapshot')
    if (!prompt.includes("cctoolkit config command usePackage --version 1.4.1-kit.202611271000.1 --feed '/feed'") || !prompt.includes('never through `eval`')) console.log('WARN package pin not through commands.usePackage run literally')
    if (!prompt.includes("cctoolkit batch-package note todo/x/X-PLAN-F3.md --work todo/x/run/.work.jsonl --batch F3 --from F1 --version 1.4.1-kit.202611271000.1 --feed '/feed'")) console.log('WARN package pin not noted in the sheet')
    return variant === 'pinfail' ? { ok: false, files: [], detail: 'use=1 refused: no tracked .props, .targets or project file defines <AcmeSharedVersion>' } : { ok: true, files: ['Directory.Packages.props', 'nuget.config'], detail: '' }
  }
  if (l === 'resume state' && !prompt.includes('cctoolkit batch-baseline snapshot todo/x/run/.work.jsonl F3')) console.log('WARN no batch snapshot')
  if (l === 'resume state' && !prompt.includes('--states todo/x/run/.work.jsonl')) console.log('WARN saved states not read through sheet-cycles --states')
  if (l === 'resume state' && !/batch-baseline resume \S+\.work\.jsonl F3 --sheet \S+-F3\.md; cctoolkit batch-baseline snapshot /.test(prompt)) console.log('WARN work set aside not put back before the snapshot, or without the sheet')
  if (l === 'resume state') {
    const saved = variant === 'resume' ? [{ behaviour: 'One', rmcu: 'RM-01', steps: [], red: { ...REDOK, unreachable: [] }, green: { status: 'GREEN', exit: 0 } }]
      : variant === 'resumenotable' ? [{ behaviour: 'One', rmcu: 'RM-01', steps: [], red: { status: 'RED', tests: ['t.cs'], exit: 1 }, green: { status: 'GREEN', exit: 0 } }]
      : variant === 'resumeempty' ? [{ behaviour: 'One', rmcu: 'RM-01', steps: [], red: { ...REDOK, table: [], unreachable: [] }, green: { status: 'GREEN', exit: 0 } }]
      : variant === 'resumered' ? [{ behaviour: 'One', rmcu: 'RM-01', steps: [], red: REDOK }]
      : []
    return { ...(PASTE ? ENV : {}), cycles: saved, index: variant === 'nodesign' ? { ok: false, missing: true, errors: ['no block'], declaratives: [], cycles: [] } : variant.startsWith('shortindex') ? { ...idx, count: 2, cycles: [] } : idx, ...(variant === 'asidesheet' ? { resume: 'resume: sheet changed since set aside (## Cycles) — work not put back, batch starts over; partial work: /p.patch' } : {}), ...(variant === 'asideconflict' ? { resume: 'resume: conflict on src/X.cs — batch starts over, its saved cycles dropped; partial work: /p.patch' } : {}) }
  }
  if (l.startsWith('index')) return variant === 'shortindex2' ? { ...idx, count: 2, cycles: idx.cycles.slice(1) } : variant === 'shortindex' ? { ...idx, count: 2 } : idx
  if (l === 'declaratives') { if (!prompt.includes('`cctoolkit config command build` prints it') || prompt.includes('test-scope.md')) console.log('WARN declaratives without the build command, or sent to test-scope.md'); if (!prompt.includes('batch-baseline put-back') || !prompt.includes('deferred')) console.log('WARN declaratives without the deferred move repair'); return variant === 'deferred' ? { ok: true, deferred: [{ path: 'src/Old.cs', cycle: 'C1' }] } : { ok: true } }
  if (l === 'pre-audit') return variant === 'gatered' ? { ok: true, files: [], preauditGreen: false, failures: ['DEAD REFERENCE RM-09'] } : { ok: true, files: [], preauditGreen: true, failures: [] }
  if (l === 'security') { if (!prompt.includes('batch-baseline diff') || !/security-F\d+\.diff/.test(prompt)) console.log('WARN security pass without the batch diff'); if (!prompt.includes('the whole of each function it modifies')) console.log('WARN security pass without the functions the diff modifies'); return { findings: variant === 'secfinding' ? [{ severity: 'Major', rule: 'idor', finding: 'IDOR on the read', evidence: 'src/X.cs:10', fix: 'check the owner' }] : [] } }
  if (l === 'capture') { if (!prompt.includes(`--base todo/x/run/.work.jsonl --suites-green ${variant === 'split' ? "'cargo test,front'\\''s lint'" : "'UnitTests'"}`)) console.log('WARN capture without base or green suites'); return { ok: true } }
  if (/^audit (code|plan)/.test(l) && (variant === 'split' || l === 'audit plan')) {
    if (l === 'audit plan' && variant === 'snapshot' && !(prompt.includes('Test files the global green repair wrote, each a point to verify') && prompt.includes(SNAP))) console.log('WARN plan audit not handed the test edits')
    if (l === 'audit plan' && variant === 'gatered' && !prompt.includes('Failures the pre-audit gate left after its rounds')) console.log('WARN plan audit not handed the gate failures'); if (prompt.includes('First run')) console.log('WARN split auditor reruns the capture'); if (!prompt.includes('Decisions the run took')) console.log('WARN audit without decisions'); return { verdict: 'VALID', gaps: [], minors: [`minor of ${l}`], validations: [], hypotheses: [], block: `## Verdict — ${l}` } }
  if (l.startsWith('audit')) {
    audits += 1
    if (variant === 'snapshot' && l !== 'audit code' && !(prompt.includes('Test files the global green repair wrote, each a point to verify') && prompt.includes(SNAP))) console.log('WARN audit not handed the test edits')
    if (variant === 'testsdiff' && !(prompt.includes('`Cost` lines a GREEN reported flagged') && prompt.includes(FLAGGED))) console.log('WARN audit not handed the flagged cost')
    if (variant === 'gatered' && l !== 'audit code' && !prompt.includes('Failures the pre-audit gate left after its rounds, each a gap of its axis unless the code shows it settled: DEAD REFERENCE RM-09')) console.log('WARN audit not handed the gate failures')
    if (audits === 1 && l !== 'audit code' && !prompt.includes('--base todo/x/run/.work.jsonl --suites-green \'UnitTests\'')) console.log('WARN audit capture without base or green suites')
    if (!prompt.includes('Decisions the run took')) console.log('WARN audit without decisions')
    if (audits === 2 && !(l === 'audit retry' && prompt.includes('Files the fix declared: `src/X.cs`'))) console.log('WARN second audit not on the fix files:', l)
    if (['fullgaps', 'triage'].includes(variant) && audits === 1) return GAPV
    if ((variant === 'fullblock' && audits === 1) || variant === 'wrong') return WRONGV
    return VALIDV
  }
  if (l === 'report') { console.log('UNWRITTEN', (/## Planned tests not written\n\n([\s\S]*?)\n\n## /.exec(prompt) || [])[1]?.replace(/\n/g, ' ; ')); if (!prompt.includes('## To validate')) console.log('WARN report without To validate'); if (variant === 'triage') { const at = h => prompt.indexOf(h); const act = prompt.slice(at('## To validate'), at('## Decided alone')); const info = prompt.slice(at('## Decided alone'), at('## Audit gaps')); console.log('TRIAGE act', (act.match(/^- /gm) || []).length, act.includes('X.verified.txt') && act.includes('refusal message') ? 'ok' : 'MISSING', '| info', (info.match(/^- /gm) || []).length, info.includes('XBuilder.cs') && info.includes('empty list') && info.includes('Second type') ? 'ok' : 'MISSING', '| head', (prompt.slice(at('## Irreversible choices'), at('## Closing summary')).match(/^- /gm) || []).length, at('Verdict:') < at('## Irreversible choices') && at('## Irreversible choices') < at('## Closing summary') && act.includes('archived rows purged') ? 'ok' : 'MISSING') } if (prompt.includes('## STATUS — DONE') && !(prompt.includes('cctoolkit batch-baseline commit todo/x/run/.work.jsonl F3 --sheet todo/x/X-PLAN-F3.md') && prompt.includes('--kind preexisting,question,answer'))) console.log('WARN batch not committed nor its lines reduced'); if (!prompt.includes('run/batches/F3.md')) console.log('WARN report not under run/batches'); return { path: 'todo/x/run/batches/F3.md' } }
  console.log('UNHANDLED', l); return null
}
const fn = new (Object.getPrototypeOf(async function () {}).constructor)('args', 'agent', 'log', 'phase', 'parallel', 'workflow', src)
const PIN = { from: 'F1', version: '1.4.1-kit.202611271000.1', feed: '/feed' }
fn(variant === 'root' ? { sheet: 'todo/x/X-PLAN-F3.md', root: '/w/F3/', run: '/m/todo/x/run', lock: true }
  : ['pin', 'pinfail'].includes(variant) ? { sheet: 'todo/x/X-PLAN-F3.md', packages: PIN } : 'todo/x/X-PLAN-F3.md', agent, m => console.log('log:', m), () => {}, async ts => Promise.all(ts.map(t => t())), async () => null)
  .then(r => {
    console.log('STATUS', r.status, '| toReview', r.toReview.length, r.toReview.map(x => x.step).join(',') + (audits ? ` | audits ${audits}` : '') + (reviews ? ` | light reviews ${reviews}` : ''))
    console.log('REVIEW', r.toReview.map(x => `${x.step}: ${x.text.slice(0, 60)}`).join(' ; '))
    console.log('AGENTS', labels.join(' | '))
    console.log('GLOBAL GREEN', green.join(' | '))
    if (r.built) console.log('BUILT', r.built.length ? r.built.join(' ; ') : 'none')
    if (r.next) console.log('RESUME', r.next)
    if (variant === 'dag') console.log('SCHED', sched.join(' '), '| at most', most)
    if (GREENTRAP.includes(variant) || ['stop', 'wrong', 'pinfail'].includes(variant)) console.log('REASON', r.reason, '| TO VALIDATE', r.toReview.filter(x => x.step === 'Global green').map(x => x.text).join(' ; '))
  })
  .catch(e => { console.log('ERR', e.stack); process.exitCode = 1 })
