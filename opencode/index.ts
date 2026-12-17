// cctoolkit adapter for OpenCode V2 — S1: loads and logs, nothing else.
// The kit itself (hooks/, skills/, agents/, workflows/) is the directory above this one.
import { appendFileSync, mkdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"

export const KIT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..")

// Debug log, on only when CCTOOLKIT_OPENCODE_DEBUG is set: <repo>/.opencode/cctoolkit/debug.jsonl.
// It sits under .opencode/, which the kit's agents are kept out of (FINDINGS § Gotchas).
const debugLog = (root: string) => {
  if (!process.env.CCTOOLKIT_OPENCODE_DEBUG) return (_: object) => {}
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
    log({ kind: "setup", kit: KIT_DIR, location: ctx.location })

    if (process.env.CCTOOLKIT_OPENCODE_DEBUG) {
      for (const t of await ctx.tool.list()) log({ kind: "tool", id: t.id, input: await inputSchema(t.input) })
    }

    await ctx.tool.hook("execute.before", (e) => {
      log({ kind: "before", tool: e.tool, agent: e.agent, sessionID: e.sessionID, codemode: e.codemode, input: e.input })
    })
  },
}

export default plugin
