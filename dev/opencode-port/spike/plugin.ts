
import { appendFileSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"

// T7: bridge — run an unchanged Claude Code hook of the kit with a Claude-format payload
const KIT = process.env.CCTOOLKIT_DIR ?? ""
const TOOL_MAP: Record<string, string> = { read: "Read", shell: "Bash", edit: "Edit", write: "Write", subagent: "Agent", glob: "Glob", grep: "Grep" }
const parents = new Map<string, string | null>()

let ROOT = process.cwd()
const LOG = () => join(ROOT, ".spike", "events.jsonl")
const log = (o: unknown) => appendFileSync(LOG(), JSON.stringify({ t: Date.now(), ...(o as object) }) + "\n")

export default ({
  id: "cctoolkit-spike",
  async setup(ctx: any) {
    ROOT = (ctx.location as any)?.directory ?? ROOT
    log({ kind: "setup", dir: ctx.location })

    // T1/T2/T3: tool.execute.before — visibility in subagents, blocking by throw, input rewrite
    const parentOf = async (sid: string) => {
      if (!parents.has(sid)) { const i: any = await ctx.session.get({ sessionID: sid }); parents.set(sid, i?.parentID ?? null) }
      return parents.get(sid)
    }
    const toClaudeInput = (tool: string, inp: any) => {
      if (tool === "read") return { file_path: inp.path, ...(inp.offset != null ? { offset: inp.offset } : {}), ...(inp.limit != null ? { limit: inp.limit } : {}) }
      if (tool === "shell") return { command: inp.command }
      return inp
    }
    const runKitHook = async (hook: string, e: any) => {
      const parent = await parentOf(e.sessionID)
      const payload = {
        hook_event_name: "PreToolUse", tool_name: TOOL_MAP[e.tool] ?? e.tool, tool_input: toClaudeInput(e.tool, e.input ?? {}),
        session_id: parent ?? e.sessionID, cwd: ROOT,
        ...(parent ? { agent_id: e.sessionID, agent_type: e.agent } : {}),
      }
      const r = spawnSync("bash", [join(KIT, hook)], { input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT } })
      let out: any = null
      try { out = r.stdout.trim() ? JSON.parse(r.stdout) : null } catch {}
      log({ kind: "bridge", hook, payload, status: r.status, out, stderr: r.stderr?.slice(0, 300) })
      const h = out?.hookSpecificOutput
      if (h?.permissionDecision === "deny") throw new Error(h.permissionDecisionReason ?? "denied by " + hook)
      if (h?.updatedInput && e.tool === "shell" && h.updatedInput.command) (e.input as any).command = h.updatedInput.command
    }
    await ctx.tool.hook("execute.before", async (e: any) => {
      if (e.tool === "read") await runKitHook("hooks/read-bounds.sh", e)
      log({ kind: "before", tool: e.tool, agent: e.agent, sessionID: e.sessionID, codemode: e.codemode, input: e.input })
      const s = JSON.stringify(e.input ?? {})
      if (e.tool !== "subagent" && s.includes("forbidden.txt")) throw new Error("cctoolkit-spike: forbidden.txt is out of scope for agent " + e.agent)
      const inp = e.input as any
      if (e.tool === "shell" && typeof inp?.command === "string" && inp.command.includes("SPIKE_REWRITE")) {
        inp.command = "echo REWRITTEN_BY_HOOK"
      }
    })
    await ctx.tool.hook("execute.after", async (e: any) => {
      log({ kind: "after", tool: e.tool, agent: e.agent, sessionID: e.sessionID, status: e.status })
    })
    await ctx.permission.hook("evaluate", async (e: any) => {
      log({ kind: "permission", action: e.action, resources: e.resources, agent: e.agent, sessionID: e.sessionID, effect: e.effect })
    })

    // T4: context injection
    await ctx.session.hook("context", async (e: any) => {
      log({ kind: "context", agent: e.agent, sessionID: e.sessionID, tools: Object.keys(e.tools ?? {}) })
      e.system.push({ type: "text", text: "If asked for the spike codeword, it is PELICAN-42." } as any)
    })

    // T8: idle hook (Stop equivalent)
    await ctx.session.hook("experimental.idle", async (e: any) => {
      log({ kind: "idle", sessionID: e.sessionID, background: e.background })
    })

    // T5: structured output — schema in session metadata, validated result written back to metadata
    const check = (schema: any, v: any, path = "$"): string | null => {
      if (schema.type === "object") {
        if (typeof v !== "object" || v === null || Array.isArray(v)) return `${path} must be an object`
        for (const k of schema.required ?? []) if (!(k in v)) return `${path}.${k} is required`
        for (const [k, sc] of Object.entries(schema.properties ?? {})) if (k in v) { const e = check(sc, v[k], `${path}.${k}`); if (e) return e }
        if (schema.additionalProperties === false) for (const k of Object.keys(v)) if (!(k in (schema.properties ?? {}))) return `${path}.${k} is not allowed`
      } else if (schema.type === "array") {
        if (!Array.isArray(v)) return `${path} must be an array`
        for (const [i, x] of v.entries()) { const e = check(schema.items ?? {}, x, `${path}[${i}]`); if (e) return e }
      } else if (schema.type === "string") {
        if (typeof v !== "string") return `${path} must be a string`
        if (schema.enum && !schema.enum.includes(v)) return `${path} must be one of ${schema.enum.join(", ")}`
      }
      return null
    }
    await ctx.tool.transform((tools: any) => {
      tools.add({
        name: "workflow_result",
        description: "Submit your final result as JSON matching the schema given in your task. Call exactly once, at the end.",
        input: { type: "object", properties: { result: { type: "object" } }, required: ["result"] } as any,
        execute: async (input: any, context: any) => {
          const info: any = await ctx.session.get({ sessionID: context.sessionID })
          const schema = info?.metadata?.workflowSchema
          if (!schema) return { content: "No result expected from this session." }
          const err = check(schema, input.result)
          log({ kind: "workflow_result", sessionID: context.sessionID, err, result: input.result })
          if (err) return { content: `Result rejected: ${err}. Fix it and call workflow_result again.` }
          await ctx.session.update({ sessionID: context.sessionID, metadata: { ...info.metadata, workflowResult: input.result } })
          return { content: "Result accepted. Stop now." }
        },
      })
    })
  },
})
