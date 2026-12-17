// The runner on OpenCode: each agent() a child session of the session that called `workflow` (so the bridge
// sees a subagent: SubagentStart, agent_id, agent_type), its model and effort resolved here, its structured
// output through the `workflow_result` tool. The tools themselves are registered in index.ts.
import type { Harness } from "../bridge/harness.ts"
import { modelRef, type Models } from "../catalog/models.ts"
import { RESULT_TOOL, type AgentSpec, type Host } from "./runner.ts"

export type ModelRef = { providerID: string; id: string; variant?: string }

/** What the host needs of the plugin context (ctx.session, ctx.model): narrow, so tests can fake it. */
export interface SessionApi {
  create(input: object): Promise<unknown>
  prompt(input: object): Promise<unknown>
  wait(input: object): Promise<unknown>
  get(input: object): Promise<unknown>
  context(input: object): Promise<unknown>
  interrupt?(input: object): Promise<unknown>
}

export interface HostDeps {
  session: SessionApi
  harness: Harness
  models: Models
  /** Kit agent id → its catalog model (frontmatter alias resolved). */
  agentModels: Record<string, { providerID: string; id: string } | undefined>
  /** The variants (effort levels) a model offers; [] when unknown. */
  variants: (m: { providerID: string; id: string }) => Promise<string[]>
  projectDir: string
  /** The session whose `workflow` call runs the script: every agent is its child. */
  parentID: string
  /** Each session the host creates, so the context hook knows its own. */
  created?: (sessionID: string, spec: AgentSpec) => void
  log?: (o: object) => void
}

const idOf = (r: unknown): string => {
  const o = r as { id?: string; data?: { id?: string } }
  const id = o?.id ?? o?.data?.id
  if (!id) throw new Error("session.create returned no id")
  return id
}

/** The OpenCode agent an agentType names: a kit agent as is, Claude's built-ins through § agents, absent → general. */
export const agentOf = (h: Harness, agentType?: string): string => {
  if (!agentType) return "general"
  const back = Object.entries(h.agents).find(([, claude]) => claude === agentType)
  return back ? back[0] : agentType
}

/**
 * The model of one agent(): `model` mapped through § models, else the kit agent's own model, else the calling
 * session's (an unmapped alias included, as Claude Code's agent inherits the main loop's model).
 */
export const modelOf = (spec: AgentSpec, d: Pick<HostDeps, "models" | "agentModels">, parent?: ModelRef): ModelRef | undefined => {
  if (spec.model) {
    const mapped = d.models[spec.model] ?? (spec.model.includes("/") ? spec.model : undefined)
    const ref = mapped ? modelRef(mapped) : undefined
    if (ref) return ref
    return parent ? { providerID: parent.providerID, id: parent.id } : undefined
  }
  const own = spec.agentType ? d.agentModels[spec.agentType] : undefined
  if (own) return { ...own }
  return parent ? { providerID: parent.providerID, id: parent.id } : undefined
}

/** The last assistant text of a session's context, whatever envelope the API wraps it in. */
export const lastAssistantText = (ctx: unknown): string => {
  const o = ctx as { data?: unknown; messages?: unknown }
  const list = (Array.isArray(ctx) ? ctx : Array.isArray(o?.data) ? o.data : Array.isArray(o?.messages) ? o.messages : []) as Array<Record<string, unknown>>
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]
    const role = m.role ?? m.type ?? (m.info as { role?: string } | undefined)?.role
    if (role !== "assistant") continue
    const parts = (m.content ?? m.parts) as unknown
    if (typeof parts === "string") return parts
    if (Array.isArray(parts)) {
      const text = parts.filter((p: { type?: string; text?: string }) => p?.type === "text" && typeof p.text === "string").map((p: { text: string }) => p.text).join("")
      if (text) return text
    }
    if (typeof m.text === "string") return m.text
  }
  return ""
}

export const host = (d: HostDeps): Host => {
  let parentModel: ModelRef | undefined | null = null
  const parent = async () => {
    if (parentModel === null) {
      try {
        const info = (await d.session.get({ sessionID: d.parentID })) as { model?: ModelRef; data?: { model?: ModelRef } }
        parentModel = info?.model ?? info?.data?.model
      } catch {
        parentModel = undefined
      }
    }
    return parentModel
  }
  return {
    async create(spec) {
      const model = modelOf(spec, d, await parent())
      if (model && spec.effort) {
        const vs = await d.variants(model).catch(() => [] as string[])
        if (vs.includes(spec.effort)) model.variant = spec.effort
      }
      const agent = agentOf(d.harness, spec.agentType)
      const input = {
        parentID: d.parentID,
        title: `${spec.workflow} · ${spec.label}`,
        agent,
        ...(model ? { model } : {}),
        location: { directory: d.projectDir },
      }
      const sid = idOf(await d.session.create(input))
      d.log?.({ kind: "workflow-agent", sessionID: sid, agent, model, label: spec.label })
      d.created?.(sid, spec)
      return sid
    },
    async send(sessionID, text) {
      await d.session.prompt({ sessionID, text })
      await d.session.wait({ sessionID })
    },
    async finalText(sessionID) {
      return lastAssistantText(await d.session.context({ sessionID }))
    },
    async interrupt(sessionID) {
      await d.session.interrupt?.({ sessionID })
    },
  }
}

/**
 * The refusal of a `workflow` call made by a workflow agent: nesting goes through the script's workflow(), one level,
 * never through an agent. Null for any other call.
 */
export const refuseNested = (tool: string, inWorkflowAgent: boolean): string | null =>
  tool === "workflow" && inWorkflowAgent
    ? `workflow: refused — you are an agent of a running workflow, which never launches another. Do your task and return its result through \`${RESULT_TOOL}\`.`
    : null

export const RESULT_DESCRIPTION = "Submit your final result as a workflow agent: the input is the result object itself, matching this tool's input schema. Call it exactly once, when your work is done; a rejected call says what to fix."

export const WORKFLOW_DESCRIPTION = "Run one of the kit's Workflow scripts (workflows/*.js), by name (`cctoolkit:run-merge`), with its `args` verbatim. Returns when the workflow ends, with the value its script returns, as JSON."

export { RESULT_TOOL }
