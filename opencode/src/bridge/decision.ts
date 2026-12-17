// A hook's exit status and stdout → what the bridge does, by Claude Code's rules. Pure: no I/O.

export interface HookRun {
  status: number | null
  stdout: string
  stderr: string
}

export interface Decision {
  /** "deny" blocks the call with `reason`; "ask" asks the user, `reason` shown; "allow" or none lets it run. */
  permission?: "allow" | "deny" | "ask"
  reason?: string
  /** Claude-format tool_input the call runs with instead. */
  updatedInput?: Record<string, unknown>
  /** Text the model gets alongside the tool result. */
  context?: string
}

/**
 * Claude Code's contract: exit 2 blocks, stderr as the reason; any other non-zero exit is a non-blocking
 * error, ignored; exit 0 with JSON on stdout decides (`hookSpecificOutput`, or the older top-level
 * `decision: "block"|"approve"` with `reason`); exit 0 with plain text is context for events that admit it.
 */
export const decide = (run: HookRun, event: string): Decision => {
  if (run.status === 2) return { permission: "deny", reason: run.stderr.trim() || "blocked by a hook" }
  if (run.status !== 0) return {}
  const text = run.stdout.trim()
  if (!text) return {}
  let out: Record<string, any>
  try {
    out = JSON.parse(text)
  } catch {
    return event === "PreToolUse" || event === "PostToolUse" ? {} : { context: text }
  }
  if (typeof out !== "object" || out === null) return {}
  const d: Decision = {}
  const h = out.hookSpecificOutput ?? {}
  if (h.permissionDecision === "deny" || h.permissionDecision === "ask" || h.permissionDecision === "allow") {
    d.permission = h.permissionDecision
    if (h.permissionDecisionReason) d.reason = String(h.permissionDecisionReason)
  } else if (out.decision === "block") {
    // PostToolUse: the call already ran, `reason` goes to the model. PreToolUse (older form): a deny.
    if (event === "PostToolUse") d.context = String(out.reason ?? "")
    else { d.permission = "deny"; d.reason = String(out.reason ?? "blocked by a hook") }
  } else if (out.decision === "approve") d.permission = "allow"
  if (h.updatedInput && typeof h.updatedInput === "object") d.updatedInput = h.updatedInput
  if (h.additionalContext) d.context = [d.context, String(h.additionalContext)].filter(Boolean).join("\n")
  if (out.continue === false) { d.permission = "deny"; d.reason = String(out.stopReason ?? d.reason ?? "stopped by a hook") }
  return d
}

/**
 * Several hooks on one call: Claude Code runs them on the same input and keeps the strictest decision
 * (deny, then ask, then allow), the last updatedInput, every context.
 */
export const merge = (ds: Decision[]): Decision => {
  const rank = { deny: 3, ask: 2, allow: 1 } as const
  const out: Decision = {}
  for (const d of ds) {
    if (d.permission && (!out.permission || rank[d.permission] > rank[out.permission])) {
      out.permission = d.permission
      out.reason = d.reason
    }
    if (d.updatedInput) out.updatedInput = d.updatedInput
    if (d.context) out.context = [out.context, d.context].filter(Boolean).join("\n")
  }
  return out
}
