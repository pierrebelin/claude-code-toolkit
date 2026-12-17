// The Claude Code vocabulary of a skill or agent text → OpenCode's, derived from harness.json § tools and § agents
// alone (no second table). Deterministic, and conservative on tool names that are English words (Read, Write…):
// those change only where they name the tool — in backticks, before "tool" or "call", `Skill` before its id.
// Files a skill or agent reads later (references/) are not translated: the glossary covers them.
import type { Harness } from "../bridge/harness.ts"

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Claude name → OpenCode name, for tools, agents and the input fields they rename (subagent_type → agent). */
export interface Lexicon {
  tools: Array<[string, string]>
  agents: Array<[string, string]>
  fields: Array<[string, string]>
}

export const lexicon = (h: Harness): Lexicon => {
  const tools: Array<[string, string]> = []
  const fields = new Map<string, string>()
  for (const [oc, map] of Object.entries(h.tools)) {
    if (map.claude.includes("|")) continue // patch: Edit|Write, the Claude names belong to edit and write
    tools.push([map.claude, oc])
    // A field renamed and distinctive enough to translate in prose: snake_case (file_path, run_in_background…).
    for (const [claude, ocField] of Object.entries(map.input)) if (claude.includes("_") && claude !== ocField) fields.set(claude, ocField)
  }
  const agents = Object.entries(h.agents).map(([oc, claude]) => [claude, oc] as [string, string])
  return { tools, agents, fields: [...fields] }
}

/** A Claude tool name that is an ordinary English word: Read, Write, Bash, Agent… — one capital, then lowercase. */
const wordLike = (name: string) => /^[A-Z][a-z]+$/.test(name)

export const translate = (text: string, lx: Lexicon): string => {
  let t = text
  for (const [claude, oc] of lx.fields) t = t.replace(new RegExp(`\\b${esc(claude)}\\b`, "g"), oc)
  for (const [claude, oc] of lx.agents) {
    t = t.replace(new RegExp(`(\\bagent: )${esc(claude)}\\b`, "g"), `$1${oc}`)
    t = t.replace(new RegExp("`" + esc(claude) + "`", "g"), "`" + oc + "`")
  }
  for (const [claude, oc] of lx.tools) {
    if (wordLike(claude)) {
      t = t.replace(new RegExp("`" + esc(claude) + "`", "g"), "`" + oc + "`")
      t = t.replace(new RegExp(`\\b${esc(claude)}( tool| call)`, "g"), "`" + oc + "`$1")
      // "Skill `cctoolkit:quiz`": the skill to load. Other names before a path are verbs (Write `x.md`).
      if (oc === "skill") t = t.replace(new RegExp(`\\b${esc(claude)} (\`[^\`]+\`)`, "g"), "`" + oc + "` $1")
    } else {
      // A CamelCase name (AskUserQuestion) is the tool wherever it stands, bold or backticked included.
      t = t.replace(new RegExp(`\\*{0,2}\`?\\b${esc(claude)}\\b\`?\\*{0,2}`, "g"), "`" + oc + "`")
    }
  }
  return t
}

/** What `translate` should have left nothing of: each hit is a Claude name still naming a tool, agent or field. */
export const untranslated = (text: string, lx: Lexicon): string[] => {
  const hits: string[] = []
  const find = (re: RegExp) => { for (const m of text.matchAll(re)) hits.push(m[0]) }
  for (const [claude] of lx.fields) find(new RegExp(`\\b${esc(claude)}\\b`, "g"))
  for (const [claude, oc] of lx.agents) if (claude !== oc) find(new RegExp("`" + esc(claude) + "`|\\bagent: " + esc(claude) + "\\b", "g"))
  for (const [claude, oc] of lx.tools) {
    if (claude === oc) continue
    if (wordLike(claude)) find(new RegExp("`" + esc(claude) + "`|\\b" + esc(claude) + "(?: tool| call" + (oc === "skill" ? "| `" : "") + ")", "g"))
    else find(new RegExp(`\\b${esc(claude)}\\b`, "g"))
  }
  return hits
}

/**
 * One paragraph put before each translated text: the Claude names a file read later (a skill's references/, a rule
 * sheet) may still use, with their OpenCode counterparts.
 */
export const glossary = (lx: Lexicon): string => {
  const pairs = [...lx.tools, ...lx.agents, ...lx.fields].filter(([c, o]) => c !== o).map(([c, o]) => `${c} = \`${o}\``)
  return `<!-- cctoolkit under OpenCode -->\nThe kit's files are written for Claude Code. Where one names a Claude Code tool, agent or field, use its OpenCode counterpart: ${pairs.join(", ")}. A \`model\` of haiku, sonnet or opus is passed as written: the plugin resolves it.\n`
}
