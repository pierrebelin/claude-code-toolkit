// cctoolkit adapter for OpenCode V2. The kit itself (hooks/, skills/, agents/, workflows/) is the directory above this one.
// The hook bridge (src/bridge/): every event of hooks/hooks.json — tool calls and the session lifecycle.
// The catalog (src/catalog/): the kit's skills, agents and commands, translated on load.
// The workflow runner (src/workflow/): the `workflow` tool runs the kit's Workflow scripts, `workflow_result` takes
// their agents' structured outputs.
import { appendFileSync, mkdirSync } from "node:fs"
import { delimiter, join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { Bridge, HookDenied } from "./src/bridge/bridge.ts"
import { KIT_DIR, loadHarness } from "./src/bridge/harness.ts"
import { HookTable } from "./src/bridge/hooks.ts"
import { Transcripts } from "./src/bridge/transcript.ts"
import { commandText, lexicon, loadAgents, loadRepoSkills, loadSkills, loadWorkflowSkills, permissions, type Permission } from "./src/catalog/catalog.ts"
import { configModels, resolveModels } from "./src/catalog/models.ts"
import { Jobs, journalPath, newRunId, notification, readCache, STARTED, type RunStatus } from "./src/workflow/jobs.ts"
import { host, parentFromInfo, refuseNested, RESULT_DESCRIPTION, RESULT_TOOL, STOP_DESCRIPTION, STOP_TOOL, WORKFLOW_DESCRIPTION, type SessionApi } from "./src/workflow/opencode.ts"
import { Results, Run, type AgentSpec } from "./src/workflow/runner.ts"
import { resolveScript } from "./src/workflow/script.ts"

export { KIT_DIR }

const BULK_READ = "cctoolkit:bulk-read"

/** What a tool's execute reads of its call context. */
type ToolCall = { sessionID: string; signal: AbortSignal; progress: (m: Record<string, unknown>) => Promise<void> }

// Debug log, on only when CCTOOLKIT_OPENCODE_DEBUG is set: <repo>/.opencode/cctoolkit/debug.jsonl.
// It sits under .opencode/, which the kit's agents are kept out of (FINDINGS § Gotchas).
const debugLog = (root: string) => {
  if (!process.env.CCTOOLKIT_OPENCODE_DEBUG) return undefined
  const dir = join(root, ".opencode", "cctoolkit")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, "debug.jsonl")
  return (o: object) => appendFileSync(file, JSON.stringify({ t: Date.now(), ...o }) + "\n")
}

// A tool's input schema as JSON Schema: plain JSON Schema as is, an Effect schema converted.
const inputSchema = async (input: unknown): Promise<unknown> => {
  try {
    const { Schema } = await import("effect")
    if (Schema.isSchema(input)) return Schema.toJsonSchemaDocument(input as never)
  } catch {}
  const std = (input as { "~standard"?: { jsonSchema?: { input?: (o: object) => unknown } } })?.["~standard"]
  if (std?.jsonSchema?.input) return std.jsonSchema.input({ target: "draft-2020-12" })
  try { return JSON.parse(JSON.stringify(input)) } catch { return String(input) }
}

