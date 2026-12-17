// The hook bridge for tool calls: an OpenCode tool call → the Claude payload of each Claude call it stands
// for → the hooks.json commands its tool name selects, unchanged → their decisions applied to the call.
import { decide, merge, type Decision } from "./decision.ts"
import type { Harness } from "./harness.ts"
import type { HookTable } from "./hooks.ts"
import { existsSync, mkdirSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { runHook, type HookEnv } from "./run.ts"
import { claudeName, fromClaude, shellQuote, toClaude, type ClaudeCall } from "./payload.ts"
import type { RequestMessage, Transcripts } from "./transcript.ts"
import { subagentModel, type Models } from "../catalog/models.ts"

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

/** What the bridge reads of a `context` event: the session's request, before it goes to the model. */
export interface ContextEvent {
  sessionID: string
  agent: string
  messages: ReadonlyArray<RequestMessage>
  system: ReadonlyArray<{ type?: string; metadata?: { experimental?: { instructions?: ReadonlyArray<{ key?: string; text?: string }> } } }>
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
  /** Writes transcript_path; absent, hooks get no transcript_path. */
  transcripts?: Transcripts
  /** Where each session tree's CLAUDE_ENV_FILE lives; absent, SessionStart hooks get none. */
  envDir?: string
  /** Claude model alias → OpenCode model, for a `subagent` call's `model` (catalog/models.ts). */
  models?: Models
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

  /** Context a SessionStart, SubagentStart hook gave: in every request of its session, as Claude keeps it in history. */
  private readonly standing = new Map<string, string[]>()
  /** Sessions whose first request was seen: lifecycle hooks fired. */
  private readonly started = new Set<string>()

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

  /** Runs the hooks of `event` once per call (tool events), or once (`calls` null: lifecycle events). */
  private async fire(event: string, calls: ClaudeCall[] | null, base: object, extra: (c: ClaudeCall) => object = () => ({}), env: HookEnv = this.d.env): Promise<Decision> {
    const run = this.d.run ?? runHook
    const ds: Decision[] = []
    for (const call of calls ?? [null]) {
      for (const h of this.d.hooks.select(event, call?.tool_name ?? "")) {
        const payload = { ...base, hook_event_name: event, ...(call ? { ...call, ...extra(call) } : {}) }
        const r = await run(h.command, payload, env, h.timeout)
        const dec = decide(r, event)
        this.d.log?.({ kind: "hook", event, command: h.command, payload, status: r.status, stdout: r.stdout.slice(0, 2000), stderr: r.stderr.slice(0, 500), decision: dec })
        ds.push(dec)
      }
    }
    return merge(ds)
  }

  private common(id: Identity) {
    return {
      session_id: id.session_id,
      ...(this.d.transcripts ? { transcript_path: this.d.transcripts.path(id.session_id) } : {}),
      cwd: this.d.env.projectDir,
      ...(id.agent_id ? { agent_id: id.agent_id, agent_type: id.agent_type } : {}),
    }
  }

  private base(id: Identity, e: ToolEvent) {
    return { ...this.common(id), permission_mode: "default", tool_use_id: e.id }
  }

  /** The session tree's CLAUDE_ENV_FILE: SessionStart hooks append to it, every shell call sources it. */
  envFile(root: string): string | undefined {
    return this.d.envDir ? join(this.d.envDir, `${root}.sh`) : undefined
  }

  /**
   * `context`: the session's request about to go out. Its transcript written; on its first request,
   * SessionStart (a root session) or SubagentStart (a child), then InstructionsLoaded once per instruction
   * file. Returns the texts to push into the request's system: the standing hook context, the queued one.
   */
  async context(e: ContextEvent): Promise<string[]> {
    const id = await this.identity(e.sessionID, e.agent)
    this.d.transcripts?.request(e.sessionID, id.session_id, e.messages)
    if (!this.started.has(e.sessionID)) {
      this.started.add(e.sessionID)
      const out: string[] = []
      if (!id.agent_id) {
        this.d.transcripts?.sweep()
        const envFile = this.envFile(id.session_id)
        if (envFile) try { mkdirSync(this.d.envDir!, { recursive: true }) } catch {}
        const dec = await this.fire("SessionStart", null, { ...this.common(id), source: "startup" }, () => ({}), { ...this.d.env, envFile })
        if (dec.context) out.push(dec.context)
      } else {
        const dec = await this.fire("SubagentStart", null, this.common(id))
        if (dec.context) out.push(dec.context)
      }
      for (const file of instructions(e.system)) {
        const path = isAbsolute(file) ? file : resolve(this.d.env.projectDir, file)
        const memory_type = path.startsWith(this.d.env.projectDir) ? "Project" : "User"
        await this.fire("InstructionsLoaded", null, { ...this.common(id), file_path: path, memory_type, load_reason: "session_start" })
      }
      if (out.length) this.standing.set(e.sessionID, out.map(reminder))
    }
    return [...(this.standing.get(e.sessionID) ?? []), ...this.drain(e.sessionID)]
  }

  /** execute.before: throws HookDenied on a deny, asks on an ask, rewrites e.input on an updatedInput. */
  async before(e: ToolEvent): Promise<void> {
    const input = asInput(e.input)
    const id = await this.identity(e.sessionID, e.agent)
    this.d.transcripts?.call(e.sessionID, id.session_id, { messageID: e.messageID ?? e.id, id: e.id, tool: e.tool, input })
    // OpenCode checks permissions after execute.before: a hook's refusal would quote a § private file (read-bounds'
    // outline) before the deny rule is reached. The bridge refuses such a call first, without running a hook.
    const hit = privateHit(this.d.harness, toClaude(this.d.harness, e.tool, input, this.d.env.projectDir), this.d.env.projectDir)
    if (hit) throw new HookDenied(`Permission denied: ${hit} is private to the cctoolkit plugin.`)
    await this.preToolUse(e, input, id)
    // The hooks judged the alias the kit's texts name (`model: haiku`); OpenCode runs the model it stands for.
    if (e.tool === "subagent") {
      const m = subagentModel(this.d.models ?? {}, input.model)
      if (m.set) input.model = m.set
      if (m.drop) delete input.model
    }
    // Claude Code sources CLAUDE_ENV_FILE before every Bash command: the same, once the hooks have seen the command.
    const envFile = this.envFile(id.session_id)
    if (e.tool === "shell" && envFile && typeof input.command === "string" && nonEmpty(envFile)) {
      input.command = `. ${shellQuote(envFile)} 2>/dev/null; ${input.command}`
    }
  }

  private async preToolUse(e: ToolEvent, input: Record<string, unknown>, id: Identity): Promise<void> {
    const calls = toClaude(this.d.harness, e.tool, input, this.d.env.projectDir)
    if (!calls.some((c) => this.d.hooks.select("PreToolUse", c.tool_name).length)) return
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

/** A glob of § private (`**` any depth, `*` within a segment) as a regex on a repo-relative `/` path. */
const globRe = (g: string) =>
  new RegExp("^" + g.split("**").map((p) => p.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*") + "$")

/** The literal head of a § private glob, up to its first wildcard: `.opencode/cctoolkit`. */
const globHead = (g: string) => g.split("*")[0].replace(/\/+$/, "")

/**
 * The first path a call touches under a § private glob (a file_path, or a Glob/Grep path at or inside it), repo-relative;
 * null when none. A shell command is not parsed: one that names a glob's literal head (`.opencode/cctoolkit`) is a hit
 * — a model was seen reading the bridge's transcripts with `cat` (FINDINGS § S7); a command that builds the path
 * otherwise passes.
 */
export const privateHit = (h: Harness, calls: ClaudeCall[], projectDir: string): string | null => {
  const res = (h.private ?? []).map(globRe)
  if (!res.length) return null
  for (const c of calls) {
    const cmd = c.tool_input.command
    if (c.tool_name === "Bash" && typeof cmd === "string") {
      const head = (h.private ?? []).map(globHead).find((x) => x && cmd.includes(x))
      if (head) return head
    }
    for (const k of ["file_path", "path"]) {
      const v = c.tool_input[k]
      if (typeof v !== "string" || !v) continue
      const rel = relative(projectDir, isAbsolute(v) ? v : resolve(projectDir, v)).split(sep).join("/")
      if (rel.startsWith("..")) continue
      // A search rooted at a private folder, or above nothing but it, reaches inside: test the path and a child of it.
      if (res.some((r) => r.test(rel) || r.test(rel + "/x"))) return rel
    }
  }
  return null
}

const nonEmpty = (f: string) => { try { return existsSync(f) && statSync(f).size > 0 } catch { return false } }

/**
 * The instruction files of a request. OpenCode keeps each instruction source as `{ key, text }` in the instructions
 * part's metadata; the files (AGENTS.md, CLAUDE.md…) are in the `core/instructions` source, each opening on a line
 * `Instructions from: <absolute path>`.
 */
export const instructions = (system: ContextEvent["system"]): string[] => {
  const files = new Set<string>()
  for (const i of system.flatMap((p) => p.metadata?.experimental?.instructions ?? [])) {
    for (const m of (i.text ?? "").matchAll(/^Instructions from: (.+)$/gm)) files.add(m[1].trim())
  }
  return [...files]
}

/** Hook context as Claude Code frames it. */
export const reminder = (text: string) => `<system-reminder>\n${text}\n</system-reminder>`
