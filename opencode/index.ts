// cctoolkit adapter for OpenCode V2. The kit itself (hooks/, skills/, agents/, workflows/) is the directory above this one.
// S2: the hook bridge for tool calls (src/bridge/), PreToolUse and PostToolUse of hooks/hooks.json.
import { appendFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { Bridge, HookDenied } from "./src/bridge/bridge.ts"
import { KIT_DIR, loadHarness } from "./src/bridge/harness.ts"
import { HookTable } from "./src/bridge/hooks.ts"

export { KIT_DIR }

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
    const bridge = new Bridge({
      harness: loadHarness(),
      hooks: HookTable.load(KIT_DIR),
      env: { pluginRoot: KIT_DIR, projectDir: root },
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

    await ctx.session.hook("context", async (e) => {
      for (const text of bridge.drain(e.sessionID)) e.system.push({ type: "text", text } as never)
    })
  },
}

export default plugin