const plugin: Plugin.Plugin = {
  id: "cctoolkit",
  async setup(ctx) {
    const root = (ctx.location as { directory?: string }).directory ?? process.cwd()
    const log = debugLog(root)
    log?.({ kind: "setup", kit: KIT_DIR, location: ctx.location })

    if (log) for (const t of await ctx.tool.list()) log({ kind: "tool", id: t.id, input: await inputSchema(t.input) })

    const parents = new Map<string, string | null>()
    const harness = loadHarness()
    const models = resolveModels(harness, configModels(KIT_DIR, root))

    // `cctoolkit <name>`, as a Claude Code plugin's bin/ is on the PATH of its Bash calls.
    const bin = join(KIT_DIR, "bin")
    if (!(process.env.PATH ?? "").split(delimiter).includes(bin)) process.env.PATH = bin + delimiter + (process.env.PATH ?? "")
    // The harness the kit's scripts run under (doctor, bulk-read, detect-stack): set for the hooks and shell commands.
    process.env.CCTOOLKIT_HARNESS = "opencode"

    const lx = lexicon(harness)
    const skills = loadSkills(KIT_DIR, lx)
    const agents = loadAgents(KIT_DIR, lx, models)
    const repoSkills = loadRepoSkills(root, lx)
    const workflowSkills = loadWorkflowSkills(KIT_DIR, lx)
    log?.({ kind: "catalog", skills: [...skills, ...workflowSkills, ...repoSkills].map((s) => s.id), agents: agents.map((a) => ({ id: a.id, model: a.model, steps: a.steps })), models })

    await ctx.skill.transform((ed) => {
      for (const s of [...skills, ...workflowSkills, ...repoSkills]) {
        if (ed.get(s.id)) ed.remove(s.id)
        ed.add({ id: s.id, name: s.name, description: s.description, autoinvoke: s.autoinvoke, path: s.path, content: s.content } as never)
      }
    })

    await ctx.agent.transform((ed) => {
      for (const a of agents) {
        // An id the editor does not hold yet starts from OpenCode's defaults: their permissions are the base.
        ed.update(a.id, (info) => {
          info.name = a.id as never
          info.description = a.description
          info.mode = "subagent"
          info.system = a.system
          if (a.model) info.model = a.model as never
          if (a.steps) info.steps = a.steps
          info.permissions = permissions(harness, a.tools, info.permissions as Permission[]) as never
        })
      }
      // The worker of `cctoolkit bulk-read` (`opencode run --agent cctoolkit:bulk-read`): no tool, the files in its message.
      ed.update(BULK_READ, (info) => {
        info.name = BULK_READ as never
        info.description = "cctoolkit bulk-read worker: answers one question on the files in its message, no tool."
        info.mode = "primary"
        info.hidden = true
        info.system = "Answer only from the files given in the message. You have no tool."
        info.permissions = permissions(harness, [], info.permissions as Permission[]).filter((p) => p.action !== "read" || p.effect === "deny") as never
      })
    })

    await ctx.command.transform((ed) => {
      for (const s of [...skills, ...workflowSkills]) {
        ed.add({
          name: s.id,
          description: s.description,
          execute: async (inv) => {
            const args = (inv.prompt as { text?: string }).text ?? ""
            await ctx.session.prompt({ sessionID: inv.sessionID, text: commandText(s, args), skills: [{ id: s.id }], delivery: inv.delivery } as never)
          },
        })
      }
    })

    const state = join(root, ".opencode", "cctoolkit")

    // The workflow runner. Every agent() is a child session of the session calling `workflow`; `workflow_result`
    // takes its structured output, checked against the schema the runner registered for that session.
    const results = new Results()
    const workflowAgents = new Map<string, AgentSpec>()
    const agentModels = Object.fromEntries(agents.map((a) => [a.id, a.model]))
    let modelList: Promise<unknown[]> | undefined
    const variants = async (m: { providerID: string; id: string }) => {
      modelList ??= (ctx.model.list() as Promise<unknown>).then((r) => (Array.isArray(r) ? r : ((r as { data?: unknown[] })?.data ?? [])), () => [])
      const info = (await modelList).find((x) => { const i = x as { providerID?: string; id?: string }; return i.providerID === m.providerID && i.id === m.id }) as { variants?: Array<{ id: string }> } | undefined
      return (info?.variants ?? []).map((v) => v.id)
    }
    const jobs = new Jobs()
    await ctx.tool.transform((ed) => {
      ed.add({
        name: "workflow",
        description: WORKFLOW_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            name: { type: "string", description: "The workflow: cctoolkit:<name> (run-lot, run-plan, run-change, run-merge, run-sync, run-audit)." },
            args: { description: "The value the script reads as `args`, verbatim: the argument text as given, or a JSON value." },
            scriptPath: { type: "string", description: "A script file to run instead of a named workflow, relative to the repo." },
            resumeFromRunId: { type: "string", description: "A run id (wf_…) of this repo to resume: its agent results are reused up to the first call that failed or changed." },
          },
        },
        execute: async (input: unknown, tc: ToolCall) => {
          const i = input as { name?: string; args?: unknown; scriptPath?: string; resumeFromRunId?: string }
          const ref = i.scriptPath ? { scriptPath: i.scriptPath } : String(i.name ?? "")
          // An unknown name, an unreadable script or a missing journal fail the call itself, before anything runs.
          const script = resolveScript(ref, KIT_DIR, root)
          const dir = join(state, "workflows")
          mkdirSync(dir, { recursive: true })
          const cache = i.resumeFromRunId ? readCache(dir, i.resumeFromRunId) : undefined
          const runId = newRunId()
          const file = journalPath(dir, runId)
          const controller = new AbortController()
          const run = new Run({
            host: host({
              session: ctx.session as unknown as SessionApi,
              harness,
              models,
              agentModels,
              variants,
              projectDir: root,
              parentID: tc.sessionID,
              created: (sid, spec) => workflowAgents.set(sid, spec),
              log,
            }),
            results,
            kitDir: KIT_DIR,
            projectDir: root,
            journal: (o) => appendFileSync(file, JSON.stringify({ t: Date.now(), run: runId, ...o }) + "\n"),
            signal: controller.signal,
            ...(cache ? { cache } : {}),
          })
          const name = `cctoolkit:${script.meta.name}`
          // Runs on after the call returns, as Claude Code's Workflow; its end wakes the calling session.
          const done = run.script(script, i.args).then(
            (result) => ({ status: (controller.signal.aborted ? "stopped" : "completed") as RunStatus, result }),
            (e: Error) => ({ status: (controller.signal.aborted ? "stopped" : "failed") as RunStatus, error: e.message }),
          ).then(async (end) => {
            const text = notification({ runId, workflow: name, journal: file, cached: run.reused, ...end })
            log?.({ kind: "workflow-end", runId, status: end.status })
            await ctx.session.synthetic({ sessionID: tc.sessionID, text, description: `${name} ${end.status}`, delivery: "queue", resume: true } as never)
          }).catch((e: Error) => log?.({ kind: "workflow-notify-failed", runId, message: e.message }))
          jobs.add({ runId, workflow: name, sessionID: tc.sessionID, controller, done })
          return { content: STARTED(runId, name, file, cache?.size ?? 0) }
        },
      } as never)
      ed.add({
        name: STOP_TOOL,
        description: STOP_DESCRIPTION,
        input: {
          type: "object",
          properties: { runId: { type: "string", description: "The run id the workflow tool returned (wf_…)." } },
          required: ["runId"],
        },
        execute: async (input: unknown) => {
          const id = String((input as { runId?: string }).runId ?? "")
          if (!jobs.stop(id)) throw new Error(`No workflow run in progress with id ${id}.`)
          return { content: `Run ${id} stopping: its agents are interrupted; its notification follows, status stopped.` }
        },
      } as never)
      ed.add({
        name: RESULT_TOOL,
        description: RESULT_DESCRIPTION,
        input: { type: "object", additionalProperties: true },
        execute: async (input: unknown, tc: ToolCall) => {
          const err = results.submit(tc.sessionID, input)
          if (err) throw new Error(`Result rejected: ${err}. Fix it and call ${RESULT_TOOL} again.`)
          return { content: "Result accepted. Stop now." }
        },
        // Listed whole in Code Mode, no search first (FINDINGS § S6).
        options: { codemode: { pinned: true } },
      } as never)
    })
    const bridge = new Bridge({
      harness,
      transcripts: new Transcripts(join(state, "transcripts"), harness),
      envDir: join(state, "env"),
      hooks: HookTable.load(KIT_DIR),
      env: { pluginRoot: KIT_DIR, projectDir: root },
      models,
      parentOf: async (sessionID) => {
        if (!parents.has(sessionID)) {
          try {
            parents.set(sessionID, parentFromInfo(await ctx.session.get({ sessionID } as never)))
          } catch {
            return null
          }
        }
        return parents.get(sessionID) ?? null
      },
      ask: (e, reason) =>
        ctx.permission.assert({
          sessionID: e.sessionID,
          agent: e.agent,
          action: "cctoolkit.hook",
          resources: [reason],
          metadata: { reason, tool: e.tool },
          ...(e.messageID ? { source: { type: "tool", messageID: e.messageID, id: e.id } } : {}),
        } as never),
      log,
    })

    await ctx.tool.hook("execute.before", async (e) => {
      log?.({ kind: "before", tool: e.tool, agent: e.agent, sessionID: e.sessionID, codemode: e.codemode, input: e.input })
      // Code Mode still offers a tool the context hook took out of the request: a workflow agent's launch is refused here.
      const nested = refuseNested(e.tool, workflowAgents.has(e.sessionID))
      if (nested) throw new Error(nested)
      try {
        await bridge.before(e)
      } catch (err) {
        // A deny reaches the model as the call's error, its reason verbatim (frozen literals).
        if (err instanceof HookDenied) throw new Error(err.message)
        throw err
      }
    })

    await ctx.tool.hook("execute.after", async (e) => {
      await bridge.after(e as never)
    })

    const seen = new Set<string>()
    await ctx.session.hook("context", async (e) => {
      if (log && !seen.has(e.sessionID)) {
        seen.add(e.sessionID)
        log({ kind: "context", sessionID: e.sessionID, agent: e.agent, system: e.system.map((p) => ({ type: p.type, metadata: (p as { metadata?: unknown }).metadata })), messages: e.messages.length })
      }
      for (const text of await bridge.context(e as never)) e.system.push({ type: "text", text } as never)
      // workflow_result only where a result is owed, its input schema that session's; no `workflow` in a workflow agent.
      const schema = results.schemaOf(e.sessionID)
      if (schema && e.tools[RESULT_TOOL]) e.tools[RESULT_TOOL] = { ...e.tools[RESULT_TOOL], input: schema as never }
      else delete e.tools[RESULT_TOOL]
      if (workflowAgents.has(e.sessionID)) { delete e.tools.workflow; delete e.tools[STOP_TOOL] }
    })
  },
}

export default plugin
