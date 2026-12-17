// cctoolkit adapter for OpenCode V2. The kit itself (hooks/, skills/, agents/, workflows/) is the directory above this one.
// The hook bridge (src/bridge/): every event of hooks/hooks.json — tool calls and the session lifecycle.
// The catalog (src/catalog/): the kit's skills, agents and commands, translated on load.
import { appendFileSync, mkdirSync } from "node:fs"
import { delimiter, join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { Bridge, HookDenied } from "./src/bridge/bridge.ts"
import { KIT_DIR, loadHarness } from "./src/bridge/harness.ts"
import { HookTable } from "./src/bridge/hooks.ts"
import { Transcripts } from "./src/bridge/transcript.ts"
import { commandText, lexicon, loadAgents, loadRepoSkills, loadSkills, permissions, type Permission } from "./src/catalog/catalog.ts"
import { configModels, resolveModels } from "./src/catalog/models.ts"

export { KIT_DIR }

const BULK_READ = "cctoolkit:bulk-read"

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
    log?.({ kind: "catalog", skills: [...skills, ...repoSkills].map((s) => s.id), agents: agents.map((a) => ({ id: a.id, model: a.model, steps: a.steps })), models })

    await ctx.skill.transform((ed) => {
      for (const s of [...skills, ...repoSkills]) {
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
      for (const s of skills) {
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
            const info = (await ctx.session.get({ sessionID } as never)) as { parentID?: string } | undefined
            parents.set(sessionID, info?.parentID ?? null)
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
    })
  },
}

export default plugin
