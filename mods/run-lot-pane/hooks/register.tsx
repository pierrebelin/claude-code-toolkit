import { atom, read, update } from 'claude-code'
import type { EngineInterface, FsEntry, ModelUsage, Register, TurnStepChunk } from 'claude-code'

import type {
  AuditVerdict, ChildWorkflow, Journal, KnowledgeMerge, Navigation, Outcome, ScannedContext, SyncContext, SyncReport, PhaseDeclaration, PhaseSample, PhaseSamples, RunStatus, Screen, SessionFigures, Sheet, WorkflowSamples,
  LotFigures, PlanLot, Prompted, RunFeed, SheetCycle, Step, StreamKind, TddMarks, ToolTrace, WorkflowAgent, WorkflowRun, WrittenTest,
} from '../types'

const PANE = 'run-lot-pane'
const TICK_MS = 2_000
const KEPT_RUNS = 1
const NO_PHASE = '—'
const AUDIT_PHASE = 'Audit'
const SLOW_FACTOR = 2
const STALL_TOOLS = 40
const STALL_CONTEXT = 150_000
const STALL_IDLE_MS = 60_000
const STALL_WAIT_MS = 120_000
const STALL_TOOL_MS = 300_000
const STALL_SLOW_MS = 60_000
const SLOW_RATE = 20
const CHARS_PER_TOKEN = 4
const STREAM_WRITE_MS = 1_000
const ALERT_MS = 10_000
const ALERT_REASON = 110
const PARALLEL_PHASES = [['Global green', 'Closing'], ['Audit', 'Review']]
const INTERLEAVED_PHASES = [['RED', 'GREEN']]
const CONDITIONAL_PHASES = ['Arbiter', 'Question']
// run-lot titles its cycle phase `RED · GREEN` since 2.18.0, `RED` before: read as one, `RED` inside the pane.
const CYCLE_TITLE = 'RED · GREEN'
export const canonicalPhase = (title: string): string => (title === CYCLE_TITLE ? 'RED' : title)
const KEPT_JOURNALS = 8
const SCANNED_SESSIONS = 200
const DONE = '✅'
const COUNT_WIDTH = 6
const TIME_WIDTH = 7
const TOKENS_WIDTH = 7
// Wider than any terminal: the dock opens at its ceiling, 45 % of the terminal's columns.
const PANE_COLUMNS = 1000
// Inline above the prompt the pane asks for this many rows, not the third it gets by default.
const PANE_ROWS = 40
const MODEL_WIDTH = 14
const rule = (cells: number): string => '─'.repeat(Math.max(0, cells))
const WIDE_COLUMNS = 56
const SHEET_PATTERN = /-PLAN-(F\d+)\.md$/
const LOT_PATTERN = /(?:^|[\\/])([^\\/]+?)-PLAN-(F\d+)\.md$/
const CHILD_PLUGIN = /\bworkflow\(\s*['"]([\w-]+):[\w.-]+['"]/
const CHILD_CALL = /\bworkflow\(\s*(?:['"](?:[\w-]+:)?([\w.-]+)['"]|\{\s*scriptPath:[^)]*?[\\/]([\w.-]+)\.js)/
const PROMPT_LOT = /Workflow run-lot, batch (F\d+)\.[\s\S]*?Batch sheet: (\S+?\.md)\.(?: Run work file: (\S+?\.jsonl)\.)?/
const REVIEW_LOT = /^mode: next-batch \S+ (\S*?-PLAN-(F\d+)\.md)/
const PLAN_SECTIONS = ['### Execution des lots', '### Batch execution']
const PLAN_DONE = /^### (?:Lot|Batch) (F\d+)\b.*✅ DONE/gm
const PLAN_HEADING = /^### (?:Lot|Batch) (F\d+) — (.+?)(?:\s+(?:—\s+)?(?:✅ DONE.*|⬜))?\s*$/gm
const REPORT_STATUS = /^## (?:STATUT|STATUS) — (\S+)/
const LOT_DONE = ['TERMINÉ', 'DONE']
const WAITING_TONE = 'cyan'
const WAVE_LABEL = /^RED \S+ w(\d+)\b/
const REPORT_PHASE = 'Report'
const CYCLES_SECTION = '## Cycles'
// The tests view's grouping, kept in the navigation's toggles: by rule when present, by batch otherwise.
const BY_RULE = 'tests:by-rule'
const PANE_FILE = '.pane.jsonl'
// The notes of `cctoolkit plan-review`: its own file, read here and never written (lib/pane_file.py).
const PAGE_FILE = '.page.jsonl'
const FEED_KINDS = ['audit-round', 'attempt', 'breaker', 'ack', 'journal']
const STEP_PHASES = ['Global green', 'Closing']
const ASIDE_LINE = /^(F\d+) ✗ — set aside — (.*?)(?: — patch (\S+))?$/
// A section heading and its French aliases (docs/FROZEN-LITERALS.md § French aliases).
const TO_VALIDATE = ['## To validate', '## À valider']
const KEPT_SECTIONS = [TO_VALIDATE, ['## Plan stopped']]

type Launched = { status?: string; runId?: string; scriptPath?: string; workflowName?: string; transcriptDir?: string }

const runs = atom({ plugin: 'run-lot-pane', key: 'runs' } as const, [] as WorkflowRun[])
const now = atom({ plugin: 'run-lot-pane', key: 'now' } as const, 0)
const HOME: Navigation = { screen: 'run', phase: null, agentId: null, back: 'run', toggled: [], lot: null }
const nav = atom({ plugin: 'run-lot-pane', key: 'nav' } as const, HOME)
const isShown = atom({ plugin: 'run-lot-pane', key: 'isShown' } as const, false)
const usage = atom({ plugin: 'run-lot-pane', key: 'usage' } as const, { context: null, percent: null } as SessionFigures)
const history = atom({ plugin: 'run-lot-pane', key: 'history' } as const, {} as WorkflowSamples)
const feed = atom({ plugin: 'run-lot-pane', key: 'feed' } as const, null as RunFeed | null)

export const duration = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}`
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
}

const SPINNER = ['✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳']

export const spinnerFrame = (at: number): string => SPINNER[Math.floor(at / TICK_MS) % SPINNER.length] ?? '✻'

export const statusTone = (status: RunStatus): 'claude' | 'success' | 'error' | 'warning' =>
  status === 'running' ? 'claude' : status === 'completed' ? 'success' : status === 'killed' ? 'warning' : 'error'

export const statusGlyph = (status: RunStatus): string =>
  status === 'running' ? '⏺' : status === 'completed' ? '✓' : status === 'killed' ? '⏹' : '✗'

const USER_WAITING = ['BLOQUÉ', 'BLOCKED']

export const headlineOf = (status: RunStatus, outcome: Outcome | null): { glyph: string; text: string; tone: string } =>
  status !== 'running' && outcome !== null && USER_WAITING.includes(outcome.label)
    ? { glyph: '?', text: 'waiting for user', tone: WAITING_TONE }
    : { glyph: statusGlyph(status), text: status, tone: statusTone(status) }

export const progressBar =(reached: number, total: number, width: number) => {
  const filled = total === 0 ? 0 : Math.round((Math.min(reached, total) / total) * width)
  return [
    { key: 'filled', text: '━'.repeat(filled), isFilled: true },
    { key: 'rest', text: '─'.repeat(width - filled), isFilled: false },
  ]
}

// The batches of the terminal's one-line switcher that fit in `room` cells, around the one in focus: a window
// [start, end) grown one batch to the right then one to the left, each side that hides some keeping room for its
// count (`‹3`, `4›`, two cells of gap each). Squeezed instead, every label would be cut and the marks drift apart.
export const lotWindow = (widths: number[], focus: number, room: number): { start: number; end: number } => {
  const marker = (hidden: number) => (hidden > 0 ? 2 + String(hidden).length + 1 : 0)
  const fits = (start: number, end: number) =>
    widths.slice(start, end).reduce((sum, one) => sum + one, 0) + marker(start) + marker(widths.length - end) <= room
  const at = Math.max(0, Math.min(focus, widths.length - 1))
  let start = at
  let end = Math.min(at + 1, widths.length)
  for (let grown = true; grown; ) {
    grown = false
    if (end < widths.length && fits(start, end + 1)) (end += 1), (grown = true)
    if (start > 0 && fits(start - 1, end)) (start -= 1), (grown = true)
  }
  return { start, end }
}

// The pane's rows are laid out for a terminal, where leading spaces indent a row under its parent and `⎿` hangs
// a detail. In the desktop's proportional face those spaces shrink to slivers and the hierarchy blurs: there each
// indent becomes a padding of as many cells, a spacer Text a Box as wide, and the `⎿` goes. The terminal's first
// level, two spaces under a title, is dropped: on a desktop a block's surface groups its rows, so they align with
// its title and a nested row keeps only what sets it under its parent.
type Tree = { type: string; props: Record<string, unknown>; children?: unknown[] }
const isTree = (node: unknown): node is Tree => typeof node === 'object' && node !== null && 'type' in node && 'props' in node
const INDENT_MIN = 2
const INDENT_BASE = 2
const isNothing = (node: unknown) => node === null || node === undefined || node === false || node === ''

const leadOf = (node: unknown): { node: unknown; spaces: number } => {
  if (typeof node === 'string') {
    const found = /^( *)(?:⎿ ?)?/.exec(node)
    return { node: node.slice(found?.[0].length ?? 0), spaces: found?.[1]?.length ?? 0 }
  }
  if (!isTree(node) || node.type !== 'Text') return { node, spaces: 0 }
  const children = [...(node.children ?? [])].flat()
  let spaces = 0
  while (children.length > 0) {
    if (isNothing(children[0])) {
      children.shift()
      continue
    }
    const inner = leadOf(children[0])
    spaces += inner.spaces
    const isEmptied = inner.node === '' || (isTree(inner.node) && inner.node.type === 'Text' && (inner.node.children ?? []).flat().every(isNothing))
    if (isEmptied && inner.spaces > 0) {
      children.shift()
      continue
    }
    children[0] = inner.node
    break
  }
  return { node: { ...node, children }, spaces }
}

const polish = (node: unknown, inBox: boolean): unknown => {
  if (Array.isArray(node)) return node.map(one => polish(one, inBox)).filter(one => one !== null)
  if (!isTree(node)) return node
  if (node.type === 'Text') {
    const { node: stripped, spaces } = leadOf(node)
    if (spaces < INDENT_MIN) return node
    const pad = spaces - INDENT_BASE
    const isBlank = isTree(stripped) && (stripped.children ?? []).flat().every(isNothing)
    if (isBlank && inBox) return pad === 0 ? null : { type: 'Box', props: { width: pad, flexShrink: 0 }, children: [] }
    if (!inBox || pad === 0) return stripped
    return { type: 'Box', props: { paddingLeft: pad, flexShrink: 1, minWidth: 0 }, children: [stripped] }
  }
  // A one-cell height clips a desktop line, taller than a cell: the rows overlap. There it is a floor instead.
  const props = node.type === 'Box' && node.props.height === 1 ? { ...withoutHeight(node.props), minHeight: 1 } : node.props
  return node.children === undefined ? { ...node, props } : { ...node, props, children: node.children.map(one => polish(one, node.type === 'Box')).filter(one => one !== null) }
}

const withoutHeight = ({ height: _, ...rest }: Record<string, unknown>) => rest

export const desktopTree = (surface: string, tree: JSX.Element): JSX.Element => (surface === 'desktop' ? (polish(tree, false) as JSX.Element) : tree)

// The desktop's progress bar: drawn, in the hex of the tone a terminal names, since an SVG reads no theme key.
const METER = { width: 180, height: 6 } as const
const INKS: Record<string, string> = {
  claude: '#d97757',
  success: '#3fa66b',
  warning: '#d99a1e',
  error: '#d64545',
  cyan: '#2fa3b8',
}
export const inkOf = (tone: string): string => INKS[tone] ?? '#8a8f98'
// The desktop sets its blocks apart by shade, not by line: a translucent grey surface reads on a light or a dark
// theme alike, and a row that asks for attention (running, failed, waiting) takes a faint wash of its tone.
const SURFACE = '#80808014'
const WASH: Record<string, string> = {
  claude: '#d977571f',
  error: '#d6454524',
  warning: '#d99a1e24',
  cyan: '#2fa3b824',
}
export const washOf = (tone: string | undefined): string | undefined => (tone === undefined ? undefined : WASH[tone])
export const meterSource = (share: number, ink: string): string => {
  const { width, height } = METER
  const filled = Math.round(Math.min(1, Math.max(0, share)) * width)
  const radius = height / 2
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<rect width="${width}" height="${height}" rx="${radius}" fill="${ink}" fill-opacity="0.18"/>`
    + (filled > 0 ? `<rect width="${Math.max(filled, height)}" height="${height}" rx="${radius}" fill="${ink}"/>` : '')
    + '</svg>'
}

export const kilo = (tokens: number): string => {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`
  return `${tokens}`
}

export const coarse = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
}

export const promptTokens = (used: ModelUsage): number =>
  used.input_tokens + used.cache_read_input_tokens + used.cache_creation_input_tokens

export type Totals = { context: number; tokens: number }

export const totalsOf = (agents: WorkflowAgent[]): Totals => {
  const running = agents.filter(agent => agent.state === 'running')
  return {
    context: Math.max(0, ...(running.length > 0 ? running : agents).map(agent => agent.context)),
    tokens: agents.reduce((sum, agent) => sum + agent.tokens, 0),
  }
}

export const lotFiguresOf = (agents: WorkflowAgent[]): LotFigures | null => {
  if (agents.length === 0) return null
  const startedAt = Math.min(...agents.map(agent => agent.startedAt))
  const endedAt = Math.max(...agents.map(agent => agent.endedAt ?? agent.lastActiveAt))
  const totals = totalsOf(agents)
  return { agents: agents.length, durationMs: endedAt - startedAt, tokens: totals.tokens, endedAt }
}

// A resumed plan: the time its batches finished by an earlier run took, this run's time excluded.
export const earlierMsOf = (run: WorkflowRun): number =>
  run.lots.reduce((sum, entry) => (entry.past && !run.agents.some(agent => agent.lot === entry.lot) ? sum + entry.past.durationMs : sum), 0)

export const lotFiguresFrom = (value: unknown): LotFigures | null => {
  if (typeof value !== 'object' || value === null) return null
  const fields = value as Record<string, unknown>
  return ['agents', 'durationMs', 'tokens', 'endedAt'].every(key => typeof fields[key] === 'number') ? (fields as LotFigures) : null
}

export const figuresKeyOf = (transcriptDir: string | null, sheet: string | null): string | null => {
  const found = lotOf(sheet)
  if (found === null) return null
  const project = /[\\/]projects[\\/]([^\\/]+)[\\/]/.exec(transcriptDir ?? '')?.[1] ?? ''
  return `lot:${project}:${found.code}-${found.lot}`
}

export const figuresLine = (totals: Totals): string =>
  `ctx ${kilo(totals.context)} · ${kilo(totals.tokens)} tok`

export const firstLine = (text: string, length = 160): string => {
  const line = (text.split('\n').find(one => one.trim() !== '') ?? '').trim()
  return line.length > length ? `${line.slice(0, length - 1)}…` : line
}

export const toolSummary = (counts: Record<string, number>): string =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tool, count]) => `${tool} ${count}`)
    .join(' · ')

// On Windows the engine's paths come as `C:\x\repo\…`, git's and the kit's as `C:/x/repo/…`: paths are
// compared with `/`, the drive's case aside, and a drive path is shown with `/`.
const slashed = (path: string): string => path.replace(/\\/g, '/')
const isDrive = (path: string): boolean => /^[A-Za-z]:/.test(path)
export const isAbsolutePath = (path: string): boolean => /^(?:[A-Za-z]:)?[\\/]/.test(path)
export const samePath = (a: string, b: string): boolean => {
  const [one, two] = [slashed(a).replace(/\/$/, ''), slashed(b).replace(/\/$/, '')]
  return isDrive(one) ? one.toLowerCase() === two.toLowerCase() : one === two
}
const lastSeparator = (path: string): number => Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))

export const relativePath = (path: string, root: string | null): string => {
  if (root === null) return path
  const [file, base] = [slashed(path), slashed(root).replace(/\/$/, '')]
  const cased = (one: string): string => (isDrive(base) ? one.toLowerCase() : one)
  return cased(file).startsWith(`${cased(base)}/`) ? file.slice(base.length + 1) : path
}

const EDITING_TOOLS = ['Edit', 'Write', 'NotebookEdit']
const KEPT_FILES = 12

export const editedPath = (tool: string, input: Record<string, unknown>): string | null => {
  if (!EDITING_TOOLS.includes(tool)) return null
  const path = input.file_path ?? input.notebook_path
  return typeof path === 'string' && path !== '' ? path : null
}

export const withFile = (files: string[], path: string): string[] =>
  [...files.filter(one => one !== path), path].slice(-KEPT_FILES)

const KEPT_CALLS = 300
const RESERVED_KEYS = ['tool', 'tool_use_id', 'consent', 'agentId', 'requestMeta']

const ownFields = (input: Record<string, unknown>): [string, unknown][] =>
  Object.entries(input).filter(([key]) => !RESERVED_KEYS.includes(key))

export const callBrief = (tool: string, input: Record<string, unknown>, root: string | null): string => {
  const text = (key: string) => textOf(input[key])
  const path = (key: string) => {
    const found = text(key)
    return found === null ? null : relativePath(found, root)
  }
  if (tool === 'Bash') return firstLine(text('description') ?? text('command') ?? '', 120)
  if (tool === 'Read' || tool === 'Edit' || tool === 'Write') return path('file_path') ?? ''
  if (tool === 'NotebookEdit') return path('notebook_path') ?? ''
  if (tool === 'Grep') return [text('pattern'), path('path') ?? text('glob')].filter(part => part !== null).join(' in ')
  if (tool === 'StructuredOutput') return ''
  const first = ownFields(input).map(([, value]) => textOf(value)).find(value => value !== null)
  return first === undefined || first === null ? '' : firstLine(first, 120)
}

const EXIT_LINE = /^Exit code (\d+)$/

export const errorDetail = (result: { deny?: string; isError?: boolean; text?: string }): string | null => {
  if (typeof result.deny === 'string') return `denied · ${firstLine(result.deny, 200)}`
  if (result.isError !== true) return null
  const lines = (result.text ?? '').split('\n').map(one => one.trim()).filter(one => one !== '')
  const exit = lines.map(one => EXIT_LINE.exec(one)?.[1]).find(code => code !== undefined)
  const detail = lines.filter(one => !EXIT_LINE.test(one)).pop()
  const parts = [exit === undefined ? null : `exit ${exit}`, detail === undefined ? null : firstLine(detail, 200)].filter(part => part !== null)
  return parts.length === 0 ? 'error' : parts.join(' · ')
}

export const errorOf = (tool: string, result: { deny?: string; isError?: boolean; text?: string }, brief = ''): string | null => {
  const detail = errorDetail(result)
  return detail === null ? null : `${brief === '' ? tool : `${tool} · ${brief}`}: ${detail}`
}

export const withCall = (calls: ToolTrace[], trace: ToolTrace): ToolTrace[] => [...calls, trace].slice(-KEPT_CALLS)

export const closedCall = (calls: ToolTrace[], id: string, error: string | null): ToolTrace[] =>
  calls.map(call => (call.id === id ? { ...call, state: error === null ? 'ok' : 'error', error } : call))

export type ErrorSummary = { count: number; last: ToolTrace | null; isRecovered: boolean }

export const errorsOf = (agent: WorkflowAgent): ErrorSummary => {
  const failed = agent.calls.filter(call => call.state === 'error')
  const last = failed[failed.length - 1] ?? null
  if (last === null) return { count: 0, last: null, isRecovered: true }
  const after = agent.calls.slice(agent.calls.indexOf(last) + 1)
  return { count: failed.length, last, isRecovered: agent.state !== 'error' && after.some(call => call.state === 'ok') }
}

const KEPT_ANSWER_LINES = 20
const ITEM_KEYS = ['gap', 'question', 'behaviour', 'title', 'summary', 'name', 'path']

const itemLine = (item: unknown): string => {
  if (item === null || typeof item !== 'object') return firstLine(String(item), 200)
  const fields = item as Record<string, unknown>
  const head = [textOf(fields.severity), textOf(fields.axis)].filter(part => part !== null)
  const body = ITEM_KEYS.map(key => textOf(fields[key])).find(value => value !== null) ?? Object.values(fields).map(textOf).find(value => value !== null) ?? '…'
  return [...head, firstLine(body, 200)].join(' · ')
}

export const structuredLines = (value: unknown): string[] | null => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const audit = auditOf(value)
  const lines = audit === null ? [] : [auditLabel(audit)]
  for (const [key, field] of ownFields(value as Record<string, unknown>)) {
    if (audit !== null && key === 'verdict') continue
    if (Array.isArray(field)) {
      lines.push(field.length === 0 ? `${key}: none` : `${key} · ${field.length}`)
      lines.push(...field.map(item => `  ${itemLine(item)}`))
    } else if (field !== null && typeof field === 'object') {
      lines.push(`${key}: {…}`)
    } else if (field !== null && field !== undefined && String(field).trim() !== '') {
      lines.push(`${key}: ${firstLine(String(field), 200)}`)
    }
  }
  if (lines.length === 0) return null
  return lines.length > KEPT_ANSWER_LINES
    ? [...lines.slice(0, KEPT_ANSWER_LINES - 1), `… ${lines.length - KEPT_ANSWER_LINES + 1} more lines`]
    : lines
}

const KEPT_PROMPT_LINES = 6

export const promptBrief = (prompt: string): string => {
  const trimmed = prompt.trim()
  const split = trimmed.indexOf('\n\n')
  const body = /^Workflow run-/.test(trimmed) && split >= 0 ? trimmed.slice(split).trim() : trimmed
  return body
    .split('\n')
    .map(one => one.trim())
    .filter(one => one !== '')
    .slice(0, KEPT_PROMPT_LINES)
    .map(one => firstLine(one, 300))
    .join('\n')
}

export const clockOf = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export type PhaseInsight = { totals: Totals; share: number | null; heaviest: string | null; slowest: string | null }

export const phaseInsight = (phase: PhaseRow, run: WorkflowRun, at: number): PhaseInsight => {
  const totals = totalsOf(phase.agents)
  const runTokens = totalsOf(run.agents).tokens
  const top = (score: (agent: WorkflowAgent) => number): string | null =>
    phase.agents.length < 2 ? null : ([...phase.agents].sort((a, b) => score(b) - score(a))[0]?.id ?? null)
  return {
    totals,
    share: runTokens > 0 ? Math.round((totals.tokens / runTokens) * 100) : null,
    heaviest: totals.tokens > 0 ? top(agent => agent.tokens) : null,
    slowest: top(agent => (agent.endedAt ?? at) - agent.startedAt),
  }
}

export const shortModel = (model: string): string => {
  const family = /(opus|sonnet|haiku|fable)/i.exec(model)?.[1]
  if (family === undefined) return model.replace(/^claude-/, '').replace(/-\d{8}$/, '')
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()}`
}

export const modelLabel = (agent: WorkflowAgent): string =>
  agent.effort === null ? agent.model : `${agent.model} · ${agent.effort}`

const phasesBlock = (script: string): string => {
  const start = script.search(/\bphases\s*:\s*\[/)
  if (start < 0) return ''
  const open = script.indexOf('[', start)
  let depth = 0
  let quote = ''
  for (let index = open; index < script.length; index++) {
    const char = script.charAt(index)
    if (quote !== '') {
      if (char === '\\') index++
      else if (char === quote) quote = ''
    } else if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '[') depth++
    else if (char === ']' && --depth === 0) return script.slice(open, index)
  }
  return script.slice(open)
}

export const parsePhases = (script: string): PhaseDeclaration[] => {
  const block = phasesBlock(script)
  const titles = [...block.matchAll(/\btitle\s*:\s*(['"`])((?:(?!\1).)+)\1/g)]
  return titles.flatMap((found, index) => {
    const title = found[2]
    if (title === undefined) return []
    const segment = block.slice(found.index, titles[index + 1]?.index)
    const detail = /\bdetail\s*:\s*(['"`])((?:(?!\1).)+)\1/.exec(segment)?.[2] ?? null
    return [{ title: canonicalPhase(title), detail }]
  })
}

export const detailsOf = (phases: PhaseDeclaration[]): Record<string, string> =>
  Object.fromEntries(phases.flatMap(phase => (phase.detail === null ? [] : [[phase.title, phase.detail]])))

const OPENERS: Record<string, string> = { "'": "'", '"': '"', '`': '`', '{': '}', '(': ')', '[': ']' }

const closingOf = (text: string, from: number): number => {
  const open = text[from] ?? ''
  const close = OPENERS[open]
  let at = from + 1
  while (at < text.length && text[at] !== close) {
    const char = text[at] ?? ''
    if (char === '\\') at += 1
    else if (open === '`' && text.startsWith('${', at)) at = closingOf(text, at + 1)
    else if (open !== "'" && open !== '"' && open !== '`' && char in OPENERS) at = closingOf(text, at)
    at += 1
  }
  return at
}

const branchesOf = (expression: string): string[] | null => {
  let question = -1
  let nested = 0
  for (let at = 0; at < expression.length; at++) {
    const char = expression[at] ?? ''
    if (char in OPENERS) {
      at = closingOf(expression, at)
      continue
    }
    const isTernary = char === '?' && expression[at + 1] !== '.' && expression[at + 1] !== '?' && expression[at - 1] !== '?'
    if (isTernary && question < 0) question = at
    else if (isTernary) nested += 1
    else if (char === ':' && question >= 0 && nested > 0) nested -= 1
    else if (char === ':' && question >= 0) return [expression.slice(question + 1, at), expression.slice(at + 1)]
  }
  return null
}

const literalPrefixesOf = (expression: string): string[] => {
  const text = expression.trim()
  const branches = branchesOf(text)
  if (branches !== null) return branches.flatMap(literalPrefixesOf)
  const quote = text[0] ?? ''
  if (quote !== "'" && quote !== '"' && quote !== '`') return []
  const body = text.slice(1, closingOf(text, 0))
  const head = quote === '`' ? (body.split('${')[0] ?? '') : body
  if (head !== '') return [head]
  return quote === '`' && body.startsWith('${') ? literalPrefixesOf(text.slice(3, closingOf(text, 2))) : []
}

const forwardedValuesOf = (script: string, lines: string[], at: number, parameter: string): string[] => {
  const owner = lines
    .slice(0, at + 1)
    .reverse()
    .map(text => /\bfunction\s+(\w+)\s*\(([^)]*)\)|\bconst\s+(\w+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/.exec(text))
    .find(found => found !== null)
  const name = owner?.[1] ?? owner?.[3]
  const parameters = (owner?.[2] ?? owner?.[4] ?? '').split(',').map(one => one.trim().split(/\s*=/)[0])
  const position = parameters.indexOf(parameter)
  if (name === undefined || position < 0) return []
  return [...script.matchAll(new RegExp(`(?<![\\w.])${name}\\(([^)]*)\\)`, 'g'))].flatMap(call =>
    literalPrefixesOf((call[1] ?? '').split(',')[position] ?? ''),
  )
}

const calledPrefixesOf = (script: string, expression: string): string[] => {
  const name = /^\s*(\w+)\s*\(/.exec(expression)?.[1]
  if (name === undefined) return []
  const definition = new RegExp(
    `\\b(?:const|let)\\s+${name}\\s*=\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>\\s*|\\bfunction\\s+${name}\\s*\\([^)]*\\)\\s*\\{\\s*return\\s+`,
  ).exec(script)
  if (definition === null) return []
  const body = script.slice(definition.index + definition[0].length)
  return (body[0] ?? '') in OPENERS ? literalPrefixesOf(body.slice(0, closingOf(body, 0) + 1)) : []
}

const labelPrefixesOf = (script: string, expression: string): string[] => {
  const literal = literalPrefixesOf(expression)
  return literal.length > 0 ? literal : calledPrefixesOf(script, expression)
}

const optionOf = (text: string, key: string): string | null => {
  const start = text.search(new RegExp(`\\b${key}\\s*:`))
  return start < 0 ? null : (text.slice(start).replace(new RegExp(`^${key}\\s*:`), '').split(/,\s*\w+\s*:/)[0] ?? '')
}

const identifierOf = (expression: string): string | null => /^\s*(\w+)\s*}?\s*$/.exec(expression)?.[1] ?? null

const literalOf = (expression: string): string | null => /^\s*(['"`])((?:(?!\1).)+)\1/.exec(expression)?.[2] ?? null

const phasesOf = (script: string, lines: string[], at: number, expression: string): string[] => {
  const branches = branchesOf(expression.trim())
  if (branches !== null) {
    const phases = branches.map(literalOf)
    return phases.every((one): one is string => one !== null) ? phases.map(canonicalPhase) : []
  }
  const literal = literalOf(expression)
  if (literal !== null) return [canonicalPhase(literal)]
  const parameter = identifierOf(expression)
  const forwarded = parameter === null ? [] : [...new Set(forwardedValuesOf(script, lines, at, parameter))]
  return forwarded.length === 1 ? forwarded : []
}

export const labelPhasesOf = (script: string): Record<string, string> => {
  const lines = script.split('\n')
  return Object.fromEntries(
    lines.flatMap((text, at) => {
      const phaseExpression = optionOf(text, 'phase')
      const phases = phaseExpression === null ? [] : phasesOf(script, lines, at, phaseExpression)
      if (phases.length === 0) return []
      const expression = optionOf(text, 'label')
      const forwarded = expression === null ? (/\blabel\s*[,}]/.test(text) ? 'label' : null) : identifierOf(expression)
      if (phases.length > 1) {
        const branches = expression === null || forwarded !== null ? null : branchesOf(expression.trim())
        if (branches === null || branches.length !== phases.length) return []
        return branches.flatMap((branch, index) => labelPrefixesOf(script, branch).map(label => [label, phases[index] ?? '']))
      }
      const labels = forwarded !== null ? forwardedValuesOf(script, lines, at, forwarded) : labelPrefixesOf(script, expression ?? '')
      return labels.map(label => [label, phases[0] ?? ''])
    }),
  )
}

const labelledPhaseOf = (labels: Record<string, string>, label: string, phase: string | null): string | null => {
  if (phase !== null && !phase.startsWith('▸ ')) return phase
  const prefix = Object.keys(labels)
    .filter(one => label.startsWith(one))
    .sort((a, b) => b.length - a.length)[0]
  return prefix === undefined ? phase : (labels[prefix] ?? phase)
}

export const nestedPhaseOf = (child: ChildWorkflow | null, label: string, phase: string | null): string | null =>
  child === null ? phase : labelledPhaseOf(child.labels ?? {}, label, phase)

export const journalPathOf =(transcriptDir: string, runId: string): string =>
  transcriptDir.replace(new RegExp(`([\\\\/])subagents[\\\\/]workflows[\\\\/]${runId}[\\\\/]?$`), `$1workflows$1${runId}.json`)

const STATUSES: RunStatus[] = ['completed', 'failed', 'killed']

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

export const argumentOf = (input: Record<string, unknown>): string | null => {
  const given = input.args
  if (typeof given === 'object' && given !== null) {
    const fields = given as Record<string, unknown>
    return textOf(fields.sheet) ?? textOf(fields.plan)
  }
  return textOf(given)
}

export const lotOf = (argument: string | null): { lot: string; code: string } | null => {
  const found = argument === null ? null : LOT_PATTERN.exec(argument)
  return found?.[1] === undefined || found[2] === undefined ? null : { lot: found[2], code: found[1] }
}

export const sheetPathOf = (argument: string | null): string | null =>
  argument !== null && SHEET_PATTERN.test(argument) ? argument : null

export const childWorkflowOf = (script: string): string | null => {
  const found = CHILD_CALL.exec(script)
  return found?.[1] ?? found?.[2] ?? null
}

export const childPluginOf = (script: string): string | null => CHILD_PLUGIN.exec(script)?.[1] ?? null

export const claudeHomeOf = (path: string | null | undefined): string | null => {
  const at = path?.search(/[\\/]projects[\\/]/) ?? -1
  return at > 0 ? path!.slice(0, at) : null
}

type Installed = { scope?: string; projectPath?: string; installPath?: string }

export const installPathOf = (installed: string, plugin: string, root: string): string | null => {
  try {
    const plugins = (JSON.parse(installed) as { plugins?: Record<string, Installed[]> }).plugins ?? {}
    const entries = Object.entries(plugins)
      .filter(([key]) => key.startsWith(`${plugin}@`))
      .flatMap(([, list]) => list)
    const chosen = entries.find(one => typeof one.projectPath === 'string' && samePath(one.projectPath, root)) ?? entries.find(one => one.scope === 'user')
    return chosen?.installPath ?? null
  } catch {
    return null
  }
}

export const childScriptPathsOf = (name: string, root: string, installPath: string | null): string[] => [
  ...(installPath === null ? [] : [`${installPath}/workflows/${name}.js`]),
  `${root}/.claude/workflows/${name}.js`,
]

export const planPathOf = (argument: string | null): string | null => {
  const path = argument?.trim().split(/\s+/)[0] ?? ''
  return /-PLAN\.md$/.test(path) ? path.replace(/^@/, '') : null
}

export const promptLotOf = (prompt: string): { lot: string; sheet: string; work?: string } | null => {
  const framed = PROMPT_LOT.exec(prompt)
  if (framed?.[1] !== undefined && framed[2] !== undefined) return { lot: framed[1], sheet: framed[2], ...(framed[3] === undefined ? {} : { work: framed[3] }) }
  const review = REVIEW_LOT.exec(prompt)
  return review?.[1] !== undefined && review[2] !== undefined ? { lot: review[2], sheet: review[1] } : null
}

const blankLot = (lot: string): PlanLot => ({ lot, sheet: null, deps: [], isDone: false, outcome: null, audit: null, view: null })

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map(cell => cell.trim())

export const parsePlanLots = (text: string): PlanLot[] => {
  const lines = text.split('\n')
  const start = lines.findIndex(line => PLAN_SECTIONS.includes(line.trim()))
  if (start < 0) return []
  const table: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('|')) table.push(line)
    else if (table.length > 0 || line.startsWith('#')) break
  }
  const header = cellsOf(table[0] ?? '').map(cell => cell.toLowerCase())
  const lotAt = Math.max(header.indexOf('lot'), header.indexOf('batch'))
  const depsAt = Math.max(header.indexOf('depend de'), header.indexOf('depends on'))
  if (lotAt < 0) return []
  const done = new Set([...text.matchAll(PLAN_DONE)].map(found => found[1]))
  const titles = Object.fromEntries([...text.matchAll(PLAN_HEADING)].map(found => [found[1] ?? '', found[2] ?? '']))
  return table.slice(2).flatMap(line => {
    const cells = cellsOf(line)
    const lot = /F\d+/.exec(cells[lotAt] ?? '')?.[0]
    if (lot === undefined) return []
    const deps = depsAt < 0 ? [] : ((cells[depsAt] ?? '').match(/F\d+/g) ?? [])
    const title = titles[lot]
    return [{ ...blankLot(lot), deps, isDone: done.has(lot), ...(title === undefined || title === '' ? {} : { title }) }]
  })
}

export const mergeLots = (known: PlanLot[], planned: PlanLot[]): PlanLot[] => [
  ...planned.map(one => {
    const seen = known.find(other => other.lot === one.lot)
    return seen === undefined ? one : { ...seen, deps: one.deps, isDone: one.isDone, ...(one.title === undefined ? {} : { title: one.title }) }
  }),
  ...known.filter(other => !planned.some(one => one.lot === other.lot)),
]

export const withLot = (lots: PlanLot[], lot: string, change: (one: PlanLot) => PlanLot): PlanLot[] =>
  lots.some(one => one.lot === lot) ? lots.map(one => (one.lot === lot ? change(one) : one)) : [...lots, change(blankLot(lot))]

const runRootOf = (sheet: string): string => `${sheet.slice(0, lastSeparator(sheet) + 1)}run`

export const reportPathsOf = (sheet: string, lot: string): string[] => [`${runRootOf(sheet)}/batches/${lot}.md`]

export const workFileOf = (sheet: string): string => `${runRootOf(sheet)}/.work.jsonl`

// The run folder a batch writes its report and work lines in: the one of the work file its prompt names, else beside
// its sheet. A batch run beside another in a worktree has its sheet there, its run folder in the checkout
// (workflows/run-plan.js hands it `run`).
export const lotRunRootOf = (entry: { sheet: string; work?: string }): string =>
  entry.work === undefined ? runRootOf(entry.sheet) : entry.work.slice(0, lastSeparator(entry.work))

type WorkLine = { kind?: unknown; batch?: unknown; id?: unknown; slug?: unknown; state?: unknown }

export const workLinesOf = (text: string): WorkLine[] =>
  text.split('\n').flatMap(line => {
    const record = jsonOf(line)
    return typeof record === 'object' && record !== null && !Array.isArray(record) ? [record as WorkLine] : []
  })

export const cycleStatesOf = (lines: WorkLine[], lot: string): Record<string, string> =>
  Object.fromEntries(
    lines.flatMap(line => (line.kind === 'cycle' && line.batch === lot && typeof line.slug === 'string' ? [[line.slug, JSON.stringify(line.state ?? null)]] : [])),
  )


const numberOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

export const reportOutcomeOf = (text: string, path: string): Outcome | null => {
  const status = REPORT_STATUS.exec(text.split('\n')[0] ?? '')?.[1]
  if (status === undefined) return null
  const reason = /^(?:Raison|Reason)\s*:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? null
  return { label: status, reason: reason === null || reason === '—' ? null : reason, report: path }
}

export type LotState = RunStatus | 'pending' | 'done' | 'waiting'

export type Wave = { wave: number; total: number }

export const waveOf = (run: WorkflowRun): Wave | null => {
  const seen = run.agents.flatMap(agent => {
    const found = WAVE_LABEL.exec(agent.label)?.[1]
    return found === undefined ? [] : [Number(found)]
  })
  if (seen.length === 0) return null
  const wave = Math.max(...seen)
  const indexed = Math.max(0, ...(run.sheet?.cycles ?? []).map(cycle => cycle.wave))
  return { wave, total: Math.max(wave, indexed) }
}

export const lotStateOf = (run: WorkflowRun, entry: PlanLot): LotState => {
  const agents = run.agents.filter(agent => agent.lot === entry.lot)
  if (entry.outcome !== null && USER_WAITING.includes(entry.outcome.label)) {
    return agents.some(agent => agent.state === 'running') ? 'running' : 'waiting'
  }
  if (entry.outcome !== null) return LOT_DONE.includes(entry.outcome.label) ? 'completed' : 'failed'
  // A run resumed under its id keeps the agents of before: they say nothing of a batch it has not taken up again.
  if (!agents.some(agent => agent.startedAt >= run.launchedAt)) return entry.isDone ? 'done' : 'pending'
  if (agents.some(agent => agent.state === 'running')) return 'running'
  const latest = [...run.agents].filter(agent => agent.lot !== null).sort((a, b) => b.index - a.index)[0]?.lot
  if (latest !== entry.lot) return 'completed'
  return run.status
}

export const lotDetailOf = (run: WorkflowRun, entry: PlanLot, state: LotState, at: number): string => {
  if (entry.outcome !== null) return [entry.outcome.label, oneLine(entry.outcome.reason ?? '')].filter(one => one !== '').join(' · ')
  if (state === 'running') {
    const active = [...run.agents]
      .filter(agent => agent.lot === entry.lot && agent.state === 'running')
      .sort((a, b) => b.index - a.index)[0]
    const child = lotRun(run, entry.lot)
    if (active !== undefined) return `${active.phase === null ? NO_PHASE : phaseTitleOf(child, active.phase)} · ${active.label}`
    const rows = phaseRows(child, at)
    const reached = rows.map(row => row.mark !== 'pending').lastIndexOf(true)
    const step = rows.slice(reached + 1).find(row => !CONDITIONAL_PHASES.includes(row.title))
    return step === undefined ? 'running' : phaseTitleOf(child, step.title)
  }
  if (state === 'done') return 'done before this run'
  if (state === 'pending') return entry.deps.length > 0 ? `after ${entry.deps.join(', ')}` : 'pending'
  return state
}

export const placedInPhases = (agents: WorkflowAgent[], phases: string[]): WorkflowAgent[] => {
  if (phases.length === 0) return agents
  let previous = phases[0] ?? null
  const placed = new Map(
    [...agents]
      .sort((a, b) => a.index - b.index)
      .map(agent => {
        if (agent.phase !== null && phases.includes(agent.phase)) previous = agent.phase
        return [agent.id, previous] as const
      }),
  )
  return agents.map(agent => ({ ...agent, phase: placed.get(agent.id) ?? agent.phase }))
}

export const lotRun = (run: WorkflowRun, lot: string): WorkflowRun => {
  const entry = run.lots.find(one => one.lot === lot) ?? blankLot(lot)
  const phases = run.child?.phases ?? []
  const resolved = run.agents
    .filter(agent => agent.lot === lot)
    .map(agent => ({ ...agent, phase: nestedPhaseOf(run.child, agent.label, agent.phase) }))
  const agents = placedInPhases(resolved, phases)
  const state = lotStateOf(run, entry)
  const status: RunStatus = state === 'pending' || state === 'done' || state === 'waiting' ? 'completed' : state
  const startedAt = agents.length > 0 ? Math.min(...agents.map(agent => agent.startedAt)) : run.startedAt
  const endedAt = agents.length > 0 ? Math.max(...agents.map(agent => agent.endedAt ?? agent.lastActiveAt)) : startedAt
  return {
    ...run,
    runId: `${run.runId}#${lot}`,
    name: run.child?.name ?? run.name,
    argument: entry.sheet,
    phases: run.child?.phases ?? [],
    details: run.child?.details ?? {},
    startedAt,
    launchedAt: startedAt,
    durationMs: status === 'running' ? null : endedAt - startedAt,
    status,
    outcome: entry.outcome,
    audit: entry.audit,
    sheet: entry.view,
    agents,
    child: null,
    plan: null,
    lots: [],
  }
}

const VERDICTS: AuditVerdict['verdict'][] = ['VALIDE', 'ECARTS', 'ÉCARTS', 'VALID', 'GAPS']

export const auditOf = (source: unknown): AuditVerdict | null => {
  if (source === null || typeof source !== 'object') return null
  const fields = source as Record<string, unknown>
  const verdict = VERDICTS.find(one => one === fields.verdict)
  if (verdict === undefined) return null
  const gaps = Array.isArray(fields.gaps) ? fields.gaps : []
  const count = (severities: string[]) => gaps.filter(gap => severities.includes(gap?.severity)).length
  return { verdict, blocking: count(['Bloquant', 'Blocking']), major: count(['Majeur', 'Major']) }
}

export const auditLabel = (audit: AuditVerdict): string =>
  [audit.verdict, audit.blocking > 0 ? `${audit.blocking} blocking` : '', audit.major > 0 ? `${audit.major} major` : '']
    .filter(part => part !== '')
    .join(' · ')

export const auditTone = (audit: AuditVerdict): 'success' | 'warning' | 'error' =>
  audit.verdict === 'VALIDE' || audit.verdict === 'VALID' ? 'success' : audit.blocking > 0 ? 'error' : 'warning'

const OUTCOME_KEYS = ['statut', 'status', 'verdict', 'summary']

const outcomeOf = (result: unknown): Outcome | null => {
  if (typeof result === 'string') {
    const label = firstLine(result, 120)
    return label === '' ? null : { label, reason: null, report: null }
  }
  if (result === null || typeof result !== 'object') return null
  const fields = result as Record<string, unknown>
  const label = OUTCOME_KEYS.map(key => textOf(fields[key])).find(found => found !== null) ?? null
  if (label === null) return null
  const reason = textOf(fields.raison) ?? textOf(fields.reason)
  const merge = mergeOf(fields.merge)
  const sync = syncReportOf(fields)
  return {
    label, reason: reason === '—' ? null : reason, report: textOf(fields.rapport) ?? textOf(fields.report),
    ...(merge === null ? {} : { merge }), ...(sync === null ? {} : { sync }),
  }
}

const MERGE_STATES = ['written', 'staged', 'refused', 'blocked', 'failed'] as const

// `merge` of a run-plan result (workflows/run-plan.js): absent when the plan had nothing to merge.
export const mergeOf = (value: unknown): KnowledgeMerge | null => {
  if (value === null || typeof value !== 'object') return null
  const fields = value as Record<string, unknown>
  const state = MERGE_STATES.find(one => one === fields.state)
  if (state === undefined) return null
  const texts = (list: unknown): string[] => (Array.isArray(list) ? list.flatMap(one => (textOf(one) === null ? [] : [textOf(one) as string])) : [])
  const next = textOf(fields.next)
  return { state, lines: texts(fields.lines), warnings: texts(fields.warnings), next: next === null ? null : (next.split(' — ')[0] ?? next) }
}

// Written: the run updated the base itself, reviewed in git with the code. Staged: a merge left for /knowledge-merge.
export const mergeRows = (merge: KnowledgeMerge): { text: string; tone: 'success' | 'warning' | 'error' | 'inactive' | undefined; bold: boolean }[] => [
  merge.state === 'written'
    ? { text: '✓ Knowledge base — updated', tone: 'success', bold: true }
    : merge.state === 'staged'
      ? { text: '◆ Knowledge base — merge staged, not written', tone: 'warning', bold: true }
      : { text: `✗ Knowledge base — merge ${merge.state}`, tone: 'error', bold: true },
  ...merge.lines.map(text => ({ text, tone: 'inactive' as const, bold: false })),
  ...merge.warnings.map(text => ({ text, tone: 'warning' as const, bold: false })),
  ...(merge.next === null ? [] : [{ text: `→ ${merge.next}`, tone: undefined, bold: false }]),
]

// --- run-sync (workflows/run-sync.js) ------------------------------------------------------------------
// One phase per context, titled `sync: <Context>`, opens between Scan and Close; its agents are labelled
// `<Context> · part n/N`, `· extract`, `· mechanical`, `· retire <Handler>`, `· apply`, `· repair`, `· apply again`.
export const SYNC_PHASE = 'sync: '
const SYNC_SCAN = 'Scan'
const SYNC_STATES = ['written', 'marked', 'skipped', 'blocked', 'refused'] as const

export const isSyncRun = (run: Pick<WorkflowRun, 'name'>): boolean => typeof run.name === 'string' && workflowKey(run.name) === 'run-sync'

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const textsOf = (value: unknown): string[] => listOf(value).flatMap(one => (textOf(one) === null ? [] : [textOf(one) as string]))
const recordIn = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {})

// The scan agent's structured output carries the plan JSON as a string, verbatim from `knowledge-scan --plan`.
export const scannedOf = (value: unknown): ScannedContext[] | null => {
  const plan = recordIn(value).plan
  const parsed = typeof plan === 'string' ? jsonOf(plan) : null
  const contexts = recordIn(parsed).contexts
  if (!Array.isArray(contexts)) return null
  return contexts.flatMap(raw => {
    const one = recordIn(raw)
    const name = textOf(one.name)
    if (name === null) return []
    const mode = textOf(one.mode) ?? ''
    const parts = mode === 'incremental' ? listOf(one.parts).length : 1
    const isIdle = mode === 'incremental' && parts === 0 && listOf(one.mechanical).length === 0 && one.staged !== true
    return [{ name, mode, parts, hasPrefix: textOf(one.prefix) !== null, isIdle }]
  })
}

export const syncReportOf = (fields: Record<string, unknown>): SyncReport | null => {
  const contexts = listOf(fields.contexts).flatMap((raw): SyncContext[] => {
    const one = recordIn(raw)
    const name = textOf(one.name)
    const state = textOf(one.state)
    if (name === null || state === null) return []
    return [{
      name, state, mode: textOf(one.mode) ?? '', parts: typeof one.parts === 'number' ? one.parts : 0, row: textOf(one.row) ?? '',
      objects: textsOf(one.objects),
      conflicts: listOf(one.conflicts).map(recordIn).map(c => ({ object: textOf(c.object) ?? '?', sheet: textOf(c.sheet) ?? '', code: textOf(c.code) ?? '', evidence: textOf(c.evidence) ?? '' })),
      removed: listOf(one.removed).map(recordIn).map(r => ({ id: textOf(r.id) ?? '?', why: textOf(r.why) ?? '', evidence: textOf(r.evidence) ?? '' })),
      retired: textsOf(one.retired), notCovered: textsOf(one.notCovered), warnings: textsOf(one.warnings), reason: textOf(one.reason) ?? '',
    }]
  })
  if (contexts.length === 0 && !Array.isArray(fields.contexts)) return null
  return contexts.length === 0 && textOf(fields.head) === null ? null : { contexts, next: textOf(fields.next) }
}

type Tone = 'success' | 'warning' | 'error' | 'inactive' | undefined
export type ToneRow = { text: string; tone: Tone; bold: boolean }

// A sign is a signal: `+` new in green, `~` changed in amber, `-` gone in red; the title stays in the text colour.
export const signTone = (line: string): Tone => (line.startsWith('+') ? 'success' : line.startsWith('~') ? 'warning' : line.startsWith('-') ? 'error' : undefined)

// The rules changed, context by context: what was written, what the code won against a sheet, what went.
export const syncRows = (report: SyncReport): ToneRow[] => {
  const rows: ToneRow[] = []
  const marked = report.contexts.filter(one => one.state === 'marked').map(one => one.name)
  for (const one of report.contexts) {
    if (one.state === 'marked') continue
    if (one.state === 'written') {
      const delta = one.row.split(' | ').slice(1).join(' | ')
      const changed = one.objects.length
      rows.push({ text: `✓ ${one.name} — written · ${changed} object${changed === 1 ? '' : 's'}${delta === '' || changed > 0 ? '' : ` · ${delta}`}`, tone: 'success', bold: true })
      rows.push(...one.objects.map(text => ({ text: `  ${text}`, tone: signTone(text), bold: false })))
      for (const c of one.conflicts) {
        rows.push({ text: `  ⚠ ${c.object} — code won, check the sheet`, tone: 'warning', bold: false })
        rows.push({ text: `    sheet: ${c.sheet} · code: ${c.code}${c.evidence === '' ? '' : ` · ${c.evidence}`}`, tone: 'inactive', bold: false })
      }
      rows.push(...one.removed.map(r => ({ text: `  − ${r.id} removed — ${r.why}${r.evidence === '' ? '' : ` · ${r.evidence}`}`, tone: 'inactive' as const, bold: false })))
      if (one.retired.length > 0) rows.push({ text: `  retired: ${one.retired.join(', ')}`, tone: 'inactive', bold: false })
      if (one.notCovered.length > 0) rows.push({ text: `  not covered: ${one.notCovered.join(' ; ')}`, tone: 'inactive', bold: false })
      rows.push(...one.warnings.map(text => ({ text: `  ${text}`, tone: 'warning' as const, bold: false })))
    } else if (one.state === 'skipped') {
      rows.push({ text: `○ ${one.name} — skipped`, tone: 'inactive', bold: true })
      if (one.reason !== '') rows.push({ text: `  ${one.reason}`, tone: 'inactive', bold: false })
    } else {
      rows.push({ text: `✗ ${one.name} — ${one.state}`, tone: 'error', bold: true })
      if (one.reason !== '') rows.push({ text: `  ${one.reason}`, tone: undefined, bold: false })
    }
  }
  if (marked.length > 0) rows.push({ text: `✓ ${marked.join(', ')} — marked, nothing changed`, tone: 'inactive', bold: false })
  if (report.next !== null) rows.push({ text: `→ ${report.next}`, tone: undefined, bold: false })
  return rows
}

const scannedIn = (run: WorkflowRun): ScannedContext[] =>
  run.agents.find(agent => agent.scanned !== undefined && agent.scanned !== null)?.scanned ?? []

// The contexts of a run-sync in plan order: those the scan listed, those the result names, those a phase opened.
export const syncTitlesOf = (run: WorkflowRun): string[] => {
  const names = [
    ...scannedIn(run).map(one => one.name),
    ...(run.outcome?.sync?.contexts.map(one => one.name) ?? []),
    ...run.agents.flatMap(agent => (agent.phase?.startsWith(SYNC_PHASE) ? [agent.phase.slice(SYNC_PHASE.length)] : [])),
  ]
  return [...new Set(names)].map(name => `${SYNC_PHASE}${name}`)
}

const PART_LABEL = / · part (\d+)\/(\d+)$/
const exitOf = (agent: WorkflowAgent): number | null => {
  const found = (agent.structured ?? []).map(line => /^exit: (-?\d+)$/.exec(line)).find(one => one !== null)
  return found === undefined || found === null ? null : Number(found[1])
}

export type SyncState = { state: string; parts: { done: number; total: number } | null }

// A context's state: the result's once the run ended, else read from its agents and the scan's plan.
export const syncStateOf = (run: WorkflowRun, title: string): SyncState => {
  const name = title.slice(SYNC_PHASE.length)
  const agents = run.agents.filter(agent => agent.phase === title && agent.state !== 'interrupted')
  const parted = agents.flatMap(agent => {
    const found = PART_LABEL.exec(agent.label)
    return found === null ? [] : [{ agent, total: Number(found[2]) }]
  })
  const scanned = scannedIn(run).find(one => one.name === name)
  const total = parted[0]?.total ?? (scanned !== undefined && scanned.mode === 'incremental' && scanned.parts > 1 ? scanned.parts : null)
  const parts = total === null ? null : { done: parted.filter(one => one.agent.state === 'done').length, total }
  const final = run.outcome?.sync?.contexts.find(one => one.name === name)
  if (final !== undefined && SYNC_STATES.some(one => one === final.state)) return { state: final.state, parts }
  if (agents.some(agent => agent.state === 'running')) {
    const running = agents.filter(agent => agent.state === 'running').map(agent => agent.label.split(' · ').slice(1).join(' · '))
    return { state: running[0] === undefined || running[0] === '' ? 'running' : running[0], parts }
  }
  if (agents.length > 0) {
    const applied = [...agents].reverse().find(agent => / · apply(?: again)?$/.test(agent.label) && agent.state === 'done')
    if (applied !== undefined && exitOf(applied) === 0) return { state: 'written', parts }
    if (applied !== undefined && applied.label.endsWith(' · apply again')) return { state: 'refused', parts }
    if (agents.some(agent => (agent.structured ?? []).some(line => /^blocked: \S/.test(line)))) return { state: 'blocked', parts }
    return { state: run.status === 'running' ? 'extracting' : 'stopped', parts }
  }
  if (scanned !== undefined && !scanned.hasPrefix) return { state: 'skipped', parts }
  if (scanned !== undefined && scanned.isIdle) {
    const mark = run.agents.find(agent => agent.label === 'mark' && agent.state === 'done')
    return { state: mark !== undefined && exitOf(mark) === 0 ? 'marked' : 'to mark', parts }
  }
  return { state: 'to come', parts }
}

export const syncStateTone = (state: string): Tone =>
  state === 'written' ? 'success' : ['blocked', 'refused'].includes(state) ? 'error' : state === 'stopped' ? 'warning' : 'inactive'

export const outcomeTone = (outcome: Outcome, status: RunStatus): 'success' | 'warning' | 'error' | typeof WAITING_TONE => {
  if (['TERMINÉ', 'DONE'].includes(outcome.label)) return 'success'
  if (['ECARTS', 'ÉCARTS', 'GAPS', 'PARTIAL'].includes(outcome.label)) return 'warning'
  if (['BLOQUÉ', 'BLOCKED'].includes(outcome.label)) return 'error'
  return status === 'completed' ? 'success' : status === 'killed' ? 'warning' : 'error'
}

const recordOf = (text: string): Record<string, unknown> | null => {
  const parsed = jsonOf(text)
  return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
}

export const parseJournal = (text: string): Journal | null => {
  const raw = recordOf(text)
  if (raw === null) return null
  const status = STATUSES.find(one => one === raw.status) ?? (raw.status === 'running' ? 'running' : 'failed')
  const declared = Array.isArray(raw.phases)
    ? raw.phases.flatMap(one => (typeof one?.title === 'string' ? [{ title: canonicalPhase(one.title as string), detail: textOf(one.detail) }] : []))
    : []
  const agentPhases: Record<string, string> = {}
  for (const entry of Array.isArray(raw.workflowProgress) ? raw.workflowProgress : []) {
    if (entry?.type === 'workflow_agent' && typeof entry.agentId === 'string' && typeof entry.phaseTitle === 'string') {
      agentPhases[entry.agentId] = canonicalPhase(entry.phaseTitle)
    }
  }
  const failure = typeof raw.error === 'string' ? { label: status, reason: raw.error, report: null } : null
  return {
    status,
    durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : null,
    outcome: outcomeOf(raw.result) ?? failure,
    argument: argumentOf({ args: raw.args }),
    audit: auditOf(raw.result),
    phases: declared.map(phase => phase.title),
    details: detailsOf(declared),
    agentPhases,
  }
}

export type Sample = { phase: string; ms: number; tools: number | null; startedAt: number | null; scope?: string; label?: string; workflow?: string }

// `cctoolkit:run-lot` and `run-lot` name one workflow.
export const workflowKey = (name: string): string => name.replace(/^[\w-]+:/, '')

// The workflow an agent of a journal worked for: the journal's own, or the child whose `▸ <name>` phase it ran under.
const ownerOf = (raw: Record<string, unknown>, phaseTitle: string): string =>
  workflowKey(phaseTitle.startsWith('▸ ') ? (phaseTitle.slice(2).trim().split(/\s+/)[0] ?? '') : (textOf(raw.workflowName) ?? ''))

export const samplesOf = (text: string, labels: Record<string, string> = {}): Sample[] => {
  const raw = recordOf(text)
  if (raw === null) return []
  const isComplete = raw.status === 'completed'
  return (Array.isArray(raw.workflowProgress) ? raw.workflowProgress : []).flatMap(entry =>
    entry?.type === 'workflow_agent' && entry.state === 'done' && typeof entry.phaseTitle === 'string' && typeof entry.durationMs === 'number'
      ? [
          {
            workflow: ownerOf(raw, entry.phaseTitle as string),
            phase: labelledPhaseOf(labels, typeof entry.label === 'string' ? entry.label : '', canonicalPhase(entry.phaseTitle as string)) ?? canonicalPhase(entry.phaseTitle as string),
            scope: canonicalPhase(entry.phaseTitle as string),
            label: typeof entry.label === 'string' ? entry.label : '',
            ms: entry.durationMs as number,
            tools: typeof entry.toolCalls === 'number' ? entry.toolCalls : null,
            startedAt: isComplete && typeof entry.startedAt === 'number' ? entry.startedAt : null,
          },
        ]
      : [],
  )
}

const spansOf = (samples: Sample[]): { phase: string; ms: number }[] => {
  const bounds: Record<string, { from: number; to: number }> = {}
  for (const sample of samples) {
    if (sample.startedAt === null) continue
    const key = JSON.stringify([sample.scope ?? sample.phase, sample.phase])
    const found = bounds[key]
    const end = sample.startedAt + sample.ms
    bounds[key] = { from: Math.min(found?.from ?? sample.startedAt, sample.startedAt), to: Math.max(found?.to ?? end, end) }
  }
  return Object.entries(bounds).map(([key, one]) => ({ phase: (JSON.parse(key) as string[])[1] ?? '', ms: one.to - one.from }))
}

const NO_SAMPLE: PhaseSample = { total: 0, count: 0, tools: 0, toolCount: 0, span: 0, spanCount: 0 }

export const statsOf = (known: PhaseSamples, phase: string): PhaseSample => ({ ...NO_SAMPLE, ...known[phase] })

// One journal's samples at a time, filed under the workflow each agent worked for: a span is measured within a journal.
export const withJournalSamples = (known: WorkflowSamples, samples: Sample[]): WorkflowSamples => {
  const grouped: Record<string, Sample[]> = {}
  for (const sample of samples) (grouped[sample.workflow ?? ''] ??= []).push(sample)
  return { ...known, ...Object.fromEntries(Object.entries(grouped).map(([name, list]) => [name, withSamples(known[name] ?? {}, list)])) }
}

export const withSamples = (known: PhaseSamples, samples: Sample[]): PhaseSamples => {
  const merged: PhaseSamples = { ...known }
  for (const sample of samples) {
    const before = statsOf(merged, sample.phase)
    merged[sample.phase] = {
      ...before,
      total: before.total + sample.ms,
      count: before.count + 1,
      tools: before.tools + (sample.tools ?? 0),
      toolCount: before.toolCount + (sample.tools === null ? 0 : 1),
    }
  }
  for (const one of spansOf(samples)) {
    const before = statsOf(merged, one.phase)
    merged[one.phase] = { ...before, span: before.span + one.ms, spanCount: before.spanCount + 1 }
  }
  return merged
}

const peersOf = (agents: WorkflowAgent[], agent: WorkflowAgent): WorkflowAgent[] =>
  agents.filter(
    other =>
      other.id !== agent.id && (other.phase ?? NO_PHASE) === (agent.phase ?? NO_PHASE) && other.state === 'done' && other.endedAt !== null,
  )

export const typicalMs = (known: PhaseSamples, agents: WorkflowAgent[], agent: WorkflowAgent): number | null => {
  const stats = statsOf(known, agent.phase ?? NO_PHASE)
  const peers = peersOf(agents, agent)
  const count = stats.count + peers.length
  const own = peers.reduce((sum, other) => sum + ((other.endedAt ?? other.startedAt) - other.startedAt), 0)
  return count === 0 ? null : (stats.total + own) / count
}

export const typicalTools = (known: PhaseSamples, agents: WorkflowAgent[], agent: WorkflowAgent): number | null => {
  const stats = statsOf(known, agent.phase ?? NO_PHASE)
  const peers = peersOf(agents, agent)
  const count = stats.toolCount + peers.length
  const own = peers.reduce((sum, other) => sum + other.tools, 0)
  return count === 0 ? null : (stats.tools + own) / count
}

export const isSlow = (agent: WorkflowAgent, typical: number | null, at: number): boolean =>
  typical !== null && (agent.endedAt ?? at) - agent.startedAt > SLOW_FACTOR * typical

export const throughputOf = (agent: WorkflowAgent): number | null => {
  if (agent.streamKind === null || agent.firstChunkAt === null || agent.lastChunkAt === null || agent.streamChars === 0) return null
  const span = agent.lastChunkAt - agent.firstChunkAt
  return span < 1000 ? null : agent.streamChars / CHARS_PER_TOKEN / (span / 1000)
}

export const liveSignalOf = (agent: WorkflowAgent, at: number): string | null => {
  if (agent.state !== 'running') return null
  if (agent.openCalls > 0) return agent.toolSince !== null && at - agent.toolSince > Math.max(STALL_TOOL_MS, agent.toolBudget ?? 0) ? 'long tool' : null
  if (agent.waitingSince !== null) return at - agent.waitingSince > STALL_WAIT_MS ? 'waiting' : null
  const idle = at - Math.max(agent.lastActiveAt, agent.lastChunkAt ?? 0)
  if (idle > STALL_IDLE_MS) return `idle ${Math.floor(idle / 60_000)}m`
  const rate = throughputOf(agent)
  const span = (agent.lastChunkAt ?? 0) - (agent.firstChunkAt ?? at)
  return rate !== null && span > STALL_SLOW_MS && rate < SLOW_RATE ? 'slow' : null
}

export const stallReasons = (agent: WorkflowAgent, typical: number | null, at: number): string[] => {
  if (agent.state !== 'running') return []
  return [
    liveSignalOf(agent, at) ?? '',
    agent.tools > (typical === null ? STALL_TOOLS : SLOW_FACTOR * typical) ? `${agent.tools} tools` : '',
    agent.context > STALL_CONTEXT ? `ctx ${kilo(agent.context)}` : '',
  ]
    .filter(reason => reason !== '')
    .map(reason => `⚠ ${reason}`)
}

const STREAM_LABELS: Record<StreamKind, string> = { thinking: 'thinking', output: 'output', tool: 'tool' }

export const characters = (count: number): string => {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M chars`
  const tenths = Math.round(count / 100)
  if (tenths >= 100) return `${Math.round(count / 1000)}k chars`
  if (count >= 1000) return `${(tenths / 10).toFixed(1)}k chars`
  return `${count} chars`
}

export const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`
}

export const activityOf = (agent: WorkflowAgent, at: number): string | null => {
  if (agent.state !== 'running') return null
  if (agent.openCalls > 0 && agent.toolSince !== null) return `tool ${agent.lastTool ?? '?'} ${elapsed(at - agent.toolSince)}`
  if (agent.waitingSince !== null) return `○ waiting model ${elapsed(at - agent.waitingSince)}`
  if (agent.streamKind === null) return null
  if (agent.streamChars === 0) return `● ${STREAM_LABELS[agent.streamKind]}${agent.firstChunkAt === null ? '' : ` · ${elapsed(at - agent.firstChunkAt)}`}`
  const rate = throughputOf(agent)
  return `● ${STREAM_LABELS[agent.streamKind]} · ${characters(agent.streamChars)}${rate === null ? '' : ` · ${Math.round(rate)} tok/s`}`
}

export const attemptsOf = (agents: WorkflowAgent[]): Record<string, number> => {
  const seen: Record<string, number> = {}
  const attempts: Record<string, number> = {}
  for (const agent of [...agents].sort((a, b) => a.startedAt - b.startedAt || a.index - b.index)) {
    if (agent.state !== 'interrupted') seen[agent.label] = (seen[agent.label] ?? 0) + 1
    attempts[agent.id] = seen[agent.label] ?? 1
  }
  return attempts
}

export const isPhaseDone = (tdd: TddMarks | null): boolean =>
  tdd !== null && tdd.red === DONE && tdd.green === DONE && tdd.cost === DONE

export const isStepDone = (step: Step): boolean =>
  (step.isDone || isPhaseDone(step.tdd)) && step.corrections.every(one => isPhaseDone(one.tdd))

export const isStepStarted = (step: Step): boolean =>
  [step.tdd, ...step.corrections.map(one => one.tdd)].some(
    tdd => tdd !== null && (tdd.red === DONE || tdd.green === DONE || tdd.cost === DONE),
  )

export const markOf = (value: string): string => (value === DONE ? '✓' : value === '' || value === '⬜' ? '·' : value)

export const parseSheet = (text: string, path: string): Sheet => {
  const lines = text.split(/\r?\n/)
  const title = lines.find(line => line.startsWith('# '))?.slice(2).trim() ?? ''
  const lot = SHEET_PATTERN.exec(path)?.[1] ?? /PLAN-(F\d+)/.exec(title)?.[1] ?? '?'
  const name = title
    .replace(/\s+—\s+✅ DONE.*$/, '')
    .split(' — ')
    .slice(1)
    .join(' — ')
  const steps: Step[] = []
  let section = ''
  let hypotheses = 0

  for (const line of lines) {
    if (line.startsWith('## ')) {
      section = line.slice(3).trim()
      continue
    }
    if ((/^(H[yi]poth[eè]ses|Assumptions)/i.test(section) || section.includes('<!-- kit:assumptions -->')) && /^\s*(?:[-*]\s+)?\**H\d+\b/.test(line)) hypotheses += 1
    if (!/^(D[eé]roulement TDD|TDD sequence)/i.test(section)) continue

    const step = /^### (?:[EÉ]tape|Step) (\S+) — (.+)$/.exec(line)
    if (step) {
      const heading = step[2] ?? ''
      steps.push({
        number: step[1] ?? '',
        title: heading.replace(/\s+—\s+✅ DONE.*$/, ''),
        isDone: heading.includes('✅ DONE'),
        tdd: null,
        corrections: [],
      })
      continue
    }
    const current = steps[steps.length - 1]
    if (current === undefined) continue

    if (line.startsWith('✅ DONE')) {
      current.isDone = true
      continue
    }

    const correction = /^(?:#{3,4} )?Correction (C\d+) — (.+)$/.exec(line)
    if (correction) {
      current.corrections.push({ id: correction[1] ?? '', finding: correction[2] ?? '', tdd: null })
      continue
    }
    const tdd = /^TDD ?: RED (\S+) · GREEN (\S+) · CO[US]T (\S+)/.exec(line)
    if (tdd) {
      const marks: TddMarks = { red: tdd[1] ?? '', green: tdd[2] ?? '', cost: tdd[3] ?? '' }
      const owner = current.corrections[current.corrections.length - 1] ?? current
      if (owner.tdd === null) owner.tdd = marks
    }
  }

  const isDone = title.includes('✅ DONE') || (steps.length > 0 && steps.every(isStepDone))
  const cycles = parseCycles(text)
  return { lot, name, isDone, steps, hypotheses, ...(cycles === null ? {} : { cycles }) }
}

export const parseCycles = (text: string): SheetCycle[] | null => {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => line.trim() === CYCLES_SECTION)
  if (start < 0) return null
  const end = lines.findIndex((line, at) => at > start && line.startsWith('## '))
  const fenced = /```json[ \t]*\n([\s\S]*?)\n```/.exec(lines.slice(start + 1, end < 0 ? undefined : end).join('\n'))?.[1]
  const block = fenced === undefined ? null : recordOf(fenced)
  const listed = Array.isArray(block?.cycles) ? (block.cycles as unknown[]) : []
  const cycles = listed.flatMap((one, at): SheetCycle[] => {
    const fields = one !== null && typeof one === 'object' ? (one as Record<string, unknown>) : null
    const behaviour = textOf(fields?.behaviour)
    if (fields === null || behaviour === null) return []
    const said = (key: string) => {
      const text = textOf(fields[key])?.trim() ?? ''
      return text === '' ? {} : { [key]: text }
    }
    const methods = (Array.isArray(fields.methods) ? (fields.methods as unknown[]) : []).flatMap(one => {
      const method = textOf(one)?.trim() ?? ''
      return method === '' ? [] : [method]
    })
    return [
      {
        id: textOf(fields.id) ?? `${at + 1}`,
        behaviour,
        wave: typeof fields.wave === 'number' ? fields.wave : 1,
        guard: fields.guard === true,
        state: 'pending',
        unreachable: [],
        ...said('rmcu'),
        ...said('level'),
        ...said('testClass'),
        ...said('observation'),
        ...(methods.length === 0 ? {} : { methods }),
      },
    ]
  })
  return cycles.length === 0 ? null : cycles
}

export const cycleSlugOf = (behaviour: string): string =>
  behaviour
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)

const fieldsOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

export const cycleProgressOf = (cycle: SheetCycle, saved: string | null): SheetCycle => {
  const state = saved === null ? null : recordOf(saved)
  const red = fieldsOf(state?.red)
  if (red === null) return { ...cycle, state: 'pending', unreachable: [], written: [] }
  const green = fieldsOf(state?.green)
  const unreachable = (Array.isArray(red.unreachable) ? (red.unreachable as unknown[]) : []).flatMap(one => {
    const method = textOf(fieldsOf(one)?.method)
    return method === null ? [] : [method]
  })
  const written = (Array.isArray(red.table) ? (red.table as unknown[]) : []).flatMap((one): WrittenTest[] => {
    const test = textOf(fieldsOf(one)?.test)?.trim() ?? ''
    return test === '' ? [] : [{ test, case: textOf(fieldsOf(one)?.case)?.trim() ?? '' }]
  })
  const isGreen = green?.status === 'GREEN' && green.exit === 0
  // An empty table means no test written only when `removed` or `unreachable` says why (checkRed of run-lot).
  const noTestWritten = Array.isArray(red.table) && red.table.length === 0 && (unreachable.length > 0 || (Array.isArray(red.removed) && red.removed.length > 0))
  const needsNoGreen = red.status === 'ALREADY_GREEN' || cycle.guard || noTestWritten
  return { ...cycle, state: isGreen || needsNoGreen ? 'done' : 'red', unreachable, written }
}

// A test of a cycle as the tests view shows it: planned by the sheet, written at RED (red until its cycle is
// green), green, or left unwritten as unreachable. `said` is the use case the RED table gives it, or, before it
// is written, its method name read as words.
export type TestState = 'planned' | 'red' | 'green' | 'unreachable'

// `qualified` is the name a test filter takes: the class and the method when the sheet names the class.
export type CycleTest = { method: string; qualified: string; said: string; state: TestState; isPlanned: boolean }

// `ArchiveProductTests.ShouldSave_WhenX` in the sheet, `tests/…/ArchiveProductTests.cs::ShouldSave_WhenX` or a
// backticked name in a RED table: the method alone.
export const methodNameOf = (test: string): string => {
  const bare = test.replace(/`/g, '').trim().split(/\s+/)[0] ?? ''
  return bare.split(/::|[.\\/]/).filter(one => one !== '' && !/^cs$/i.test(one)).pop() ?? bare
}

export const wordsOf = (method: string): string => {
  const words = method
    .replace(/_+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return words === '' ? method : `${words[0]!.toUpperCase()}${words.slice(1)}`
}

export const cycleTestsOf = (cycle: SheetCycle): CycleTest[] => {
  const written = cycle.written ?? []
  const writtenState: TestState = cycle.state === 'done' ? 'green' : 'red'
  const qualify = (method: string) => (cycle.testClass === undefined ? method : `${cycle.testClass}.${method}`)
  const matching = (method: string) => written.find(one => methodNameOf(one.test) === methodNameOf(method))
  const planned = (cycle.methods ?? []).map((method): CycleTest => {
    const name = methodNameOf(method)
    const found = matching(method)
    const isUnreachable = cycle.unreachable.some(one => methodNameOf(one) === name)
    return {
      method: name,
      qualified: qualify(name),
      said: found !== undefined && found.case !== '' ? found.case : wordsOf(name),
      state: isUnreachable ? 'unreachable' : found !== undefined ? writtenState : 'planned',
      isPlanned: true,
    }
  })
  const known = new Set(planned.map(one => one.method))
  const extra = written
    .filter(one => !known.has(methodNameOf(one.test)))
    .map((one): CycleTest => ({ method: methodNameOf(one.test), qualified: qualify(methodNameOf(one.test)), said: one.case !== '' ? one.case : wordsOf(methodNameOf(one.test)), state: writtenState, isPlanned: false }))
  return [...planned, ...extra]
}

// The rule and use case ids a cycle's `rmcu` cites, global (`CAT-RM-003`) or local (`RM-01`), in their order.
export const rulesOf = (rmcu: string | undefined): string[] => [...new Set((rmcu ?? '').match(/\b(?:[A-Z][A-Z0-9]*-)*(?:RM|CU)-\d+\b/g) ?? [])]

export type RuleTests = { rule: string; tests: (CycleTest & { batch: string; cycle: string })[] }

// The tests of every batch regrouped under each rule or use case their cycle cites, rules first, then use cases,
// each in id order; a cycle citing none goes under `—`.
export const testsByRuleOf = (sheets: Sheet[]): RuleTests[] => {
  const groups = new Map<string, RuleTests['tests']>()
  for (const sheet of sheets) {
    for (const cycle of sheet.cycles ?? []) {
      const rules = rulesOf(cycle.rmcu)
      for (const rule of rules.length === 0 ? [NO_PHASE] : rules) {
        groups.set(rule, [...(groups.get(rule) ?? []), ...cycleTestsOf(cycle).map(one => ({ ...one, batch: sheet.lot, cycle: cycle.id }))])
      }
    }
  }
  const rank = (rule: string) => (rule === NO_PHASE ? 2 : /(?:^|-)CU-\d+$/.test(rule) ? 1 : 0)
  return [...groups]
    .map(([rule, tests]) => ({ rule, tests }))
    .sort((a, b) => rank(a.rule) - rank(b.rule) || a.rule.localeCompare(b.rule, 'en', { numeric: true }))
}

export const testTally = (tests: CycleTest[]): { green: number; total: number } => ({
  green: tests.filter(one => one.state === 'green').length,
  total: tests.filter(one => one.state !== 'unreachable').length,
})

// Since 2.6.0 one agent runs a whole cycle, labelled `RED <id> w<wave> … +GREEN`: it writes the cycle's RED
// state once its checkpoint passes, so a RED state under that agent still running means it is at GREEN.
const BOTH_STAGES = / \+GREEN(?: (?:haiku|sonnet|opus))?$/i

export const withLiveCycles = (sheet: Sheet, agents: WorkflowAgent[]): Sheet => {
  if (sheet.cycles === undefined) return sheet
  const running = agents.filter(agent => agent.state === 'running').map(agent => agent.label)
  const runningAs = (phase: string, id: string) => running.find(label => label.startsWith(`${phase} ${id} `))
  const cycles = sheet.cycles.map((one): SheetCycle => {
    const red = runningAs('RED', one.id)
    if (red !== undefined && BOTH_STAGES.test(red) && one.state !== 'pending') return { ...one, state: 'red', live: 'GREEN' }
    if (red !== undefined) return { ...one, state: 'pending', live: 'RED' }
    if (runningAs('GREEN', one.id) !== undefined) return { ...one, state: one.state === 'done' ? 'red' : one.state, live: 'GREEN' }
    // Its agent is gone and the cycle is not done: that attempt was refused, a `✓` on the agent only says it ended.
    const isTried = agents.some(agent => (agent.state === 'done' || agent.state === 'error') && BOTH_STAGES.test(agent.label) && agent.label.startsWith(`RED ${one.id} `))
    return isTried && one.state !== 'done' ? { ...one, refused: one.state === 'red' ? 'GREEN' : 'RED' } : one
  })
  return { ...sheet, cycles }
}

// A cycle agent shows the stage it is at, `RED` or `GREEN`, its `+GREEN` dropped: the phase title names both.
export const stageLabelOf = (agent: WorkflowAgent, sheet: Sheet | null): string => {
  if (!BOTH_STAGES.test(agent.label)) return agent.label
  const label = agent.label.replace(BOTH_STAGES, '')
  const id = /^RED (\S+) /.exec(label)?.[1]
  const isGreen = agent.state === 'running' && sheet?.cycles?.find(one => one.id === id)?.live === 'GREEN'
  return isGreen ? label.replace(/^RED /, 'GREEN ') : label
}

// The RED phase of a run-lot without a GREEN phase holds both stages of each cycle.
export const phaseTitleOf = (run: WorkflowRun, title: string): string =>
  title === 'RED' && !run.phases.includes('GREEN') ? 'RED · GREEN' : isSyncRun(run) && title.startsWith(SYNC_PHASE) ? title.slice(SYNC_PHASE.length) : title

export const isSheetDone = (sheet: Sheet): boolean =>
  sheet.isDone || (sheet.cycles !== undefined && sheet.cycles.every(one => one.state === 'done'))

export type PhaseRow = {
  title: string
  detail: string | null
  mark: 'done' | 'running' | 'pending'
  agents: WorkflowAgent[]
  earlier: WorkflowAgent[]
  span: number
}

const isLive = (agent: WorkflowAgent): boolean => agent.state !== 'interrupted'

const phaseTitles = (run: WorkflowRun): string[] => {
  const titles = [...run.phases]
  if (isSyncRun(run)) titles.splice(titles.indexOf(SYNC_SCAN) + 1, 0, ...syncTitlesOf(run).filter(title => !titles.includes(title)))
  for (const agent of run.agents) {
    const title = agent.phase ?? NO_PHASE
    if (!titles.includes(title)) titles.push(title)
  }
  return titles
}

export type Passes = { start: number | null; count: number }

export const passesOf = (run: WorkflowRun): Passes => {
  const titles = phaseTitles(run)
  const rank = (title: string): number => {
    const mates = [...PARALLEL_PHASES, ...INTERLEAVED_PHASES].find(group => group.includes(title)) ?? [title]
    const found = mates.map(one => titles.indexOf(one)).filter(index => index >= 0)
    return found.length === 0 ? -1 : Math.min(...found)
  }
  let top = -1
  let passes: Passes = { start: null, count: 1 }
  for (const agent of run.agents.filter(isLive).sort((a, b) => a.startedAt - b.startedAt || a.index - b.index)) {
    if (agent.phase === null || CONDITIONAL_PHASES.includes(agent.phase)) continue
    const one = rank(agent.phase)
    if (one < top) passes = { start: agent.startedAt, count: passes.count + 1 }
    top = one < top ? one : Math.max(top, one)
  }
  return passes
}

export const isStaleReport = (agents: WorkflowAgent[], agent: WorkflowAgent): boolean =>
  agent.phase === REPORT_PHASE &&
  agent.endedAt !== null &&
  agents.some(other => other.phase !== REPORT_PHASE && isLive(other) && other.startedAt > (agent.endedAt ?? 0))

export const phaseRows = (run: WorkflowRun, at: number): PhaseRow[] => {
  const titles = phaseTitles(run)
  const { start } = passesOf(run)
  const isCurrent = (agent: WorkflowAgent): boolean => start === null || agent.startedAt >= start
  const reached = Math.max(-1, ...run.agents.filter(agent => isLive(agent) && isCurrent(agent) && !CONDITIONAL_PHASES.includes(agent.phase ?? NO_PHASE)).map(agent => titles.indexOf(agent.phase ?? NO_PHASE)))
  const rows = titles
    .map((title, index) => {
      const all = run.agents.filter(agent => (agent.phase ?? NO_PHASE) === title)
      const isReached = index <= reached || CONDITIONAL_PHASES.includes(title)
      const agents = isReached ? all : all.filter(isCurrent)
      const earlier = isReached ? [] : all.filter(agent => !isCurrent(agent))
      const isRunning = agents.some(agent => agent.state === 'running')
      const timed = agents.some(isCurrent) ? agents.filter(isCurrent) : agents
      const starts = timed.map(agent => agent.startedAt)
      const ends = timed.map(agent => agent.endedAt ?? at)
      const span = timed.length === 0 ? 0 : Math.max(...ends) - Math.min(...starts)
      const settled = isSyncRun(run) && title.startsWith(SYNC_PHASE) && all.length === 0 && ['marked', 'written'].includes(syncStateOf(run, title).state)
      const mark: PhaseRow['mark'] = isRunning ? 'running' : (isReached && agents.some(isLive)) || settled ? 'done' : 'pending'
      return { title, detail: run.details[title] ?? null, mark, agents, earlier, span }
    })
    .filter(row => row.title !== NO_PHASE || row.agents.length > 0 || row.earlier.length > 0)
  return besideInterrupted(rows)
}

const besideInterrupted = (rows: PhaseRow[]): PhaseRow[] => {
  const isConditional = (row: PhaseRow | undefined): boolean => row !== undefined && CONDITIONAL_PHASES.includes(row.title) && row.agents.length > 0
  const ordered = rows.filter(row => !isConditional(row))
  for (const row of rows.filter(isConditional)) {
    const from = Math.min(...row.agents.map(agent => agent.startedAt))
    const lastBefore = (other: PhaseRow): number => Math.max(-Infinity, ...other.agents.map(agent => agent.startedAt).filter(start => start <= from))
    const interrupted = ordered.filter(other => !CONDITIONAL_PHASES.includes(other.title)).sort((a, b) => lastBefore(b) - lastBefore(a))[0]
    let at = interrupted === undefined || lastBefore(interrupted) === -Infinity ? ordered.length : ordered.indexOf(interrupted) + 1
    while (isConditional(ordered[at])) at += 1
    ordered.splice(at, 0, row)
  }
  return ordered
}

export type CurrentStep = {
  row: PhaseRow
  index: number
  total: number
  done: number
  running: number
}

export const currentStep = (run: WorkflowRun, rows: PhaseRow[]): CurrentStep | null => {
  if (run.status !== 'running') return null
  const running = rows.map(row => row.mark).lastIndexOf('running')
  const index = running >= 0 ? running : rows.findIndex(row => row.mark === 'pending')
  const row = rows[index]
  if (row === undefined) return null
  const active = row.agents.filter(agent => agent.state === 'running').length
  return { row, index, total: rows.length, done: row.agents.length - active, running: active }
}

export const phaseTypical = (known: PhaseSamples, title: string): number | null => {
  const stats = statsOf(known, title)
  if (stats.spanCount > 0) return stats.span / stats.spanCount
  return stats.count > 0 ? stats.total / stats.count : null
}

export const remainingMs = (run: WorkflowRun, rows: PhaseRow[], known: PhaseSamples): number | null => {
  if (run.status !== 'running') return null
  const groups: PhaseRow[][] = []
  for (const row of rows.filter(one => one.mark === 'running' || (one.mark === 'pending' && !CONDITIONAL_PHASES.includes(one.title)))) {
    const mates = PARALLEL_PHASES.find(group => group.includes(row.title)) ?? []
    const placed = groups.find(group => group.some(other => mates.includes(other.title)))
    if (placed === undefined) groups.push([row])
    else placed.push(row)
  }
  const left = (row: PhaseRow): number | null => {
    const typical = phaseTypical(known, row.title)
    return typical === null ? null : row.mark === 'running' ? Math.max(0, typical - row.span) : typical
  }
  const parts = groups.flatMap(group => {
    const lefts = group.map(left).filter((one): one is number => one !== null)
    return lefts.length === 0 ? [] : [Math.max(...lefts)]
  })
  return parts.length === 0 ? null : parts.reduce((sum, part) => sum + part, 0)
}

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

export const fit = (text: string, width: number): string =>
  width < 1 ? '' : text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text

export const wrapWords = (text: string, width: number): string[] => {
  if (width < 1) return []
  const lines: string[] = []
  let line = ''
  for (const word of oneLine(text).split(' ').filter(one => one !== '')) {
    const candidate = line === '' ? word : `${line} ${word}`
    if (candidate.length <= width) {
      line = candidate
      continue
    }
    if (line !== '') lines.push(line)
    let rest = word
    while (rest.length > width) {
      lines.push(rest.slice(0, width))
      rest = rest.slice(width)
    }
    line = rest
  }
  return line === '' ? lines : [...lines, line]
}

export type ReasonLine = { text: string; kind: 'cause' | 'item' | 'context' }

const REASON_CONTEXT_LINES = 2
const REASON_ITEMS = 8
const REASON_CAUSE_LINES = 8
const LIST_ITEM_WORDS = 6

const OPENING = '([{«“'
const CLOSING = ')]}»”'

const topLevelItems = (text: string): string[] => {
  const items: string[] = []
  let depth = 0
  let quoted = false
  let current = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    if (char === '"') quoted = !quoted
    else if (OPENING.includes(char)) depth++
    else if (CLOSING.includes(char)) depth = Math.max(0, depth - 1)
    if (depth === 0 && !quoted && char === ',' && text[i + 1] === ' ') {
      items.push(current.trim())
      current = ''
      i++
      continue
    }
    current += char
  }
  return [...items, current.trim()].filter(one => one !== '')
}

const isList = (items: string[]): boolean =>
  items.length >= 2 && items.every(item => item.split(' ').length <= LIST_ITEM_WORDS && !/[.;:]\s/.test(item))

const capped = (lines: string[], max: number, width: number): string[] => {
  if (lines.length <= max) return lines
  const shown = lines.slice(0, max)
  const last = shown[max - 1]!
  shown[max - 1] = `${last.length < width ? last : last.slice(0, width - 1)}…`
  return shown
}

const proseLines = (text: string, width: number): string[] =>
  text
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .flatMap(sentence => wrapWords(sentence, width))

const itemLines = (item: string, width: number): string[] =>
  wrapWords(item, width - 2).map((text, i) => `${i === 0 ? '• ' : '  '}${text}`)

export const reasonLines = (reason: string, width: number): ReasonLine[] => {
  const segments = oneLine(reason).split(' — ').filter(one => one !== '')
  if (segments.length === 0) return []
  const cause = segments[segments.length - 1]!
  const context = segments.slice(0, -1).join(' — ')
  const listed = /^([^:]{1,80}):\s+(.+)$/.exec(cause)
  const items = listed === null ? [] : topLevelItems(listed[2]!)
  const head: ReasonLine[] = isList(items)
    ? [
        ...wrapWords(`${listed![1]}:`, width).map(text => ({ text, kind: 'cause' as const })),
        ...items.slice(0, REASON_ITEMS).flatMap(item => itemLines(item, width).map(text => ({ text, kind: 'item' as const }))),
        ...(items.length > REASON_ITEMS ? [{ text: `  … ${items.length - REASON_ITEMS} more`, kind: 'item' as const }] : []),
      ]
    : capped(proseLines(cause, width), REASON_CAUSE_LINES, width).map(text => ({ text, kind: 'cause' as const }))
  const shown = capped(wrapWords(context, width), REASON_CONTEXT_LINES, width)
  return [...head, ...shown.map(text => ({ text, kind: 'context' as const }))]
}

export const withoutRepeated = (reason: string, repeated: string[]): string => {
  const quoted = repeated.map(oneLine).filter(one => one !== '')
  return quoted.reduce((text, one) => (text.endsWith(` — ${one}`) ? text.slice(0, -one.length - 3) : text), oneLine(reason))
}

const emptyRun = (runId: string, at: number): WorkflowRun => ({
  runId,
  name: 'workflow',
  argument: null,
  phases: [],
  details: {},
  transcriptDir: null,
  startedAt: at,
  launchedAt: at,
  durationMs: null,
  status: 'running',
  outcome: null,
  audit: null,
  sheet: null,
  agents: [],
  child: null,
  plan: null,
  lots: [],
})

const completeAgent = (agent: WorkflowAgent): WorkflowAgent => ({
  ...agent,
  lastActiveAt: agent.lastActiveAt ?? agent.startedAt,
  openCalls: agent.openCalls ?? 0,
  toolSince: agent.toolSince ?? null,
  waitingSince: agent.waitingSince ?? null,
  firstChunkAt: agent.firstChunkAt ?? null,
  lastChunkAt: agent.lastChunkAt ?? null,
  streamKind: agent.streamKind ?? null,
  streamChars: agent.streamChars ?? 0,
  structured: agent.structured ?? null,
  calls: agent.calls ?? [],
  lot: agent.lot ?? null,
})

const QUIET = { toolSince: null, waitingSince: null, firstChunkAt: null, streamKind: null } as const

export const completeRun = (run: WorkflowRun): WorkflowRun => {
  const outcome = run.outcome as Outcome | string | null | undefined
  return {
    ...emptyRun(run.runId, run.startedAt),
    ...run,
    outcome: typeof outcome === 'string' ? { label: outcome, reason: null, report: null } : (outcome ?? null),
    agents: (run.agents ?? []).map(completeAgent),
    child: run.child ?? null,
    plan: run.plan ?? null,
    lots: run.lots ?? [],
  }
}

const withRun = (list: WorkflowRun[], runId: string, at: number, change: (run: WorkflowRun) => WorkflowRun) => {
  const found = list.find(run => run.runId === runId)
  const changed = change(found === undefined ? emptyRun(runId, at) : completeRun(found))
  const rest = list.filter(run => run.runId !== runId)
  return [...rest, changed].slice(-KEPT_RUNS)
}

const withAgent = (list: WorkflowRun[], agentId: string, change: (agent: WorkflowAgent) => WorkflowAgent) =>
  list.map(run =>
    run.agents.some(agent => agent.id === agentId)
      ? { ...run, agents: run.agents.map(agent => (agent.id === agentId ? change(completeAgent(agent)) : agent)) }
      : run,
  )

const withRequest = (list: WorkflowRun[], agentId: string, used: ModelUsage, effort: string | null, at: number) =>
  withAgent(list, agentId, agent => ({
    ...agent,
    context: promptTokens(used),
    effort: effort ?? agent.effort,
    contextStart: agent.contextStart === 0 ? promptTokens(used) : agent.contextStart,
    contextPeak: Math.max(agent.contextPeak, promptTokens(used)),
    tokens: agent.tokens + promptTokens(used) + used.output_tokens,
    lastActiveAt: at,
  }))

const withInterrupted = (list: WorkflowRun[], runId: string, before: number) =>
  list.map(run =>
    run.runId === runId
      ? { ...run, agents: run.agents.map(agent => (agent.state === 'running' && agent.startedAt < before ? interrupted(agent) : agent)) }
      : run,
  )

const withAudit = (list: WorkflowRun[], agentId: string, audit: AuditVerdict) =>
  list.map(run => {
    const agent = run.agents.find(one => one.id === agentId)
    if (agent === undefined) return run
    const lot = agent.lot ?? null
    return lot === null || !run.child ? { ...run, audit } : { ...run, lots: withLot(run.lots ?? [], lot, one => ({ ...one, audit })) }
  })

const interrupted = (agent: WorkflowAgent): WorkflowAgent => {
  const kept = completeAgent(agent)
  return { ...kept, ...QUIET, state: 'interrupted', endedAt: kept.lastActiveAt, openCalls: 0 }
}

const isFollowed = (list: WorkflowRun[], agentId: string) =>
  list.some(run => run.status === 'running' && run.agents.some(agent => agent.id === agentId))

const SVG_PAD = 10
const SVG_TOP = 32
const SMALL_PX = 5.6
const NEUTRAL = '#2a78d6'
const STATUS = { good: '#0ca30c', warning: '#fab219', serious: '#ec835a', critical: '#d03b3b' } as const

export const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export const svgHeight = (source: string): number => Number(/<svg[^>]*\sheight="(\d+)"/.exec(source)?.[1] ?? 0)

export const svgWidth = (source: string): number => Number(/<svg[^>]*\swidth="(\d+)"/.exec(source)?.[1] ?? 0)

const px = (value: number): string => `${Math.round(value * 10) / 10}`

const textWidth = (text: string, size: number): number => [...text].length * size

const cut = (text: string, chars: number): string => ([...text].length > chars ? `${[...text].slice(0, chars - 1).join('')}…` : text)

const CYCLE_PHASES = INTERLEAVED_PHASES.flat()

const CYCLE_LABEL = new RegExp(`^(?:${CYCLE_PHASES.join('|')}) (\\S+)(?: w\\d+)? (.*?)(?: (?:haiku|sonnet|opus))?$`, 'i')

const counted = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

// What the run files say beside the agents: the workflow's and its scripts' lines of
// `run/.work.jsonl`, the user's answers of `run/.pane.jsonl` (written by this mod alone, whole),
// the notes and answers of `run/.page.jsonl` (written by the plan-review page alone),
// the `## To validate` sections of the reports. Every view below reads them, never a copy of its own.
type Fields = Record<string, unknown>

const recordsOf = (lines: WorkLine[]): Fields[] => lines as Fields[]

export const paneFileOf = (root: string): string => `${root}/${PANE_FILE}`

export const pageFileOf = (root: string): string => `${root}/${PAGE_FILE}`

export const runRootOfRun = (run: WorkflowRun): string | null => {
  const sheet = run.plan ?? sheetPathOf(run.argument)
  return sheet === null ? null : runRootOf(sheet)
}

export type Contest = { gap: string; harm: string; answer: string | null; text: string | null }

export type AuditRound = { round: number; open: number; after: number | null; files: number; contested: Contest[]; diverged: boolean }

const gapKey = (text: string): string => text.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

const isSameGap = (a: string, b: string): boolean => {
  const x = gapKey(a)
  const y = gapKey(b)
  return x !== '' && y !== '' && (x === y || x.startsWith(y.slice(0, 60)) || y.startsWith(x.slice(0, 60)))
}

// The last line of a (batch, round) wins: the fix writes it, the resume audit adds `after`.
export const auditRoundsOf = (lines: WorkLine[], batch: string): AuditRound[] => {
  const last = new Map<number, Fields>()
  for (const line of recordsOf(lines)) {
    const round = numberOf(line.round)
    if (line.kind === 'audit-round' && line.batch === batch && round !== null) last.set(round, line)
  }
  return [...last.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([round, line]) => {
      const responses = (Array.isArray(line.responses) ? (line.responses as unknown[]) : []).flatMap(one => (fieldsOf(one) === null ? [] : [fieldsOf(one)!]))
      const contested = (Array.isArray(line.contested) ? (line.contested as unknown[]) : []).flatMap((one): Contest[] => {
        const fields = fieldsOf(one)
        const gap = textOf(fields?.gap)
        if (gap === null) return []
        const response = responses.find(other => isSameGap(textOf(other.gap) ?? '', gap))
        return [{ gap, harm: textOf(fields?.harm) ?? '', answer: textOf(response?.answer), text: textOf(response?.text) }]
      })
      const files = Array.isArray(line.files) ? line.files.length : (numberOf(line.files) ?? 0)
      return { round, open: numberOf(line.open) ?? 0, after: numberOf(line.after), files, contested, diverged: line.diverged === true }
    })
}

export const roundLine = (round: AuditRound): string =>
  `R${round.round} findings ${round.open}${round.after === null ? '' : ` → ${round.after}`} · files ${round.files}${round.diverged ? ' · diverging, rounds stopped' : ''}`

export const contestLine = (contest: Contest): string =>
  `contested: ${contest.gap} — harm: ${contest.harm} → ${contest.answer === null ? 'no response' : `${contest.answer}${contest.text === null ? '' : `: ${contest.text}`}`}`

export type Attempt = { step: string; n: number; reason: string }

export const attemptLinesOf = (lines: WorkLine[], batch: string): Attempt[] =>
  recordsOf(lines).flatMap(line => {
    const step = textOf(line.step)
    const n = numberOf(line.n)
    return line.kind === 'attempt' && line.batch === batch && step !== null && n !== null ? [{ step, n, reason: textOf(line.reason) ?? '—' }] : []
  })

const bare = (text: string): string => text.replace(/…$/, '').trim().toLowerCase()

// An attempt names its step `RED <behaviour ≤60…>`, an agent its cycle `RED <id> w<wave> <behaviour ≤40…>`:
// the two behaviours, cut differently, meet on their common start. Other steps name the agent's label
// (`Design`, `Declaratives`) or its phase (`Global green`, `Closing`).
export const isAttemptOf = (step: string, agent: WorkflowAgent): boolean => {
  const cycle = /^(RED|GREEN) (.+)$/.exec(step)
  const label = CYCLE_LABEL.exec(agent.label)
  if (cycle === null) return label === null && (agent.label.toLowerCase() === step.toLowerCase() || (STEP_PHASES.includes(step) && agent.phase === step))
  // A cycle agent (`RED <id> … +GREEN`) runs both stages: a GREEN step is its retry too.
  if (label === null || !(agent.label.toUpperCase().startsWith(`${cycle[1]} `) || BOTH_STAGES.test(agent.label))) return false
  const wanted = bare(cycle[2] ?? '')
  const named = bare(label[2] ?? '')
  return wanted !== '' && named !== '' && (wanted.startsWith(named) || named.startsWith(wanted))
}

export type Retry = { attempt: number; reasons: string[] }

// Attempt n carries why attempt n-1 was rejected: the k-th agent of a step lists the reasons of 2..k.
export const retryOf = (agents: WorkflowAgent[], agent: WorkflowAgent, attempts: Attempt[]): Retry | null => {
  const mine = attempts.filter(one => isAttemptOf(one.step, agent))
  if (mine.length === 0 || agent.state === 'interrupted') return null
  const peers = agents
    .filter(other => other.state !== 'interrupted' && mine.some(one => isAttemptOf(one.step, other)))
    .sort((a, b) => a.startedAt - b.startedAt || a.index - b.index)
  const attempt = peers.indexOf(agent) + 1
  const reasons = mine.filter(one => one.n <= attempt).sort((a, b) => a.n - b.n).map(one => one.reason)
  return attempt < 2 || reasons.length === 0 ? null : { attempt, reasons }
}

export type Breaker = { asides: string[]; cause: string }

export const breakerOf = (lines: WorkLine[]): Breaker | null => {
  const last = recordsOf(lines).filter(line => line.kind === 'breaker' && line.decision === 'stop').pop()
  if (last === undefined) return null
  return { asides: Array.isArray(last.asides) ? last.asides.map(String) : [], cause: textOf(last.cause) ?? '' }
}

export type Aside = { reason: string; patch: string | null }

export const asidesOf = (lines: WorkLine[]): Record<string, Aside> => {
  const found: Record<string, Aside> = {}
  for (const line of recordsOf(lines)) {
    const set = line.kind === 'journal' ? ASIDE_LINE.exec(textOf(line.text) ?? '') : null
    const taken = line.kind === 'journal' ? /^(F\d+) launched — /.exec(textOf(line.text) ?? '')?.[1] : undefined
    if (taken !== undefined) delete found[taken]
    if (set?.[1] !== undefined) found[set[1]] = { reason: set[2] ?? '', patch: set[3] ?? null }
    if (line.kind === 'breaker' && Array.isArray(line.asides)) for (const lot of line.asides.map(String)) found[lot] = found[lot] ?? { reason: '', patch: null }
    // The user answered its question: the run took the batch up again.
    if (line.kind === 'ack' && line.what === 'resumed') delete found[String(line.batch)]
  }
  return found
}

export const paneLinesOf = (text: string): Fields[] =>
  recordsOf(workLinesOf(text)).filter(line => line.kind === 'note' || line.kind === 'validation')

const acksOf = (work: WorkLine[]): Fields[] => recordsOf(work).filter(line => line.kind === 'ack')

export type Note = { id: string; batch: string; text: string; at: number; isTaken: boolean }

export const notesOf = (pane: Fields[], work: WorkLine[]): Note[] => {
  const taken = new Set(acksOf(work).flatMap(ack => (ack.what === 'note-taken' ? [String(ack.ref)] : [])))
  const last = new Map<string, Fields>()
  for (const line of pane) if (line.kind === 'note' && textOf(line.id) !== null) last.set(String(line.id), line)
  return [...last.values()].map(line => ({
    id: String(line.id), batch: String(line.batch ?? ''), text: textOf(line.text) ?? '', at: numberOf(line.at) ?? 0, isTaken: taken.has(String(line.id)),
  }))
}

export type Decision = 'keep' | 'reject' | 'amend'

export type Answer = { decision: Decision; text: string; at: number; applied: { relaunch: string | null } | null }

const DECISIONS: Decision[] = ['keep', 'reject', 'amend']

// The latest validation line of an id wins, given in this pane or on the plan-review page; an `ack` of what `applied`, at or after it, applied it.
export const answersOf = (pane: Fields[], work: WorkLine[]): Record<string, Answer> => {
  const acks = acksOf(work).filter(ack => ack.what === 'applied')
  const answers: Record<string, Answer> = {}
  for (const line of pane) {
    const decision = DECISIONS.find(one => one === line.decision)
    if (line.kind !== 'validation' || textOf(line.id) === null || decision === undefined) continue
    const at = numberOf(line.at) ?? 0
    if (at < (answers[String(line.id)]?.at ?? 0)) continue
    const ack = acks.filter(one => one.ref === line.id && (numberOf(one.at) ?? 0) >= at).pop()
    answers[String(line.id)] = { decision, text: textOf(line.text) ?? '', at, applied: ack === undefined ? null : { relaunch: textOf(ack.relaunch) } }
  }
  return answers
}

export type ValidateEntry = { id: string; batch: string; step: string; text: string; why: string | null; section: string | null; sheet: string | null }

export const shortHash = (text: string): string => {
  let hash = 0x811c9dc5
  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0')
}

export const entryIdOf = (batch: string, step: string, text: string): string => `v-${shortHash(`${batch}|${step}|${text}`)}`

// A reason longer than this opens folded on a desktop: the finding and what is proposed come first.
const WHY_FOLD = 160

// An entry's prose cut into its sentences, a code span never cut: one per line reads where a block does not.
export const sentencesOf = (text: string): string[] =>
  text
    .split(/(`[^`]*`)/)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/([.!?])\s+(?=[A-ZÀ-ÝÉ(`])/g, '$1\n')))
    .join('')
    .split('\n')
    .map(one => one.trim())
    .filter(one => one !== '')

const sectionOf = (text: string, headings: string[]): string[] => {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => headings.some(heading => line.trim().normalize('NFC').startsWith(heading)))
  if (start < 0) return []
  const end = lines.findIndex((line, at) => at > start && line.startsWith('## '))
  return lines.slice(start, end < 0 ? undefined : end)
}

// The sections the views read, all a report's state needs to keep.
export const keptSections = (text: string): string => KEPT_SECTIONS.map(heading => sectionOf(text, heading).join('\n')).filter(one => one !== '').join('\n\n')

// A batch report's bullets read `- <step> — <text> (<why>)`; the run report's, one `###` per kind,
// start with their batch.
export const toValidateOf = (text: string, batch: string | null, sheetOf: (batch: string) => string | null = () => null): ValidateEntry[] => {
  let section: string | null = null
  return sectionOf(text, TO_VALIDATE)
    .slice(1)
    .flatMap(line => {
      const heading = /^###\s+(.+)$/.exec(line)
      if (heading !== null) section = heading[1]?.trim() ?? null
      const bullet = /^[-*]\s+(.+)$/.exec(line)?.[1]?.trim()
      if (bullet === undefined || /^(None|Aucune?)\b/i.test(bullet)) return []
      const prefixed = batch === null ? /^(F\d+)\b\s*(?:[—:–-]\s*)?(.*)$/.exec(bullet) : null
      const owner = batch ?? prefixed?.[1] ?? ''
      const rest = prefixed?.[2] ?? bullet
      const split = rest.indexOf(' — ')
      const step = split < 0 ? (section ?? 'Entry') : rest.slice(0, split).trim()
      const body = split < 0 ? rest : rest.slice(split + 3).trim()
      const why = /\s\(([^()]+)\)$/.exec(body)
      const said = why === null ? body : body.slice(0, why.index).trim()
      return [{ id: entryIdOf(owner, step, said), batch: owner, step, text: said, why: why?.[1] ?? null, section, sheet: owner === '' ? null : sheetOf(owner) }]
    })
}

export const reportLotOf = (path: string): string | null => /[\\/](F\d+)(?:-[\w]+)?\.md$/.exec(path)?.[1] ?? null

export type FeedView = {
  work: WorkLine[]
  pane: Fields[]
  breaker: Breaker | null
  asides: Record<string, Aside>
  notes: Note[]
  answers: Record<string, Answer>
}

export const feedViewOf = (feed: RunFeed | null): FeedView => {
  const work = workLinesOf(feed?.work ?? '')
  const pane = paneLinesOf(`${feed?.pane ?? ''}\n${feed?.page ?? ''}`)
  return {
    work, pane, breaker: breakerOf(work), asides: asidesOf(work),
    notes: notesOf(pane, work), answers: answersOf(pane, work),
  }
}

// The entries to validate: the reports' bullets first, then what the run files say before a report
// does (a divergence, a batch set aside, the breaker's stop), and the notes the run took.
export const validateEntriesOf = (feed: RunFeed | null, sheetOf: (batch: string) => string | null, lots: string[]): ValidateEntry[] => {
  if (feed === null) return []
  const view = feedViewOf(feed)
  const reported = Object.entries(feed.reports).flatMap(([path, text]) => toValidateOf(text, reportLotOf(path), sheetOf))
  const says = (batch: string | null, pattern: RegExp) =>
    reported.some(one => (batch === null || one.batch === batch) && (pattern.test(one.text) || pattern.test(one.section ?? '') || pattern.test(one.step)))
  const derived = (batch: string, step: string, text: string): ValidateEntry => ({ id: entryIdOf(batch, step, text), batch, step, text, why: null, section: null, sheet: sheetOf(batch) })
  const diverging = lots.flatMap(lot =>
    says(lot, /diverging/i) ? [] : auditRoundsOf(view.work, lot).filter(one => one.diverged).map(one => derived(lot, 'Audit', `round ${one.round} diverging: findings ${one.open}${one.after === null ? '' : ` → ${one.after}`}, files ${one.files} — rounds stopped`)),
  )
  const asides = Object.entries(view.asides).flatMap(([lot, aside]) =>
    says(lot, /set aside/i) || aside.reason === '' ? [] : [derived(lot, 'Set aside', `${aside.reason}${aside.patch === null ? '' : ` — patch ${aside.patch}`}`)],
  )
  const breaker = view.breaker
  const stopped = breaker === null || says(null, /common cause/i) ? [] : [derived(breaker.asides[breaker.asides.length - 1] ?? '', 'Plan stopped', `common cause across ${breaker.asides.join(', ')}: ${breaker.cause}`)]
  const notes = view.notes.filter(one => one.isTaken).map(one => ({ ...derived(one.batch, 'Note', one.text), id: `v-${one.id}` }))
  const all = [...reported, ...diverging, ...asides, ...stopped, ...notes]
  return all.filter((one, index) => all.findIndex(other => other.id === one.id) === index)
}

export const withPaneLine = (text: string, record: Fields): string => {
  const kept = text.replace(/\s+$/, '')
  return `${kept === '' ? '' : `${kept}\n`}${JSON.stringify(record)}\n`
}

export type GraphState = 'done' | 'running' | 'waiting' | 'aside' | 'blocked' | 'failed'

export type GraphNode = { lot: string; name: string; deps: string[]; state: GraphState; layer: number; hover: string[] }

const GRAPH_WORDS: Record<GraphState, string> = {
  done: 'done', running: 'running', waiting: 'waiting', aside: 'set aside', blocked: 'blocked', failed: 'failed',
}

export const graphGlyph = (state: GraphState): string =>
  state === 'done' ? '✓' : state === 'running' ? '●' : state === 'waiting' ? '○' : state === 'blocked' ? '⊘' : '✗'

const graphFill = (state: GraphState): string =>
  state === 'done' ? STATUS.good : state === 'running' ? NEUTRAL : state === 'blocked' ? STATUS.serious : state === 'waiting' ? '#8c8b85' : STATUS.critical

// One node per batch of the plan table, placed one column past its deepest dependency.
export const graphNodesOf = (run: WorkflowRun, view: FeedView, at: number): GraphNode[] => {
  const known = new Set(run.lots.map(entry => entry.lot))
  const base: Record<string, GraphState> = {}
  for (const entry of run.lots) {
    const state = lotStateOf(run, entry)
    const isBlockedOutcome = entry.outcome !== null && ['BLOQUÉ', 'BLOCKED'].includes(entry.outcome.label)
    base[entry.lot] =
      entry.lot in view.asides || (run.child !== null && isBlockedOutcome && state !== 'running')
        ? 'aside'
        : state === 'completed' || state === 'done' ? 'done' : state === 'running' ? 'running' : state === 'waiting' ? 'aside' : state === 'pending' ? 'waiting' : 'failed'
  }
  const asideAbove = (lot: string, seen: Set<string> = new Set()): string | null => {
    for (const dep of run.lots.find(entry => entry.lot === lot)?.deps ?? []) {
      if (!known.has(dep) || seen.has(dep)) continue
      seen.add(dep)
      if (base[dep] === 'aside') return dep
      const higher = asideAbove(dep, seen)
      if (higher !== null) return higher
    }
    return null
  }
  const layers: Record<string, number> = {}
  const layerOf = (lot: string, path: string[] = []): number => {
    if (layers[lot] !== undefined) return layers[lot]!
    const deps = (run.lots.find(entry => entry.lot === lot)?.deps ?? []).filter(dep => known.has(dep) && !path.includes(dep))
    const layer = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(dep => layerOf(dep, [...path, lot])))
    layers[lot] = layer
    return layer
  }
  const asideReason = (lot: string): string => {
    const reason = view.asides[lot]?.reason || run.lots.find(entry => entry.lot === lot)?.outcome?.reason || ''
    return reason === '' ? '' : ` — ${reason}`
  }
  return run.lots.map(entry => {
    const blocker = base[entry.lot] === 'waiting' ? asideAbove(entry.lot) : null
    const state: GraphState = blocker !== null ? 'blocked' : (base[entry.lot] ?? 'waiting')
    const deps = entry.deps.filter(dep => known.has(dep))
    const agents = run.agents.filter(agent => agent.lot === entry.lot)
    const span = agents.length > 0 ? lotRun(run, entry.lot) : null
    const name = entry.view?.name || entry.title || ''
    const open = deps.filter(dep => base[dep] !== 'done')
    const said =
      state === 'blocked' && blocker !== null
        ? `blocked: ${blocker} set aside${asideReason(blocker)}`
        : state === 'waiting'
          ? open.length > 0 ? `waiting on ${open.map(dep => `${dep} (${GRAPH_WORDS[base[dep] ?? 'waiting']})`).join(', ')}` : 'waiting to start'
          : state === 'aside'
            ? `set aside${asideReason(entry.lot)}`
            : state === 'done' && agents.length === 0 ? 'done before this run' : lotDetailOf(run, entry, lotStateOf(run, entry), at)
    const figures =
      span !== null
        ? `${duration(span.durationMs ?? at - span.startedAt)} · ${kilo(totalsOf(agents).tokens)} tok`
        : entry.past ? `${duration(entry.past.durationMs)} · ${kilo(entry.past.tokens)} tok` : ''
    return {
      lot: entry.lot, name, deps, state, layer: layerOf(entry.lot),
      hover: [[entry.lot, name].filter(one => one !== '').join(' · '), said, figures].filter(one => one !== ''),
    }
  })
}

// Edges out of a batch set aside, or out of one it blocks, are drawn red and dashed.
const isCutEdge = (from: GraphNode | undefined): boolean => from !== undefined && (from.state === 'aside' || from.state === 'blocked')

export type TreeLine = { lot: string; prefix: string; text: string; state: GraphState }

// The terminal's light tree: each batch under its first dependency, met again further down as `↑`.
export const graphTreeLines = (nodes: GraphNode[]): TreeLine[] => {
  const lines: TreeLine[] = []
  const shown = new Set<string>()
  const childrenOf = (lot: string) => nodes.filter(node => node.deps[0] === lot)
  const extraOf = (node: GraphNode, parent: string | null) => node.deps.filter(dep => dep !== parent)
  const walk = (node: GraphNode, parent: string | null, lead: string, isLast: boolean, isRoot: boolean) => {
    const branch = isRoot ? '' : isLast ? '└─ ' : '├─ '
    const extra = extraOf(node, parent)
    const status = node.hover[1] ?? GRAPH_WORDS[node.state]
    if (shown.has(node.lot)) {
      lines.push({ lot: node.lot, prefix: `${lead}${branch}`, text: `${node.lot} ↑`, state: node.state })
      return
    }
    shown.add(node.lot)
    lines.push({
      lot: node.lot, prefix: `${lead}${branch}`,
      text: `${graphGlyph(node.state)} ${node.lot}${node.name === '' ? '' : ` ${node.name}`} · ${status}${parent !== null && extra.length > 0 ? ` · also after ${extra.join(', ')}` : ''}`,
      state: node.state,
    })
    const children = childrenOf(node.lot)
    children.forEach((child, index) => walk(child, node.lot, `${lead}${isRoot ? '' : isLast ? '   ' : '│  '}`, index === children.length - 1, false))
  }
  for (const root of nodes.filter(node => node.deps.length === 0)) walk(root, null, '', true, true)
  for (const node of nodes.filter(one => !shown.has(one.lot))) walk(node, null, '', true, true)
  return lines
}

const NODE_WIDTH = 132
const NODE_HEIGHT = 36
const LAYER_GAP = 48
const NODE_GAP = 14
const GRAPH_STYLE =
  '<style>text{font:11px system-ui,-apple-system,"Segoe UI",sans-serif}text.small{font-size:10px}.head{font-weight:600}' +
  '.ink{fill:#52514e}.muted{fill:#52514e;opacity:.7}.edge{stroke:#52514e;stroke-opacity:.45;fill:none}.arrow{fill:#52514e;fill-opacity:.45}' +
  'g.node:hover rect.box{stroke-width:2}.live{animation:live 1.6s ease-in-out infinite}@keyframes live{50%{opacity:.35}}' +
  '@media (prefers-reduced-motion:reduce){.live{animation:none}}' +
  '@media (prefers-color-scheme: dark){.ink,.muted{fill:#c3c2b7}.edge{stroke:#c3c2b7}.arrow{fill:#c3c2b7}}</style>'

export const planGraph = (nodes: GraphNode[]): string => {
  if (nodes.length === 0) return ''
  const columns = Math.max(...nodes.map(node => node.layer)) + 1
  const width = NODE_WIDTH
  const rows: Record<number, number> = {}
  const placed = nodes.map(node => {
    const row = rows[node.layer] ?? 0
    rows[node.layer] = row + 1
    return { node, x: SVG_PAD + node.layer * (width + LAYER_GAP), y: SVG_TOP + row * (NODE_HEIGHT + NODE_GAP) }
  })
  const at = (lot: string) => placed.find(one => one.node.lot === lot)
  const body: string[] = []
  for (const { node, x, y } of placed) {
    for (const dep of node.deps) {
      const from = at(dep)
      if (from === undefined) continue
      const x1 = from.x + width
      const y1 = from.y + NODE_HEIGHT / 2
      const x2 = x - 4
      const y2 = y + NODE_HEIGHT / 2
      const mid = (x1 + x2) / 2
      const isCut = isCutEdge(from.node)
      const stroke = isCut ? ` stroke="${STATUS.critical}" stroke-opacity="1" stroke-dasharray="4 3"` : ''
      body.push(
        `<g class="edge-of-${escapeXml(dep)}-${escapeXml(node.lot)}"><title>${escapeXml(`${dep} → ${node.lot}${isCut ? ` · held back: ${dep} ${GRAPH_WORDS[from.node.state]}` : ''}`)}</title>` +
          `<path class="edge${isCut ? ' cut' : ''}" d="M${px(x1)} ${px(y1)} C${px(mid)} ${px(y1)} ${px(mid)} ${px(y2)} ${px(x2)} ${px(y2)}"${stroke}/>` +
          `<path class="arrow" d="M${px(x2)} ${px(y2 - 4)} L${px(x2 + 4)} ${px(y2)} L${px(x2)} ${px(y2 + 4)} Z"${isCut ? ` fill="${STATUS.critical}" fill-opacity="1"` : ''}/></g>`,
      )
    }
  }
  for (const { node, x, y } of placed) {
    const fill = graphFill(node.state)
    const chars = Math.floor((width - 16) / SMALL_PX)
    body.push(
      `<g class="node"><title>${node.hover.map(escapeXml).join('&#10;')}</title>` +
        `<rect class="box${node.state === 'running' ? ' live' : ''}" x="${px(x)}" y="${px(y)}" width="${px(width)}" height="${NODE_HEIGHT}" rx="6" fill="${fill}" fill-opacity=".14" stroke="${fill}"${node.state === 'blocked' ? ' stroke-dasharray="4 3"' : ''}/>` +
        `<text class="ink head" x="${px(x + 8)}" y="${px(y + 14)}">${escapeXml(`${graphGlyph(node.state)} ${node.lot}`)}<tspan class="muted" font-weight="400">  ${escapeXml(GRAPH_WORDS[node.state])}</tspan></text>` +
        `<text class="muted small" x="${px(x + 8)}" y="${px(y + 28)}">${escapeXml(cut(node.name || '—', chars))}</text></g>`,
    )
  }
  const states = (Object.keys(GRAPH_WORDS) as GraphState[]).filter(state => nodes.some(node => node.state === state))
  const height = SVG_TOP + Math.max(...Object.values(rows)) * (NODE_HEIGHT + NODE_GAP) + 8
  let lx = SVG_PAD
  const legend = states
    .map(state => {
      const drawn = `<rect x="${lx}" y="10" width="14" height="10" rx="3" fill="${graphFill(state)}" fill-opacity=".14" stroke="${graphFill(state)}"/><text class="ink small" x="${lx + 18}" y="19">${GRAPH_WORDS[state]}</text>`
      lx += 18 + textWidth(GRAPH_WORDS[state], SMALL_PX) + 14
      return drawn
    })
    .join('')
  const svgWidthPx = Math.ceil(Math.max(lx, SVG_PAD * 2 + columns * width + (columns - 1) * LAYER_GAP))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidthPx}" height="${Math.ceil(height)}" viewBox="0 0 ${svgWidthPx} ${Math.ceil(height)}">${GRAPH_STYLE}${legend}${body.join('')}</svg>`
}

export const planGraphAlt = (nodes: GraphNode[]): string =>
  `Batch graph: ${nodes.map(node => `${node.lot} ${GRAPH_WORDS[node.state]}${node.deps.length > 0 ? ` after ${node.deps.join(', ')}` : ''}`).join('; ')}.`

const DEMO = 'demo-'

type DemoLive = Pick<WorkflowAgent, 'openCalls' | 'toolSince' | 'waitingSince' | 'firstChunkAt' | 'lastChunkAt' | 'streamKind' | 'streamChars'>

type DemoAgentOptions = { type?: string; lastTool?: string; tools?: number; answer?: string; activeAt?: number; lot?: string | null; live?: Partial<DemoLive> }

const demoAgent = (
  id: string, index: number, label: string, phase: string, from: number, to: number | null,
  state: WorkflowAgent['state'], model = 'Sonnet', options: DemoAgentOptions = {},
): WorkflowAgent => ({
  id: `${DEMO}${id}`, index, label, phase, model, effort: 'high', type: options.type ?? 'tdd-cycle', startedAt: from, endedAt: to,
  lastActiveAt: options.activeAt ?? to ?? from, openCalls: 0, ...QUIET, lastChunkAt: null, streamChars: 0, state, lot: options.lot === undefined ? 'F4' : options.lot,
  lastTool: options.lastTool ?? null, tools: options.tools ?? (state === 'running' ? 0 : 10 + index),
  context: 18_000 + index * 3_000, contextStart: 11_000, contextPeak: 18_000 + index * 3_000,
  tokens: 120_000 + index * 30_000,
  prompt: options.lot === null ? `Workflow run-plan, supervisor step. ${label}.` : `Workflow run-lot, batch ${options.lot ?? 'F4'}. ${label}.`,
  answer: state === 'running' || state === 'error' || state === 'interrupted' ? null : (options.answer ?? `${label}: done, tests green.`),
  toolCounts: { Read: 4 + index, Bash: index, Edit: index > 3 ? 3 : 0, Grep: 2 },
  files: index > 3 ? ['src/Acme.Application/Catalog/Products/CreateProduct/CreateProductCommandHandler.cs'] : [],
  lastError: state === 'error' ? 'Bash · Run the unit tests: exit 1 · Failed: 2, Passed: 41' : null,
  structured: state === 'done' && (options.type ?? '').includes('auditor') ? DEMO_VERDICT : null,
  calls: demoCalls(`${DEMO}${id}`, index, from, to, state),
  ...options.live,
})

const DEMO_VERDICT = structuredLines({
  verdict: 'ECARTS',
  gaps: [
    { severity: 'Blocking', axis: 'Correctness', gap: 'organization lock not checked before deletion', evidence: 'DeleteProductCommandHandler.cs:41' },
    { severity: 'Minor', axis: 'Simplification', gap: 'duplicated guard in the aggregate', evidence: 'Product.cs:88' },
  ],
})

const DEMO_STEPS: [string, string][] = [
  ['Read', 'todo/catalog-lifecycle/CAT-CYCLE-PLAN-F4.md'],
  ['Grep', 'Product in src'],
  ['Bash', 'Find handlers touching the lock'],
  ['Read', 'src/Acme.Domain/Catalog/Products/Product.cs'],
  ['Edit', 'src/Acme.Application/Catalog/Products/CreateProduct/CreateProductCommandHandler.cs'],
  ['Bash', 'Run the unit tests'],
]

const demoCalls = (id: string, index: number, from: number, to: number | null, state: WorkflowAgent['state']): ToolTrace[] => {
  const count = state === 'running' ? 3 : DEMO_STEPS.length
  const span = (to ?? from + inMs(1)) - from
  return DEMO_STEPS.slice(0, count).map(([tool, brief], step) => {
    const isLast = step === count - 1
    const failed = (index % 3 === 0 && step === 2) || (state === 'error' && isLast)
    return {
      id: `${id}-${step}`, tool, brief, at: from + Math.round((span * step) / count),
      state: state === 'running' && isLast ? 'running' : failed ? 'error' : 'ok',
      error: failed ? (isLast ? 'exit 1 · Failed: 2, Passed: 41' : 'exit 1') : null,
    }
  })
}

const demoSheet = (isFinished: boolean): Sheet => {
  const cycle = (id: string, wave: number, behaviour: string, state: SheetCycle['state'], unreachable: string[] = []): SheetCycle => ({
    id, wave, behaviour, guard: false, state, unreachable,
  })
  return {
    lot: 'F4',
    name: 'Product lifecycle',
    isDone: isFinished,
    hypotheses: 2,
    steps: [],
    cycles: [
      {
        ...cycle('X1', 1, 'Create the product', 'done'),
        rmcu: 'CAT-RM-001 / CAT-CU-01', level: 'UT', testClass: 'CreateProductTests', observation: 'SavedEvents holds ProductCreated with ProductId and CatalogId',
        methods: ['CreateProductTests.ShouldSaveProductCreatedEvent_WhenCatalogIsActive', 'CreateProductTests.ShouldThrowCatalogNotFoundException_WhenCatalogBelongsToAnotherOrganisation'],
        written: [
          { test: 'CreateProductTests.ShouldSaveProductCreatedEvent_WhenCatalogIsActive', case: 'Product created in an active catalog' },
          { test: 'CreateProductTests.ShouldThrowCatalogNotFoundException_WhenCatalogBelongsToAnotherOrganisation', case: 'Catalog of another organisation hidden' },
        ],
      },
      {
        ...cycle('X2', 1, 'Refuse without catalog', 'done', ['ProductTests.Refuse_WhenCatalogArchived']),
        rmcu: 'CAT-RM-002 / CAT-CU-01', level: 'UT', testClass: 'CreateProductTests', observation: 'CatalogArchivedException',
        methods: ['CreateProductTests.ShouldThrowCatalogArchivedException_WhenCatalogIsArchived', 'ProductTests.Refuse_WhenCatalogArchived'],
        written: [{ test: 'CreateProductTests.ShouldThrowCatalogArchivedException_WhenCatalogIsArchived', case: 'Archived catalog refused' }],
      },
      {
        ...cycle('X3', 2, 'Publication lock', isFinished ? 'done' : 'red'),
        rmcu: 'CAT-RM-003 / CAT-CU-02', level: 'UT', testClass: 'PublishProductTests', observation: 'ProductLockedException; the product keeps its status',
        methods: ['PublishProductTests.ShouldThrowProductLockedException_WhenProductIsLocked', 'PublishProductTests.ShouldSaveProductPublishedEvent_WhenProductIsUnlocked'],
        written: [
          { test: 'PublishProductTests.ShouldThrowProductLockedException_WhenProductIsLocked', case: 'Locked product not published' },
          { test: 'PublishProductTests.ShouldSaveProductPublishedEvent_WhenProductIsUnlocked', case: 'Unlocked product published' },
        ],
      },
      {
        ...cycle('X4', 3, 'Remove a deleted item', isFinished ? 'done' : 'pending'),
        rmcu: 'CAT-RM-004 / CAT-CU-03', level: 'IT', testClass: 'SaveTests', observation: 'the stored product no longer holds the item',
        methods: ['SaveTests.ShouldDeleteProductItem_WhenProductItemRemovedEventIsSaved'],
        written: isFinished ? [{ test: 'SaveTests.ShouldDeleteProductItem_WhenProductItemRemovedEventIsSaved', case: 'Removed item deleted from the store' }] : [],
      },
      {
        ...cycle('X5', 3, 'Product audit', isFinished ? 'done' : 'pending'), guard: true,
        rmcu: 'CAT-RM-005', level: 'architecture', testClass: 'AuditTests',
        methods: ['AuditTests.ShouldAuditEveryProductCommand'],
        written: isFinished ? [{ test: 'AuditTests.ShouldAuditEveryProductCommand', case: 'Every product command audited' }] : [],
      },
    ],
  }
}

const inMs = (minutes: number, seconds = 0) => (minutes * 60 + seconds) * 1000

const sampled = (agentMs: number, tools: number, spanMs: number): PhaseSample => ({
  total: agentMs * 3, count: 3, tools: tools * 3, toolCount: 3, span: spanMs * 3, spanCount: 3,
})

export const demoHistory = (): PhaseSamples => ({
  Design: sampled(inMs(1, 10), 8, inMs(2)),
  RED: sampled(inMs(2, 50), 60, inMs(10)),
  'Global green': sampled(inMs(1), 8, inMs(1, 10)),
  Closing: sampled(inMs(0, 50), 6, inMs(0, 50)),
  Audit: sampled(inMs(2), 16, inMs(4)),
  Report: sampled(inMs(0, 30), 4, inMs(0, 30)),
})

export const demoRuns = (at: number, isFinished = false): WorkflowRun[] => {
  const t = inMs
  const total = t(19, 35)
  const begin = isFinished ? at - total : at - t(15, 40)
  // The phases run-lot declares (workflows/run-lot.js), each detail shortened; `RED` is shown `RED · GREEN`.
  const phases = ['Design', 'RED', 'Global green', 'Closing', 'Audit', 'Report']
  const details = {
    Design: 'cycle index of the sheet — a `## Cycles` block absent or invalid stops the batch; declaratives',
    RED: 'one tdd-cycle agent per cycle, its RED then its GREEN; disjoint cycles of a wave in parallel; rejected → one retry, then one on opus',
    'Global green': 'suites as cctoolkit suites-plan resolves them; red → suites repair',
    Closing: 'cctoolkit pre-audit and what it lists, beside global green',
    Audit: 'ddd-tdd-auditor; GAPS → one fix',
    Report: 'run/batches/FX.md, written even on stop',
  }
  const agent = (
    id: string, index: number, label: string, phase: string, from: number, to: number | null,
    state: WorkflowAgent['state'], model?: string, options: DemoAgentOptions = {},
  ) =>
    demoAgent(id, index, label, phase, begin + from, to === null ? null : begin + to, state, model, {
      ...options,
      ...(options.activeAt === undefined ? {} : { activeAt: begin + options.activeAt }),
    })
  const cycle = { type: 'tdd-cycle' }
  const build = [
    agent('rs', 1, 'resume state', 'Design', 0, t(0, 12), 'done', 'Haiku', { type: 'general-purpose' }),
    agent('d', 2, 'index CAT-LIFECYCLE-PLAN-F4.md', 'Design', t(0, 12), t(0, 40), 'done', 'Haiku', { type: 'general-purpose' }),
    agent('dc', 3, 'declaratives', 'Design', t(0, 40), t(1, 30), 'done', 'Sonnet', { type: 'general-purpose' }),
    agent('x1', 4, 'RED X1 w1 Create the product +GREEN', 'RED', t(1, 30), t(5, 20), 'done', 'Sonnet', cycle),
    agent('x2', 5, 'RED X2 w1 Refuse without catalog +GREEN', 'RED', t(1, 30), t(5, 35), 'done', 'Sonnet', cycle),
    agent('x3', 6, 'RED X3 w2 Publication lock +GREEN', 'RED', t(5, 40), t(6, 25), 'error', 'Sonnet', cycle),
    isFinished
      ? agent('x3b', 7, 'RED X3 w2 Publication lock +GREEN', 'RED', t(6, 30), t(12, 20), 'done', 'Sonnet', cycle)
      : agent('x3b', 7, 'RED X3 w2 Publication lock +GREEN', 'RED', t(6, 30), null, 'running', 'Sonnet', {
          ...cycle, lastTool: 'Edit', tools: 130, activeAt: t(15, 35),
          live: { streamKind: 'thinking', streamChars: 4_200, firstChunkAt: at - 7_560, lastChunkAt: at - 1_000 },
        }),
  ]
  const closing = [
    agent('x4', 8, 'RED X4 w3 Remove a deleted item +GREEN', 'RED', t(12, 25), t(14, 30), 'done', 'Sonnet', cycle),
    agent('x5', 9, 'RED X5 w3 Product audit +GREEN', 'RED', t(12, 25), t(13, 10), 'done', 'Sonnet', cycle),
    agent('s', 10, 'suites run', 'Global green', t(14, 35), t(15, 40), 'done', 'Haiku', { type: 'general-purpose' }),
    agent('c', 11, 'pre-audit', 'Closing', t(14, 35), t(15, 5), 'done', 'Sonnet', { type: 'general-purpose' }),
    agent('a1', 12, 'audit', 'Audit', t(15, 45), t(17, 20), 'done', 'Sonnet', { type: 'ddd-tdd-auditor' }),
    agent('f1', 13, 'fix', 'Audit', t(17, 25), t(19), 'done', 'Sonnet', { type: 'general-purpose' }),
    agent('rp', 14, 'report', 'Report', t(19, 5), total, 'done', 'Haiku', { type: 'general-purpose' }),
  ]
  return [
    {
      runId: `${DEMO}1`, name: 'run-lot', argument: 'todo/catalog-lifecycle/CAT-LIFECYCLE-PLAN-F4.md', phases, details,
      transcriptDir: null, startedAt: begin, launchedAt: begin, durationMs: isFinished ? total : null, status: isFinished ? 'completed' : 'running', child: null, plan: null, lots: [],
      outcome: isFinished
        ? {
            label: 'GAPS',
            reason: 'one fix done, one major gap left on the organization lock',
            report: 'todo/catalog-lifecycle/run/batches/F4.md',
          }
        : null,
      audit: isFinished ? { verdict: 'GAPS', blocking: 0, major: 1 } : null,
      sheet: demoSheet(isFinished),
      agents: isFinished ? [...build, ...closing] : build,
    },
  ]
}

const DEMO_PLAN = 'todo/product-archiving/PRD-ARCH-PLAN.md'

const demoMarks = (red: boolean, green: boolean, cost: boolean): TddMarks => ({ red: red ? DONE : '⬜', green: green ? DONE : '⬜', cost: cost ? DONE : '⬜' })
const demoStep = (number: string, title: string, tdd: TddMarks): Step => ({ number, title, isDone: false, tdd, corrections: [] })
const demoPlanSheet = (lot: string, name: string, steps: Step[], isDone: boolean): Sheet => ({ lot, name, isDone, hypotheses: 0, steps })

// The phases run-plan declares (workflows/run-plan.js), each detail shortened.
const DEMO_PLAN_PHASES = ['Preflight', 'Batch', 'Gate', 'Aside', 'Final check', 'Merge', 'Report']
const DEMO_PLAN_DETAILS: Record<string, string> = {
  Preflight: 'plan check, doctor, docker, kit root, run folder',
  Batch: 'next batch, out-of-batch check, run-lot',
  Gate: 'report status, plan heading, fast suites, out-of-batch, snapshot',
  Aside: 'blocked batch: patch, tree restored, dependents skipped',
  'Final check': 'every suite run whole once after the last batch: reported, never blocking',
  Merge: 'whole plan delivered: run-merge — knowledge-merger drafts the merge, the run writes it; a refusal leaves it staged',
  Report: 'run report and notification',
}

// The agents of a demo plan, placed from its start: a supervisor step, or a batch's run-lot agents in phase order.
const demoPlanCast = (begin: number, loadedAt: number) => {
  const t = inMs
  const agent = (
    id: string, index: number, lot: string | null, label: string, phase: string, from: number, to: number | null,
    state: WorkflowAgent['state'], model = 'Sonnet', options: DemoAgentOptions = {},
  ) => {
    const made = demoAgent(`p-${id}`, index, label, phase, begin + from, to === null ? null : begin + to, state, model, {
      ...options,
      lot,
      ...(options.activeAt === undefined ? {} : { activeAt: begin + options.activeAt }),
    })
    const weight = lot === null ? 0.3 : model === 'Opus' ? 1.6 : model === 'Haiku' ? 0.3 : 1
    const peak = Math.round(lot === null ? 16_000 : 22_000 + weight * 14_000)
    return { ...made, tokens: Math.round(weight * 160_000), context: peak, contextPeak: peak }
  }
  const lotAgents = (lot: string, first: number, from: number, last: string | null, behaviours: string[], pace: number): WorkflowAgent[] => {
    const at = (minutes: number, seconds = 0) => Math.round(t(minutes, seconds) * pace)
    const steps: [string, string, number, string, string?][] = [
      ['resume state', 'Design', at(0, 20), 'Haiku'],
      // One tdd-cycle agent per cycle, its RED then its GREEN, the cycles of a wave side by side.
      ...behaviours.map((one, index): [string, string, number, string, string] => [`RED C${index + 1} w${index < 2 ? 1 : 2} ${one} +GREEN`, 'RED', at(2, 30 + index * 40), 'Sonnet', 'tdd-cycle']),
      ['suites', 'Global green', at(1, 10), 'Haiku'],
      ['pre-audit', 'Closing', at(0, 40), 'Sonnet'],
      ['audit', 'Audit', at(2, 20), 'Opus', 'ddd-tdd-auditor'],
      ['report', 'Report', at(0, 30), 'Haiku'],
    ]
    let clock = from
    let redFrom = from
    let wave: string | null = null
    const out: WorkflowAgent[] = []
    for (const [offset, [label, phase, length, model, type]] of steps.entries()) {
      const isLast = last === label
      const isWave = phase === 'RED'
      const labelWave = WAVE_LABEL.exec(label)?.[1] ?? null
      if (isWave && labelWave === wave) clock = redFrom
      if (isWave && labelWave !== wave) {
        redFrom = clock
        wave = labelWave
      }
      out.push(agent(`${lot}-${offset}`, first + offset, lot, label, phase, clock, isLast ? null : clock + length, isLast ? 'running' : 'done', model, {
        ...(type === undefined ? {} : { type }),
        ...(isLast ? { lastTool: 'Bash', tools: 17, activeAt: t(29, 10), live: { openCalls: 1, toolSince: loadedAt - t(2) } } : {}),
      }))
      if (isLast) break
      clock = isWave ? Math.max(clock + length, ...out.filter(one => one.phase === 'RED').map(one => (one.endedAt ?? 0) - begin)) : clock + length
    }
    return out
  }
  const supervisor = (id: string, index: number, label: string, phase: string, from: number, length: number) =>
    agent(id, index, null, label, phase, from, from + length, 'done', 'Haiku')
  const endOf = (agents: WorkflowAgent[]) => Math.max(0, ...agents.map(one => (one.endedAt ?? 0) - begin))
  return { agent, lotAgents, supervisor, endOf }
}

const demoPlanRun = (at: number, fields: Pick<WorkflowRun, 'runId' | 'argument' | 'startedAt' | 'durationMs' | 'status' | 'lots' | 'outcome' | 'agents'>): WorkflowRun => {
  const [lotRunTemplate] = demoRuns(at)
  return {
    name: 'run-plan', phases: DEMO_PLAN_PHASES, details: DEMO_PLAN_DETAILS, transcriptDir: null, launchedAt: fields.startedAt,
    child: { name: 'run-lot', phases: lotRunTemplate?.phases ?? [], details: lotRunTemplate?.details ?? {}, labels: {} },
    plan: DEMO_PLAN, audit: null, sheet: null, ...fields,
  }
}

export const demoPlanRuns = (at: number, isFinished = false): WorkflowRun[] => {
  const t = inMs
  const total = t(48, 30)
  const begin = isFinished ? at - total : at - t(31, 10)
  const { agent, lotAgents, supervisor, endOf } = demoPlanCast(begin, at)
  const all = demoMarks(true, true, true)
  const none = demoMarks(false, false, false)
  const views: Record<string, Sheet> = {
    F1: demoPlanSheet('F1', 'Create a product', [demoStep('1', 'Create the product', all), demoStep('2', 'Refuse a duplicate name', all)], true),
    F2: demoPlanSheet('F2', 'Archive a product', [
      demoStep('1', 'Archive the product', all),
      demoStep('2', 'Refuse archiving twice', isFinished ? all : demoMarks(true, true, false)),
      demoStep('3', 'Hide archived items', isFinished ? all : demoMarks(true, false, false)),
    ], isFinished),
    F3: demoPlanSheet('F3', 'Restore a product', [demoStep('1', 'Restore the product', demoMarks(isFinished, isFinished, isFinished)), demoStep('2', 'Refuse a deleted one', demoMarks(isFinished, isFinished, isFinished))], isFinished),
    F4: demoPlanSheet('F4', 'Product history', [demoStep('1', 'List the events', none), demoStep('2', 'Page the events', none)], false),
    F5: demoPlanSheet('F5', 'Export the products', [demoStep('1', 'Export the catalog', none)], false),
    F6: demoPlanSheet('F6', 'Export schedule', [demoStep('1', 'Schedule the export', none)], false),
  }
  const f1 = lotAgents('F1', 3, t(1, 10), null, ['create', 'duplicate name'], 1)
  const f1End = endOf(f1)
  // F5 stops before its first cycle (its `## Cycles` block invalid) and is set aside: the plan goes on with F2, F6 held back behind it.
  const f5Start = f1End + t(1, 40)
  const f5 = [
    agent('F5-0', 17, 'F5', 'resume state', 'Design', f5Start, f5Start + t(0, 20), 'done', 'Haiku'),
    agent('F5-1', 18, 'F5', 'report', 'Report', f5Start + t(0, 25), f5Start + t(2, 20), 'done', 'Haiku'),
  ]
  const f5End = f5Start + t(2, 20)
  const f2Start = f5End + t(1, 40)
  const f2 = lotAgents('F2', 20, f2Start, isFinished ? null : 'RED C3 w2 hide +GREEN', ['archive', 'twice', 'hide'], 1.15)
  const f2End = endOf(f2)
  const f3 = isFinished ? lotAgents('F3', 40, f2End + t(1, 40), null, ['restore', 'deleted'], 0.8) : []
  const f3End = endOf(f3)
  const supervisors = [
    supervisor('pre', 1, 'preflight', 'Preflight', 0, t(0, 50)),
    supervisor('n1', 2, 'next batch', 'Batch', t(0, 50), t(0, 20)),
    supervisor('g1', 15, 'gate F1', 'Gate', f1End, t(1, 10)),
    supervisor('n2', 16, 'next batch', 'Batch', f1End + t(1, 10), t(0, 20)),
    supervisor('as5', 19, 'aside F5', 'Aside', f5End, t(1, 10)),
    ...(isFinished
      ? [
          supervisor('g2', 35, 'gate F2', 'Gate', f2End, t(1, 10)),
          supervisor('n3', 36, 'next batch', 'Batch', f2End + t(1, 10), t(0, 20)),
          supervisor('g3', 55, 'gate F3', 'Gate', f3End, t(1, 15)),
          supervisor('rp', 56, 'report', 'Report', f3End + t(1, 15), t(0, 40)),
        ]
      : []),
  ]
  const done = (lot: string): Outcome => ({ label: 'DONE', reason: null, report: `todo/product-archiving/run/batches/${lot}.md` })
  const aside: Outcome = { label: 'BLOCKED', reason: DEMO_ASIDE, report: 'todo/product-archiving/run/batches/F5.md' }
  const lot = (id: string, deps: string[], outcome: Outcome | null): PlanLot => ({
    lot: id, sheet: `todo/product-archiving/PRD-ARCH-PLAN-${id}.md`, deps, isDone: false, outcome,
    audit: outcome === null ? null : { verdict: 'VALID', blocking: 0, major: 0 }, view: views[id] ?? null,
  })
  return [
    demoPlanRun(at, {
      runId: `${DEMO}plan`, argument: `${DEMO_PLAN} --until F3`,
      startedAt: begin, durationMs: isFinished ? total : null, status: isFinished ? 'completed' : 'running',
      lots: [
        lot('F1', [], done('F1')), lot('F2', ['F1'], isFinished ? done('F2') : null), lot('F3', ['F1'], isFinished ? done('F3') : null), lot('F4', ['F2', 'F3'], null),
        { ...lot('F5', ['F1'], aside), audit: null }, lot('F6', ['F5'], null),
      ],
      outcome: isFinished
        ? { label: 'BLOCKED', reason: 'batches set aside: F5 (holds back F6)', report: DEMO_RUN_REPORT }
        : null,
      agents: [...supervisors, ...f1, ...f5, ...f2, ...f3].sort((a, b) => a.index - b.index),
    }),
  ]
}

// The `merge` a run-plan result carries once the run wrote it (workflows/run-plan.js § Merge): the `staged:` line
// and a `+n −n <file>` line per file (agents/knowledge-merger.md), then what `knowledge-write apply` printed, the WARN left.
const DEMO_MERGE = {
  state: 'written',
  lines: [
    'staged: 7 file(s) — cctoolkit knowledge-write apply --merge PRD-ARCH',
    '+6 −2 docs/business/Catalog/OVERVIEW.md',
    '+7 −0 docs/business/Catalog/decisions.md (new)',
    '+3 −0 docs/business/Catalog/rules.md',
    '+2 −0 docs/business/Catalog/usecases/CAT-CU-01-consult-products.md',
    '+14 −0 docs/business/Catalog/usecases/CAT-CU-02-archive-product.md (new)',
    '+14 −0 docs/business/Catalog/usecases/CAT-CU-03-restore-product.md (new)',
    '+7 −0 docs/business/adr/ADR-001-soft-archive-through-a-status-column.md (new)',
    'Catalog: PRD-ARCH | +CAT-CU-02 +CAT-CU-03 +CAT-RM-003 +CAT-RM-004 +CAT-D-001 ~CAT-CU-01',
    'INDEX.md written',
  ],
  warnings: ['WARN CAT-CU-01: rewritten without a line removed — say what is no longer true'],
  next: null,
}

// The plan delivered whole, as examples/ tells it: F1 archives, F2 restores and hides archived
// products; every batch DONE, so the final check runs and run-merge writes the merge.
export const demoMergeRuns = (at: number): WorkflowRun[] => {
  const t = inMs
  const cast = (begin: number) => {
    const { agent, lotAgents, supervisor, endOf } = demoPlanCast(begin, at)
    const f1 = lotAgents('F1', 3, t(1, 10), null, ['archive', 'refuse a draft', 'other organisation'], 1)
    const f1End = endOf(f1)
    const f2Start = f1End + t(1, 30)
    const f2 = lotAgents('F2', 20, f2Start, null, ['restore', 'refuse not archived', 'hide archived'], 1.1)
    const f2End = endOf(f2)
    const checkEnd = f2End + t(1, 10) + t(3, 20)
    const draftFrom = checkEnd + t(0, 10)
    const draftEnd = draftFrom + t(4, 10)
    const draft = agent('md', 40, null, 'merge draft', 'Merge', draftFrom, draftEnd, 'done', 'Sonnet', {
      type: 'cctoolkit:knowledge-merger', answer: `merge draft: ${DEMO_MERGE.lines[0]}`,
    })
    const supervisors = [
      supervisor('pre', 1, 'preflight', 'Preflight', 0, t(0, 50)),
      supervisor('n1', 2, 'next batch', 'Batch', t(0, 50), t(0, 20)),
      supervisor('g1', 15, 'gate F1', 'Gate', f1End, t(1, 10)),
      supervisor('n2', 16, 'next batch', 'Batch', f1End + t(1, 10), t(0, 20)),
      supervisor('g2', 35, 'gate F2', 'Gate', f2End, t(1, 10)),
      supervisor('fc', 36, 'final check', 'Final check', f2End + t(1, 10), t(3, 20)),
      { ...draft, effort: 'medium' },
      supervisor('ma', 41, 'merge apply', 'Merge', draftEnd, t(0, 20)),
      supervisor('rp', 42, 'report', 'Report', draftEnd + t(0, 20), t(0, 40)),
    ]
    const agents = [...supervisors, ...f1, ...f2].sort((a, b) => a.index - b.index)
    return { agents, total: endOf(agents) }
  }
  const { total } = cast(0)
  const begin = at - total
  const { agents } = cast(begin)
  const all = demoMarks(true, true, true)
  // The cycles of the kit example (`examples/todo/product-archiving/`), every test green: the tests view at the end of a plan.
  const green = (id: string, behaviour: string, rmcu: string, level: string, testClass: string, tests: [string, string][]): SheetCycle => ({
    id, wave: 1, behaviour, guard: false, state: 'done', unreachable: [], rmcu, level, testClass,
    methods: tests.map(([method]) => `${testClass}.${method}`), written: tests.map(([method, said]) => ({ test: `${testClass}.${method}`, case: said })),
  })
  const views: Record<string, Sheet> = {
    F1: { ...demoPlanSheet('F1', 'Archive a product', [
      demoStep('1', 'A manager archives a published product of their organisation', all),
      demoStep('2', 'Handler documentation', all),
      demoStep('3', 'Build + test verification', all),
    ], true), cycles: [
      green('C1', 'A manager archives a published product of their organisation', 'CAT-RM-003, CAT-RM-001 / CAT-CU-02', 'UT', 'ArchiveProductTests', [
        ['ShouldSaveProductArchivedEvent_WhenProductIsPublished', 'Published product archived'],
        ['ShouldThrowProductNotPublishedException_WhenProductIsDraft', 'Draft refused'],
        ['ShouldThrowProductNotPublishedException_WhenProductIsAlreadyArchived', 'Archived refused'],
        ['ShouldThrowProductNotFoundException_WhenProductBelongsToAnotherOrganisation', 'Other organisation hidden'],
      ]),
      green('C2', 'An archived product is stored with the archived status', 'CAT-RM-003 / CAT-CU-02', 'IT', 'SaveTests', [['ShouldPersistArchivedStatus_WhenProductArchivedEventIsSaved', 'Archived status stored']]),
      green('C3', 'The archive route answers 204 on a valid request', 'CAT-CU-02', 'contract', 'ArchiveProductTests', [['ShouldReturnNoContent_WhenArchiveRequestIsValid', 'Route answers 204']]),
    ] },
    F2: { ...demoPlanSheet('F2', 'Restore a product', [
      demoStep('1', 'A manager restores an archived product', all),
      demoStep('2', 'The catalogue listing hides archived products', all),
      demoStep('3', 'Build + test verification', all),
    ], true), cycles: [
      green('C1', 'A manager restores an archived product', 'CAT-RM-004, CAT-RM-001 / CAT-CU-03', 'UT', 'RestoreProductTests', [
        ['ShouldSaveProductRestoredEvent_WhenProductIsArchived', 'Archived product restored'],
        ['ShouldThrowProductNotArchivedException_WhenProductIsPublished', 'Published product not restored'],
      ]),
      green('C2', 'The catalogue listing hides archived products', 'CAT-RM-003 / CAT-CU-01', 'IT', 'ListProductsTests', [['ShouldNotReturnArchivedProducts_WhenListingTheCatalogue', 'Archived products hidden from the listing']]),
    ] },
  }
  const lot = (id: string, deps: string[]): PlanLot => ({
    lot: id, sheet: `todo/product-archiving/PRD-ARCH-PLAN-${id}.md`, deps, isDone: false,
    outcome: { label: 'DONE', reason: null, report: `todo/product-archiving/run/batches/${id}.md` },
    audit: { verdict: 'VALID', blocking: 0, major: 0 }, view: views[id] ?? null,
  })
  const merge = mergeOf(DEMO_MERGE)
  return [
    demoPlanRun(at, {
      runId: `${DEMO}plan-merge`, argument: DEMO_PLAN, startedAt: begin, durationMs: total, status: 'completed',
      lots: [lot('F1', []), lot('F2', ['F1'])],
      outcome: { label: 'DONE', reason: null, report: DEMO_MERGE_REPORT, ...(merge === null ? {} : { merge }) },
      agents,
    }),
  ]
}

const DEMO_ASIDE = '`## Cycles` invalid: no export format chosen, CSV or the catalog JSON feed'
const DEMO_STAMP = '2026-10-10-0912'
const DEMO_RUN_REPORT = `todo/product-archiving/run/${DEMO_STAMP}.md`
const DEMO_MERGE_STAMP = '2026-10-15-0840'
const DEMO_MERGE_REPORT = `todo/product-archiving/run/${DEMO_MERGE_STAMP}.md`
const DEMO_LOT_SHEET = 'todo/catalog-lifecycle/CAT-LIFECYCLE-PLAN-F4.md'

const DEMO_LOT_REPORT = `## STATUS — GAPS

Reason: one fix done, one major gap left on the organization lock

## To validate

- Design — the publication lock is set on the catalog, not on each product (no rule names the owner)
- RED Publication lock — unreachable guard, test not written, removal proposed: \`Product.EnsureCatalogOpen\` (the catalog check refuses the call first)
- Global green — test file written to reach green, snapshot promoted: tests/Acme.UnitTests/Catalog/Products/ProductSnapshots.cs
- Audit — major gap left after the fix: organization lock not checked before deletion (DeleteProductCommandHandler.cs)
- Assumptions — H2: archived items keep their audit trail (tech lead)
`

const DEMO_PLAN_REPORTS: Record<string, string> = {
  F1: `## To validate

- Assumptions — H1: \`ArchivedAt\` comes from \`TimeProvider\`, not from the request (tech lead)
`,
  F5: `## To validate

- Design — export format undecided: CSV or the catalog JSON feed (no rule names one, both keep every RM/CU)
`,
  F2: `## To validate

- Design — archiving twice answers 409, not 204 (the spec says refused, not ignored)
`,
}

const DEMO_RUN_TEXT = `## To validate

### Batches set aside

- F5 — Set aside — ${DEMO_ASIDE} — patch run/${DEMO_STAMP}-aside-F5.patch

### Design decisions

- F3 — Design — restoring keeps the archive date in the history (the audit trail is never rewritten)
`

const DEMO_MERGE_REPORTS: Record<string, string> = {
  F1: DEMO_PLAN_REPORTS.F1 ?? '',
  F2: `## To validate

- Design — a restored product goes back to Published, never to Draft (CAT-RM-005 names no other state)
`,
}

const DEMO_MERGE_TEXT = `## To validate

### Assumptions

- F1 — H1: \`ArchivedAt\` comes from \`TimeProvider\`, not from the request (tech lead)
`

const jsonLine = (record: Record<string, unknown>): string => JSON.stringify(record)

// A run-sync as /cctoolkit:knowledge-sync launches it (workflows/run-sync.js): Catalog over the budget in
// two parts, a handler gone retired, written; Studio in one part, running, then written.
const DEMO_SYNC_HEAD = '4f2a9c1'
const DEMO_SYNC_PLAN = JSON.stringify({
  root: 'docs/business', head: DEMO_SYNC_HEAD, budget: 12000, unassigned: 0,
  contexts: [
    { name: 'Catalog', prefix: 'CAT', proposedPrefix: null, mode: 'incremental', parts: [{ part: 1 }, { part: 2 }], staged: false, mechanical: ['cctoolkit knowledge-write retire Catalog GetProductQueryHandler'] },
    { name: 'Studio', prefix: 'STU', proposedPrefix: null, mode: 'incremental', parts: [{ part: 1 }], staged: false, mechanical: [] },
  ],
})
export const DEMO_SYNC_RESULT = {
  status: 'DONE', reason: '—', head: DEMO_SYNC_HEAD, unassigned: 0,
  contexts: [
    {
      name: 'Catalog', mode: 'incremental', parts: 2, state: 'written', row: `Catalog: sync ${DEMO_SYNC_HEAD} | +CAT-RM-006 ~CAT-RM-002 -CAT-RM-005`,
      objects: ['+CAT-RM-006 — Product names are unique in a catalog', '~CAT-RM-002 — Only a published product can be archived', '-CAT-RM-005 — Archiving twice is refused'],
      conflicts: [{ object: 'CAT-RM-002', sheet: 'a draft product cannot be archived', code: 'a draft product is archived too', evidence: 'src/Shop.Domain/Catalog/Product.cs:88' }],
      removed: [{ id: 'CAT-RM-005', why: 'the guard against archiving twice is gone', evidence: 'ArchiveProductCommandHandler.cs:31' }],
      retired: ['GetProductQueryHandler'], notCovered: [], status: [], warnings: [], reason: '',
    },
    {
      name: 'Studio', mode: 'incremental', parts: 1, state: 'written', row: `Studio: sync ${DEMO_SYNC_HEAD} | +STU-RM-004`,
      objects: ['+STU-RM-004 — A node belongs to one ModuleDiagram'],
      conflicts: [], removed: [], retired: [], notCovered: [], status: [], warnings: [], reason: '',
    },
  ],
  next: 'Review `git diff -- docs/business` and commit it with the code it describes.',
}
const DEMO_SYNC_DETAILS: Record<string, string> = {
  Scan: '`knowledge-write init`, then `knowledge-scan --plan`: per context its mode, its parts, its mechanical changes',
  Close: '`knowledge-write mark` on the contexts nothing touched',
  Report: 'per context: the rules added, changed and removed, the conflicts the code won, the handlers retired',
}

export const demoSyncRuns = (at: number, isFinished = false): WorkflowRun[] => {
  const t = inMs
  const total = t(9, 35)
  const begin = isFinished ? at - total : at - t(7, 50)
  const agent = (id: string, index: number, label: string, phase: string, from: number, to: number | null, state: WorkflowAgent['state'], model: string, extra: Partial<WorkflowAgent> = {}) => ({
    ...demoAgent(`s-${id}`, index, label, phase, begin + from, to === null ? null : begin + to, state, model, {
      lot: null, type: model === 'Haiku' ? 'general-purpose' : 'cctoolkit:knowledge-extractor',
      ...(state === 'running' ? { lastTool: 'Read', tools: 24, activeAt: at - t(0, 4) } : {}),
    }),
    prompt: `Workflow run-sync, ${model === 'Haiku' ? 'supervisor step' : 'extraction'}. ${label}.`,
    files: [],
    ...extra,
  })
  const ok = { structured: ['exit: 0'] }
  const extracted = (status: string) => ({ structured: [`status: ${status}`, 'conflicts: none'] })
  const agents = [
    agent('scan', 1, 'scan', 'Scan', 0, t(0, 25), 'done', 'Haiku', { scanned: scannedOf({ plan: DEMO_SYNC_PLAN }), structured: ['exit: 0', 'staging: docs/business/.sync'] }),
    agent('cm', 2, 'Catalog · mechanical', 'sync: Catalog', t(0, 25), t(0, 40), 'done', 'Haiku', ok),
    agent('c1', 3, 'Catalog · part 1/2', 'sync: Catalog', t(0, 40), t(3, 50), 'done', 'Sonnet', extracted('Catalog: 2 file(s), +1 ~1')),
    agent('c2', 4, 'Catalog · part 2/2', 'sync: Catalog', t(3, 50), t(6, 30), 'done', 'Sonnet', extracted('Catalog: 1 file(s), ~1')),
    agent('ca', 5, 'Catalog · apply', 'sync: Catalog', t(6, 30), t(6, 55), 'done', 'Haiku', ok),
    isFinished
      ? agent('s1', 6, 'Studio · part 1/1', 'sync: Studio', t(6, 55), t(9, 5), 'done', 'Sonnet', extracted('Studio: 1 file(s), +1'))
      : agent('s1', 6, 'Studio · part 1/1', 'sync: Studio', t(6, 55), null, 'running', 'Sonnet'),
    ...(isFinished ? [agent('sa', 7, 'Studio · apply', 'sync: Studio', t(9, 5), t(9, 30), 'done', 'Haiku', ok)] : []),
  ]
  return [{
    runId: `${DEMO}sync`, name: 'run-sync', argument: null, phases: ['Scan', 'Close', 'Report'], details: DEMO_SYNC_DETAILS,
    transcriptDir: null, startedAt: begin, launchedAt: begin, durationMs: isFinished ? total : null, status: isFinished ? 'completed' : 'running',
    child: null, plan: null, lots: [], audit: null, sheet: null, agents,
    outcome: isFinished ? outcomeOf(DEMO_SYNC_RESULT) : null,
  }]
}

// The run files of each demo, as the workflow and the pane would have left them: the views read
// them like any run's; the pane's answers go into this copy, never to disk.
export const demoFeedOf = (run: WorkflowRun, at: number, isPlan: boolean, isFinished: boolean, isMerged = false): RunFeed => {
  const s = Math.floor(at / 1000)
  const root = runRootOfRun(run) ?? 'run'
  if (!isPlan) {
    const report = `${root}/batches/F4.md`
    const entries = isFinished ? toValidateOf(DEMO_LOT_REPORT, 'F4') : []
    const id = (index: number) => entries[index]?.id ?? ''
    const entry = (index: number) => ({ batch: 'F4', step: entries[index]?.step ?? '', text: entries[index]?.text ?? '', sheet: DEMO_LOT_SHEET })
    const work = [
      jsonLine({ kind: 'attempt', batch: 'F4', step: 'GREEN Publication lock', n: 2, reason: 'GREEN left ProductTests.Lock_WhenPublished_RefusesEdit red (exit 1)', at: s - 300 }),
      ...(isFinished
        ? [
            jsonLine({ kind: 'ack', batch: 'F4', ref: 'n-demo-1', what: 'note-taken', at: s - 900 }),
            jsonLine({ kind: 'ack', batch: 'F4', ref: id(0), what: 'applied', at: s - 60 }),
            jsonLine({ kind: 'ack', batch: 'F4', ref: id(1), what: 'applied', relaunch: `/run-lot ${DEMO_LOT_SHEET}`, hn: 'H3', cycles: ['X3'], at: s - 60 }),
          ]
        : [
            jsonLine({ kind: 'ack', batch: 'F4', ref: 'n-demo-1', what: 'note-taken', at: s - 600 }),
          ]),
    ]
    const pane = [
      jsonLine({ kind: 'note', id: 'n-demo-1', batch: 'F4', text: 'an archived catalog is read-only', at: s - 700 }),
      jsonLine({ kind: 'note', id: 'n-demo-2', batch: 'F4', text: 'keep the lock check in the aggregate, not the handler', at: s - 90 }),
      ...(isFinished
        ? [
            jsonLine({ kind: 'validation', id: id(0), entry: entry(0), decision: 'keep', text: '', at: s - 200 }),
            jsonLine({ kind: 'validation', id: id(1), entry: entry(1), decision: 'amend', text: 'write the test, the guard stays', at: s - 190 }),
            jsonLine({ kind: 'validation', id: id(2), entry: entry(2), decision: 'reject', text: 'restore the snapshot, the change hides a regression', at: s - 30 }),
          ]
        : []),
    ]
    return { runId: run.runId, root, work: work.join('\n'), pane: pane.join('\n'), reports: isFinished ? { [report]: keptSections(DEMO_LOT_REPORT) } : {} }
  }
  if (isMerged) {
    const merged = toValidateOf(DEMO_MERGE_REPORTS.F1 ?? '', 'F1')[0]
    const reports = Object.fromEntries(Object.entries(DEMO_MERGE_REPORTS).map(([lot, text]) => [`${root}/batches/${lot}.md`, text]))
    const work = [
      jsonLine({ kind: 'journal', run: DEMO_MERGE_STAMP, text: `knowledge base: merge written — ${DEMO_MERGE.lines[0]}`, at: s - 60 }),
      jsonLine({ kind: 'ack', batch: 'F1', ref: 'n-demo-m1', what: 'note-taken', at: s - 1500 }),
      jsonLine({ kind: 'ack', batch: 'F1', ref: merged?.id ?? '', what: 'applied', at: s - 1400 }),
    ]
    const pane = [
      jsonLine({ kind: 'note', id: 'n-demo-m1', batch: 'F1', text: 'archiving keeps the product readable by its id', at: s - 1600 }),
      jsonLine({ kind: 'validation', id: merged?.id ?? '', entry: { batch: 'F1', step: merged?.step ?? '', text: merged?.text ?? '', sheet: `todo/product-archiving/PRD-ARCH-PLAN-F1.md` }, decision: 'keep', text: '', at: s - 1500 }),
    ]
    return { runId: run.runId, root, work: work.join('\n'), pane: pane.join('\n'), reports: { ...reports, [DEMO_MERGE_REPORT]: DEMO_MERGE_TEXT } }
  }
  const reports: Record<string, string> = Object.fromEntries(
    Object.entries(DEMO_PLAN_REPORTS)
      .filter(([lot]) => isFinished || lot !== 'F2')
      .map(([lot, text]) => [`${root}/batches/${lot}.md`, text]),
  )
  if (isFinished) reports[DEMO_RUN_REPORT] = DEMO_RUN_TEXT
  const f1 = toValidateOf(DEMO_PLAN_REPORTS.F1 ?? '', 'F1')[0]
  const work = [
    jsonLine({ kind: 'journal', run: DEMO_STAMP, text: `F5 ✗ — set aside — ${DEMO_ASIDE} — patch run/${DEMO_STAMP}-aside-F5.patch`, at: s - 900 }),
    jsonLine({ kind: 'ack', batch: 'F1', ref: 'n-demo-p1', what: 'note-taken', at: s - 1500 }),
    jsonLine({ kind: 'ack', batch: 'F1', ref: f1?.id ?? '', what: 'applied', at: s - 1400 }),
  ]
  const pane = [
    jsonLine({ kind: 'note', id: 'n-demo-p1', batch: 'F1', text: 'reuse the archived flag of the catalog', at: s - 1600 }),
    jsonLine({ kind: 'validation', id: f1?.id ?? '', entry: { batch: 'F1', step: f1?.step ?? '', text: f1?.text ?? '', sheet: 'todo/product-archiving/PRD-ARCH-PLAN-F1.md' }, decision: 'keep', text: '', at: s - 1500 }),
    jsonLine({ kind: 'note', id: 'n-demo-p2', batch: 'F2', text: 'the archived filter stays off by default', at: s - 240 }),
  ]
  return { runId: run.runId, root, work: work.join('\n'), pane: pane.join('\n'), reports }
}

// The plugin's own close never reaches its own ui.close hook: the flag is set here.
async function closePane($: EngineInterface): Promise<void> {
  await $.ui.close({ id: PANE }).catch(() => undefined)
  await update($, isShown, () => false)
}

async function openPane($: EngineInterface): Promise<void> {
  const opened = await $.ui.open({ id: PANE, title: 'Workflow', columns: PANE_COLUMNS, rows: PANE_ROWS }).catch(() => null)
  if (opened?.isPlaced) await update($, isShown, () => true)
}

async function readText($: EngineInterface, path: string): Promise<string | null> {
  try {
    // A Windows checkout may carry CRLF: the parsers split on `\n`.
    return (await $.fs.read(path)).replace(/\r\n?/g, '\n')
  } catch {
    return null
  }
}

async function childScriptOf(
  $: EngineInterface,
  script: string,
  name: string,
  root: string,
  sessionPath: string | undefined,
): Promise<{ path: string; text: string } | null> {
  const plugin = childPluginOf(script)
  const home = claudeHomeOf(sessionPath)
  const installed = plugin === null || home === null ? null : await readText($, `${home}/plugins/installed_plugins.json`)
  const installPath = installed === null ? null : installPathOf(installed, plugin!, root)
  for (const path of childScriptPathsOf(name, root, installPath)) {
    const text = await readText($, path)
    if (text !== null) return { path, text }
  }
  return null
}

async function metaPhase($: EngineInterface, transcriptDir: string, agentId: string): Promise<string | null> {
  const text = await readText($, `${transcriptDir}/agent-${agentId}.meta.json`)
  if (text === null) return null
  try {
    const phase = (JSON.parse(text) as { workflowPhase?: unknown }).workflowPhase
    return typeof phase === 'string' && phase !== '' ? canonicalPhase(phase) : null
  } catch {
    return null
  }
}

export const alertOf = (run: WorkflowRun): string => {
  const lot = lotOf(run.argument)
  const outcome = run.outcome
  const reason = outcome !== null && outcomeTone(outcome, run.status) !== 'success' ? outcome.reason : null
  return [
    lot === null ? run.name : `${run.name} ${lot.lot}`,
    outcome?.label ?? (run.status === 'killed' ? 'STOPPED' : run.status === 'failed' ? 'FAILED' : 'COMPLETED'),
    coarse(run.durationMs ?? 0),
    ...(reason === null ? [] : [fit(firstLine(reason), ALERT_REASON)]),
  ].join(' · ')
}

const announced = new Set<string>()

async function announce($: EngineInterface, runId: string): Promise<void> {
  const run = (await read($, runs)).map(completeRun).find(one => one.runId === runId)
  if (run === undefined || run.status === 'running' || run.runId.startsWith(DEMO)) return
  const key = `${run.runId}@${run.launchedAt}`
  if (announced.has(key)) return
  announced.add(key)
  $.ui.toast(alertOf(run), { timeoutMs: ALERT_MS })
}

const seenFiles = new Map<string, number>()

async function changedText($: EngineInterface, path: string): Promise<string | null> {
  const stat = await $.fs.stat(path).catch(() => null)
  if (stat === null || seenFiles.get(path) === stat.mtimeMs) return null
  const text = await readText($, path)
  if (text !== null) seenFiles.set(path, stat.mtimeMs)
  return text
}

async function refreshLots($: EngineInterface, run: WorkflowRun): Promise<void> {
  if (run.child === null || run.runId.startsWith(DEMO)) return
  const planText = run.plan === null ? null : await changedText($, run.plan)
  const planned = planText === null ? null : parsePlanLots(planText)
  const views: Record<string, Sheet> = {}
  const outcomes: Record<string, Outcome> = {}
  const pasts: Record<string, LotFigures | null> = {}
  for (const entry of run.lots) {
    const agents = run.agents.filter(agent => agent.lot === entry.lot)
    const sheet = entry.sheet ?? (run.plan === null ? null : run.plan.replace(/\.md$/, `-${entry.lot}.md`))
    if (run.transcriptDir !== null && sheet !== null && agents.length === 0 && entry.isDone && entry.past === undefined) pasts[entry.lot] = await pastFiguresOf($, run, sheet)
    // A batch this run has not started, still to come or done by an earlier run, is read for its tests only.
    if (sheet !== null && agents.length === 0) {
      const text = await changedText($, sheet)
      const parsed = text === null ? null : parseSheet(text, sheet)
      const base = parsed ?? entry.view
      const view = base === null ? null : await withCycleProgress($, base, `${lotRunRootOf({ ...entry, sheet })}/.work.jsonl`, entry.lot, parsed !== null)
      if (view !== null) views[entry.lot] = view
    }
    if (entry.sheet === null || agents.length === 0) continue
    const root = lotRunRootOf({ ...entry, sheet: entry.sheet })
    const text = await changedText($, entry.sheet)
    const parsed = text === null ? null : parseSheet(text, entry.sheet)
    const base = parsed ?? entry.view
    const view = base === null ? null : await withCycleProgress($, base, `${root}/.work.jsonl`, entry.lot, parsed !== null)
    if (view !== null) views[entry.lot] = view
    if (entry.outcome === null && agents.some(agent => agent.phase === REPORT_PHASE && agent.state !== 'running' && !isStaleReport(agents, agent))) {
      for (const path of [`${root}/batches/${entry.lot}.md`]) {
        const report = await readText($, path)
        const outcome = report === null ? null : reportOutcomeOf(report, path)
        // Blocked before this launch: the run has the batch to do again.
        const isPast = outcome !== null && USER_WAITING.includes(outcome.label) && !agents.some(agent => agent.startedAt >= run.launchedAt)
        if (outcome !== null && !isPast) {
          outcomes[entry.lot] = outcome
          if (LOT_DONE.includes(outcome.label)) await keepFigures($, run, entry.sheet, agents)
          break
        }
      }
    }
  }
  if (planned === null && [views, outcomes, pasts].every(found => Object.keys(found).length === 0)) return
  await update($, runs, stored =>
    stored.map(one => {
      if (one.runId !== run.runId) return one
      const kept = completeRun(one)
      const lots = planned === null ? kept.lots : mergeLots(kept.lots, planned)
      return { ...kept, lots: lots.map(entry => ({ ...entry, view: views[entry.lot] ?? entry.view, outcome: outcomes[entry.lot] ?? entry.outcome, past: entry.lot in pasts ? pasts[entry.lot] : entry.past })) }
    }),
  )
}

async function pastFiguresOf($: EngineInterface, run: WorkflowRun, sheet: string): Promise<LotFigures | null> {
  const key = figuresKeyOf(run.transcriptDir, sheet)
  if (key === null) return null
  try {
    return lotFiguresFrom(await $.store.get(key))
  } catch {
    return null
  }
}

async function keepFigures($: EngineInterface, run: WorkflowRun, sheet: string | null, agents: WorkflowAgent[]): Promise<void> {
  const key = figuresKeyOf(run.transcriptDir, sheet)
  const figures = lotFiguresOf(agents)
  if (key === null || figures === null || run.runId.startsWith(DEMO)) return
  try {
    await $.store.set(key, figures)
  } catch {
    return
  }
}

async function poll($: EngineInterface): Promise<void> {
  const list = (await read($, runs)).map(completeRun)
  for (const run of list) {
    if (run.status === 'running' && run.child !== null) await refreshLots($, run)
    if (run.status !== 'running' || run.transcriptDir === null) continue
    const dir = run.transcriptDir
    const journalPath = journalPathOf(dir, run.runId)
    const journalText = await readText($, journalPath)
    const journal = journalText === null ? null : parseJournal(journalText)
    const stamp = journal === null || journal.status === 'running' ? null : await $.fs.stat(journalPath).catch(() => null)
    const settled = journal !== null && journal.status !== 'running' && (stamp === null || stamp.mtimeMs >= run.launchedAt) ? journal : null
    const phases: Record<string, string> = { ...(journal?.agentPhases ?? {}) }
    for (const agent of run.agents) {
      if (agent.phase === null && phases[agent.id] === undefined) {
        const phase = await metaPhase($, dir, agent.id)
        if (phase !== null) phases[agent.id] = phase
      }
    }
    const at = await $.clock.now()
    await update($, runs, stored =>
      withRun(stored, run.runId, at, current => {
        const agents = current.agents.map(agent => {
          const phase = nestedPhaseOf(current.child, agent.label, agent.phase ?? phases[agent.id] ?? null)
          if (settled === null || agent.state !== 'running') return { ...agent, phase }
          return settled.status === 'completed'
            ? { ...agent, phase, state: 'done' as const, endedAt: at }
            : { ...interrupted(agent), phase }
        })
        const known = {
          argument: current.argument ?? journal?.argument ?? null,
          details: Object.keys(current.details).length > 0 ? current.details : (journal?.details ?? {}),
        }
        if (settled === null) return { ...current, ...known, agents }
        return {
          ...current,
          ...known,
          agents,
          status: settled.status,
          durationMs: settled.durationMs ?? at - current.startedAt,
          outcome: settled.outcome,
          audit: settled.audit ?? current.audit,
          phases: current.phases.length > 0 ? current.phases : settled.phases,
        }
      }),
    )
    if (settled !== null && run.child === null && settled.outcome !== null && LOT_DONE.includes(settled.outcome.label)) {
      await keepFigures($, run, sheetPathOf(run.argument ?? settled.argument), run.agents)
    }
    if (settled !== null) await announce($, run.runId)
  }
}

async function listDirectory($: EngineInterface, path: string): Promise<FsEntry[]> {
  try {
    return (await $.fs.list(path)) ?? []
  } catch {
    return []
  }
}

async function learnHistory($: EngineInterface, run: WorkflowRun): Promise<void> {
  if (run.transcriptDir === null) return
  const own = journalPathOf(run.transcriptDir, run.runId)
  const sessionDir = own.slice(0, Math.max(own.lastIndexOf('/workflows/'), own.lastIndexOf('\\workflows\\')))
  const projectDir = sessionDir.slice(0, lastSeparator(sessionDir))
  if (own === run.transcriptDir || projectDir === '') return
  const sessions = (await listDirectory($, projectDir)).filter(entry => entry.kind === 'dir').slice(0, SCANNED_SESSIONS)
  const journals: { path: string; mtimeMs: number }[] = []
  for (const session of sessions) {
    const folder = `${projectDir}/${session.name}/workflows`
    for (const entry of await listDirectory($, folder)) {
      const path = `${folder}/${entry.name}`
      if (entry.kind === 'file' && entry.name.endsWith('.json') && !samePath(path, own)) journals.push({ path, mtimeMs: entry.mtimeMs })
    }
  }
  const newest = journals.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, KEPT_JOURNALS)
  const sampled: Sample[][] = []
  for (const journal of newest) {
    const text = await readText($, journal.path)
    if (text !== null) sampled.push(samplesOf(text, run.child?.labels ?? {}))
  }
  await update($, history, () => sampled.reduce(withJournalSamples, {} as WorkflowSamples))
}

