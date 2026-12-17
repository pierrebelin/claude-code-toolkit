// The Workflow API of Claude Code's Workflow tool, for the kit's scripts (workflows/*.js) run unchanged:
// agent, parallel, pipeline, phase, log, workflow (one level), args, budget. Each agent() is one child session
// of the calling session (Host), its structured output through the `workflow_result` tool (Results).
import { callKey, type CachedCall } from "./jobs.ts"
import { compile, resolveScript, type Script } from "./script.ts"
import { schemaError, violation, type JsonSchema } from "./schema.ts"

export interface AgentOpts {
  label?: string
  phase?: string
  schema?: JsonSchema
  model?: string
  effort?: string
  agentType?: string
  isolation?: string
}

/** One agent() call as the host runs it. */
export interface AgentSpec {
  label: string
  phase: string
  prompt: string
  schema?: JsonSchema
  /** A Claude alias (haiku, sonnet, opus) or provider/model: the host resolves it. */
  model?: string
  effort?: string
  /** Claude's subagent_type: a kit agent `cctoolkit:<name>`, `general-purpose`, `Explore`; absent = the workflow agent. */
  agentType?: string
  /** The workflow the call belongs to, `run-merge`. */
  workflow: string
}

/** What the runner needs of OpenCode: child sessions of the caller (index.ts), fakes in the tests. */
export interface Host {
  /** Creates the agent's session, a child of the run's calling session; returns its id. */
  create(spec: AgentSpec): Promise<string>
  /** Sends a user message to the session and resolves once it is idle. */
  send(sessionID: string, text: string): Promise<void>
  /** The last assistant text of the session: an agent's return value without schema. */
  finalText(sessionID: string): Promise<string>
  /** Stops a session's work (the run aborted). */
  interrupt?(sessionID: string): Promise<void>
  /** The agent is done with its session (archived under OpenCode). */
  release?(sessionID: string): Promise<void>
}

/**
 * Structured outputs, keyed by session: the runner says which schema a session owes, the `workflow_result`
 * tool submits, the runner takes the accepted value.
 */
export class Results {
  private readonly schemas = new Map<string, JsonSchema>()
  private readonly values = new Map<string, unknown>()

  expect(sessionID: string, schema: JsonSchema) { this.schemas.set(sessionID, schema) }
  schemaOf(sessionID: string): JsonSchema | undefined { return this.schemas.get(sessionID) }
  /** Null when accepted; else the reason, sent back to the model as the call's error. */
  submit(sessionID: string, value: unknown): string | null {
    const schema = this.schemas.get(sessionID)
    if (!schema) return "No structured result is expected from this session."
    const err = violation(schema, value)
    if (err) return err
    this.values.set(sessionID, value)
    return null
  }
  take(sessionID: string): unknown {
    const v = this.values.get(sessionID)
    this.values.delete(sessionID)
    return v
  }
  forget(sessionID: string) { this.schemas.delete(sessionID); this.values.delete(sessionID) }
}

export const RESULT_TOOL = "workflow_result"

/**
 * What an agent's first message carries after the script's prompt. The schema is written out: Code Mode declares
 * `workflow_result` with its registered input, not the session's (FINDINGS § S6).
 */
export const agentText = (prompt: string, schema?: JsonSchema) =>
  schema
    ? `${prompt}\n\nWhen your work is done, call the \`${RESULT_TOOL}\` tool exactly once: its input is your result object itself, matching this JSON schema (also its input schema, outside Code Mode):\n${JSON.stringify(schema)}\nA rejected call says why: fix the result and call it again. Then stop.`
    : `${prompt}\n\nYour final message is this task's return value, read by a program: give the data itself, no message for a human.`

export const NUDGE = `You stopped without an accepted \`${RESULT_TOOL}\` call. Call it now with your result object, then stop.`

/** At most this many agents at once per run, as Claude Code's workflows; the rest queue. */
export const MAX_CONCURRENT = 13
const MAX_AGENTS = 1000
const MAX_ITEMS = 4096

class Semaphore {
  private free: number
  private readonly waiting: Array<() => void> = []
  constructor(n: number) { this.free = n }
  async acquire() {
    if (this.free > 0) { this.free--; return }
    await new Promise<void>((r) => this.waiting.push(r))
  }
  release() {
    const next = this.waiting.shift()
    if (next) next()
    else this.free++
  }
}

export interface RunDeps {
  host: Host
  results: Results
  kitDir: string
  projectDir: string
  /** One JSON line per event: phase, log, agent start and end (the run's journal). */
  journal?: (o: object) => void
  /** log() and phase() lines, for the caller's progress. */
  progress?: (line: string) => void
  limit?: number
  signal?: AbortSignal
  /** A resumed run's reusable calls, by call index (jobs.ts readCache). */
  cache?: Map<number, CachedCall>
}

/** One Workflow tool call: the top script and the workflows it nests, sharing the agent cap and counter. */
export class Run {
  private readonly sem: Semaphore
  private agents = 0
  /** agent() calls so far, in call order: a call's place for the positional cache. */
  private calls = 0
  /** False from the first call the cache cannot serve: it and every later call run again. */
  private reuse = true
  /** Calls served from the cache. */
  reused = 0
  private readonly live = new Set<string>()
  private readonly d: RunDeps

  constructor(deps: RunDeps) {
    this.d = deps
    this.sem = new Semaphore(deps.limit ?? MAX_CONCURRENT)
    deps.signal?.addEventListener("abort", () => { for (const s of this.live) void this.d.host.interrupt?.(s) })
  }

