export const meta = {
  name: 'run-merge',
  description: 'Knowledge-base merge of a delivered spec, autonomous: its delta drafted by knowledge-merger, written by knowledge-write apply, nobody asked',
  whenToUse: 'The merge step of run-plan (a plan delivered whole) and run-change (a fix or a change, its batch committed), each calling it once its code is in. Alone: the merge of a plan whose batches all ran, written without the confirmation /cctoolkit:knowledge-merge asks. Argument: the `todo/<code>/<CODE>-PLAN.md` of the spec.',
  phases: [
    { title: 'Merge', detail: 'knowledge-merger: knowledge-merge prepare, the drafts, stage and the dry run of the write; then knowledge-write apply --merge — a refusal or a block leaves it staged, /cctoolkit:knowledge-merge shows it and writes it on confirmation' },
  ],
}

// One merge, three callers: run-plan and run-change call it as their nested workflow (one level, siblings of
// their run-lot calls), the user may launch it alone. The merger runs `knowledge-merge prepare` as its own first
// call (agents/knowledge-merger.md), so no agent runs it before: `nothing to merge` comes back in its report.
const slashed = p => String(p || '').replace(/\\/g, '/')
const plan = slashed(typeof args === 'string' ? args : (args && args.plan) || '').trim().replace(/^@/, '')
if (!/-PLAN\.md$/.test(plan)) throw new Error('expected argument: the plan `todo/<code>/<CODE>-PLAN.md` of the spec to merge')
const caller = (args && typeof args === 'object' && args.caller) || 'run-merge'
const code = plan.replace(/^.*\//, '').replace(/-PLAN\.md$/, '')
const skill = `/cctoolkit:knowledge-merge ${plan}`

const str = { type: 'string' }
const int = { type: 'integer' }
const bool = { type: 'boolean' }
const arr = items => ({ type: 'array', items })
const obj = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(k => !optional.includes(k)),
})
const MERGED = obj({ staged: bool, stagedLine: str, files: arr(str), warnings: arr(str), blocked: str })
const APPLIED = obj({ exit: int, lines: arr(str) })
const FRAME = `Workflow ${caller}, knowledge-base merge. Autonomous mode: nobody answers. Never AskUserQuestion, never a Git command that writes.`

phase('Merge')
const m = await agent(
  [
    `${FRAME} Never \`cctoolkit knowledge-write\` beyond its \`--dry-run\`: the workflow writes the staged merge itself after your report. Return the report fields through the structured output.`,
    '',
    `plan: ${plan} · partial: no`,
    'The spec\'s delta is what the delivered work adds, corrects or retires, each object stated whole: bring each one to the base as stated, nothing beyond.',
    '`staged` true with `## MERGE STAGED`: `stagedLine` = the `staged:` line, `files` = the `+n −n <file>` lines, `warnings` = the `WARN` lines left, `blocked` empty. `## BLOCKED`: `staged` false, `blocked` = the cause — `prepare`\'s `nothing to merge: …`, `refused: …` or `collision: …` line verbatim when it stopped there —, `files` = its output lines.',
  ].join('\n'),
  { agentType: 'cctoolkit:knowledge-merger', schema: MERGED, phase: 'Merge', label: 'merge draft' },
).catch(e => ({ staged: false, stagedLine: '', files: [], warnings: [], blocked: `knowledge-merger failed: ${e.message}` }))

let merge
if (!m) merge = { state: 'failed', lines: ['merge agent without result'], warnings: [], next: skill }
else if (!m.staged && /^nothing to merge: /.test(m.blocked)) merge = { state: 'nothing', lines: [m.blocked], warnings: [], next: null }
else if (!m.staged && /^(refused|collision): /.test(m.blocked)) merge = { state: 'refused', lines: [m.blocked, ...m.files], warnings: [], next: skill }
else if (!m.staged) merge = { state: 'blocked', lines: [m.blocked, ...m.files], warnings: [], next: skill }
else {
  const ap = await agent(
    [FRAME, 'Return the result through the structured output.', '', `One call: \`cctoolkit knowledge-write apply --merge ${code} 2>&1; echo "exit=$?"\`.`, '`exit` = the code on the last line; `lines` = every other output line, verbatim.'].join('\n'),
    { schema: APPLIED, phase: 'Merge', label: 'merge apply', model: 'haiku', effort: 'low' },
  ).catch(() => null)
  merge = ap && ap.exit === 0
    ? { state: 'written', lines: [m.stagedLine, ...m.files, ...ap.lines], warnings: m.warnings, next: null }
    : { state: 'refused', lines: ap ? ap.lines : ['apply agent without result'], warnings: m.warnings, next: skill }
}
log(`knowledge base: ${merge.state}${merge.next ? ` — ${merge.next}` : ''}`)
return merge