let seenSheet: { path: string; mtimeMs: number } | null = null

async function refreshSheet($: EngineInterface, run: WorkflowRun): Promise<void> {
  const path = sheetPathOf(run.argument)
  if (path === null || run.runId.startsWith(DEMO)) return
  const stat = await $.fs.stat(path).catch(() => null)
  if (stat === null) return
  const isSeen = run.sheet !== null && seenSheet?.path === path && seenSheet.mtimeMs === stat.mtimeMs
  const text = isSeen ? null : await readText($, path)
  if (!isSeen && text === null) return
  if (!isSeen) seenSheet = { path, mtimeMs: stat.mtimeMs }
  const parsed = text === null ? null : parseSheet(text, path)
  const base = parsed ?? run.sheet
  const sheet = base === null ? null : await withCycleProgress($, base, workFileOf(path), base.lot, parsed !== null)
  if (sheet === null) return
  await update($, runs, stored => stored.map(one => (one.runId === run.runId ? { ...one, sheet } : one)))
}

const seenCycles = new Map<string, string>()

async function withCycleProgress($: EngineInterface, sheet: Sheet, work: string, lot: string, isFresh: boolean): Promise<Sheet | null> {
  if (sheet.cycles === undefined) return isFresh ? sheet : null
  const stat = await $.fs.stat(work).catch(() => null)
  const key = `${work}#${lot}`
  const signature = stat === null ? 'none' : String(stat.mtimeMs)
  if (!isFresh && seenCycles.get(key) === signature) return null
  seenCycles.set(key, signature)
  const states = stat === null ? {} : cycleStatesOf(workLinesOf((await readText($, work)) ?? ''), lot)
  return { ...sheet, cycles: sheet.cycles.map(cycle => cycleProgressOf(cycle, states[cycleSlugOf(cycle.behaviour)] ?? null)) }
}

