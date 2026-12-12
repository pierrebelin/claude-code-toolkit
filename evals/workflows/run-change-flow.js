// Whole run-change body driven by schema-shaped fake agents, a fake run-lot and a fake run-merge.
// written: the draft READY with one assumption, the batch DONE, the delta merged by run-merge.
// toobig: the draft TOO_BIG — the run stops before run-lot, business-spec named.
// ambiguous: the draft AMBIGUOUS — the run stops with its questions.
// nopath: the draft READY without a plan path — BLOCKED before run-lot.
// blocked: run-lot BLOCKED — the run stops with its reason and the resume command, no merge attempted.
// resume: the argument is a plan path — no draft, run-lot on its sheet, then the merge.
// fix: the fix plan /fix-bug wrote, its spec rewriting a rule — no draft, run-lot, run-merge writes it.
// nodelta: the fix plan with `--delta none` (verdict Bug) — no draft, run-lot, no merge at all.
// refused: the fix plan, run-merge's apply refused — the merge stays staged, its skill named, listed to validate.
// closefail: the fix plan, its close refused by git — the batch listed as not committed, the plan reported where it was archived.
// Usage: node run-change-flow.js <run-change.js> written|toobig|ambiguous|nopath|blocked|resume|fix|nodelta|refused|closefail
const fs = require('fs')
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/^export const meta/m, 'const meta')
const variant = process.argv[3] || 'written'
const labels = []
const READY = { status: 'READY', reason: '—', plan: 'todo/chg-archive/CHG-ARCHIVE-PLAN.md', delta: [{ id: 'CAT-RM-003', change: 'modified', title: 'An archived product is never listed', before: 'An archived product is hidden from the catalog.', after: 'An archived product is never listed, even to its owner.' }, { id: 'CAT-RM-014', change: 'new', title: 'An owner sees an archived product in its archive only', before: '', after: 'An owner sees an archived product in its archive only.' }], assumptions: ['existing archived products need no migration'], questions: [] }
const agent = async (prompt, o) => {
  labels.push(o.label)
  const l = o.label
  if (l === 'draft') {
    if (!prompt.includes('Change requested: archived products must not be listed to their owner either') || !prompt.includes('<kit>/skills/fix-bug/references/fix-template.md') || !prompt.includes('the question is how big, not how many rules') || !prompt.includes('Code: `chg-archive`.')) console.log('WARN draft without the request, the template or the code')
    if (variant === 'toobig') return { ...READY, status: 'TOO_BIG', reason: 'a new aggregate and a migration', plan: '', delta: [], assumptions: [] }
    if (variant === 'ambiguous') return { ...READY, status: 'AMBIGUOUS', reason: 'two readings', plan: '', assumptions: [], questions: ['Do admins still see archived products? (yes / no)'] }
    if (variant === 'nopath') return { ...READY, plan: '' }
    return READY
  }
  if (l === 'close') {
    const dir = PLAN.replace(/\/[^/]*$/, '')
    if (!prompt.includes(`cctoolkit plan-archive ${PLAN} && cctoolkit batch-baseline commit ${dir}/run/.work.jsonl F1 --sheet "$(cctoolkit plan-archive ${PLAN} --where)/${PLAN.replace(/^.*\//, '').replace(/\.md$/, '-F1.md')}" && cctoolkit plan-archive ${PLAN} --purge`)) console.log('WARN close without archive, one batch commit, then purge')
    return variant === 'closefail'
      ? { ok: false, archived: `archived: docs/archives/${dir.replace(/^todo\//, '')} (4 file(s))`, commit: 'git refused the commit' }
      : { ok: true, archived: `archived: docs/archives/${dir.replace(/^todo\//, '')} (4 file(s))`, commit: 'committed abc1234: 6 file(s)' }
  }
  console.log('UNHANDLED', l)
  return null
}
const FIX = ['fix', 'nodelta', 'refused', 'closefail'].includes(variant)
const PLAN = FIX ? 'todo/fix-1/FIX-1-PLAN.md' : 'todo/chg-archive/CHG-ARCHIVE-PLAN.md'
const workflow = async (name, a) => {
  if (name === 'cctoolkit:run-merge') {
    labels.push(`run-merge ${a.plan}`)
    if (a.plan !== PLAN || a.caller !== 'run-change') console.log('WARN run-merge without the plan or its caller')
    return variant === 'refused'
      ? { state: 'refused', lines: ['refused: CAT-RM-003 belongs in Catalog/rules.md'], warnings: [], next: `/cctoolkit:knowledge-merge ${PLAN}` }
      : { state: 'written', lines: ['staged: 1 file(s)', '+1 −1 docs/business/Catalog/rules.md', 'written: docs/business/Catalog/rules.md'], warnings: [], next: null }
  }
  labels.push(`${name.replace(/^cctoolkit:/, '')} ${a.sheet}`)
  if (name !== 'cctoolkit:run-lot' || a.sheet !== PLAN.replace(/\.md$/, '-F1.md')) console.log('WARN run-lot not launched on the plan\'s sheet')
  if (a.commit !== false) console.log('WARN run-lot commits alone: the batch, the base and the archive belong in one commit')
  if (a.resume !== `/cctoolkit:run-change ${PLAN}${variant === 'nodelta' ? ' --delta none' : ''}`) console.log(`WARN run-lot resume command: ${a.resume}`)
  return variant === 'blocked'
    ? { status: 'BLOCKED', reason: 'C1 RED rejected twice', report: 'todo/chg-archive/run/batches/F1.md', toReview: [], built: [], next: `write the decision into C1; then ${a.resume}` }
    : { status: 'DONE', reason: '—', report: `${PLAN.replace(/\/[^/]*$/, '')}/run/batches/F1.md`, audit: 'VALID', minors: [], hypotheses: [], toReview: [{ step: 'Audit', text: 'Major — Scope — x' }], built: ['Archived product hidden (CAT-RM-003) — `ListProductsQueryHandler.cs`'] }
}
const arg = variant === 'resume' ? 'todo\\chg-archive\\CHG-ARCHIVE-PLAN.md'
  : variant === 'nodelta' ? 'todo/fix-1/FIX-1-PLAN.md --delta none'
  : FIX ? 'todo/fix-1/FIX-1-PLAN.md'
  : 'archived products must not be listed to their owner either --code chg-archive'
const fn = new (Object.getPrototypeOf(async function () {}).constructor)('args', 'agent', 'log', 'phase', 'workflow', src)
fn(arg, agent, m => console.log('log:', m), () => {}, workflow)
  .then(r => {
    console.log('STATUS', r.status, '|', r.reason)
    console.log('AGENTS', labels.join(' | '))
    console.log('DELTA', r.delta ? r.delta.map(d => `${d.id} ${d.change}`).join(',') || 'empty' : 'none')
    console.log('MERGE', r.merge ? `${r.merge.state} | ${r.merge.next || '—'}` : 'none')
    console.log('REVIEW', (r.toReview || []).map(x => x.step).join(',') || 'none')
    console.log('NEXT', r.next)
    if (r.status === 'DONE') console.log('CLOSE', r.plan, '|', r.report, '|', r.commit)
  })
  .catch(e => { console.log('ERR', e.stack); process.exitCode = 1 })
