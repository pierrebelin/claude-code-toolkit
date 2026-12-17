// The hook bridge for tool calls: an OpenCode tool call → the Claude payload of each Claude call it stands
// for → the hooks.json commands its tool name selects, unchanged → their decisions applied to the call.
import { decide, merge, type Decision } from "./decision.ts"
import type { Harness } from "./harness.ts"
import type { HookTable } from "./hooks.ts"
import { runHook, type HookEnv } from "./run.ts"
import { claudeName, fromClaude, toClaude, type ClaudeCall } from "./payload.ts"

/** What the bridge reads of an execute.before / execute.after event. */
export interface ToolEvent {
  tool: string
  sessionID: string
  agent: string
  id: string
  messageID?: string
  input: unknown
}

export interface ToolAfterEvent extends ToolEvent {
  status: "completed" | "error"
  result?: { content?: string | ReadonlyArray<{ type: string; text?: string }>; [k: string]: unknown }
}

export interface BridgeDeps {
  harness: Harness
  hooks: HookTable
  env: HookEnv
  /** The parent session of a session, null for a root session. */
  parentOf: (sessionID: string) => Promise<string | null>
  /** Asks the user (a hook's "ask"); rejects when the user refuses. */
  ask: (e: ToolEvent, reason: string) => Promise<void>
  run?: typeof runHook
  log?: (o: object) => void
}

/** Claude's identity fields: session_id is the root session's, agent_id/agent_type set in a subagent only. */
export interface Identity {
  session_id: string
  agent_id?: string
  agent_type?: string
}

export class HookDenied extends Error {}

const asInput = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {})

export class Bridge {
  /** Context a PreToolUse hook gave, delivered with the call's result. */
  private readonly pending = new Map<string, string[]>()
  /** Context with no tool result to ride on (a call that failed), delivered at the session's next request. */
  private readonly queue = new Map<string, string[]>()

  private readonly d: BridgeDeps

  constructor(deps: BridgeDeps) {
    this.d = deps
  }

  async identity(sessionID: string, agent: string): Promise<Identity> {
    let root = sessionID
    for (let i = 0; i < 32; i++) {
      const p = await this.d.parentOf(root)
      if (!p) break
      root = p
    }
    if (root === sessionID) return { session_id: sessionID }
    return { session_id: root, agent_id: sessionID, agent_type: this.d.harness.agents[agent] ?? agent }
  }

  private async fire(event: string, calls: ClaudeCall[], base: object, extra: (c: ClaudeCall) => object = () => ({})): Promise<Decision> {
    const run = this.d.run ?? runHook
    const ds: Decision[] = []
    for (const call of calls) {
      for (const h of this.d.hooks.select(event, call.tool_name)) {
        const payload = { ...base, hook_event_name: event, ...call, ...extra(call) }
        const r = await run(h.command, payload, this.d.env, h.timeout)
        const dec = decide(r, event)
        this.d.log?.({ kind: "hook", event, command: h.command, payload, status: r.status, stdout: r.stdout.slice(0, 2000), stderr: r.stderr.slice(0, 500), decision: dec })
        ds.push(dec)
      }
    }
    return merge(ds)
  }

  private base(id: Identity, e: ToolEvent) {
    return { session_id: id.session_id, cwd: this.d.env.projectDir, permission_mode: "default", tool_use_id: e.id, ...(id.agent_id ? { agent_id: id.agent_id, agent_type: id.agent_type } : {}) }
  }

  /** execute.before: throws HookDenied on a deny, asks on an ask, rewrites e.input on an updatedInput. */
  async before(e: ToolEvent): Promise<void> {
    const input = asInput(e.input)
    const calls = toClaude(this.d.harness, e.tool, input, this.d.env.projectDir)
    if (!calls.some((c) => this.d.hooks.select("PreToolUse", c.tool_name).length)) return
    const id = await this.identity(e.sessionID, e.agent)
    const dec = await this.fire("PreToolUse", calls, this.base(id, e))

    if (dec.permission === "deny") throw new HookDenied(dec.reason ?? "blocked by a hook")
    if (dec.permission === "ask") await this.d.ask(e, dec.reason ?? `${claudeName(this.d.harness, e.tool)} needs your approval`)
    if (dec.updatedInput && calls.length === 1) {
      const next = fromClaude(this.d.harness, e.tool, input, calls[0].tool_input, dec.updatedInput)
      if (next) {
        for (const k of Object.keys(input)) if (!(k in next)) delete input[k]
        Object.assign(input, next)
      }
    }
    if (dec.context) this.pending.set(e.id, [dec.context])
  }

  /** execute.after: runs PostToolUse hooks, then hands the call's context to the model with its result. */
  async after(e: ToolAfterEvent): Promise<void> {
    const texts = this.pending.get(e.id) ?? []
    this.pending.delete(e.id)
    if (e.status === "completed") {
      const calls = toClaude(this.d.harness, e.tool, asInput(e.input), this.d.env.projectDir)
      if (calls.some((c) => this.d.hooks.select("PostToolUse", c.tool_name).length)) {
        const id = await this.identity(e.sessionID, e.agent)
        const response = typeof e.result?.content === "string" ? e.result.content : (e.result?.content ?? []).map((c) => c.text ?? "").join("")
        const dec = await this.fire("PostToolUse", calls, this.base(id, e), () => ({ tool_response: response }))
        if (dec.context) texts.push(dec.context)
      }
    }
    if (!texts.length) return
    const note = reminder(texts.join("\n"))
    if (e.status === "completed" && e.result) {
      const c = e.result.content
      e.result = { ...e.result, content: c === undefined || typeof c === "string" ? (c ?? "") + "\n\n" + note : [...c, { type: "text", text: note }] }
    } else {
      this.queue.set(e.sessionID, [...(this.queue.get(e.sessionID) ?? []), note])
    }
  }

  /** The queued context of a session, emptied: the plugin pushes it into the next request's system. */
  drain(sessionID: string): string[] {
    const q = this.queue.get(sessionID) ?? []
    this.queue.delete(sessionID)
    return q
  }
}

/** Hook context as Claude Code frames it. */
export const reminder = (text: string) => `<system-reminder>\n${text}\n</system-reminder>`
