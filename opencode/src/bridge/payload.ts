// OpenCode tool input ↔ Claude tool_input, through harness.json § tools. Pure: no I/O.
import { isAbsolute, resolve } from "node:path"
import type { Harness } from "./harness.ts"

export interface ClaudeCall {
  tool_name: string
  tool_input: Record<string, unknown>
}

type Input = Record<string, unknown>

/** The Claude name of an OpenCode tool; unmapped tools (MCP, plugin tools) keep their own name. */
export const claudeName = (h: Harness, tool: string): string => h.tools[tool]?.claude ?? tool

/** The prefix the bridge puts before a shell command run in a `workdir`, so a guard sees where it runs. */
export const workdirPrefix = (workdir: string) => `cd ${shellQuote(workdir)} && `

export const shellQuote = (s: string) => (/^[A-Za-z0-9_./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

const abs = (dir: string, p: unknown) => (typeof p === "string" && p && !isAbsolute(p) ? resolve(dir, p) : p)

/**
 * The Claude calls one OpenCode call stands for: one, save `patch`, one per file it touches.
 * `dir` is the session directory, against which OpenCode resolves relative paths.
 */
export const toClaude = (h: Harness, tool: string, input: Input, dir: string): ClaudeCall[] => {
  const map = h.tools[tool]
  if (!map) return [{ tool_name: tool, tool_input: { ...input } }]
  if (tool === "patch") return splitPatch(String(input.patchText ?? ""), dir)
  // An empty input map: the input is the Claude input as is (workflow_result → StructuredOutput).
  if (!Object.keys(map.input).length) return [{ tool_name: map.claude, tool_input: { ...input } }]

  const out: Input = {}
  for (const [claude, oc] of Object.entries(map.input)) if (input[oc] !== undefined) out[claude] = input[oc]
  if ("file_path" in out) out.file_path = abs(dir, out.file_path)
  if (tool === "grep" || tool === "glob") if ("path" in out) out.path = abs(dir, out.path)
  if (tool === "subagent" && typeof out.subagent_type === "string") out.subagent_type = h.agents[out.subagent_type] ?? out.subagent_type
  if (tool === "shell" && typeof input.workdir === "string" && input.workdir && typeof out.command === "string") {
    out.command = workdirPrefix(input.workdir) + out.command
  }
  return [{ tool_name: map.claude, tool_input: out }]
}

/**
 * The OpenCode input a hook's `updatedInput` asks for. `sent` is the Claude input the hook was given:
 * a field it left as sent keeps the original OpenCode value (relative path, unprefixed command).
 * Null when the tool cannot take a rewrite (patch: several Claude calls for one OpenCode call).
 */
export const fromClaude = (h: Harness, tool: string, input: Input, sent: Input, updated: Input): Input | null => {
  const map = h.tools[tool]
  if (!map) return { ...updated }
  if (tool === "patch") return null
  if (!Object.keys(map.input).length) return { ...updated }

  const out: Input = { ...input }
  for (const [claude, value] of Object.entries(updated)) {
    const oc = map.input[claude]
    if (!oc) continue
    if (JSON.stringify(value) === JSON.stringify(sent[claude])) continue
    out[oc] = value
  }
  if (tool === "subagent" && typeof updated.subagent_type === "string" && updated.subagent_type !== sent.subagent_type) {
    const back = Object.entries(h.agents).find(([, c]) => c === updated.subagent_type)
    if (back) out[map.input.subagent_type] = back[0]
  }
  if (tool === "shell" && typeof input.workdir === "string" && input.workdir && typeof out.command === "string" && out.command !== input.command) {
    const prefix = workdirPrefix(input.workdir)
    // The rewrite kept the prefix: strip it, workdir stays. It dropped it: the command now says where it runs.
    if (out.command.startsWith(prefix)) out.command = out.command.slice(prefix.length)
    else delete out.workdir
  }
  return out
}

/**
 * patchText (`*** Begin Patch` … `*** End Patch`) as Claude calls: `*** Add File:` → Write (content = its `+`
 * lines), `*** Update File:` → Edit (old_string: context and `-` lines, new_string: context and `+` lines),
 * `*** Delete File:` → Edit of the file to nothing, `*** Move to:` → also a Write of the destination.
 */
export const splitPatch = (text: string, dir: string): ClaudeCall[] => {
  const calls: ClaudeCall[] = []
  let cur: { kind: "add" | "update" | "delete"; path: string; move?: string; old: string[]; neu: string[] } | null = null
  const flush = () => {
    if (!cur) return
    const file_path = abs(dir, cur.path) as string
    if (cur.kind === "add") calls.push({ tool_name: "Write", tool_input: { file_path, content: cur.neu.join("\n") } })
    else calls.push({ tool_name: "Edit", tool_input: { file_path, old_string: cur.old.join("\n"), new_string: cur.neu.join("\n") } })
    if (cur.move) calls.push({ tool_name: "Write", tool_input: { file_path: abs(dir, cur.move), content: cur.neu.join("\n") } })
    cur = null
  }
  for (const line of text.split(/\r?\n/)) {
    const head = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (head) {
      flush()
      cur = { kind: head[1].toLowerCase() as "add" | "update" | "delete", path: head[2].trim(), old: [], neu: [] }
      continue
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line)
    if (move && cur) { cur.move = move[1].trim(); continue }
    if (line.startsWith("*** ") || !cur) continue
    if (line.startsWith("@@")) continue
    if (cur.kind === "add") { if (line.startsWith("+")) cur.neu.push(line.slice(1)); continue }
    if (line.startsWith("-")) cur.old.push(line.slice(1))
    else if (line.startsWith("+")) cur.neu.push(line.slice(1))
    else { const c = line.startsWith(" ") ? line.slice(1) : line; cur.old.push(c); cur.neu.push(c) }
  }
  flush()
  return calls
}