  /** Runs a workflow by name (`cctoolkit:run-merge`) or `{scriptPath}`; resolves to what its script returns. */
  async workflow(ref: string | { scriptPath: string }, args: unknown, depth = 0): Promise<unknown> {
    const script = resolveScript(ref, this.d.kitDir, this.d.projectDir)
    return this.script(script, args, depth)
  }

  async script(script: Script, args: unknown, depth = 0): Promise<unknown> {
    const fn = compile(script)
    const name = script.meta.name
    let current = ""
    const journal = (o: object) => this.d.journal?.({ workflow: name, depth, ...o })
    journal({ kind: "start", args })

    const api = {
      agent: (prompt: string, opts: AgentOpts = {}) => this.agent(prompt, opts, opts.phase ?? current, name),
      parallel: async (thunks: Array<() => unknown>) => {
        if (!Array.isArray(thunks)) throw new Error("parallel() takes an array of functions")
        if (thunks.length > MAX_ITEMS) throw new Error(`parallel(): ${thunks.length} items, at most ${MAX_ITEMS}`)
        return Promise.all(thunks.map((t) => Promise.resolve().then(t).catch(() => null)))
      },
      pipeline: async (items: unknown[], ...stages: Array<(prev: unknown, item: unknown, i: number) => unknown>) => {
        if (!Array.isArray(items)) throw new Error("pipeline() takes an array of items")
        if (items.length > MAX_ITEMS) throw new Error(`pipeline(): ${items.length} items, at most ${MAX_ITEMS}`)
        return Promise.all(items.map(async (item, i) => {
          let prev: unknown = item
          try {
            for (const stage of stages) prev = await stage(prev, item, i)
            return prev
          } catch {
            return null
          }
        }))
      },
      phase: (title: string) => {
        current = String(title)
        journal({ kind: "phase", title: current })
        this.d.progress?.(`${depth ? `${name} › ` : ""}${current}`)
      },
      log: (message: string) => {
        journal({ kind: "log", message: String(message) })
        this.d.progress?.(String(message))
      },
      workflow: async (ref: string | { scriptPath: string }, childArgs?: unknown) => {
        if (depth >= 1) throw new Error("workflow(): nesting is one level only")
        return this.workflow(ref, childArgs, depth + 1)
      },
      budget: { total: null, spent: () => 0, remaining: () => Infinity },
    }
    try {
      const out = await fn(api.agent, api.parallel, api.pipeline, api.phase, api.log, api.workflow, args, api.budget)
      journal({ kind: "end", result: out })
      return out
    } catch (e) {
      journal({ kind: "error", message: (e as Error).message })
      throw e
    }
  }

  /** The resumed run's value for this call, while every call before it was served the same way. */
  private cached(index: number, key: string): CachedCall | undefined {
    if (!this.reuse || !this.d.cache) return undefined
    const c = this.d.cache.get(index)
    if (c && c.key === key) return c
    this.reuse = false
    return undefined
  }

  /** One agent(): null when its session fails or owes a structured result it never gave, as Claude Code's. */
  private async agent(prompt: string, opts: AgentOpts, phase: string, workflow: string): Promise<unknown> {
    if (this.d.signal?.aborted) throw new Error("workflow aborted")
    if (opts.schema !== undefined) {
      const err = schemaError(opts.schema)
      if (err) throw new Error(`agent(): ${err}`)
    }
    if (opts.isolation) throw new Error(`agent(): isolation '${opts.isolation}' is not supported under OpenCode`)
    const index = this.calls++
    const key = callKey(String(prompt), { ...opts, phase })
    const hit = this.cached(index, key)
    if (hit) {
      this.reused++
      this.d.journal?.({ workflow, kind: "done", label: opts.label ?? `agent ${index + 1}`, index, key, cached: true, ms: 0, result: hit.result })
      return structuredClone(hit.result)
    }
    if (++this.agents > MAX_AGENTS) throw new Error(`agent(): more than ${MAX_AGENTS} agents in one run`)
    const spec: AgentSpec = {
      label: opts.label ?? `agent ${index + 1}`,
      phase,
      prompt: String(prompt),
      workflow,
      ...(opts.schema ? { schema: opts.schema } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
      ...(opts.agentType ? { agentType: opts.agentType } : {}),
    }
    await this.sem.acquire()
    let sid = ""
    const t0 = Date.now()
    try {
      sid = await this.d.host.create(spec)
      this.live.add(sid)
      if (spec.schema) this.d.results.expect(sid, spec.schema)
      this.d.journal?.({ workflow, kind: "agent", label: spec.label, phase, index, key, sessionID: sid, agentType: spec.agentType, model: spec.model, effort: spec.effort })
      await this.d.host.send(sid, agentText(spec.prompt, spec.schema))
      let out: unknown
      if (spec.schema) {
        out = this.d.results.take(sid)
        if (out === undefined && !this.d.signal?.aborted) {
          await this.d.host.send(sid, NUDGE)
          out = this.d.results.take(sid)
        }
        if (out === undefined) out = null
      } else {
        out = await this.d.host.finalText(sid)
      }
      this.d.journal?.({ workflow, kind: "done", label: spec.label, index, key, sessionID: sid, ms: Date.now() - t0, result: out })
      return out
    } catch (e) {
      this.d.journal?.({ workflow, kind: "failed", label: spec.label, index, key, sessionID: sid, ms: Date.now() - t0, message: (e as Error).message })
      return null
    } finally {
      if (sid) { this.live.delete(sid); this.d.results.forget(sid); void this.d.host.release?.(sid).catch(() => {}) }
      this.sem.release()
    }
  }
}