export const feedWorkOf = (text: string): string =>
  text
    .split('\n')
    .filter(one => FEED_KINDS.includes(String(recordOf(one)?.kind)))
    .join('\n')

// The run files a run's views read beside its work and pane files: the report of each batch, and
// the run report — named by the outcome, or by the stamp of the run's journal lines.
export const feedPathsOf = (run: WorkflowRun, runRoot: string, work: WorkLine[]): string[] => {
  const sheets =
    run.child === null
      ? [{ sheet: sheetPathOf(run.argument), lot: lotOf(run.argument)?.lot ?? null }]
      : run.lots.map(entry => ({ sheet: entry.sheet ?? (run.plan === null ? null : run.plan.replace(/\.md$/, `-${entry.lot}.md`)), lot: entry.lot, work: entry.work }))
  const stamp = recordsOf(work).flatMap(line => (line.kind === 'journal' || line.kind === 'breaker') && textOf(line.run) !== null ? [textOf(line.run)!] : []).pop()
  return [
    ...new Set([
      ...sheets.flatMap(({ sheet, lot, work }) => (sheet === null || lot === null ? [] : [`${lotRunRootOf(work === undefined ? { sheet } : { sheet, work })}/batches/${lot}.md`])),
      ...(run.child === null ? [] : [run.outcome?.report ?? null, stamp === undefined ? null : `${runRoot}/${stamp}.md`].flatMap(path => (path === null ? [] : [path]))),
    ]),
  ]
}

