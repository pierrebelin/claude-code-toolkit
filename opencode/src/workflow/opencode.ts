// The runner on OpenCode: each agent() a session whose metadata names the session that called `workflow` (so the
// bridge sees a subagent: SubagentStart, agent_id, agent_type), its model and effort resolved here, its structured
// output through the `workflow_result` tool, archived once done. The tools themselves are registered in index.ts.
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
  update?(input: object): Promise<unknown>
}

/** The session metadata key under which a workflow agent's session names its caller. */
export const META_KEY = "cctoolkit"

/**
 * The parent of a session for the bridge: OpenCode's parentID, else the caller a workflow agent's metadata names.
 */
export const parentFromInfo = (info: unknown): string | null => {
  const o = (info as { data?: unknown })?.data ?? info
  const i = o as { parentID?: string; metadata?: Record<string, { parentID?: unknown } | undefined> } | undefined
  if (i?.parentID) return i.parentID
  const p = i?.metadata?.[META_KEY]?.parentID
  return typeof p === "string" && p ? p : null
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
  /** The session whose `workflow` call runs the script: every agent is its child, through metadata. */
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
      // No parentID: OpenCode would post each child's last reply to the caller and wake it, once per agent
      // (FINDINGS § S7). The caller rides in metadata, where the bridge's parentOf reads it.
      const input = {
        title: `${spec.workflow} · ${spec.label}`,
        agent,
        ...(model ? { model } : {}),
        location: { directory: d.projectDir },
        metadata: { [META_KEY]: { parentID: d.parentID, workflow: spec.workflow, label: spec.label } },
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
    async release(sessionID) {
      // Out of the session lists once done; its messages stay (`opencode session export`), the journal names it.
      await d.session.update?.({ sessionID, archived: true })
    },
  }
}

/**
 * The refusal of a `workflow` call made by a workflow agent: nesting goes through the script's workflow(), one level,
 * never through an agent. Null for any other call.
 */
export const refuseNested = (tool: string, inWorkflowAgent: boolean): string | null =>
  (tool === "workflow" || tool === STOP_TOOL) && inWorkflowAgent
    ? `workflow: refused — you are an agent of a running workflow, which never launches another. Do your task and return its result through \`${RESULT_TOOL}\`.`
    : null

export const RESULT_DESCRIPTION = "Submit your final result as a workflow agent: the input is the result object itself, matching this tool's input schema. Call it exactly once, when your work is done; a rejected call says what to fix."

export const WORKFLOW_DESCRIPTION = "Run one of the kit's Workflow scripts (workflows/*.js), by name (`cctoolkit:run-merge`), with its `args` verbatim, in the background. Returns a run id at once; when the workflow ends, a <task-notification> message brings the value its script returns, as JSON. Never wait on it, never poll."

export const STOP_TOOL = "workflow_stop"

export const STOP_DESCRIPTION = "Stop a workflow run in progress, by the run id the workflow tool returned. Its agents are interrupted; its notification follows, status stopped."

export { RESULT_TOOL }
