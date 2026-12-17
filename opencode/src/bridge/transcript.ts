// transcript_path for the kit's hooks: Claude Code's JSONL transcript, written by the bridge from what
// OpenCode hands its hooks. Two readers in the kit, both covered:
//   lib/batching-nudge.sh  the main chain's assistant messages and their tool_use parts (message.id, tool_use id)
//   lib/tdd_scope.py       prompt_of: an agent's user messages before its first answer, read from
//                          <transcript minus .jsonl>/subagents/agent-<agent_id>.jsonl
// Source: the `context` hook's request messages (the history up to this request), plus the calls
// execute.before has seen since — the answer that makes them is not in any request yet.
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Harness } from "./harness.ts"
import { claudeName } from "./payload.ts"

/** A request message as the `context` hook gives it: role and parts, the fields read here. */
export interface RequestMessage {
  role: string
  id?: string
  content: string | ReadonlyArray<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>
}

interface Call {
  messageID: string
  id: string
  tool: string
  input: unknown
}

type Line = Record<string, unknown>

const KEPT_MS = 2 * 86400 * 1000

/** Claude transcript lines for a request's messages: user text, assistant text and tool_use; tool results left out. */
export const toLines = (h: Harness, messages: ReadonlyArray<RequestMessage>, sidechain: boolean): Line[] => {
  const out: Line[] = []
  messages.forEach((m, i) => {
    const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content
    if (m.role === "user") {
      const text = parts.filter((p) => p.type === "text" && p.text).map((p) => ({ type: "text", text: p.text }))
      if (text.length) out.push({ type: "user", isSidechain: sidechain, message: { role: "user", content: text } })
    } else if (m.role === "assistant") {
      const content = parts.flatMap((p): Line[] =>
        p.type === "text" && p.text ? [{ type: "text", text: p.text }]
        : p.type === "tool-call" ? [{ type: "tool_use", id: p.id, name: claudeName(h, p.name ?? ""), input: p.input ?? {} }]
        : [],
      )
      if (content.length) out.push({ type: "assistant", isSidechain: sidechain, message: { id: m.id ?? `msg_${i}`, role: "assistant", content } })
    }
  })
  return out
}

export class Transcripts {
  private readonly dir: string
  private readonly h: Harness
  private readonly history = new Map<string, Line[]>()
  private readonly calls = new Map<string, Call[]>()

  constructor(dir: string, h: Harness) {
    this.dir = dir
    this.h = h
  }

  /** The transcript_path of every hook of a session tree: the root session's file. */
  path(root: string): string {
    return join(this.dir, `${root}.jsonl`)
  }

  /** Where prompt_of looks for a subagent's transcript. */
  agentPath(root: string, agentID: string): string {
    return join(this.dir, root, "subagents", `agent-${agentID}.jsonl`)
  }

  /** A request of `session` (root `root`): its history replaces the last one, the calls seen since are now in it. */
  request(session: string, root: string, messages: ReadonlyArray<RequestMessage>): void {
    this.history.set(session, toLines(this.h, messages, session !== root))
    this.calls.delete(session)
    this.write(session, root)
  }

  /** A tool call about to run: in the transcript before its PreToolUse hooks read it. */
  call(session: string, root: string, c: Call): void {
    this.calls.set(session, [...(this.calls.get(session) ?? []), c])
    this.write(session, root)
  }

  private write(session: string, root: string): void {
    const lines = [...(this.history.get(session) ?? [])]
    const byMessage = new Map<string, Call[]>()
    for (const c of this.calls.get(session) ?? []) byMessage.set(c.messageID, [...(byMessage.get(c.messageID) ?? []), c])
    for (const [id, cs] of byMessage) {
      lines.push({
        type: "assistant", isSidechain: session !== root,
        message: { id, role: "assistant", content: cs.map((c) => ({ type: "tool_use", id: c.id, name: claudeName(this.h, c.tool), input: c.input })) },
      })
    }
    const file = session === root ? this.path(root) : this.agentPath(root, session)
    try {
      mkdirSync(join(file, ".."), { recursive: true })
      writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : ""))
    } catch {}
  }

  /** Transcripts of sessions older than two days removed, as session-cleanup does for the hooks' /tmp files. */
  sweep(now = Date.now()): void {
    let names: string[] = []
    try { names = readdirSync(this.dir) } catch { return }
    for (const n of names) {
      const p = join(this.dir, n)
      try { if (now - statSync(p).mtimeMs > KEPT_MS) rmSync(p, { recursive: true, force: true }) } catch {}
    }
  }
}