const seenFeed = new Map<string, number>()

async function refreshFeed($: EngineInterface, run: WorkflowRun): Promise<void> {
  const runRoot = runRootOfRun(run)
  if (runRoot === null || run.runId.startsWith(DEMO)) return
  const kept = await read($, feed)
  const before = kept !== null && kept.runId === run.runId && kept.root === runRoot ? kept : null
  const fresh = async (path: string, previous: string | undefined, keep: (text: string) => string): Promise<string | undefined> => {
    const stat = await $.fs.stat(path).catch(() => null)
    if (stat === null) return undefined
    if (previous !== undefined && seenFeed.get(path) === stat.mtimeMs) return previous
    const text = await readText($, path)
    if (text === null) return previous
    seenFeed.set(path, stat.mtimeMs)
    return keep(text)
  }
  const work = (await fresh(`${runRoot}/.work.jsonl`, before?.work, feedWorkOf)) ?? ''
  const pane = (await fresh(paneFileOf(runRoot), before?.pane, text => text)) ?? ''
  const page = (await fresh(pageFileOf(runRoot), before?.page, text => text)) ?? ''
  const reports: Record<string, string> = {}
  for (const path of feedPathsOf(run, runRoot, workLinesOf(work))) {
    const text = await fresh(path, before?.reports[path], keptSections)
    if (text !== undefined && text !== '') reports[path] = text
  }
  const next: RunFeed = { runId: run.runId, root: runRoot, work, pane, page, reports }
  if (before !== null && JSON.stringify(before) === JSON.stringify(next)) return
  await update($, feed, () => next)
}

