// A Workflow script (workflows/*.js) as Claude Code's Workflow tool reads it: `export const meta = {…}`, a pure
// literal, then a body run in an async context, its globals the Workflow API, its `return` the workflow's result.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, isAbsolute, join, resolve } from "node:path"

export interface Meta {
  name: string
  description?: string
  whenToUse?: string
  phases?: Array<{ title: string; detail?: string; model?: string }>
}

export interface Script {
  meta: Meta
  /** The file it was read from. */
  path: string
  /** The body, `export` dropped from the meta declaration. */
  body: string
}

/** The globals a script body sees. */
export const GLOBALS = ["agent", "parallel", "pipeline", "phase", "log", "workflow", "args", "budget"] as const

const META = /export\s+const\s+meta\s*=\s*/

/** The end (exclusive) of the balanced `{…}` opening at `start`, strings and comments skipped. */
const literalEnd = (src: string, start: number): number => {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === "'" || c === '"' || c === "`") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++
      continue
    }
    if (c === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i < 0) return -1; continue }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i) + 1; if (i <= 0) return -1; continue }
    if (c === "{") depth++
    else if (c === "}" && --depth === 0) return i + 1
  }
  return -1
}

/** Parses a script's text. Throws when the meta is missing, not a pure literal, or has no name. */
export const parseScript = (text: string, path: string): Script => {
  const m = META.exec(text)
  if (!m) throw new Error(`${path}: no \`export const meta = {…}\``)
  const start = m.index + m[0].length
  const end = text[start] === "{" ? literalEnd(text, start) : -1
  if (end < 0) throw new Error(`${path}: meta is not an object literal`)
  let meta: Meta
  try {
    meta = new Function(`"use strict"; return (${text.slice(start, end)})`)() as Meta
  } catch (e) {
    throw new Error(`${path}: meta is not a pure literal: ${(e as Error).message}`)
  }
  if (!meta || typeof meta.name !== "string" || !meta.name) throw new Error(`${path}: meta.name is required`)
  return { meta, path, body: text.slice(0, m.index) + "const meta = " + text.slice(start) }
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...v: unknown[]) => Promise<unknown>

/** The body as a function of the GLOBALS, in their order. Throws on a syntax error. */
export const compile = (s: Script): ((...globals: unknown[]) => Promise<unknown>) => {
  try {
    return new AsyncFunction(...GLOBALS, `"use strict";\n${s.body}\n//# sourceURL=${s.path}`)
  } catch (e) {
    throw new Error(`${s.path}: ${(e as Error).message}`)
  }
}

/** The kit's workflows, `cctoolkit:<file name>`: run-lot, run-plan, run-change, run-merge, run-sync, run-audit. */
export const kitWorkflows = (kitDir: string): Array<{ id: string; script: Script }> => {
  const dir = join(kitDir, "workflows")
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith(".js")).sort().map((f) => {
    const path = join(dir, f)
    return { id: `cctoolkit:${basename(f, ".js")}`, script: parseScript(readFileSync(path, "utf8"), path) }
  })
}

/**
 * The script a Workflow call names: a kit workflow by `cctoolkit:<name>` or its bare file name, or `{scriptPath}`
 * (relative to the repo). Throws on an unknown name or an unreadable file, as Claude Code's workflow() does.
 */
export const resolveScript = (ref: string | { scriptPath: string }, kitDir: string, projectDir: string): Script => {
  if (typeof ref === "object" && ref && typeof ref.scriptPath === "string") {
    const p = isAbsolute(ref.scriptPath) ? ref.scriptPath : resolve(projectDir, ref.scriptPath)
    if (!existsSync(p)) throw new Error(`workflow script not found: ${ref.scriptPath}`)
    return parseScript(readFileSync(p, "utf8"), p)
  }
  const name = String(ref ?? "").replace(/^cctoolkit:/, "")
  const p = join(kitDir, "workflows", `${name}.js`)
  if (!/^[\w-]+$/.test(name) || !existsSync(p)) throw new Error(`unknown workflow: ${String(ref)}`)
  return parseScript(readFileSync(p, "utf8"), p)
}
