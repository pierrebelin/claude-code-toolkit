export const meta = {
  name: 'run-change',
  description: 'Small business change or bug fix, autonomous, in one go: sized first, then its delta, one-batch plan and sheet drafted — or the fix plan /fix-bug wrote —, RED, GREEN, global green, diff audit, commit, and the knowledge base updated',
  whenToUse: 'A small business change that fits one batch (a rule changed or added, a use case adjusted, a field on an existing request), without the spec → plan → run-plan chain; or a fix /cctoolkit:fix-bug diagnosed and the user validated. Argument: the change in one or two sentences, optionally `--code <code>`; or a one-batch `todo/<code>/<CODE>-PLAN.md` — the fix plan of /fix-bug, or an earlier run to resume —, `--delta none` when its spec carries no delta. The draft says when it is too big → /cctoolkit:business-spec.',
  phases: [
    { title: 'Draft', detail: 'skipped when the argument is a plan; otherwise one agent: the rules and use cases touched found in the knowledge base, the size judged (one context, one batch, at most five cycles, no new aggregate, use case or migration), open points settled on the existing analogue, the change spec, plan and F1 sheet written from the fix template, sheet-cycles and plan-next-batch checks green; too big or contradictory → the run stops before any code' },
    { title: 'Change', detail: 'run-lot on F1: RED by tdd-cycle on the sheet contract, GREEN, global green, pre-audit, audit on the diff alone (closing light), batch commit' },
    { title: 'Doc', detail: 'run-merge, nested: the spec delta (rules added, corrected or rewritten, a use case adjusted, a decision overturned) drafted by knowledge-merger and written to the base, nobody asked — the intent was validated before the run; skipped when the spec carries no delta (a fix restoring a documented rule)' },
    { title: 'Report', detail: 'one result: each object of the delta before and after, batch status, audit verdict, minors, assumptions and decisions to validate, knowledge base written' },
  ],
}

// On Windows a path may come with `\`: Git Bash eats an unquoted one. Paths are carried with `/`.
const slashed = p => String(p || '').replace(/\\/g, '/')

const raw = typeof args === 'string' ? args : (args && (args.plan || args.change)) || ''
const given = (typeof args === 'object' && args && args.code) || ((raw.match(/(?:^|\s)--code\s+(\S+)/) || [])[1]) || ''
// `--delta none`: /fix-bug's verdict Bug — the base already states the rule, its spec carries no delta.
const noDelta = (typeof args === 'object' && args && args.delta === 'none') || /(?:^|\s)--delta\s+none\b/.test(raw)
const request = raw.replace(/(?:^|\s)--code\s+\S+/, '').replace(/(?:^|\s)--delta\s+none\b/, '').trim()
if (!request) throw new Error('expected argument: the change in one or two sentences [--code <code>], or a one-batch `todo/<code>/<CODE>-PLAN.md` [--delta none]')
// A plan as argument: the fix plan /fix-bug wrote, or the plan of an earlier run, resumed from its saved cycles.
const planGiven = /-PLAN\.md$/.test(slashed(request).replace(/^@/, ''))

const DONE = 'DONE'
const BLOCKED = 'BLOCKED'

const str = { type: 'string' }
const arr = items => ({ type: 'array', items })
const obj = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(k => !optional.includes(k)),
})

const DELTA = obj({ id: str, change: { type: 'string', enum: ['new', 'modified', 'retired'] }, title: str, before: str, after: str })
const DRAFTED = obj({
  status: { type: 'string', enum: ['READY', 'TOO_BIG', 'AMBIGUOUS', 'BLOCKED'] },
  reason: str, plan: str, delta: arr(DELTA), assumptions: arr(str), questions: arr(str),
})

const toReview = []
// An assumption of the draft opened by `irreversible: ` goes to run-lot, which heads the batch report with it.
const IRREVERSIBLE = /^irreversible:\s*/i
let handed = []
// No skill relays run-change: its result tells whoever relays it.
const RELAY_FIRST = 'Open the message to the user with `## Irreversible choices` and every `irreversible` line verbatim, before anything else. '
const NONE = { plan: '', delta: [], assumptions: [], questions: [] }

