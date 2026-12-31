// Whole run-plan body driven by schema-shaped fake agents: F1 and F2 are set aside, F3 would run.
// common: the breaker finds a cause shared by F1 and F2 — the plan stops before F3, a `breaker` line
// written, the report given its common-cause section. distinct: the plan goes on and runs F3.
// merge: every batch DONE — run-merge, nested, writes the merge, the report given its knowledge-base section, the
// result its `merge`. nomerge: every batch DONE, nothing to merge. A batch's security finding (F2 in merge, from its
// run-lot result) goes to `## To validate`, `### Security`: no pass of its own after the plan.
// A batch set aside keeps its saved cycles: F1's work kept under its ref resumes, F2 without a ref starts over.
// distinct also gives F1 (set aside) and F3 (kept) an irreversible choice: only F3's heads the report, `## Irreversible choices`.
// finalred: the final check finds a suite red — one count everywhere, the tests that did not run told apart.
// finalempty: no suite configured — the final check ran nothing, said in To validate, its section and the last line.
// finaluncovered: a green final check, test files no suite runs — a To validate entry and the result's warning, still DONE.
// finalexpected: a suite whose only failures are declared expected — not red, the tests listed apart.
// answer: run.answerWait — F1 blocked asks the user, F2 and F3 go on, then the run waits (one PENDING agent) and F1
// resumes in the same run: every batch DONE, F1 counted once. answercommon: a cause shared by F1 and F2 waits instead of
// stopping the plan. answernone: no answer in time, the run ends as without a question. answerstop: left aside on the
// user's word, nothing waited for further. answerlate: an answer given after the last run is written before F1 starts.
// Usage: node run-plan-flow.js <run-plan.js> answer|answercommon|answernone|answerstop|answerlate|common|distinct|merge|nomerge|finalred|finalempty|finalexpected|finaluncovered
const fs = require('fs')
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/^export const meta/m, 'const meta')
const variant = process.argv[3] || 'common'
const labels = []
const asks = variant.startsWith('answer')
const tries = {}
let waits = 0
const reply = (batch, text) => ({ id: `${batch}-1`, batch, text, sheet: `todo/x/X-PLAN-${batch}.md`, repo: '', reason: 'BLOCKED — why' })
const order = ['F1', 'F2', 'F3']
let next = 0
const THEORY = ['A.Oracle(plan: "one two")', 'A.Oracle(plan: "three four")', 'A.Oracle(plan: "five")']
const FINAL_RED = { failed: 4, total: 492, listed: 4, fromRunner: true, setup: [{ message: "Class fixture type 'X.LiveFixture' threw in InitializeAsync", tests: THEORY }], assertion: [{ message: 'Assert.Equal() Failure', tests: ['B.Same'] }] }
const agent = async (prompt, o) => {
  labels.push(o.label)
  const l = o.label
  if (l === 'preflight' && (!prompt.includes('`cctoolkit docker-up --wait 0 || true`') || !prompt.includes('; cctoolkit docker-up --wait 120`'))) console.log('WARN preflight starts or checks Docker without docker-up')
  if (l === 'preflight' && !prompt.includes('`cctoolkit plan-review <plan> --no-open || true`')) console.log('WARN preflight does not start the plan page, or lets its failure stop the run')
  if (l === 'preflight') return { ok: true, failure: '', plan: '/r/todo/x/X-PLAN.md', root: '/r', kit: '/k', runRoot: '/r/todo/x/run', stamp: '2026-10-15-1000', ...(asks ? { answerWait: 60, answers: variant === 'answerlate' ? [reply('F1', 'the server clock')] : [] } : {}) }
  if (l === 'next batch') {
    const b = order[next++]
    if (!b) next-- // END: a batch answered since comes next
    return b ? { kind: 'BATCHES', line: '', batches: [{ batch: b, repo: '/r', sheet: `todo/x/X-PLAN-${b}.md` }], held: [], outsideBatch: '', outsidePaths: [] } : { kind: 'END', line: '', batches: [], held: [], outsideBatch: '', outsidePaths: [] }
  }
  if (l.startsWith('aside') && !prompt.includes(`cctoolkit run-work drop /r/todo/x/run/.work.jsonl --batch ${l.slice(6)} --kind question,answer;`)) console.log('WARN aside drops the saved cycles')
  if (l.startsWith('aside')) return { ok: true, detail: l === 'aside F1' ? 'restored: 2 file(s), deleted: 0, patch: p, ref: refs/cctoolkit/aside/x/F1' : 'restored' }
  if (l.startsWith('ask ')) {
    if (!prompt.includes(`cctoolkit run-question ask /r/todo/x/run/.work.jsonl ${l.slice(4)} <<'QUESTION'`) || !prompt.includes(`"batch":"${l.slice(4)}","sheet":"todo/x/X-PLAN-${l.slice(4)}.md"`)) console.log('WARN ask without its question line')
    return { ok: true, detail: `${l.slice(4)}-1` }
  }
  if (l === 'look for answers') { if (!prompt.includes('--seconds 0`, once')) console.log('WARN a look that waits'); return { answers: [] } }
  if (l === 'wait answer') {
    if (!/run-question take \/r\/todo\/x\/run\/\.work\.jsonl --batches (F1|F2|F1,F2) --seconds 540`, Bash timeout 600000/.test(prompt)) console.log('WARN wait without its bounded call')
    if (variant === 'answernone' || !waits++) return { answers: [] }
    if (variant === 'answerstop') return { answers: [reply('F1', 'STOP')] }
    if (variant === 'answercommon' && waits === 2) { order.splice(next, 0, 'F1'); return { answers: [reply('F1', 'the server clock')] } }
    const b = variant === 'answercommon' ? 'F2' : 'F1'
    order.splice(next, 0, b)
    return { answers: [reply(b, variant === 'answercommon' ? 'RETRY' : 'the server clock')] }
  }
  if (l.startsWith('answer ')) {
    if (!prompt.includes(`cctoolkit batch-baseline settled /r/todo/x/run/.work.jsonl ${l.slice(7)} --sheet`) || !prompt.includes('"what":"resumed"') || !prompt.includes('"the server clock"')) console.log('WARN answer without its text, the saved work kept or the ack')
    return { ok: true, detail: 'C1' }
  }
  if (l.startsWith('retry ')) { if (!prompt.includes('"what":"resumed","text":"RETRY"')) console.log('WARN retry without its ack'); return { ok: true, detail: '' } }
  if (l === 'breaker line') { if (variant === 'answercommon') { if (!prompt.includes('"decision":"wait"')) console.log('WARN a shared cause does not wait'); return { ok: true } } if (!prompt.includes(`"decision":"${variant === 'common' ? 'stop' : 'continue'}"`)) console.log('WARN breaker line without its decision'); return { ok: true } }
  if (l.startsWith('breaker ')) {
    if (!prompt.includes('F1 — BLOCKED — design ambiguity on archive date') || !prompt.includes('report `todo/x/run/batches/F2.md`')) console.log('WARN breaker without the reasons and reports')
    return ['common', 'answercommon'].includes(variant) ? { commonCause: true, cause: 'archive date source ambiguous in the spec', batches: ['F1', 'F2'], fixBeforeRelaunch: 'state the archive date source' } : { commonCause: false, cause: 'unrelated', batches: [], fixBeforeRelaunch: '' }
  }
  if (l === 'close') {
    const want = `\`cctoolkit plan-archive /r/todo/x/X-PLAN.md --commit${variant === 'merge' ? ' --knowledge' : ''}\``
    if (!prompt.includes(want)) console.log('WARN close without the archive commit, or the knowledge flag on a merge not written')
    return { ok: true, archived: 'archived: docs/archives/x (9 file(s))', commit: 'committed abc1234: 12 file(s)' }
  }
  if (l === 'journal') return { ok: true }
  if (l.startsWith('gate') && (!prompt.includes('`cctoolkit config command build` prints the solution build') || prompt.includes('test-scope.md'))) console.log('WARN gate without the build command, or sent to test-scope.md')
  if (l.startsWith('gate')) return { statusLine: '## STATUS — DONE', verdictLine: 'Verdict: VALID', planDone: true, build: 0 }
  if (l.startsWith('commit')) return { ok: true, commit: `committed abc12${labels.length % 10}f: 3 file(s)` }
  if (l === 'final check' && (!prompt.includes('`cctoolkit suites-plan --final 2026-10-15-1000`') || !prompt.includes('`cctoolkit bg wait <job> --seconds 540 --silent 600`') || !prompt.includes('`STALLED` → `cctoolkit bg stop <job>`') || !prompt.includes('1500 s or more → `cctoolkit bg stop <job>`') || prompt.includes('sleep 10'))) console.log('WARN final check without the resolved suites, the bounded bg wait or its stop')
  if (l === 'final check' && !prompt.includes('`cctoolkit suites-plan --failures <log>`')) console.log('WARN final check without the failures read off the log')
  if (l === 'final check' && variant === 'finalred') return { suites: [{ name: 'IntegrationTests', exit: 2, report: FINAL_RED }] }
  if (l === 'final check' && variant === 'finalexpected') return { suites: [{ name: 'all', exit: 101, report: { failed: 0, total: 40, listed: 0, fromRunner: true, setup: [], assertion: [], expected: ['dossier::a', 'dossier::b'] } }] }
  if (l === 'final check' && variant === 'finaluncovered') return { suites: [{ name: 'cargo', exit: 0, report: { failed: 0, total: 1761, tests: 'counted', listed: 0, fromRunner: true, setup: [], assertion: [] } }], uncovered: ['web/tests (3 test files)'] }
  if (l === 'final check') return { suites: [] }
  if (l === 'report') {
    if (variant === 'distinct' && !(prompt.includes('partial work kept under `refs/cctoolkit/aside/x/F1`') && prompt.includes('aside-F2.patch` (`git apply` to take it back), the next run starts the batch over'))) console.log('WARN report without where the work set aside waits')
    if (variant === 'distinct' && !(/"irreversible": \[\s*"F3 — Design — response field legacyCode dropped"\s*\]/.test(prompt) && prompt.includes('- `## Irreversible choices` — right after the header') && prompt.includes('`1 irreversible choice(s) to review — `'))) console.log('WARN report without the irreversible choices of the batches kept, at its head')
    if (variant === 'common' && !prompt.includes('## Plan stopped — common cause')) console.log('WARN report without the common-cause section')
    if (variant === 'distinct' && !(prompt.includes('- `## Built` — what each batch built') && prompt.includes('"Archive (CAT-RM-003) — `Product.cs`"'))) console.log('WARN report without what the batches built')
    if (variant === 'distinct' && !prompt.includes('design ambiguity on archive date — to do: state the archive date source in C1 — partial work')) console.log('WARN set-aside batch without its action')
    if (variant === 'merge' && (!prompt.includes('## Knowledge base') || !prompt.includes('"state": "written"'))) console.log('WARN report without the knowledge-base merge')
    if (variant === 'merge' && (!prompt.includes('### Security') || !prompt.includes('"step": "Security"'))) console.log('WARN report without the security findings')
    if (variant === 'finalred') {
      if (!prompt.includes('| IntegrationTests | 2 | 4 of 492 | 3 | 1 |')) console.log('WARN final check table without the runner\'s number')
      for (const name of [...THEORY, 'B.Same']) if (!prompt.includes(`- \`${name}\``)) console.log('WARN test name lost:', name)
      if (!/"text": "IntegrationTests exit=2: 4 failed of 492[\s\S]{0,120}3 did not run[\s\S]{0,200}not validated/.test(prompt) || !prompt.includes('X.LiveFixture')) console.log('WARN To validate without the count, the tests not run or their message')
      if (!prompt.includes('final check red: IntegrationTests (4 failed, 3 did not run)')) console.log('WARN last line without the tests not run')
    }
    if (variant === 'finaluncovered' && (!/"step": "Final check",\s*"text": "no suite seems to run the tests of web\/tests \(3 test files\)/.test(prompt) || !prompt.includes('| cargo | 0 | 0 of 1761 | 0 | 0 |'))) console.log('WARN report without the tests no suite runs')
    if (variant === 'finalempty') {
      if (!/"step": "Final check",\s*"text": "no suite configured: nothing ran — set commands.finalCheck.suites/.test(prompt)) console.log('WARN To validate without the empty final check')
      if (!prompt.includes('No suite ran: no suite configured: nothing ran')) console.log('WARN final check section without the empty check')
      if (!prompt.includes('` — final check: nothing ran, no suite configured`')) console.log('WARN last line without the empty check')
    }
    if (variant === 'finalexpected') {
      if (prompt.includes('final check red') || prompt.includes('"step": "Final check"')) console.log('WARN expected failures made the suite red')
      if (!prompt.includes('**Expected failures**') || !prompt.includes('- `dossier::a`') || !prompt.includes('- `dossier::b`')) console.log('WARN expected failures not listed apart')
    }
    return { path: '/r/todo/x/run/2026-10-15-1000.md', lastLine: 'x' } }
  if (l === 'cleanup') return { ok: true }
  console.log('UNHANDLED', l); return null
}
const IRREVERSIBLE = { F1: 'archived rows purged', F3: 'response field legacyCode dropped' }
const workflow = async (name, a) => {
  if (name === 'cctoolkit:run-merge') {
    labels.push('run-merge')
    if (a.plan !== '/r/todo/x/X-PLAN.md' || a.caller !== 'run-plan') console.log('WARN run-merge without the plan or its caller')
    return variant === 'merge'
      ? { state: 'written', lines: ['staged: 2 file(s) — cctoolkit knowledge-write apply --merge X', '+3 −0 docs/business/Catalog/rules.md', 'written: docs/business/Catalog/rules.md'], warnings: [], next: null }
      : { state: 'nothing', lines: ['nothing to merge: the spec carries no delta anchor'], warnings: [], next: null }
  }
  const b = /-(F\d+)\.md$/.exec(a.sheet)[1]
  labels.push(`run-lot ${b}`)
  const r = await lotResult(b)
  return variant === 'distinct' && IRREVERSIBLE[b] ? { ...r, toReview: [{ step: b === 'F1' ? 'Cycle C1' : 'Design', text: IRREVERSIBLE[b], why: '', irreversible: true }] } : r
}
const lotResult = async b => {
  tries[b] = (tries[b] || 0) + 1
  if (asks && (tries[b] > 1 || variant === 'answerlate' || (b === 'F2' && variant !== 'answercommon'))) return { status: 'DONE', reason: '—', report: `todo/x/run/batches/${b}.md`, toReview: [], hypotheses: [], minors: [], built: [] }
  const security = variant === 'merge' && b === 'F2' ? [{ step: 'Security', text: 'Major — archive reachable from another organisation', why: 'src/A.cs:12 ; proposed fix: check the organisation link' }] : []
  return b === 'F3' || ['merge', 'nomerge', 'finalred', 'finalempty', 'finalexpected', 'finaluncovered'].includes(variant)
    ? { status: 'DONE', reason: '—', report: `todo/x/run/batches/${b}.md`, toReview: security, hypotheses: b === 'F1' ? ['H1 — archive date from the server clock'] : [], minors: b === 'F2' ? ['Simplification — guard never reached — src/A.cs:3'] : [], built: ['Archive (CAT-RM-003) — `Product.cs`'] }
    : { status: 'BLOCKED', reason: b === 'F1' ? 'design ambiguity on archive date' : 'archive date read from the request', report: `todo/x/run/batches/${b}.md`, toReview: [], hypotheses: [], minors: [], ...(b === 'F1' ? { next: 'state the archive date source in C1; then /cctoolkit:run-plan todo/x/X-PLAN.md' } : {}) }
}
const fn = new (Object.getPrototypeOf(async function () {}).constructor)('args', 'agent', 'log', 'phase', 'parallel', 'workflow', src)
fn('todo/x/X-PLAN.md', agent, m => console.log('log:', m), () => {}, async ts => Promise.all(ts.map(t => t())), workflow)
  .then(r => { console.log('STATUS', r.status, '|', r.reason); if (asks) console.log('BATCHES', r.batches.map(x => `${x.batch}:${x.status}`).join(' ')); if (r.close) console.log('CLOSE', r.close.archived, '|', r.close.commit, '|', r.report); if (r.close) for (const x of r.batches) console.log('KEPT', x.batch, x.report, '|', [...x.hypotheses, ...x.minors].join(' ; ') || 'none'); if (r.warning) console.log('NOTHING RAN', r.warning); console.log('AGENTS', labels.join(' | ')); if (r.merge) console.log('MERGE', r.merge.state, '|', r.merge.next || '—'); for (const x of r.finalCheck || []) console.log('FINAL', x.name, x.exit, `${x.failed} of ${x.total} | ${x.didNotRun} did not run | ${x.onTest} failed${x.expected ? ` | expected ${x.expected.join(' ')}` : ''}`) })
  .catch(e => { console.log('ERR', e.stack); process.exitCode = 1 })