// The pane file is the mod's alone: read whole, the line appended, written whole. A demo run has no
// files: its answers go into the demo's copy.
async function writePane($: EngineInterface, record: Record<string, unknown>, at?: number): Promise<void> {
  const run = (await read($, runs)).map(completeRun).pop()
  if (run === undefined) return
  const written = { ...record, at: at ?? Math.round(await $.clock.now()) / 1000 }
  if (run.runId.startsWith(DEMO)) {
    await update($, feed, kept => (kept === null || kept.runId !== run.runId ? kept : { ...kept, pane: withPaneLine(kept.pane, written) }))
    return
  }
  const runRoot = runRootOfRun(run)
  if (runRoot === null) return
  const path = paneFileOf(runRoot)
  await $.fs.write(path, withPaneLine((await readText($, path)) ?? '', written)).catch(() => undefined)
  await refreshFeed($, run)
}

async function refreshUsage($: EngineInterface): Promise<void> {
  const figures = await $.session.usage().catch(() => null)
  if (figures === null) return
  await update($, usage, () => ({
    context: figures.context.tokens ?? null,
    percent: figures.context.percent ?? null,
  }))
}

const tick = async ($: EngineInterface): Promise<void> => {
  const list = (await read($, runs)).map(completeRun)
  const last = list[list.length - 1]
  if (last !== undefined) await refreshSheet($, last)
  if (last !== undefined && (last.status === 'running' || (await read($, isShown)))) await refreshFeed($, last)
  if (!list.some(run => run.status === 'running')) return
  const at = await $.clock.now()
  await update($, now, () => at)
  await refreshUsage($)
  await poll($)
}