// --- Draft: sized first, then the spec, plan and sheet a fix-bug would write, from the request alone ---
phase('Draft')
let plan
let drafted = null
if (planGiven) {
  plan = slashed(request).replace(/^@/, '')
  log(`${plan} given: no draft`)
} else {
  drafted = await agent(
    [
      'Workflow run-change, draft step. Autonomous mode: nobody answers. Never AskUserQuestion, never a Git command that writes, no production or test code: three markdown files only. Return the result through the structured output.',
      '`<kit>` below = the cctoolkit plugin directory, printed by `cctoolkit root`; kit scripts run as `cctoolkit <script>`.',
      '',
      `Change requested: ${request}`,
      given ? `Code: \`${given}\`.` : 'Code: `chg-<short-kebab-slug>` of the change, 24 characters at most, a `todo/<code>/` that does not exist yet.',
      'Folder `todo/<code>/`, `<CODE>` = the code uppercased.',
      '',
      '1. **Base** — the use case(s) and rules the change touches, cheapest first: `cctoolkit ask "<the change in the base\'s words>"`, then `cctoolkit ask --id <id>` for the candidates, `cctoolkit ask --handler <Name>` for a handler. Never `Read` a `rules.md` or `decisions.md` whole. A behaviour the code enforces and no rule states is a rule to add, not a reason to stop.',
      '2. **Code** — bounded: the handler(s), the `path:line` where the behaviour is decided today, the analogue the request points to or the code already has (the same choice made elsewhere: at creation, in a sibling command), the request, command, port and adapter it goes through, the existing test classes and fixtures, the production files to change.',
      '3. **Size** — the question is how big, not how many rules. The run takes the change when all hold: one bounded context; one batch, no step that must land and be checked before another starts; at most five cycles and twelve production files; no new aggregate or entity, no new use case or endpoint, no persistence schema change or migration. Inside that, all in: rules added or rewritten, an existing use case adjusted (a variant, a step, an error), a field added to an existing request or command, a port or adapter extended, a decision overturned. Otherwise `TOO_BIG`, nothing written, `reason` = the measure crossed, in one or two lines, and the open business decisions in `questions`.',
      '4. **Open points** — a choice the request leaves open (which use case, both inputs given at once, what follows from the new path): settle it on the analogue of step 2 (the request says "as at creation" → what creation does, its validation and errors included), else on the code\'s current pattern; each one stated in `assumptions`, one line, opened by `irreversible: ` when the settlement transforms or deletes data already persisted, or removes or renames anything of a public contract (a response field, an endpoint, a status code, a published event). A design choice a reviewer could make otherwise — where a check (authorisation, validation) lives between endpoint, handler and domain, a dependency added between two bounded contexts or two aggregates, data stored rather than read from its owner, a type added to the domain — is an open point too: settled only on an analogue the code already has (`path:line` cited in the assumption, opened by `design: `), never on taste. `AMBIGUOUS` only when the request contradicts itself or the code, or two readings or two such placements remain with no analogue to choose between them: nothing written, `questions` = up to three closed questions with their options, each placement with its cost — the user answers them in the request when relaunching, so the design is settled before any code, not argued over the diff.',
      '5. **Ids** — once, just before writing: a new object takes its id from `cctoolkit next-id <Context> RM|D --count <n>`; an object of the base keeps its own. `next-id` refusing the context → `BLOCKED` with its output.',
      '6. **Write** — from `<kit>/skills/fix-bug/references/fix-template.md`, three files under `todo/<code>/`, one `Write` each, in one message: `SPEC-<code>.md`, `<CODE>-PLAN.md`, `<CODE>-PLAN-F1.md`. Structure and anchors verbatim, prose in `language.docs`. A change, not a fix: titles read `Change: <title>`; §1 states the request and the behaviour today at its `path:line` in place of a cause, then the assumptions. Delta, one `###` heading per object, one anchor each: `<!-- kit:new -->` for an id just taken, `<!-- kit:modified -->` for the base\'s — a rule or a decision stated again whole, as it must read once changed (the base text is replaced by it); a use case only by what changes, under a `## Use cases <!-- kit:use-cases -->` section placed before the rules. `**Origin**` `change <CODE>`. The batch reason `business change`; the `kit:na-rules` line lists only the DDD/APP rules the change leaves untouched, `N/A — change inside an existing design`: a rule it does touch (a port extended, a request contract changed) stays out of that line. Cycles per `<kit>/skills/implement-tdd/references/design.md`: one per observable behaviour that changes or appears, its test red today, at the level where it is observed (a field on the request → its contract or mapping test); `rmcu` cites the rule ids; `methods` named `Should<Result>_When<Condition>`; `closing` `light`; `wave` 1 when files are disjoint.',
      '7. **Check** — one message: `cctoolkit sheet-cycles todo/<code>/<CODE>-PLAN-F1.md --index` and `cctoolkit plan-next-batch todo/<code>/<CODE>-PLAN.md --check`. A failure → fix the file it names, rerun; still red after two rounds → `BLOCKED` with the failing output in `reason`.',
      '',
      '`READY`: `plan` = `todo/<code>/<CODE>-PLAN.md`, `delta` = one entry per object of the spec\'s delta (`before` = its statement in the base today, empty for a new one; `after` = as written in the spec), `reason` `—`. Otherwise `plan` empty, `delta` what was found.',
    ].join('\n'),
    { schema: DRAFTED, phase: 'Draft', label: 'draft' },
  ).catch(e => ({ status: BLOCKED, reason: `draft agent failed: ${e.message}`, ...NONE }))
  if (!drafted) drafted = { status: BLOCKED, reason: 'draft agent without result', ...NONE }
  plan = slashed(drafted.plan).trim().replace(/^@/, '')
  if (drafted.status === 'READY' && !/^todo\/[^/]+\/[^/]+-PLAN\.md$/.test(plan)) drafted = { ...drafted, status: BLOCKED, reason: `draft returned no plan path: \`${drafted.plan}\`` }
  if (drafted.status !== 'READY') {
    log(`draft: ${drafted.status} — ${drafted.reason}`)
    return {
      status: drafted.status,
      reason: drafted.reason,
      delta: drafted.delta,
      questions: drafted.questions,
      toReview,
      next: drafted.status === 'AMBIGUOUS'
        ? 'Answer the questions in the request and relaunch /cctoolkit:run-change.'
        : drafted.status === 'TOO_BIG'
          ? 'Too big for one batch: /cctoolkit:business-spec, then /cctoolkit:plan-implementation.'
          : 'Nothing written to the code; the drafted files, if any, stay under todo/.',
    }
  }
  for (const a of drafted.assumptions.filter(x => !IRREVERSIBLE.test(x))) toReview.push({ step: 'Draft', text: `assumption: ${a}` })
  handed = drafted.assumptions.filter(x => IRREVERSIBLE.test(x)).map(x => `assumption: ${x.replace(IRREVERSIBLE, '')}`)
  log(`→ ${drafted.delta.map(d => `${d.id} (${d.change})`).join(', ') || 'no delta'}`)
}
const code = plan.replace(/^.*\//, '').replace(/-PLAN\.md$/, '')
const sheet = plan.replace(/\.md$/, '-F1.md')
const delta = drafted ? drafted.delta : null

// --- Change: the batch, its audit and its commit belong to run-lot -----------------------------------
phase('Change')
log(`→ ${code} F1 launched`)
// `resume`: the command run-lot's report and `next` name after a stop — this run again, which skips the draft and resumes the saved cycles.
const resumeWith = `/cctoolkit:run-change ${plan}${noDelta ? ' --delta none' : ''}`
// `commit: false`: the batch, its knowledge-base update and the plan's archive land in one commit, at Close.
const lot = await workflow('cctoolkit:run-lot', { sheet, irreversible: handed, resume: resumeWith, commit: false }).catch(e => ({ status: BLOCKED, reason: `run-lot failed: ${e.message}`, report: null, irreversible: handed.map(x => `Draft — ${x}`), toReview: handed.map(text => ({ step: 'Draft', text, why: '', irreversible: true })) }))
for (const x of lot.toReview || []) toReview.push(x)
if (lot.status !== DONE) {
  log(`${code}: ${lot.status} — ${lot.reason}`)
  return { status: lot.status, reason: lot.reason, irreversible: lot.irreversible || [], plan, delta, report: lot.report || null, audit: lot.audit || null, built: lot.built || [], toReview, next: `${lot.irreversible && lot.irreversible.length ? RELAY_FIRST : ''}${lot.next ? `${lot.next} — the plan stays under todo/, the saved cycles are not redone.` : `The plan stays under todo/; ${resumeWith} resumes from the saved cycles.`}` }
}

// --- Doc: the spec is the intent the user validated (the fix verdict, or the change as asked); its delta goes
// to the base unasked, through run-merge — the step run-plan runs too.
phase('Doc')
const skill = `/cctoolkit:knowledge-merge ${plan}`
const knowledge = noDelta || (drafted && !drafted.delta.length)
  ? { state: 'nothing', lines: ['the spec carries no delta'] }
  : await workflow('cctoolkit:run-merge', { plan, caller: 'run-change' }).catch(e => ({ state: 'failed', lines: [`run-merge failed: ${e.message}`], next: skill }))
log(`knowledge base: ${knowledge.state}${knowledge.next ? ` — ${knowledge.next}` : ''}`)
if (!['written', 'nothing'].includes(knowledge.state)) toReview.push({ step: 'Doc', text: `knowledge base not written: ${knowledge.lines.join(' ; ')} — ${knowledge.next}` })

// --- Close: the plan folder archived (`run.archive`), then one commit of the batch files — the knowledge-base
// update and the archive among them, the run folder left out —, then the rest of the folder removed, its run
// folder (reports, work file, patches) included: never archived.
phase('Close')
const work = `${plan.replace(/\/[^/]*$/, '')}/run/.work.jsonl`
const sheetName = sheet.replace(/^.*\//, '')
const CLOSED = obj({ ok: { type: 'boolean' }, archived: str, commit: str })
const closed = await agent(
  [
    'Workflow run-change, close step. Autonomous mode: nobody answers. Run exactly this, one call, nothing else:',
    `\`cctoolkit plan-archive ${plan} && cctoolkit batch-baseline commit ${work} F1 --sheet "$(cctoolkit plan-archive ${plan} --where)/${sheetName}" && cctoolkit plan-archive ${plan} --purge\``,
    '`ok` = the call exited 0. `archived` = the line starting `archived:` or `archive off:`, verbatim (empty when none). `commit` = the line `batch-baseline` printed (`committed …` or `nothing to commit`), its error output verbatim when it failed, empty when it did not run.',
  ].join('\n'),
  { schema: CLOSED, phase: 'Close', label: 'close', model: 'haiku', effort: 'low' },
).catch(e => ({ ok: false, archived: '', commit: `close agent failed: ${e.message}` }))
const archivedTo = ((closed && closed.archived) || '').match(/^archived: (\S+)/)
const moved = p => (archivedTo && p ? p.replace(`${plan.replace(/\/[^/]*$/, '')}/`, `${archivedTo[1]}/`) : p)
if (!closed || !closed.ok) toReview.push({ step: 'Close', text: `batch not committed: ${(closed && closed.commit) || 'agent without result'}${archivedTo ? ` — plan archived to ${archivedTo[1]}` : ''}: commit the batch by hand` })
log(`close: ${(closed && closed.archived) || '—'} · ${(closed && closed.commit) || '—'}`)

// --- Report ----------------------------------------------------------------------------------------
phase('Report')
return {
  status: DONE,
  reason: '—',
  // run-lot's `## Irreversible choices`, the draft's irreversible assumptions included: relay them first, verbatim.
  irreversible: lot.irreversible || [],
  plan: moved(plan),
  delta,
  report: archivedTo && closed && closed.ok ? null : lot.report || null, // closed: the run folder is gone with its report
  commit: (closed && closed.commit) || null,
  ...(closed && closed.archived ? { archived: closed.archived } : {}),
  audit: lot.audit || null,
  minors: lot.minors || [],
  hypotheses: lot.hypotheses || [],
  // What was built, one line per cycle (behaviour, rule ids, production files): shown to the user before the diff.
  built: lot.built || [],
  toReview,
  ...(knowledge.state === 'nothing' ? {} : { merge: knowledge }),
  next: (lot.irreversible && lot.irreversible.length ? RELAY_FIRST : '') + (lot.built && lot.built.length ? 'Show `built` to the user, one bullet each, as what was built and why. ' : '')
    + (closed && closed.ok
      ? `Committed in one commit: the batch${knowledge.state === 'written' ? ', the knowledge base update' : ''}${archivedTo ? ` and the plan, archived to ${archivedTo[1]}` : ''}.`
      : 'The batch is not committed: see `toReview`.'),
}
