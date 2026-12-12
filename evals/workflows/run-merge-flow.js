// Whole run-merge body driven by schema-shaped fake agents.
// written: the merger stages the merge, the apply writes it.
// nothing: the merger's own prepare finds no delta — no apply, state nothing.
// collision: prepare refuses (a collision) — no apply, state refused, the skill named.
// blocked: stage still refused after its fixes — no apply, state blocked.
// applyrefused: staged, the write refused — state refused, the skill named.
// Usage: node run-merge-flow.js <run-merge.js> written|nothing|collision|blocked|applyrefused
const fs = require('fs')
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/^export const meta/m, 'const meta')
const variant = process.argv[3] || 'written'
const labels = []
const agent = async (prompt, o) => {
  labels.push(o.label)
  const l = o.label
  if (l === 'merge draft') {
    if (o.agentType !== 'cctoolkit:knowledge-merger' || !prompt.includes('plan: todo/fix-1/FIX-1-PLAN.md · partial: no') || !prompt.includes('Workflow run-change, knowledge-base merge') || !prompt.includes('`nothing to merge: …`')) console.log('WARN merge draft without its agent, its caller or its contract')
    if (variant === 'nothing') return { staged: false, stagedLine: '', files: [], warnings: [], blocked: 'nothing to merge: the spec carries no delta anchor' }
    if (variant === 'collision') return { staged: false, stagedLine: '', files: ['collision: CAT-RM-014 — next free CAT-RM-015: cctoolkit knowledge-merge renumber'], warnings: [], blocked: 'collision: CAT-RM-014 taken since the spec' }
    if (variant === 'blocked') return { staged: false, stagedLine: '', files: ['refused: CAT-RM-003 body over 400 characters'], warnings: [], blocked: 'stage still refused after two fixes' }
    return { staged: true, stagedLine: 'staged: 1 file(s)', files: ['+1 −1 docs/business/Catalog/rules.md'], warnings: [], blocked: '' }
  }
  if (l === 'merge apply') {
    if (!prompt.includes('`cctoolkit knowledge-write apply --merge FIX-1 2>&1; echo "exit=$?"`') || o.model !== 'haiku') console.log('WARN merge apply without its command or off haiku')
    return variant === 'applyrefused' ? { exit: 1, lines: ['refused: CAT-RM-003 belongs in Catalog/rules.md'] } : { exit: 0, lines: ['written: docs/business/Catalog/rules.md'] }
  }
  console.log('UNHANDLED', l)
  return null
}
const fn = new (Object.getPrototypeOf(async function () {}).constructor)('args', 'agent', 'log', 'phase', src)
fn({ plan: 'todo\\fix-1\\FIX-1-PLAN.md', caller: 'run-change' }, agent, () => {}, () => {})
  .then(r => {
    console.log('AGENTS', labels.join(' | '))
    console.log('MERGE', `${r.state} | ${r.next || '—'} | ${r.lines[0]}`)
  })
  .catch(e => { console.log('ERR', e.stack); process.exitCode = 1 })