export const blankAgent = (id: string, index: number, label: string, model: string, type: string, prompt: string, at: number): WorkflowAgent => ({
  id, index, label, phase: null, model, effort: null, type, startedAt: at, endedAt: null, lastActiveAt: at, openCalls: 0, ...QUIET, lastChunkAt: null, streamChars: 0, state: 'running',
  lastTool: null, tools: 0, context: 0, contextStart: 0, contextPeak: 0, tokens: 0, prompt: promptBrief(prompt), answer: null,
  structured: null, calls: [], toolCounts: {}, files: [], lastError: null, lot: null,
})

const closeCall = async ($: EngineInterface, agentId: string): Promise<void> => {
  const at = await $.clock.now()
  await update($, runs, list =>
    withAgent(list, agentId, agent => {
      const openCalls = Math.max(0, agent.openCalls - 1)
      return { ...agent, openCalls, toolSince: openCalls === 0 ? null : agent.toolSince, toolBudget: openCalls === 0 ? null : agent.toolBudget, lastActiveAt: at }
    }),
  )
}

type Live = { kind: StreamKind | null; chars: number; firstChunkAt: number | null; lastChunkAt: number | null; writtenAt: number }

const streamKindOf = (chunk: TurnStepChunk): StreamKind | null =>
  chunk.kind === 'thinking' ? 'thinking' : chunk.kind === 'text' ? 'output' : chunk.kind === 'tool' || chunk.kind === 'input' ? 'tool' : null

const charactersOf = (chunk: TurnStepChunk): number =>
  chunk.kind === 'thinking' || chunk.kind === 'text' ? chunk.text.length : chunk.kind === 'input' ? chunk.json.length : 0

const writeLive = async ($: EngineInterface, agentId: string, live: Live, isOver: boolean): Promise<void> => {
  await update($, runs, list =>
    withAgent(list, agentId, agent => ({
      ...agent,
      waitingSince: isOver || live.lastChunkAt !== null ? null : agent.waitingSince,
      firstChunkAt: isOver ? null : live.firstChunkAt,
      lastChunkAt: live.lastChunkAt ?? agent.lastChunkAt,
      streamKind: isOver ? null : live.kind,
      streamChars: live.chars,
    })),
  )
}

const startStream = async ($: EngineInterface, agentId: string): Promise<Live | null> => {
  try {
    if (!isFollowed(await read($, runs), agentId)) return null
    const at = await $.clock.now()
    await update($, runs, list => withAgent(list, agentId, agent => ({ ...agent, waitingSince: at, firstChunkAt: null, streamKind: null, streamChars: 0 })))
    return { kind: null, chars: 0, firstChunkAt: null, lastChunkAt: null, writtenAt: at }
  } catch {
    return null
  }
}

const noteChunk = async ($: EngineInterface, agentId: string, live: Live, chunk: TurnStepChunk): Promise<void> => {
  try {
    const at = await $.clock.now()
    live.firstChunkAt = live.firstChunkAt ?? at
    live.lastChunkAt = at
    live.kind = streamKindOf(chunk) ?? live.kind
    live.chars += charactersOf(chunk)
    if (at - live.writtenAt < STREAM_WRITE_MS) return
    live.writtenAt = at
    await writeLive($, agentId, live, false)
  } catch {
    return
  }
}

const endStream = async ($: EngineInterface, agentId: string, live: Live): Promise<void> => {
  try {
    await writeLive($, agentId, live, true)
  } catch {
    return
  }
}

export const register: Register = on => {
  let root: string | null = null
  let sequence = 0

  // On a desktop, a button above the prompt opens and closes the pane: its tab has no way back
  // once closed but the command. The surface stacks each plugin's band: this one draws its own alone.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const hasToggle = e.surface === 'desktop' && (await read($, runs)).length > 0
    if (!hasToggle) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const shown = await read($, isShown)
    return (
      <Box flexDirection="column">
        {hasToggle && (
          <Box key="toggle-row">
            <Button
              key="toggle-run-lot-pane"
              label="◫ Workflow"
              variant={shown ? 'primary' : 'secondary'}
              onPress={() => (shown ? closePane($) : openPane($))}
            />
          </Box>
        )}
      </Box>
    )
  })

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PANE) await update($, isShown, () => false)
    return result
  })

  on('session.start', async ($, e, next) => {
    const panes = await $.ui.panes().catch(() => [])
    await update($, isShown, () => panes.some(pane => pane.id === PANE))
    root = e.cwd
    await $.command.register({
      name: 'run-lot-pane',
      description: 'Open the Workflow progress pane (clear forgets the finished run, demo loads a sample run, demo end a finished one, demo plan and demo plan end a run-plan run, demo plan merge a plan delivered whole with its knowledge-base merge written, demo sync and demo sync end a run-sync run)',
    })
    $.clock.every(TICK_MS, () => void tick($))
    for (const run of await read($, runs)) {
      if (run.child === null || run.child.labels !== undefined) continue
      const childScript = await readText($, run.child.script ?? `${e.cwd}/.claude/workflows/${run.child.name}.js`)
      const labels = childScript === null ? {} : labelPhasesOf(childScript)
      await update($, runs, list => list.map(one => (one.runId === run.runId && one.child !== null ? { ...one, child: { ...one.child, labels } } : one)))
    }
    if ((await read($, runs)).some(run => run.status === 'running')) void openPane($)
    return next(e)
  })

  on('command.run', { command: 'run-lot-pane' }, async ($, e) => {
    if (e.args.trim() === 'clear') {
      await update($, runs, list => list.filter(run => run.status === 'running' && !run.runId.startsWith(DEMO)))
      return { text: 'Finished workflow run cleared.' }
    }
    const demo = /^demo(?: (end|plan|plan end|plan merge|sync|sync end))?$/.exec(e.args.trim())
    if (demo !== null) {
      const at = await $.clock.now()
      const variant = demo[1] ?? ''
      const isPlan = variant.startsWith('plan')
      const isMerged = variant === 'plan merge'
      const isSync = variant.startsWith('sync')
      const isFinished = variant !== '' && variant !== 'plan' && variant !== 'sync'
      const loaded = isSync ? demoSyncRuns(at, isFinished) : isMerged ? demoMergeRuns(at) : isPlan ? demoPlanRuns(at, isFinished) : demoRuns(at, isFinished)
      await update($, runs, list => [...list.filter(run => !run.runId.startsWith(DEMO)), ...loaded].slice(-KEPT_RUNS))
      const shown = loaded[loaded.length - 1]
      if (shown !== undefined) await update($, feed, () => (isSync ? null : demoFeedOf(shown, at, isPlan, isFinished, isMerged)))
      await update($, nav, state => ({ ...state, lot: null, screen: 'run' as const, prompted: null }))
      await update($, history, () => ({ 'run-lot': demoHistory() }))
      await update($, now, () => at)
      await refreshUsage($)
      await openPane($)
      return { text: `Demo workflow run loaded${isFinished ? ' (finished)' : ''} (/run-lot-pane clear removes them).` }
    }
    await openPane($)
    return { text: 'Workflow pane opened.' }
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const agentId = e.agentId
      if (isFollowed(await read($, runs), agentId)) {
        const isStructured = (e.tool as string) === 'StructuredOutput'
        const audit = isStructured ? auditOf(e) : null
        if (audit !== null) await update($, runs, list => withAudit(list, agentId, audit))
        const input = e as unknown as Record<string, unknown>
        const calledAt = await $.clock.now()
        const callId = typeof e.tool_use_id === 'string' && e.tool_use_id !== '' ? e.tool_use_id : `call-${(sequence += 1)}`
        const brief = callBrief(e.tool, input, root)
        const structured = isStructured ? structuredLines(input) : null
        const scanned = isStructured ? scannedOf(input) : null
        await update($, runs, list =>
          withAgent(list, agentId, agent => ({
            ...agent,
            structured: structured ?? agent.structured,
            ...(scanned === null ? {} : { scanned }),
            calls: withCall(agent.calls, { id: callId, tool: e.tool, brief, at: calledAt, state: 'running', error: null }),
            lastTool: e.tool,
            tools: agent.tools + 1,
            openCalls: agent.openCalls + 1,
            toolSince: agent.openCalls === 0 ? calledAt : agent.toolSince,
            toolBudget: agent.openCalls === 0 ? (typeof input.timeout === 'number' ? input.timeout : null) : agent.toolBudget,
            lastActiveAt: calledAt,
            toolCounts: { ...agent.toolCounts, [e.tool]: (agent.toolCounts[e.tool] ?? 0) + 1 },
          })),
        )
        const answered = await next(e).catch(async (failure: unknown) => {
          const detail = failure instanceof Error ? firstLine(failure.message, 200) : 'failed'
          await update($, runs, list => withAgent(list, agentId, agent => ({ ...agent, calls: closedCall(agent.calls, callId, detail) })))
          await closeCall($, agentId)
          throw failure
        })
        await closeCall($, agentId)
        const detail = errorDetail(answered)
        const error = errorOf(e.tool, answered, brief)
        const path = editedPath(e.tool, input)
        await update($, runs, list =>
          withAgent(list, agentId, agent => ({
            ...agent,
            calls: closedCall(agent.calls, callId, detail),
            lastError: error ?? agent.lastError,
            files: path !== null && error === null ? withFile(agent.files, relativePath(path, root)) : agent.files,
          })),
        )
        return answered
      }
      return next(e)
    }
    if (e.tool !== 'Workflow') return next(e)

    const argument = argumentOf(e as unknown as Record<string, unknown>)
    const before = await $.clock.now()
    const result = await next(e)
    const launched = result.result as Launched | null | undefined
    if (!launched || launched.status !== 'async_launched' || launched.runId === undefined) return result
    const runId = launched.runId
    const script = launched.scriptPath === undefined ? null : await readText($, launched.scriptPath)
    const declared = script === null ? [] : parsePhases(script)
    const childName = script === null ? null : childWorkflowOf(script)
    const childFound = childName === null || root === null ? null : await childScriptOf($, script!, childName, root, launched.transcriptDir ?? launched.scriptPath)
    const childScript = childFound?.text ?? null
    const childPhases = childScript === null ? [] : parsePhases(childScript)
    const child: ChildWorkflow | null =
      childName === null
        ? null
        : {
            name: childName,
            phases: childPhases.map(phase => phase.title),
            details: detailsOf(childPhases),
            labels: childScript === null ? {} : labelPhasesOf(childScript),
            script: childFound?.path ?? null,
          }
    const plan = child === null ? null : planPathOf(argument)
    const planText = plan === null ? null : await readText($, plan)
    const at = await $.clock.now()
    await update($, runs, list =>
      withInterrupted(
        withRun(list, runId, at, run => ({
          ...run,
          name: launched.workflowName ?? run.name,
          argument: argument ?? run.argument,
          phases: declared.length > 0 ? declared.map(phase => phase.title) : run.phases,
          details: declared.length > 0 ? detailsOf(declared) : run.details,
          transcriptDir: launched.transcriptDir ?? run.transcriptDir,
          launchedAt: before,
          status: 'running',
          durationMs: null,
          outcome: null,
          audit: null,
          sheet: null,
          child,
          plan,
          lots: planText === null ? [] : parsePlanLots(planText),
        })),
        runId,
        before,
      ),
    )
    await update($, now, () => at)
    await refreshUsage($)
    await openPane($)
    const launchedRun = (await read($, runs)).find(run => run.runId === runId)
    if (launchedRun !== undefined) void learnHistory($, launchedRun)
    return result
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    const followed = e.agentId
    const live = followed === undefined ? null : await startStream($, followed)
    const stream = next(e)
    try {
      for await (const chunk of stream) {
        yield chunk
        if (live !== null && followed !== undefined) await noteChunk($, followed, live, chunk)
      }
    } finally {
      if (live !== null && followed !== undefined) await endStream($, followed, live)
    }
    const result = await stream.result
    try {
      const agentId = e.agentId
      const used = result.usage
      if (agentId === undefined || used === null || !isFollowed(await read($, runs), agentId)) return result
      const at = await $.clock.now()
      const effort = e.effort === undefined ? null : String(e.effort)
      await update($, runs, stored => withRequest(stored, agentId, used, effort, at))
    } catch {
      return result
    }
    return result
  })

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    if (e.workflow === undefined || e.workflow.runId === '' || 'deny' in spawned || spawned.agentId === undefined) {
      return spawned
    }
    const { runId, agentIndex } = e.workflow
    const agentId = spawned.agentId
    const at = await $.clock.now()
    const found = promptLotOf(e.prompt)
    const label = e.description || e.subagentType
    const agent = {
      ...blankAgent(agentId, agentIndex, label, shortModel(spawned.model), e.subagentType, e.prompt, at),
      lot: found?.lot ?? null,
    }
    await update($, runs, list =>
      withRun(list, runId, at, run => ({
        ...run,
        status: 'running',
        agents: [...run.agents.filter(one => one.id !== agentId), agent],
        lots: found === null || run.child === null ? run.lots : withLot(run.lots, found.lot, one => ({
          ...one,
          // Blocked, then taken up again in this run (the user answered): its next report is read.
          outcome: one.outcome !== null && USER_WAITING.includes(one.outcome.label) ? null : one.outcome,
          sheet: found.sheet, ...(found.work === undefined ? {} : { work: found.work }),
        })),
      })),
    )
    const owner = (await read($, runs)).find(run => run.runId === runId)
    const dir = owner?.transcriptDir
    if (dir) {
      const phase = nestedPhaseOf(owner.child, agent.label, await metaPhase($, dir, agentId))
      if (phase !== null) await update($, runs, list => withAgent(list, agentId, one => ({ ...one, phase })))
    }
    return spawned
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId !== undefined && isFollowed(await read($, runs), agentId)) {
      const at = await $.clock.now()
      const state = e.isAborted || e.reason === 'error' || e.reason === 'refusal' ? 'error' : 'done'
      const answer = (e as { answer?: unknown }).answer
      const parsed = typeof answer === 'string' ? jsonOf(answer) : null
      const structured = structuredLines(parsed)
      const scanned = scannedOf(parsed)
      const audit = auditOf(parsed)
      if (audit !== null) await update($, runs, list => withAudit(list, agentId, audit))
      await update($, runs, list =>
        withAgent(list, agentId, agent => ({
          ...agent,
          state,
          endedAt: at,
          lastActiveAt: at,
          openCalls: 0,
          ...QUIET,
          structured: structured ?? agent.structured,
          ...(scanned === null ? {} : { scanned }),
          answer: structured === null && typeof answer === 'string' && answer.trim() !== '' ? firstLine(answer, 400) : agent.answer,
        })),
      )
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => desktopTree(e.surface, await (async (): Promise<JSX.Element> => {
    const elements = $.ui.resolve(e)
    const { Box, Button, Text } = elements
    const Svg = e.surface === 'desktop' ? elements.Svg : undefined
    const Markdown = e.surface === 'desktop' && 'Markdown' in elements ? elements.Markdown : undefined
    const Input = e.surface === 'terminal' || e.surface === 'desktop' || e.surface === 'vscode' ? $.ui.resolve(e).Input : undefined
    // The desktop draws in a proportional face: a type scale, spacing steps, real buttons and drawn bars
    // there; the terminal keeps its text layout.
    const isDesktop = e.surface === 'desktop'
    const frame = isDesktop ? { paddingX: 'sm' as const, gap: 'xs' as const } : {}
    // On a desktop each block of the view sits on a grey surface, so the blocks read apart at a glance.
    // A row asking for attention on a desktop: a faint wash of its tone behind it, the rest left neutral.
    const washed = (key: string, tone: string | undefined, child: JSX.Element) => {
      const wash = isDesktop ? washOf(tone) : undefined
      return wash === undefined ? child : <Box key={`${key}-wash`} flexDirection="column" backgroundColor={wash} {...BLEED}>{child}</Box>
    }
    // A wash reaches one cell into the surface's padding on each side: the row's text keeps the column of the rows
    // around it, aligned, while its tone spans the whole width.
    const BLEED = { marginX: -1, paddingX: 1 } as const
    // A block's heading on a desktop: small, grey, semibold; the content carries the contrast.
    const heading = isDesktop ? { size: 'footnote' as const, weight: 'semibold' as const, color: 'inactive' } : {}
    const card = (terminal: Record<string, unknown>) =>
      isDesktop
        ? { backgroundColor: SURFACE, paddingX: 2, paddingY: 'sm' as const, marginTop: 'sm' as const, gap: 'xs' as const }
        : terminal
    const action = (key: string, label: string, onPress: () => void, hotkey?: string) =>
      isDesktop ? (
        <Button key={key} label={label} hotkey={hotkey} onPress={onPress} />
      ) : (
        <Button key={key} hotkey={hotkey} plain dimColor onPress={onPress}>
          {label}
        </Button>
      )
    // On a desktop a row's text tells its stage apart, not its glyph alone: done in the plain text colour,
    // running in bold, to come dimmed grey. Colour is kept for state: a `RED` or `GREEN` label is a name, never
    // tinted, so it never clashes with a row's wash. The terminal keeps its own styles.
    // The terminal reads the three stages the same way: done in the text colour, running in bold, to come dim.
    type Stage = 'done' | 'running' | 'pending'
    const staged = (stage: Stage, terminal: { color?: string; bold?: boolean }, tone?: string) =>
      e.surface !== 'desktop'
        ? stage === 'done'
          ? { color: terminal.color }
          : stage === 'running'
            ? { color: terminal.color, bold: true }
            : { color: 'inactive', dimColor: true }
        : stage === 'done'
          ? { color: tone === 'inactive' ? undefined : tone }
          : stage === 'running'
            ? { color: tone === 'inactive' ? undefined : tone, bold: true }
            : { color: 'inactive', dimColor: true }
    // A TDD mark's label: plain once reached, dimmed before.
    const markLabel = (isReached: boolean) => (isReached ? {} : { color: 'inactive', dimColor: true })
    const list = (await read($, runs)).map(completeRun)
    const at = await read($, now)
    const session = await read($, usage)
    const where = await read($, nav)
    const learned = await read($, history)
    const kept = await read($, feed)
    const last = list[list.length - 1]
    const runFeed = kept !== null && last !== undefined && kept.runId === last.runId ? kept : null
    const steer = feedViewOf(runFeed)
    const planRun = last !== undefined && last.child !== null ? last : null
    const lotInView = planRun !== null && where.lot !== null && planRun.lots.some(one => one.lot === where.lot) ? where.lot : null
    const current = planRun !== null && lotInView !== null ? lotRun(planRun, lotInView) : last
    const known = learned[workflowKey(current?.name ?? '')] ?? {}
    const columns = e.props.bodyColumns
    // A desktop keeps a running row's glyph still: a spinner inside a button changes its content every tick, the
    // button is redrawn and a click landing then is lost. The row's wash already tells it runs.
    const spin = isDesktop ? '●' : spinnerFrame(at)
    // A desktop's proportional font draws the bar wider than its columns: kept shorter there.
    const barWidth = Math.max(8, Math.min(e.surface === 'desktop' ? 28 : 40, columns - 28))
    const go = (change: Partial<Navigation>) => () => void update($, nav, state => ({ ...state, prompted: null, ...change }))
    const close = isDesktop
      ? <Button key="close" label="Close" role="dismiss" onPress={() => closePane($)} />
      : <Button key="close" label="✕" plain dimColor onPress={() => closePane($)} />
    // Both surfaces press the whole row: a lone trailing › was too small a target on a desktop. There the row ends
    // on a dim › telling it opens, and a narrow row clips its text, never the button.
    const pressable = (key: string, onPress: () => void, content: JSX.Element | JSX.Element[], hotkey?: string) =>
      e.surface === 'desktop' ? (
        <Box key={`${key}-row`} flexShrink={1} minWidth={0} overflow="hidden">
          <Button key={key} hotkey={hotkey} plain onPress={onPress}>
            {content}
            <Text dimColor> ›</Text>
          </Button>
        </Box>
      ) : (
        <Button key={key} hotkey={hotkey} plain onPress={onPress}>
          {content}
        </Button>
      )

    const syncBlock = (key: string, report: SyncReport) =>
      syncRows(report).map((row, index) => (
        <Text key={`${key}-${index}`} wrap="wrap" bold={row.bold} color={row.tone}>
          {row.text}
        </Text>
      ))

    const mergeBlock = (key: string, merge: KnowledgeMerge) =>
      mergeRows(merge).map((row, index) => (
        <Text key={`${key}-${index}`} wrap="wrap" bold={row.bold} color={row.tone}>
          {row.text}
        </Text>
      ))

    const reasonBlock = (key: string, reason: string) =>
      reasonLines(reason, columns - 7).map((line, index) => (
        <Text
          key={`${key}-${index}`}
          wrap="truncate-end"
          bold={line.kind === 'cause'}
          color={line.kind === 'context' ? 'inactive' : undefined}
        >
          {line.text}
        </Text>
      ))
    const row = (key: string, left: JSX.Element, right?: JSX.Element | JSX.Element[], wraps = false) => (
      <Box key={key} {...(wraps ? { minHeight: 1 } : { height: 1 })}>
        <Box flexGrow={1} flexShrink={1} {...(isDesktop ? { minWidth: 0, overflow: 'hidden' as const } : {})}>
          {left}
        </Box>
        {right}
      </Box>
    )

    const cell = (key: string, width: number, text: string, color?: string, isLeft = false) => (
      <Box key={key} width={width} flexShrink={0} justifyContent={isLeft ? 'flex-start' : 'flex-end'}>
        <Text color={color} wrap="truncate-end">
          {text}
        </Text>
      </Box>
    )
    const figureCells = (key: string, count: string, time: string, tokens: string, timeColor = 'inactive') => [
      cell(`${key}-count`, COUNT_WIDTH, count, 'inactive'),
      cell(`${key}-time`, TIME_WIDTH, time, timeColor),
      cell(`${key}-tokens`, TOKENS_WIDTH, tokens, 'inactive'),
    ]

    const agentTone = (agent: WorkflowAgent) =>
      agent.state === 'running' ? 'claude' : agent.state === 'error' ? 'error' : agent.state === 'interrupted' ? 'inactive' : 'success'
    const agentGlyph = (agent: WorkflowAgent) =>
      agent.state === 'running' ? spin : agent.state === 'error' ? '✗' : agent.state === 'interrupted' ? '⊘' : '✓'
    const stallOf = (agent: WorkflowAgent) => stallReasons(agent, typicalTools(known, current?.agents ?? [], agent), at)
    const agentAge = (agent: WorkflowAgent) => duration((agent.endedAt ?? at) - agent.startedAt)
    const markTone = (mark: PhaseRow['mark']) => (mark === 'running' ? 'claude' : mark === 'done' ? 'success' : 'inactive')
    const markGlyph = (mark: PhaseRow['mark']) => (mark === 'running' ? spin : mark === 'done' ? '✓' : '○')

    // On the terminal a block opens on its title, bold, at the content column, and a dim rule to the pane's edge.
    const titled = (title: string, after: (JSX.Element | false | null)[] = [], room = columns - 2) => (
      <Text wrap="truncate-end">
        {'  '}
        <Text bold>{title}</Text>
        {after}
        <Text dimColor>{` ${rule(room - [...title].length - 1)}`}</Text>
      </Text>
    )
    const section = (key: string, title: string, lines: JSX.Element[]) => (
      <Box key={key} flexDirection="column" {...card({ marginTop: 1 })}>
        {isDesktop ? (
          <Text bold {...heading}>
            {title}
          </Text>
        ) : (
          <Box key={`${key}-title`} height={1}>
            {titled(title)}
          </Box>
        )}
        {lines}
      </Box>
    )
    // A wrapped line hangs on the terminal: its next lines start at its own column, not the pane's edge.
    const line = (key: string, text: string, color?: string, wrap: 'truncate-end' | 'truncate-start' | 'wrap' = 'truncate-end') =>
      !isDesktop && wrap === 'wrap' ? (
        <Box key={key} paddingLeft={2}>
          <Text color={color} wrap="wrap">
            {text}
          </Text>
        </Box>
      ) : (
        <Text key={key} color={color} wrap={wrap}>
          {'  '}
          {text}
        </Text>
      )

    const callRows = (agent: WorkflowAgent, call: ToolTrace, width: number) => {
      const isStuck = call.state === 'running' && agent.state !== 'running'
      const recovered = call.state === 'error' && agent.calls.slice(agent.calls.indexOf(call) + 1).some(one => one.state === 'ok')
      const tone = call.state === 'ok' ? 'success' : call.state === 'error' ? (recovered ? 'warning' : 'error') : isStuck ? 'inactive' : 'claude'
      const glyph = call.state === 'ok' ? '✓' : call.state === 'error' ? '✗' : isStuck ? '⊘' : spin
      const rows = [
        <Text key={`call-${call.id}`} wrap="truncate-end">
          {'  '}
          <Text color="inactive">{clockOf(call.at - agent.startedAt).padStart(5)} </Text>
          <Text color={tone}>{glyph} </Text>
          {call.tool.padEnd(width)} <Text color="inactive">{call.brief}</Text>
        </Text>,
      ]
      if (call.error !== null) {
        rows.push(
          isDesktop ? (
            <Text key={`call-error-${call.id}`} color={recovered ? 'inactive' : 'error'} wrap="wrap">
              {'          ⎿ '}
              {call.error}
            </Text>
          ) : (
            <Box key={`call-error-${call.id}`} paddingLeft={12}>
              <Text color={recovered ? 'inactive' : 'error'} wrap="wrap">
                {call.error}
              </Text>
            </Box>
          ),
        )
      }
      return rows
    }

    // On the terminal an agent of a list keeps its figures in the columns of the phases: time and tokens right-aligned.
    // Its text is cut to the room left of them: a longer status (waiting → thinking · tool · ctx) never wraps over the next rows.
    const agentButton = (agent: WorkflowAgent, prefix: string, from: Screen, mark = '') => {
      if (isDesktop) return agentCard(agent, prefix, from, mark)
      const room = columns - prefix.length - (COUNT_WIDTH + TIME_WIDTH + TOKENS_WIDTH) - 1
      // The label first, then the stall mark, then the live status in what is left.
      const label = fit(agent.label, room - 2)
      const flag = mark === '' ? '' : fit(`  ${mark}`, room - 2 - label.length)
      const meta = fit(
        [
          activityOf(agent, at) === null ? '' : ` · ${activityOf(agent, at)}`,
          agent.state === 'running' && agent.lastTool !== null ? ` · ${agent.lastTool} (${agent.tools})` : '',
          agent.tokens > 0 ? ` · ctx ${kilo(agent.context)}` : '',
        ].join(''),
        room - 2 - label.length - flag.length,
      )
      return row(
        `agent-${agent.id}`,
        <Box>
          <Text>{prefix}</Text>
          {pressable(
            `open-${agent.id}`,
            go({ screen: 'agent', agentId: agent.id, back: from }),
            [
              <Text key="glyph" color={agentTone(agent)}>{agentGlyph(agent)} </Text>,
              <Text key="label" bold={agent.state === 'running'} {...(agent.state === 'interrupted' ? { color: 'inactive', dimColor: true } : {})}>{label}</Text>,
              <Text key="meta" color="inactive">{meta}</Text>,
              ...(flag !== '' ? [<Text key="mark" color="warning">{flag}</Text>] : []),
            ],
          )}
        </Box>,
        figureCells(`card-${agent.id}`, '', agentAge(agent), agent.tokens > 0 ? kilo(agent.tokens) : ''),
      )
    }
    const agentCard = (agent: WorkflowAgent, prefix: string, from: Screen, mark = '') => (
      <Box key={`agent-${agent.id}`} height={1}>
        <Text color="inactive">{prefix}</Text>
        {pressable(
          `open-${agent.id}`,
          go({ screen: 'agent', agentId: agent.id, back: from }),
          [
            <Text key="glyph" color={agentTone(agent)}>{agentGlyph(agent)} </Text>,
            <Text key="label" color={agent.state === 'error' ? 'error' : agent.state === 'running' ? undefined : 'inactive'}>{agent.label}</Text>,
            ...(mark !== '' ? [<Text key="mark" color="warning"> {mark}</Text>] : []),
          ],
        )}
        {/* Outside the button: these figures move every tick, and a button whose content changes is redrawn under the click. */}
        <Text key="meta" color="inactive" wrap="truncate-end">
          {' '}
          · {agentAge(agent)}
          {activityOf(agent, at) === null ? '' : ` · ${activityOf(agent, at)}`}
          {agent.state === 'running' && agent.lastTool !== null ? ` · ${agent.lastTool} (${agent.tools})` : ''}
          {agent.tokens > 0 ? ` · ctx ${kilo(agent.context)} · ${kilo(agent.tokens)} tok` : ''}
        </Text>
      </Box>
    )

    const crumbs = (trail: string, title: string) =>
      isDesktop ? (
        <Box key="header" flexDirection="row" alignItems="flex-start" gap="sm">
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            <Text size="footnote" dimColor wrap="truncate-end">{trail}</Text>
            <Text size="heading" weight="semibold" wrap="truncate-end">{title}</Text>
          </Box>
          {close}
        </Box>
      ) : row(
        'header',
        <Text wrap="truncate-end">
          <Text color="claude">✻ </Text>
          <Text color="inactive">{trail} › </Text>
          <Text bold>{title}</Text>
        </Text>,
        close,
      )

    // The run's name, then what names the plan or the batch in view.
    const viewHeader = (name: string, after: (JSX.Element | false)[]) =>
      row(
        'header',
        <Text wrap="truncate-end" {...(isDesktop ? { size: 'heading' as const, weight: 'semibold' as const } : {})}>
          <Text color="claude">✻ </Text>
          <Text bold>{name}</Text>
          {after}
        </Text>,
        close,
      )

    const backBar = (target: Screen) =>
      isDesktop ? (
        <Box key="nav" flexDirection="row" marginTop="xs">
          <Button key="back" label="← Back" hotkey="b" onPress={go({ screen: target })} />
        </Box>
      ) : (
        <Box key="nav" height={1}>
          <Text>{'  '}</Text>
          <Button key="back" hotkey="b" plain dimColor onPress={go({ screen: target })}>
            back
          </Button>
        </Box>
      )

    const lotTone = (state: LotState) =>
      state === 'running' ? 'claude' : state === 'completed' ? 'success' : state === 'killed' ? 'warning' : state === 'failed' ? 'error' : state === 'waiting' ? WAITING_TONE : 'inactive'
    const lotGlyph = (state: LotState) =>
      state === 'running' ? spin : state === 'completed' || state === 'done' ? '✓' : state === 'pending' ? '○' : state === 'killed' ? '⏹' : state === 'waiting' ? '?' : '✗'
    const openLot = (lot: string | null) => go({ lot, screen: 'run', phase: null, agentId: null, toggled: [] })
    // The terminal switcher shows the batches that fit around the one in view, else the running one, else the next.
    const lotSlice = (() => {
      if (planRun === null || isDesktop) return { start: 0, end: 0 }
      const states = planRun.lots.map(entry => lotStateOf(planRun, entry))
      const pick = [
        planRun.lots.findIndex(entry => entry.lot === lotInView),
        states.indexOf('running'),
        states.findIndex(state => state !== 'completed' && state !== 'done'),
      ].find(index => index >= 0)
      const widths = planRun.lots.map(
        (entry, index) => 2 + (index < 9 && planRun.agents.some(agent => agent.lot === entry.lot) ? 3 : 0) + 2 + [...entry.lot].length,
      )
      return lotWindow(widths, pick ?? 0, columns - 2 - 'p: plan'.length - 1)
    })()
    const lotBar =
      planRun === null ? null : isDesktop ? (
        <Box key="lots" flexDirection="row" flexWrap="wrap" alignItems="center" gap="xs">
          <Button key="plan" label="Plan" variant={lotInView === null ? 'primary' : 'secondary'} onPress={openLot(null)} />
          {planRun.lots.map(entry => {
            const state = lotStateOf(planRun, entry)
            const label = `${lotGlyph(state)} ${entry.lot}`
            return planRun.agents.some(agent => agent.lot === entry.lot) ? (
              <Button key={`open-lot-${entry.lot}`} label={label} variant={entry.lot === lotInView ? 'primary' : 'secondary'} onPress={openLot(entry.lot)} />
            ) : (
              <Box key={`lot-${entry.lot}`} paddingX="xs">
                <Text color={lotTone(state)}>{label}</Text>
              </Box>
            )
          })}
        </Box>
      ) : (
        <Box key="lots" height={1}>
          <Text>{'  '}</Text>
          <Box flexShrink={0}>
            <Button key="plan" hotkey="p" plain dimColor={lotInView !== null} onPress={openLot(null)}>
              plan
            </Button>
          </Box>
          {lotSlice.start > 0 && <Text key="lots-before" color="inactive">{`  ‹${lotSlice.start}`}</Text>}
          {planRun.lots.slice(lotSlice.start, lotSlice.end).map((entry, offset) => {
            const index = lotSlice.start + offset
            const state = lotStateOf(planRun, entry)
            const label = (
              <Text key={`label-${entry.lot}`}>
                <Text color={lotTone(state)}>{lotGlyph(state)} </Text>
                <Text bold={entry.lot === lotInView} color={entry.lot === lotInView ? undefined : 'inactive'}>
                  {entry.lot}
                </Text>
              </Text>
            )
            return (
              <Box key={`lot-${entry.lot}`} flexShrink={0}>
                <Text>{'  '}</Text>
                {planRun.agents.some(agent => agent.lot === entry.lot) ? (
                  pressable(`open-lot-${entry.lot}`, openLot(entry.lot), label, index < 9 ? String(index + 1) : undefined)
                ) : (
                  label
                )}
              </Box>
            )
          })}
          {lotSlice.end < planRun.lots.length && <Text key="lots-after" color="inactive">{`  ${planRun.lots.length - lotSlice.end}›`}</Text>}
        </Box>
      )

    if (current === undefined) {
      return (
        <Box flexDirection="column" marginTop={1} {...frame}>
          {viewHeader('Workflow', [])}
          <Text color="inactive" wrap="truncate-end">
            {'  ⎿  '}No workflow run yet in this session.
          </Text>
        </Box>
      )
    }

    // What the run files say for the batch in view (a run-lot run's own batch), and the user's steering.
    const batchInView = lotInView ?? (planRun === null ? (lotOf(current.argument)?.lot ?? null) : null)
    const attempts = batchInView === null ? [] : attemptLinesOf(steer.work, batchInView)
    const retryFor = (agent: WorkflowAgent) => retryOf(current.agents, agent, attempts)
    const rounds = batchInView === null ? [] : auditRoundsOf(steer.work, batchInView)
    const sheetOfBatch = (batch: string): string | null => {
      if (planRun === null) return sheetPathOf(current.argument)
      const entry = planRun.lots.find(one => one.lot === batch)
      return entry?.sheet ?? (planRun.plan === null ? null : planRun.plan.replace(/\.md$/, `-${batch}.md`))
    }
    const entries = validateEntriesOf(runFeed, sheetOfBatch, planRun === null ? (batchInView === null ? [] : [batchInView]) : planRun.lots.map(one => one.lot)).filter(
      one => lotInView === null || one.batch === lotInView,
    )
    const unanswered = entries.filter(one => steer.answers[one.id] === undefined).length
    const notes = steer.notes.filter(one => lotInView === null || one.batch === lotInView)
    const isDoneLot = (entry: PlanLot) => ['completed', 'done'].includes(lotStateOf(planRun!, entry))
    const noteTarget =
      batchInView ??
      (planRun === null
        ? null
        : (planRun.lots.find(entry => lotStateOf(planRun, entry) === 'running') ??
            planRun.lots.find(entry => !isDoneLot(entry) && !(entry.lot in steer.asides)) ??
            planRun.lots[0])?.lot ?? null)
    const workPath = runFeed === null ? null : `${runFeed.root}/.work.jsonl`
    const absolute = (path: string) => slashed(isAbsolutePath(path) || root === null ? path : `${root}/${path}`)
    const ask = (prompted: Prompted) => () => update($, nav, state => ({ ...state, prompted }))
    const submitNote = async (value: string) => {
      const text = value.trim()
      const aimed = planRun !== null && lotInView === null ? /^(F\d+)\s*:\s*([\s\S]+)$/.exec(text) : null
      const batch = aimed?.[1] ?? where.prompted?.target ?? ''
      const said = (aimed?.[2] ?? text).trim()
      if (said === '' || batch === '') return
      const stamp = Math.round(await $.clock.now()) / 1000
      await writePane($, { kind: 'note', id: `n-${stamp}`, batch, text: said }, stamp)
      await update($, nav, state => ({ ...state, prompted: null }))
    }
    const answer = async (entry: ValidateEntry, decision: Decision, text = '') => {
      const said = { batch: entry.batch, step: entry.step, text: entry.text, ...(entry.sheet === null ? {} : { sheet: entry.sheet }) }
      await writePane($, { kind: 'validation', id: entry.id, entry: said, decision, text })
      await update($, nav, state => ({ ...state, prompted: null }))
    }

    const isPlanView = planRun !== null && lotInView === null
    // The sheets whose `## Cycles` block lists tests: every batch of the plan on the plan view, the batch in view otherwise.
    const testSheets = (
      isPlanView
        ? planRun!.lots.flatMap(entry => (entry.view === null ? [] : [withLiveCycles(entry.view, planRun!.agents.filter(agent => agent.lot === entry.lot))]))
        : current.sheet === null
          ? []
          : [withLiveCycles(current.sheet, current.agents)]
    ).filter(sheet => (sheet.cycles ?? []).length > 0)
    const testsTally = testTally(testSheets.flatMap(sheet => (sheet.cycles ?? []).flatMap(cycleTestsOf)))
    const gap = (key: string) => <Text key={key}>{'  '}</Text>
    const steerBar = isDesktop ? (
      <Box key="steer-bar" flexDirection="row" flexWrap="wrap" gap="xs" marginTop="sm">
        {action('open-validate', `To validate${unanswered > 0 ? ` (${unanswered})` : ''}`, go({ screen: 'validate' }), 'v')}
        {testSheets.length > 0 && action('open-tests', `Tests ${testsTally.green}/${testsTally.total}`, go({ screen: 'tests' }), 't')}
        {isPlanView && action('open-graph', 'Graph', go({ screen: 'graph' }), 'g')}
        {noteTarget !== null && action('note', 'Note', ask({ kind: 'note', target: noteTarget }), 'n')}
      </Box>
    ) : (
      <Box key="steer-bar" height={1}>
        {gap('steer-gap')}
        <Button key="open-validate" hotkey="v" plain dimColor onPress={go({ screen: 'validate' })}>
          {`to validate${unanswered > 0 ? ` ${unanswered}` : ''}`}
        </Button>
        {testSheets.length > 0 && gap('tests-gap')}
        {testSheets.length > 0 && (
          <Button key="open-tests" hotkey="t" plain dimColor onPress={go({ screen: 'tests' })}>
            {`tests ${testsTally.green}/${testsTally.total}`}
          </Button>
        )}
        {isPlanView && gap('graph-gap')}
        {isPlanView && (
          <Button key="open-graph" hotkey="g" plain dimColor onPress={go({ screen: 'graph' })}>
            graph
          </Button>
        )}
        {noteTarget !== null && gap('note-gap')}
        {noteTarget !== null && (
          <Button key="note" hotkey="n" plain dimColor onPress={ask({ kind: 'note', target: noteTarget })}>
            note
          </Button>
        )}
      </Box>
    )
    const steerLines = [
      ...(where.prompted?.kind === 'note' && Input !== undefined
        ? [
            <Box key="note-row" height={1}>
              {gap('note-input-gap')}
              <Input
                key="note-input"
                label={`note for ${where.prompted.target}: `}
                placeholder={isPlanView ? 'text, or F3: text for another batch' : 'text'}
                autoFocus
                onSubmit={value => submitNote(value)}
              />
            </Box>,
          ]
        : []),
    ]
    const notesSection =
      notes.length === 0
        ? null
        : section(
            'notes',
            `Notes · ${notes.length}`,
            notes.map(note =>
              isDesktop ? (
                line(`note-${note.id}`, `${note.isTaken ? '✓' : '✎'} ${note.batch} · ${note.text} · ${note.isTaken ? 'consumed' : 'pending'}`, note.isTaken ? 'inactive' : 'warning')
              ) : (
                <Text key={`note-${note.id}`} wrap="truncate-end">
                  {'  '}
                  <Text color={note.isTaken ? 'success' : 'warning'}>{note.isTaken ? '✓ ' : '✎ '}</Text>
                  <Text color="inactive">{`${note.batch}  `}</Text>
                  <Text>{note.text}</Text>
                  <Text color="inactive">{` · ${note.isTaken ? 'consumed' : 'pending'}`}</Text>
                </Text>
              ),
            ),
          )
    // On the terminal a contest takes two lines, each cut to the pane: what was contested, then the answer it got.
    const roundRows = (indent: string) =>
      isDesktop
        ? rounds.flatMap(round => [
            <Text key={`round-${round.round}`} bold={round.diverged} color={round.diverged ? 'error' : 'inactive'} wrap="truncate-end">
              {indent}
              {roundLine(round)}
            </Text>,
            ...round.contested.map((contest, index) => (
              <Text key={`round-${round.round}-contest-${index}`} color="inactive" wrap="wrap">
                {indent}
                {'  ↳ '}
                {contestLine(contest)}
              </Text>
            )),
          ])
        : rounds.flatMap(round => {
            const said = roundLine(round)
            const cut = said.indexOf(' · diverging')
            return [
              <Text key={`round-${round.round}`} wrap="truncate-end">
                {indent}
                <Text color="inactive">{cut < 0 ? said : said.slice(0, cut)}</Text>
                {cut >= 0 && <Text color="error">{said.slice(cut)}</Text>}
              </Text>,
              ...round.contested.flatMap((contest, index) => {
                const said = contestLine(contest)
                const at = said.lastIndexOf(' → ')
                const [asked, answered] = [said.slice(0, at), said.slice(at + 3)]
                return [
                  <Text key={`round-${round.round}-contest-${index}`} color="inactive" wrap="truncate-end">
                    {indent}
                    {'  ↳ '}
                    {asked}
                  </Text>,
                  <Text key={`round-${round.round}-answer-${index}`} wrap="truncate-end">
                    {indent}
                    {'    → '}
                    {answered}
                  </Text>,
                ]
              }),
            ]
          })

    if (where.screen === 'validate') {
      const decided = (decision: Decision) => (decision === 'keep' ? 'kept' : decision === 'reject' ? 'rejected' : 'amended')
      const entryBlock = (entry: ValidateEntry) => {
        const given = steer.answers[entry.id]
        const said = given === undefined || given.text === '' ? '' : `: ${given.text}`
        const state =
          given === undefined
            ? { text: '○ pending answer', color: 'inactive' }
            : given.applied !== null
              ? { text: `✓ ${decided(given.decision)}${said} · applied`, color: 'success' }
              : { text: `● ${decided(given.decision)}${said} · answered, not applied yet`, color: 'warning' }
        const asked = where.prompted !== null && where.prompted !== undefined && where.prompted.target === entry.id && where.prompted.kind !== 'note' ? where.prompted.kind : null
        // On a desktop an entry is a card: its batch and step as a caption that wraps, the finding in bold, what the
        // run proposes (after ` → `) under `Proposed`, a sentence per line, the reason under `Why`, dimmed, folded
        // when long; backticks drawn as code. The buttons say an answer is pending: the state shows once one is
        // given, on a wash of its tone.
        if (isDesktop) {
          const buttons = (
            <Box key={`entry-buttons-${entry.id}`} flexDirection="row" gap="xs" marginTop="xs">
              <Button key={`keep-${entry.id}`} label="✓ keep" variant="primary" onPress={() => answer(entry, 'keep')} />
              <Button key={`reject-${entry.id}`} label="✗ reject" onPress={ask({ kind: 'reject', target: entry.id })} />
              <Button key={`amend-${entry.id}`} label="✎ amend" onPress={ask({ kind: 'amend', target: entry.id })} />
            </Box>
          )
          const input = asked !== null && Input !== undefined && (
            <Box key={`entry-input-${entry.id}`} height={1}>
              <Input
                key={`answer-${entry.id}`}
                label={asked === 'reject' ? 'why reject: ' : 'amended to: '}
                autoFocus
                onSubmit={value => (value.trim() === '' ? undefined : answer(entry, asked, value.trim()))}
              />
            </Box>
          )
          const arrow = entry.text.indexOf(' → ')
          const finding = arrow < 0 ? entry.text : entry.text.slice(0, arrow).trim()
          const proposed = arrow < 0 ? null : entry.text.slice(arrow + 3).trim()
          const prose = (key: string, text: string, style: 'finding' | 'plain' | 'dim') =>
            Markdown !== undefined ? (
              <Markdown key={key} text={style === 'finding' ? `**${text}**` : text} dimColor={style === 'dim'} />
            ) : (
              <Text key={key} wrap="wrap" {...(style === 'finding' ? { weight: 'semibold' as const } : style === 'dim' ? { color: 'inactive' } : {})}>
                {text}
              </Text>
            )
          const steps = proposed === null ? [] : sentencesOf(proposed)
          const whyKey = `why-${entry.id}`
          const isWhyOpen = entry.why !== null && (entry.why.length <= WHY_FOLD ? !where.toggled.includes(whyKey) : where.toggled.includes(whyKey))
          const toggleWhy = () =>
            void update($, nav, state => ({
              ...state,
              toggled: state.toggled.includes(whyKey) ? state.toggled.filter(one => one !== whyKey) : [...state.toggled, whyKey],
            }))
          return (
            <Box
              key={`entry-${entry.id}`}
              flexDirection="column"
              backgroundColor={(given !== undefined && given.applied === null ? washOf('warning') : undefined) ?? SURFACE}
              paddingX={2}
              paddingY="sm"
              marginTop="sm"
              gap="xs"
            >
              <Text key={`entry-head-${entry.id}`} wrap="wrap" {...heading}>
                {entry.batch === '' ? 'run' : entry.batch} · {entry.step}
              </Text>
              {prose(`entry-text-${entry.id}`, finding, 'finding')}
              {steps.length > 0 && (
                <Box key={`entry-proposed-${entry.id}`} flexDirection="column" marginTop="xs">
                  <Text key={`entry-proposed-label-${entry.id}`} {...heading}>
                    Proposed
                  </Text>
                  {prose(`entry-steps-${entry.id}`, steps.length === 1 ? steps[0]! : steps.map(one => `- ${one}`).join('\n'), 'plain')}
                </Box>
              )}
              {entry.why !== null && (
                <Box key={`entry-why-${entry.id}`} flexDirection="column" marginTop="xs">
                  <Button key={whyKey} plain onPress={toggleWhy}>
                    <Text {...heading}>{isWhyOpen ? 'Why ⌄' : 'Why ›'}</Text>
                  </Button>
                  {isWhyOpen && prose(`entry-why-text-${entry.id}`, entry.why, 'dim')}
                </Box>
              )}
              {given !== undefined && (
                <Text key={`entry-state-${entry.id}`} color={state.color} wrap="wrap">
                  {state.text}
                </Text>
              )}
              {given?.applied?.relaunch != null && (
                <Text key={`entry-relaunch-${entry.id}`} color="inactive" wrap="wrap">
                  relaunch: {given.applied.relaunch}
                </Text>
              )}
              {given?.applied == null && buttons}
              {input}
            </Box>
          )
        }
        return (
          <Box key={`entry-${entry.id}`} flexDirection="column" marginTop={1}>
            <Text key={`entry-head-${entry.id}`} wrap="truncate-end">
              {'  '}
              <Text bold>{entry.batch === '' ? 'run' : entry.batch}</Text>
              <Text color="inactive"> · {entry.step}</Text>
            </Text>
            <Box key={`entry-text-${entry.id}`} paddingLeft={4}>
              <Text wrap="wrap">
                {entry.text}
                {entry.why === null ? '' : <Text color="inactive">{` (${entry.why})`}</Text>}
              </Text>
            </Box>
            <Box key={`entry-state-${entry.id}`} paddingLeft={4}>
              <Text wrap="wrap">
                <Text color={state.color}>{state.text.slice(0, 2)}</Text>
                <Text color={given === undefined ? 'inactive' : undefined}>{state.text.slice(2)}</Text>
              </Text>
            </Box>
            {given?.applied?.relaunch != null && line(`entry-relaunch-${entry.id}`, `  relaunch: ${given.applied.relaunch}`, 'inactive', 'wrap')}
            {given?.applied == null && (
              <Box key={`entry-actions-${entry.id}`} height={1}>
                <Text>{'    '}</Text>
                <Button key={`keep-${entry.id}`} label="✓ keep" plain dimColor onPress={() => answer(entry, 'keep')} />
                {gap(`reject-gap-${entry.id}`)}
                <Button key={`reject-${entry.id}`} label="✗ reject" plain dimColor onPress={ask({ kind: 'reject', target: entry.id })} />
                {gap(`amend-gap-${entry.id}`)}
                <Button key={`amend-${entry.id}`} label="✎ amend" plain dimColor onPress={ask({ kind: 'amend', target: entry.id })} />
              </Box>
            )}
            {asked !== null && Input !== undefined && (
              <Box key={`entry-input-${entry.id}`} height={1}>
                <Text>{'    '}</Text>
                <Input
                  key={`answer-${entry.id}`}
                  label={asked === 'reject' ? 'why reject: ' : 'amended to: '}
                  autoFocus
                  onSubmit={value => (value.trim() === '' ? undefined : answer(entry, asked, value.trim()))}
                />
              </Box>
            )}
          </Box>
        )
      }
      return (
        <Box flexDirection="column" marginTop={1} {...frame}>
          {crumbs(isPlanView ? planRun!.name : `${current.name}${batchInView === null ? '' : ` ${batchInView}`}`, 'to validate')}
          {backBar('run')}
          {lotBar}
          {!isDesktop && <Box key="validate-gap" height={1} />}
          {workPath !== null && line('apply-hint', `Applied at the next /run-plan or /run-lot start, or now with cctoolkit run-validate apply ${absolute(workPath)}`, 'inactive', 'wrap')}
          {entries.length === 0 && line('no-entry', 'Nothing to validate.', 'inactive')}
          {entries.map(entryBlock)}
        </Box>
      )
    }

    // Every test the sheets plan, by batch and cycle (behaviour, rules, level, the observation the cycle asserts)
    // or regrouped by rule: planned, written and red, green, or unreachable — followed live, then the end state.
    if (where.screen === 'tests') {
      const byRule = where.toggled.includes(BY_RULE)
      const testGlyph = (state: TestState) => (state === 'green' ? '✓' : state === 'red' ? '●' : state === 'unreachable' ? '⚠' : '○')
      const testTone = (state: TestState) => (state === 'green' ? 'success' : state === 'red' ? 'claude' : state === 'unreachable' ? 'warning' : 'inactive')
      const glyphLine = (key: string, depth: number, glyph: string, tone: string, text: string, isDim = false) =>
        isDesktop ? (
          line(key, `${'  '.repeat(depth)}${glyph} ${text}`, isDim ? 'inactive' : tone === 'inactive' ? 'inactive' : undefined)
        ) : (
          <Text key={key} wrap="truncate-end">
            {'  '.repeat(depth + 1)}
            <Text color={tone}>{glyph} </Text>
            <Text {...(isDim ? { color: 'inactive', dimColor: true } : {})}>{text}</Text>
          </Text>
        )
      const dimLine = (key: string, depth: number, text: string, wrap: 'truncate-end' | 'wrap' = 'truncate-end') => line(key, `${'  '.repeat(depth)}${text}`, 'inactive', wrap)
      // The pointer on a row reveals beneath it its details, each under a dim label in its own column (a cut line's
      // whole text among them), then its actions as framed buttons; nothing crosses to the mod until one is pressed.
      const isCut = (depth: number, text: string) => [...text].length > columns - 2 * (depth + 1) - 2
      const copy = (text: string) => () => void $.ui.copy({ text, surface: e.surface }).catch(() => undefined)
      const LABEL_WIDTH = 11
      const hovered = (key: string, depth: number, lines: JSX.Element[], details: [string, string][], actions: [string, string, () => void][]) => (
        <Box key={key} flexDirection="column">
          {lines}
          <Box flexDirection="column" display="none" hover={{ display: 'flex' }} paddingLeft={2 * (depth + 2)}>
            {details.map(([label, text], index) => (
              <Box key={`${key}-whole-${index}`} flexDirection="row">
                <Box width={LABEL_WIDTH} flexShrink={0}>
                  <Text color="inactive" dimColor>
                    {label}
                  </Text>
                </Box>
                <Box flexGrow={1} flexShrink={1} minWidth={0}>
                  <Text wrap="wrap">{text}</Text>
                </Box>
              </Box>
            ))}
            {actions.length > 0 && (
              <Box key={`${key}-actions`} flexDirection="row" gap={isDesktop ? 'xs' : 1} {...(details.length > 0 ? { marginTop: isDesktop ? 'xs' : 0 } : {})}>
                {actions.map(([id, label, onPress]) => (
                  <Button key={`${key}-${id}`} label={label} onPress={onPress} />
                ))}
              </Box>
            )}
          </Box>
        </Box>
      )
      // One line per test and per cycle at rest; what names and proves it waits under the pointer.
      const testLines = (key: string, test: CycleTest, depth: number, place: string) => {
        const note = [test.state === 'unreachable' ? 'unreachable, not written' : '', test.isPlanned ? '' : 'not in the sheet'].filter(one => one !== '').join(' · ')
        return [
          hovered(
            `${key}-hover`,
            depth,
            [glyphLine(key, depth, testGlyph(test.state), testTone(test.state), test.said, test.state === 'planned')],
            [
              ...(isCut(depth, `${testGlyph(test.state)} ${test.said}`) ? [['behaviour', test.said] as [string, string]] : []),
              ['test', test.qualified],
              ...(place === '' ? [] : [['cycle', place] as [string, string]]),
              ...(note === '' ? [] : [['note', note] as [string, string]]),
            ],
            [
              ['copy-test', 'copy test', copy(test.qualified)],
              ['copy-case', 'copy behaviour', copy(test.said)],
            ],
          ),
        ]
      }
      const cycleLines = (sheet: Sheet, cycle: SheetCycle) => {
        const tests = cycleTestsOf(cycle)
        const isStarted = cycle.state === 'red' || cycle.live !== undefined
        const tone = cycle.state === 'done' ? 'success' : isStarted ? 'claude' : 'inactive'
        const rules = rulesOf(cycle.rmcu).join(' · ') || (cycle.rmcu ?? '')
        const level = [cycle.level ?? '', cycle.testClass ?? ''].filter(one => one !== '').join(' · ')
        const title = `${cycle.id} ${cycle.behaviour}`
        return [
          hovered(
            `tests-${sheet.lot}-${cycle.id}-hover`,
            0,
            [glyphLine(`tests-${sheet.lot}-${cycle.id}`, 0, cycle.state === 'done' ? '✓' : isStarted ? spin : '○', tone, title)],
            [
              ...(isCut(0, `○ ${title}`) ? [['behaviour', cycle.behaviour] as [string, string]] : []),
              ...(rules === '' ? [] : [['rules', rules] as [string, string]]),
              ...(level === '' ? [] : [['level', level] as [string, string]]),
              ...(cycle.observation === undefined ? [] : [['observes', cycle.observation] as [string, string]]),
            ],
            [['copy-behaviour', 'copy behaviour', copy(cycle.behaviour)]],
          ),
          ...tests.flatMap((test, index) => testLines(`tests-${sheet.lot}-${cycle.id}-${index}`, test, 1, '')),
          ...(tests.length === 0 ? [dimLine(`tests-${sheet.lot}-${cycle.id}-none`, 1, 'no test method in the sheet')] : []),
        ]
      }
      const tallied = (tests: CycleTest[]) => {
        const { green, total } = testTally(tests)
        return `${green}/${total} green`
      }
      const sections = byRule
        ? testsByRuleOf(testSheets).map(group =>
            section(
              `tests-rule-${group.rule}`,
              `${group.rule} · ${tallied(group.tests)}`,
              group.tests.flatMap((test, index) => testLines(`tests-rule-${group.rule}-${index}`, test, 0, `${isPlanView ? `${test.batch} ` : ''}${test.cycle}`)),
            ),
          )
        : testSheets.map(sheet => {
            const tests = (sheet.cycles ?? []).flatMap(cycleTestsOf)
            return section(`tests-${sheet.lot}`, `${sheet.lot} · ${sheet.name} · ${tallied(tests)}`, (sheet.cycles ?? []).flatMap(cycle => cycleLines(sheet, cycle)))
          })
      const all = testSheets.flatMap(sheet => (sheet.cycles ?? []).flatMap(cycleTestsOf))
      const count = (state: TestState) => all.filter(one => one.state === state).length
      const summary = [`${count('green')} green`, `${count('red')} red`, `${count('planned')} to write`, ...(count('unreachable') > 0 ? [`${count('unreachable')} unreachable`] : [])].join(' · ')
      const toggleRule = () =>
        void update($, nav, state => ({ ...state, toggled: state.toggled.includes(BY_RULE) ? state.toggled.filter(one => one !== BY_RULE) : [...state.toggled, BY_RULE] }))
      return (
        <Box flexDirection="column" marginTop={1} {...frame}>
          {crumbs(isPlanView ? planRun!.name : `${current.name}${batchInView === null ? '' : ` ${batchInView}`}`, 'tests')}
          {isDesktop ? (
            <Box key="nav" flexDirection="row" marginTop="xs" gap="xs">
              <Button key="back" label="← Back" hotkey="b" onPress={go({ screen: 'run' })} />
              <Button key="tests-group" label={byRule ? 'By batch' : 'By rule'} hotkey="r" onPress={toggleRule} />
            </Box>
          ) : (
            <Box key="nav" height={1}>
              <Text>{'  '}</Text>
              <Button key="back" hotkey="b" plain dimColor onPress={go({ screen: 'run' })}>
                back
              </Button>
              <Text>{'  '}</Text>
              <Button key="tests-group" hotkey="r" plain dimColor onPress={toggleRule}>
                {byRule ? 'by batch' : 'by rule'}
              </Button>
            </Box>
          )}
          {lotBar}
          {!isDesktop && <Box key="tests-gap" height={1} />}
          {testSheets.length === 0 ? line('no-tests', 'No sheet with a ## Cycles block: no test listed.', 'inactive') : line('tests-summary', `${all.length} tests · ${summary}`, 'inactive')}
          {sections}
        </Box>
      )
    }

    if (where.screen === 'graph' && planRun !== null && lotInView === null) {
      const nodes = graphNodesOf(planRun, steer, at)
      const source = planGraph(nodes)
      const graphTone = (state: GraphState) =>
        state === 'done' ? 'success' : state === 'running' ? 'claude' : state === 'aside' || state === 'failed' ? 'error' : state === 'blocked' ? 'warning' : 'inactive'
      return (
        <Box flexDirection="column" marginTop={1} {...frame}>
          {crumbs(planRun.name, 'graph')}
          {backBar('run')}
          {lotBar}
          {Svg !== undefined && source !== '' ? (
            <Box key="graph" marginTop={1}>
              <Svg key="graph-svg" source={source} alt={planGraphAlt(nodes)} width={svgWidth(source)} height={svgHeight(source)} isInteractive />
            </Box>
          ) : (
            <Box key="graph-tree" flexDirection="column" marginTop={1}>
              {nodes.length === 0 && line('graph-empty', 'No batch in the plan table.', 'inactive')}
              {graphTreeLines(nodes).map((one, index) => (
                <Text key={`tree-${index}`} wrap="truncate-end">
                  <Text color="inactive">
                    {'  '}
                    {one.prefix}
                  </Text>
                  {one.text.startsWith(`${graphGlyph(one.state)} `) ? (
                    <Text key="node">
                      <Text color={graphTone(one.state)}>{one.text.slice(0, 2)}</Text>
                      <Text bold={one.state === 'running'} {...(one.state === 'waiting' ? { color: 'inactive', dimColor: true } : {})}>{one.text.slice(2)}</Text>
                    </Text>
                  ) : (
                    <Text color="inactive">{one.text}</Text>
                  )}
                </Text>
              ))}
            </Box>
          )}
        </Box>
      )
    }

    const rows = phaseRows(current, at)
    const agentInView = where.screen === 'agent' ? current.agents.find(agent => agent.id === where.agentId) : undefined
    const phaseInView = where.screen === 'phase' ? rows.find(one => one.title === where.phase) : undefined

    if (agentInView !== undefined) {
      const agent = agentInView
      const stalls = stallOf(agent)
      const retry = retryFor(agent)
      const outcome =
        agent.answer ??
        (agent.state === 'running'
          ? 'Still running…'
          : agent.state === 'error'
            ? 'Ended in error.'
            : agent.state === 'interrupted'
              ? 'Interrupted before it answered.'
              : 'No answer.')
      const errors = errorsOf(agent)
      const outcomeColor = agent.state === 'error' ? 'error' : undefined
      const toolWidth = Math.min(10, Math.max(4, ...agent.calls.map(call => call.tool.length)))
      return (
        <Box flexDirection="column" marginTop={1} {...frame}>
          {crumbs(`${current.name} › ${agent.phase ?? NO_PHASE}`, `agent ${agent.index}`)}
          {backBar(where.back)}
          {lotBar}
          <Box marginTop={1} {...(isDesktop ? {} : { paddingLeft: 2 })}>
            <Text bold wrap="wrap">
              {agent.label}
            </Text>
          </Box>
          <Text wrap="truncate-end">
            {'  '}
            <Text color={agentTone(agent)}>
              {agentGlyph(agent)} {agent.state}
            </Text>
            <Text color="inactive">
              {' '}
              · {modelLabel(agent)} · {agent.type} · {agentAge(agent)}
            </Text>
          </Text>
          {activityOf(agent, at) !== null && (
            <Text wrap="truncate-end">
              {'  '}
              {activityOf(agent, at)}
            </Text>
          )}
          {stalls.length > 0 && (
            <Text color="warning" wrap="truncate-end">
              {'  '}
              {stalls.join(' · ')}
            </Text>
          )}
          {retry !== null &&
            section(
              'retries',
              `Retries · ↻ ${retry.attempt}`,
              retry.reasons.map((reason, index) => line(`retry-${index}`, `attempt ${index + 1} rejected: ${reason}`, 'warning', 'wrap')),
            )}
          {section('usage', 'Usage', [
            line(
              'ctx',
              agent.tokens === 0
                ? 'no model call yet'
                : `ctx ${kilo(agent.contextStart)} ↗ ${kilo(agent.contextPeak)} · now ${kilo(agent.context)}`,
            ),
            line('tok', `${kilo(agent.tokens)} tok`),
          ])}
          {section(
            'outcome',
            'Outcome',
            (agent.structured ?? [outcome]).map((text, index) =>
              line(`outcome-${index}`, text, index === 0 ? outcomeColor : undefined, 'wrap'),
            ),
          )}
          {errors.last !== null &&
            section(
              'error',
              `Errors · ${errors.count}${errors.isRecovered ? (errors.count > 1 ? ' · all recovered' : ' · recovered') : ''}`,
              [line('error', `${errors.last.tool}${errors.last.brief === '' ? '' : ` · ${errors.last.brief}`}: ${errors.last.error ?? 'error'}`, errors.isRecovered ? 'inactive' : 'error', 'wrap')],
            )}
          {errors.last === null && agent.lastError !== null && section('error', 'Last error', [line('error', agent.lastError, 'error', 'wrap')])}
          {agent.files.length > 0 &&
            section(
              'files',
              `Files modified · ${agent.files.length}`,
              agent.files.map(path => line(`file-${path}`, path, undefined, 'truncate-start')),
            )}
          {section(
            'prompt',
            'Prompt',
            (agent.prompt === '' ? ['—'] : agent.prompt.split('\n')).map((text, index) => line(`prompt-${index}`, text, 'inactive', 'wrap')),
          )}
          {section('tools', `Activity · ${agent.tools} call${agent.tools > 1 ? 's' : ''}`, [
            line('summary', agent.tools === 0 ? 'none yet' : toolSummary(agent.toolCounts), 'inactive'),
            ...[...agent.calls].reverse().flatMap(call => callRows(agent, call, toolWidth)),
            ...(agent.tools > agent.calls.length && agent.calls.length > 0
              ? [line('dropped', `… ${agent.tools - agent.calls.length} earlier calls not kept`, 'inactive')]
              : []),
          ])}
        </Box>
      )
    }

    if (phaseInView !== undefined) {
      const phase = phaseInView
      const insight = phaseInsight(phase, current, at)
      return (
        <Box flexDirection="column" marginTop={1} {...frame}>
          {crumbs(current.name, phase.title)}
          {backBar('run')}
          {lotBar}
          {!isDesktop && <Box key="phase-gap" height={1} />}
          <Text wrap="truncate-end">
            {'  '}
            <Text color={markTone(phase.mark)}>
              {markGlyph(phase.mark)} {phase.mark}
            </Text>
            <Text color="inactive">
              {' '}
              · step {rows.indexOf(phase) + 1}/{rows.length}
              {phase.agents.length > 0 ? ` · ${duration(phase.span)}` : ''}
            </Text>
          </Text>
          {phase.agents.length > 0 && (
            <Text color="inactive" wrap="truncate-end">
              {'  '}
              {figuresLine(insight.totals)}
              {insight.share !== null ? ` · ${insight.share}% of run tokens` : ''}
            </Text>
          )}
          {section(
            'agents',
            `Agents · ${phase.agents.length}`,
            phase.agents.length === 0
              ? [line('none', 'No agent yet.', 'inactive')]
              : phase.agents.map(agent =>
                  agentButton(
                    agent,
                    '  ',
                    'phase',
                    [agent.id === insight.heaviest ? '▲ most tokens' : '', agent.id === insight.slowest ? '⏱ slowest' : '', ...stallOf(agent)]
                      .filter(one => one !== '')
                      .join(' · '),
                  ),
                ),
          )}
          {phase.title === AUDIT_PHASE && rounds.length > 0 && section('rounds', `Rounds · ${rounds.length}`, roundRows('  '))}
        </Box>
      )
    }

    const counted = current.agents.filter(isLive)
    const done = counted.filter(agent => agent.state !== 'running').length
    const remaining = remainingMs(current, rows, known)
    const headline = headlineOf(current.status, current.outcome)
    const reached = rows.filter(one => one.mark === 'done').length
    const step = currentStep(current, rows)
    const passes = passesOf(current)
    const lot = lotOf(current.argument)
    const sheet = current.sheet === null ? null : withLiveCycles(current.sheet, current.agents)
    const isWide = columns >= WIDE_COLUMNS
    const figuresWidth = COUNT_WIDTH + TIME_WIDTH + TOKENS_WIDTH
    const agentsRightWidth = figuresWidth + (isWide ? MODEL_WIDTH : 0)
    const isOpen = (phase: PhaseRow) =>
      phase.agents.length > 0 ? !where.toggled.includes(phase.title) : phase.earlier.length > 0 && where.toggled.includes(phase.title)
    const toggle = (title: string) => () =>
      void update($, nav, state => ({
        ...state,
        toggled: state.toggled.includes(title) ? state.toggled.filter(one => one !== title) : [...state.toggled, title],
      }))

    const figureRow = (key: string, label: string, first: string, second: string) => (
      <Box key={key} height={1}>
        <Box width={10} flexShrink={0}>
          <Text color="inactive">
            {'  '}
            {label}
          </Text>
        </Box>
        <Box width={17} flexShrink={0}>
          <Text wrap="truncate-end">{first}</Text>
        </Box>
        <Text wrap="truncate-end">{second}</Text>
      </Box>
    )

    // The plan view and the batch view open alike: the header, the headline with the time and the count done, the progress bar.
    const statusLine = (run: WorkflowRun, headline: ReturnType<typeof headlineOf>, tally: (string | number)[], pass: JSX.Element | false = false, eta: JSX.Element | false = false, earlierMs = 0) => (
      <Text wrap="truncate-end">
        {'  '}
        <Text bold color={headline.tone}>
          {run.status === 'running' ? spin : headline.glyph} {headline.text}
        </Text>
        {pass}
        <Text>
          {'   '}
          {duration(run.durationMs ?? at - run.startedAt)}
        </Text>
        {earlierMs > 0 && <Text color="inactive">{` · total ${duration((run.durationMs ?? at - run.startedAt) + earlierMs)}`}</Text>}
        <Text color="inactive">
          {'   '}
          {tally}
        </Text>
        {eta}
      </Text>
    )
    const progressRow = (reached: number, total: number, tone: string, tally: (string | number)[] | null = null) =>
      total > 0 && (Svg !== undefined ? (
        <Box key="progress" flexDirection="row" alignItems="center" gap="sm" marginTop="xs">
          <Svg key="progress-bar" source={meterSource(reached / total, inkOf(tone))} alt={`progress ${reached}/${total}`} width={METER.width} height={METER.height} />
          {tally !== null && (
            <Text size="footnote" tabular color="inactive">
              {tally}
            </Text>
          )}
        </Box>
      ) : (
        <Text wrap="truncate-end">
          {'  '}
          {progressBar(reached, total, barWidth).map(part => (
            <Text key={part.key} color={part.isFilled ? tone : 'inactive'}>
              {part.text}
            </Text>
          ))}
          {tally !== null && (
            <Text color="inactive">
              {'  '}
              {tally}
            </Text>
          )}
        </Text>
      ))
    // A framed block in the tone of how it ended: the run's outcome, a batch of the plan needing attention.
    const endBlock = (key: string, tone: string, title: string | string[], reason: JSX.Element[], report: string | null | undefined, merge: JSX.Element[] | false = false) => (
      <Box key={key} flexDirection="column" {...(isDesktop ? { backgroundColor: washOf(tone) ?? SURFACE, marginTop: 'sm' as const, padding: 'sm' as const, gap: 'xs' as const } : { borderStyle: 'round', borderColor: tone, marginTop: 1, marginLeft: 2, paddingX: 1 })}>
        <Text bold color={tone} wrap="wrap">
          {title}
        </Text>
        {reason}
        {report != null && (
          <Text color="inactive" wrap="wrap">
            Report: {relativePath(report, root)}
          </Text>
        )}
        {merge}
      </Box>
    )
    const outcomeBlock = (outcome: Outcome | null, status: RunStatus, reason: string | null, prefix: string) =>
      outcome !== null &&
      endBlock(
        'outcome',
        outcomeTone(outcome, status),
        outcome.label,
        reasonBlock(`${prefix}reason`, reason ?? ''),
        outcome.report,
        outcome.merge !== undefined ? mergeBlock(`${prefix}merge`, outcome.merge) : outcome.sync !== undefined && syncBlock(`${prefix}sync`, outcome.sync),
      )
    const sessionFigure = `${session.context === null ? '—' : `ctx ${kilo(session.context)}`}${session.percent === null ? '' : ` (${session.percent}%)`}`
    const figuresBox = (label: string, tokens: number) => !isDesktop ? (
      <Box key="figures" marginTop={1} height={1}>
        <Text wrap="truncate-end">
          {'  '}
          <Text color="inactive">Session </Text>
          <Text>{sessionFigure}</Text>
          <Text color="inactive">{`   ${label} `}</Text>
          <Text>{`${kilo(tokens)} tok`}</Text>
        </Text>
      </Box>
    ) : (
      <Box flexDirection="column" {...card({ marginTop: 1 })}>
        {figureRow(
          'session',
          'Session',
          `${session.context === null ? '—' : `ctx ${kilo(session.context)}`}${session.percent === null ? '' : ` (${session.percent}%)`}`,
          '',
        )}
        {figureRow('run', label, `${kilo(tokens)} tok`, '')}
      </Box>
    )
    const columnsTitle = (key: string, title: string, cells: string) =>
      row(
        key,
        isDesktop ? (
          <Text bold {...heading}>
            {'  '}
            {title}
          </Text>
        ) : (
          titled(title[0] + title.slice(1).toLowerCase(), [], columns - figuresWidth - 3)
        ),
        figureCells(cells, 'agents', 'time', 'tokens'),
      )

    const agentRow = (agent: WorkflowAgent, attempt: number, typical: number | null) => {
      const isSlowAgent = isSlow(agent, typical, at)
      const stalls = stallOf(agent)
      const labelColor =
        agent.state === 'error' ? 'error' : isSlowAgent || stalls.length > 0 ? 'warning' : agent.state === 'running' ? undefined : 'inactive'
      const said = retryFor(agent)
      const shown = said?.attempt ?? attempt
      const retry = shown > 1 ? ` ↻ ${shown}` : ''
      // The terminal nests an agent one level under its phase: its glyph under the phase's title, its detail under its label.
      const lead = isDesktop ? '     ' : '    '
      const under = isDesktop ? '         ' : '      '
      const labelWidth = columns - lead.length - 2 - agentsRightWidth - retry.length - 1
      const live = [
        activityOf(agent, at) ?? '',
        agent.lastTool === null ? '' : `${agent.lastTool} (${agent.tools})`,
        agent.tokens > 0 ? `ctx ${kilo(agent.context)}` : '',
      ].filter(one => one !== '')
      return (
        <Box key={`agent-${agent.id}`} flexDirection="column" {...(isDesktop ? { gap: 'xs' as const } : {})}>
          {row(
            `agent-row-${agent.id}`,
            <Box>
              <Text>{lead}</Text>
              {pressable(
                `open-${agent.id}`,
                go({ screen: 'agent', agentId: agent.id, back: 'run' }),
                [
                  <Text key="glyph" color={agentTone(agent)}>{agentGlyph(agent)} </Text>,
                  <Text
                    key="label"
                    {...(isDesktop || agent.state !== 'interrupted'
                      ? staged(agent.state === 'running' ? 'running' : 'done', { color: isDesktop ? labelColor : undefined }, labelColor)
                      : { color: 'inactive', dimColor: true })}
                  >
                    {fit(stageLabelOf(agent, sheet), labelWidth)}
                  </Text>,
                  ...(retry !== '' ? [<Text key="retry" color="warning">{retry}</Text>] : []),
                ],
              )}
            </Box>,
            [
              ...(isWide ? [cell(`model-${agent.id}`, MODEL_WIDTH, modelLabel(agent), 'inactive', true)] : []),
              ...figureCells(`agent-${agent.id}`, '', agentAge(agent), agent.tokens > 0 ? kilo(agent.tokens) : '', isSlowAgent ? 'warning' : 'inactive'),
            ],
          )}
          {agent.state === 'running' && (live.length > 0 || stalls.length > 0) && (
            <Text wrap="truncate-end">
              <Text color="inactive">
                {under}
                {live.join(' · ')}
              </Text>
              {stalls.length > 0 && <Text color="warning">{`${live.length > 0 ? ' · ' : ''}${stalls.join(' · ')}`}</Text>}
            </Text>
          )}
          {(said?.reasons ?? []).map((reason, index) =>
            isDesktop ? (
              <Text key={`retry-${agent.id}-${index}`} color="warning" wrap="truncate-end">
                {'         '}
                {`↻ attempt ${index + 1} rejected: ${reason}`}
              </Text>
            ) : (
              <Text key={`retry-${agent.id}-${index}`} wrap="truncate-end">
                {under}
                <Text color="warning">↻ </Text>
                <Text color="inactive">{`attempt ${index + 1} rejected: `}</Text>
                {reason}
              </Text>
            ),
          )}
        </Box>
      )
    }

    const phaseSuffix = (phase: PhaseRow, room: number) => {
      if (isSyncRun(current) && phase.title.startsWith(SYNC_PHASE)) {
        const { state, parts } = syncStateOf(current, phase.title)
        const text = parts === null || state.startsWith('part ') ? state : `${state} · parts ${parts.done}/${parts.total}`
        if (room < 6) return null
        return (
          <Text key="sync-state" color={syncStateTone(state)} bold={['written', 'blocked', 'refused'].includes(state)} wrap="truncate-end">
            {'  '}
            {fit(text, room - 2)}
          </Text>
        )
      }
      if (phase.title === AUDIT_PHASE && current.audit !== null) {
        return (
          <Text bold color={auditTone(current.audit)}>
            {'  '}
            {fit(auditLabel(current.audit), room - 2)}
          </Text>
        )
      }
      if (phase.earlier.length > 0 && room >= 10) {
        const previous = totalsOf(phase.earlier)
        return (
          <Text color="inactive" wrap="truncate-end">
            {'  '}
            {fit(`↻ previous pass · ${phase.earlier.length} agents · ${kilo(previous.tokens)} tok`, room - 2)}
          </Text>
        )
      }
      const wave = phase.title === 'RED' ? waveOf(current) : null
      const waveText = wave === null ? '' : `wave ${wave.wave}/${wave.total}`
      const detail = phase.detail === null || phase.mark === 'done' ? '' : phase.detail
      const text = [waveText, detail].filter(one => one !== '').join(' · ')
      if (text === '' || room < 10) return null
      return (
        <Text {...(phase.mark === 'pending' ? staged('pending', { color: 'inactive' }) : { color: 'inactive' })} wrap="truncate-end">
          {'  '}
          {fit(text, room - 2)}
        </Text>
      )
    }

    const phaseRow = (phase: PhaseRow) => {
      const hasAgents = phase.agents.length > 0
      const isToggled = hasAgents || phase.earlier.length > 0
      const title = phaseTitleOf(current, phase.title)
      const room = columns - 4 - title.length - (hasAgents ? figuresWidth : 0)
      const attempts = attemptsOf(phase.agents)
      return (
        <Box key={`phase-${phase.title}`} flexDirection="column" {...(isDesktop ? { gap: 'xs' as const, marginTop: 'xs' as const, ...(phase.mark === 'running' ? { backgroundColor: washOf('claude'), ...BLEED } : {}) } : {})}>
          {row(
            `phase-row-${phase.title}`,
            <Box flexShrink={1}>
              {isToggled ? (
                <Button key={`toggle-${phase.title}`} plain dimColor onPress={toggle(phase.title)}>
                  {isOpen(phase) ? '▾' : '▸'}
                </Button>
              ) : (
                <Text> </Text>
              )}
              <Text> </Text>
              {pressable(
                `phase-${phase.title}`,
                go({ screen: 'phase', phase: phase.title }),
                [
                  <Text key="glyph" color={markTone(phase.mark)}>{markGlyph(phase.mark)} </Text>,
                  <Text
                    key="title"
                    {...staged(
                      phase.mark,
                      { bold: phase.mark === 'running', color: phase.mark === 'pending' ? 'inactive' : undefined },
                    )}
                  >
                    {title}
                  </Text>,
                ],
              )}
              {phaseSuffix(phase, room)}
            </Box>,
            hasAgents ? figureCells(`phase-${phase.title}`, `${phase.agents.length}`, duration(phase.span), kilo(totalsOf(phase.agents).tokens)) : undefined,
          )}
          {isOpen(phase) &&
            phase.agents.map(agent => agentRow(agent, attempts[agent.id] ?? 1, typicalMs(known, current.agents, agent)))}
          {isOpen(phase) && phase.earlier.map(agent => agentRow(agent, 1, null))}
          {phase.title === AUDIT_PHASE && roundRows(isDesktop ? '     ' : '    ')}
        </Box>
      )
    }

    const marksWidth = isWide ? 22 : 7
    const marksCell = (key: string, tdd: TddMarks | null) => (
      <Box key={key} width={marksWidth} flexShrink={0} justifyContent="flex-end">
        {tdd !== null && (
          <Text wrap="truncate-end">
            {(
              [
                ['RED', tdd.red],
                ['GREEN', tdd.green],
                ['COST', tdd.cost],
              ] as const
            ).map(([label, value], index) => (
              <Text key={label}>
                {index > 0 ? '  ' : ''}
                {isWide && <Text {...markLabel(value === DONE)}>{label} </Text>}
                <Text color={value === DONE ? 'success' : 'inactive'}>{markOf(value)}</Text>
              </Text>
            ))}
          </Text>
        )}
      </Box>
    )

    const currentSheetStep = sheet?.steps.find(one => !isStepDone(one))
    // On the terminal the step or cycle being worked on while the run goes turns its glyph into the spinner.
    const sheetGlyph = (isDone: boolean, isStarted: boolean, isCurrent: boolean) =>
      isDone ? '✓' : !isDesktop && isCurrent && isStarted && current.status === 'running' ? spin : isStarted ? '◐' : '○'
    const stepRows = (shown: Sheet) =>
      shown.steps.flatMap(one => {
        const isDone = isStepDone(one)
        const isStarted = isStepStarted(one)
        const titleWidth = columns - 6 - marksWidth - 1
        return [
          row(
            `step-${one.number}`,
            <Text wrap="truncate-end">
              {'  '}
              <Text color={isDone ? 'success' : isStarted ? 'claude' : 'inactive'}>{sheetGlyph(isDone, isStarted, one === currentSheetStep)} </Text>
              <Text
                {...staged(isDone ? 'done' : one === currentSheetStep ? 'running' : 'pending', {
                  bold: one === currentSheetStep,
                  color: isDone || one === currentSheetStep ? undefined : 'inactive',
                })}
              >
                {fit(`${one.number} ${one.title}`, titleWidth)}
              </Text>
            </Text>,
            [marksCell(`step-marks-${one.number}`, one.tdd)],
          ),
          ...one.corrections.map(correction =>
            row(
              `correction-${one.number}-${correction.id}`,
              isDesktop ? (
                <Text wrap="truncate-end" color={isPhaseDone(correction.tdd) ? 'inactive' : 'warning'}>
                  {'    ↳ '}
                  {fit(`${correction.id} ${correction.finding}`, titleWidth - 4)}
                </Text>
              ) : (
                <Text wrap="truncate-end">
                  {'    '}
                  <Text color={isPhaseDone(correction.tdd) ? 'inactive' : 'warning'}>↳ </Text>
                  {fit(`${correction.id} ${correction.finding}`, titleWidth - 4)}
                </Text>
              ),
              [marksCell(`correction-marks-${one.number}-${correction.id}`, correction.tdd)],
            ),
          ),
        ]
      })

    // The cycles of a wave run side by side: each one an agent works on is current, else the first left to start.
    const liveCycles = sheet?.cycles?.filter(one => one.live !== undefined) ?? []
    const nextCycle = sheet?.cycles?.find(one => one.state !== 'done' && one.refused === undefined)
    const isCurrentCycle = (one: SheetCycle) => (liveCycles.length > 0 ? one.live !== undefined : one === nextCycle)
    const cycleMarks = (cycle: SheetCycle) => (
      <Box key={`cycle-marks-${cycle.id}`} width={marksWidth} flexShrink={0} justifyContent="flex-end">
        <Text wrap="truncate-end">
          {(
            [
              ['RED', cycle.state !== 'pending'],
              ['GREEN', cycle.state === 'done'],
            ] as const
          ).map(([label, isReached], index) => (
            <Text key={label}>
              {index > 0 ? '  ' : ''}
              {isWide && <Text {...markLabel(isReached)}>{label} </Text>}
              {cycle.live === label ? (
                <Text color="claude">{spin}</Text>
              ) : (
                <Text color={cycle.refused === label ? 'warning' : isReached ? 'success' : 'inactive'}>{cycle.refused === label ? '✗' : isReached ? '✓' : '·'}</Text>
              )}
            </Text>
          ))}
        </Text>
      </Box>
    )
    const cycleRows = (cycles: SheetCycle[]) =>
      cycles.flatMap(one => {
        const isDone = one.state === 'done'
        const isStarted = one.state === 'red' || one.live !== undefined || one.refused !== undefined
        const titleWidth = columns - 6 - marksWidth - 1
        return [
          row(
            `cycle-${one.id}`,
            <Text wrap="truncate-end">
              {'  '}
              <Text color={isDone ? 'success' : isStarted ? 'claude' : 'inactive'}>{sheetGlyph(isDone, isStarted, isCurrentCycle(one))} </Text>
              <Text
                {...staged(isDone ? 'done' : isCurrentCycle(one) ? 'running' : 'pending', {
                  bold: isCurrentCycle(one),
                  color: isDone || isCurrentCycle(one) ? undefined : 'inactive',
                })}
              >
                {fit(`${one.id} ${one.behaviour}`, titleWidth)}
              </Text>
            </Text>,
            [cycleMarks(one)],
          ),
          ...one.unreachable.map(method =>
            row(
              `cycle-unreachable-${one.id}-${method}`,
              isDesktop ? (
                <Text wrap="truncate-end" color="warning">
                  {'    '}
                  {fit(`↳ unreachable, not written: ${method}`, columns - 6)}
                </Text>
              ) : (
                <Text wrap="truncate-end">
                  {'    '}
                  <Text color="warning">↳ </Text>
                  <Text color="inactive">unreachable, not written: </Text>
                  {fit(method, columns - 32)}
                </Text>
              ),
            ),
          ),
        ]
      })

    if (planRun !== null && lotInView === null) {
      const states = planRun.lots.map(entry => ({ entry, state: lotStateOf(planRun, entry) }))
      const finished = states.filter(one => one.state === 'completed' || one.state === 'done').length
      const planHeadline = headlineOf(planRun.status, planRun.outcome)
      const supervisors = planRun.agents.filter(agent => agent.lot === null)
      const code = planRun.plan === null ? null : (planRun.plan.split(/[\\/]/).pop() ?? '').replace(/\.md$/, '')
      const planOutcome = planRun.outcome
      const attention = states.filter(
        ({ entry, state }) => (state === 'waiting' || state === 'failed') && entry.outcome !== null && entry.outcome.reason !== null,
      )
      const planReason =
        planOutcome?.reason == null ? '' : withoutRepeated(planOutcome.reason, attention.map(({ entry }) => entry.outcome?.reason ?? ''))
      return (
        <Box flexDirection="column" marginTop={1} {...frame}>
          {viewHeader(planRun.name, [
            code !== null && <Text key="header-code" color="inactive"> · {code}</Text>,
          ])}
          {statusLine(planRun, planHeadline, [finished, '/', states.length, ' batches'], false, false, earlierMsOf(planRun))}
          {progressRow(finished, states.length, planHeadline.tone)}
          {lotBar}
          {steerBar}
          {steerLines}
          {steer.breaker !== null && (
            <Box key="breaker" flexDirection="column" {...(isDesktop ? { backgroundColor: washOf('error'), marginTop: 'sm' as const, padding: 'sm' as const, gap: 'xs' as const } : { borderStyle: 'round', borderColor: 'error', marginTop: 1, marginLeft: 2, paddingX: 1 })}>
              <Text bold color="error" wrap="wrap">
                ⛔ Plan stopped — common cause
              </Text>
              {reasonBlock('breaker-cause', steer.breaker.cause)}
              <Text color="inactive" wrap="wrap">
                set aside: {steer.breaker.asides.join(', ')}
              </Text>
            </Box>
          )}
          {outcomeBlock(planOutcome, planRun.status, planReason, 'plan-')}
          {attention.map(({ entry, state }) =>
            endBlock(
              `attention-${entry.lot}`,
              lotTone(state),
              [lotGlyph(state), ' ', entry.lot, ' · ', entry.outcome?.label ?? ''],
              reasonBlock(`reason-${entry.lot}`, entry.outcome?.reason ?? ''),
              entry.outcome?.report,
            ),
          )}
          {figuresBox('Plan', totalsOf(planRun.agents).tokens)}
          <Box flexDirection="column" {...card({ marginTop: 1 })}>
            {columnsTitle('lots-title', 'BATCHES', 'lots')}
            {states.map(({ entry, state }) => {
              const agents = planRun.agents.filter(agent => agent.lot === entry.lot)
              const view = agents.length > 0 ? lotRun(planRun, entry.lot) : null
              const left = (
                <Text key={`plan-lot-text-${entry.lot}`} wrap="truncate-end">
                  {'  '}
                  <Text color={lotTone(state)}>{lotGlyph(state)} </Text>
                  <Text bold={state === 'running'} {...(!isDesktop && state === 'pending' ? { color: 'inactive', dimColor: true } : {})}>{entry.lot}</Text>
                  <Text color={state === 'failed' ? 'error' : 'inactive'} {...(!isDesktop && state === 'pending' ? { dimColor: true } : {})}>
                    {' '}
                    {fit(lotDetailOf(planRun, entry, state, at), columns - figuresWidth - entry.lot.length - (isDesktop ? 12 : 7))}
                  </Text>
                </Text>
              )
              const rowTone = state === 'running' ? 'claude' : state === 'failed' ? 'error' : state === 'waiting' ? WAITING_TONE : state === 'killed' ? 'warning' : undefined
              return washed(`plan-lot-${entry.lot}`, rowTone, row(
                `plan-lot-${entry.lot}`,
                view === null ? (
                  left
                ) : (
                  pressable(`plan-open-${entry.lot}`, openLot(entry.lot), left)
                ),
                view === null
                  ? state === 'done' && entry.past
                    ? figureCells(`plan-lot-${entry.lot}`, `${entry.past.agents}`, duration(entry.past.durationMs), kilo(entry.past.tokens))
                    : figureCells(`plan-lot-${entry.lot}`, '', '', '')
                  : figureCells(
                      `plan-lot-${entry.lot}`,
                      `${agents.length}`,
                      duration(view.durationMs ?? at - view.startedAt),
                      kilo(totalsOf(agents).tokens),
                    ),
              ))
            })}
          </Box>
          {notesSection}
          {supervisors.length > 0 &&
            section(
              'supervisor',
              'Supervisor',
              supervisors.map(agent => agentButton(agent, '  ', 'run')),
            )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" marginTop={1} {...frame}>
        {viewHeader(
          current.name,
          lot === null
            ? []
            : [
                <Text key="header-dot" color="inactive"> · </Text>,
                <Text key="header-lot" bold color={isDesktop ? 'claude' : undefined}>{lot.lot}</Text>,
                <Text key="header-code" color="inactive"> · {lot.code}</Text>,
              ],
        )}
        {statusLine(
          current,
          headline,
          [done, '/', counted.length, ' agents'],
          passes.count > 1 && <Text color="warning">{`  ↻ pass ${passes.count}`}</Text>,
          remaining !== null && remaining > 0 && <Text color="inactive">{`   ETA ~${coarse(remaining)}`}</Text>,
        )}
        {progressRow(reached, rows.length, headline.tone, [reached, '/', rows.length, ' phases'])}
        {lotBar}
        {steerBar}
        {steerLines}
        {outcomeBlock(current.outcome, current.status, current.outcome?.reason ?? null, '')}
        {figuresBox('Run', totalsOf(current.agents).tokens)}
        <Box flexDirection="column" {...card({ marginTop: 1 })}>
          {columnsTitle('phases-title', 'PHASES', 'title')}
          {rows.map(phaseRow)}
        </Box>
        {sheet !== null && (
          <Box key="sheet" flexDirection="column" {...card({ marginTop: 1 })}>
            {row(
              'sheet-title',
              isDesktop ? (
                <Text wrap="truncate-end">
                  <Text bold>
                    {'  '}
                    SHEET {sheet.lot}
                  </Text>
                  {sheet.hypotheses > 0 && (
                    <Text color="inactive">
                      {' '}
                      · {sheet.hypotheses} {sheet.hypotheses > 1 ? 'hypotheses' : 'hypothesis'}
                    </Text>
                  )}
                </Text>
              ) : (
                titled(
                  `Sheet ${sheet.lot}`,
                  [sheet.hypotheses > 0 && <Text key="hypotheses" color="inactive">{` · ${`${sheet.hypotheses} ${sheet.hypotheses > 1 ? 'hypotheses' : 'hypothesis'}`}`}</Text>],
                  columns - 3 - (sheet.cycles === undefined
                    ? `${sheet.steps.filter(isStepDone).length}/${sheet.steps.length} steps`
                    : `${sheet.cycles.filter(one => one.state === 'done').length}/${sheet.cycles.length} cycles`).length
                    - (sheet.hypotheses > 0 ? ` · ${`${sheet.hypotheses} ${sheet.hypotheses > 1 ? 'hypotheses' : 'hypothesis'}`}`.length : 0),
                )
              ),
              sheet.cycles === undefined ? (
                <Text color={sheet.isDone ? 'success' : 'inactive'}>
                  {sheet.steps.filter(isStepDone).length}/{sheet.steps.length} steps
                </Text>
              ) : (
                <Text color={isSheetDone(sheet) ? 'success' : 'inactive'}>
                  {sheet.cycles.filter(one => one.state === 'done').length}/{sheet.cycles.length} cycles
                </Text>
              ),
            )}
            {sheet.cycles === undefined ? stepRows(sheet) : cycleRows(sheet.cycles)}
          </Box>
        )}
        {notesSection}
        {step !== null && (
          <Box key="actions" marginTop={1} {...(isDesktop ? {} : { height: 1 })}>
            {!isDesktop && <Text>{'  '}</Text>}
            {action('current', isDesktop ? 'Current step' : 'current step', go({ screen: 'phase', phase: step.row.title }), 'c')}
          </Box>
        )}
      </Box>
    )
  })()))
}
