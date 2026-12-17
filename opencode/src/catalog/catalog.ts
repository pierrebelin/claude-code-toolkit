// The kit's skills/ and agents/ as OpenCode skills, agents and commands, read at load and translated
// (vocabulary.ts). Names stay Claude Code's: skill and agent `cctoolkit:<name>`, command `/cctoolkit:<name>`,
// so a `subagent_type: cctoolkit:x` or a `/cctoolkit:x` in a kit text means the same thing under both harnesses.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Harness } from "../bridge/harness.ts"
import { list, parse, str } from "./frontmatter.ts"
import { modelRef, type Models } from "./models.ts"
import { glossary, lexicon, translate, type Lexicon } from "./vocabulary.ts"
import { kitWorkflows, type Meta } from "../workflow/script.ts"

export const PREFIX = "cctoolkit:"

export interface KitSkill {
  id: string
  name: string
  description?: string
  autoinvoke: boolean
  path: string
  content: string
  /** `context: fork` + `agent:` — Claude Code runs it in that subagent; here it runs inline (README § Catalog). */
  forkAgent?: string
}

export interface Permission {
  action: string
  resource: string
  effect: "allow" | "deny" | "ask"
}

export interface KitAgent {
  id: string
  description?: string
  system: string
  /** Claude tool names of its frontmatter `tools`. */
  tools: string[]
  model?: { providerID: string; id: string }
  /** The frontmatter alias, kept for the record (`model: sonnet`). */
  alias?: string
  steps?: number
}

const mdFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : [])

/** The kit's skills, `cctoolkit:<name>`. */
export const loadSkills = (kitDir: string, lx: Lexicon): KitSkill[] => skillsIn(join(kitDir, "skills"), PREFIX, lx)

/**
 * The repo's own skills, `.claude/skills/<name>/SKILL.md`, under their bare name as Claude Code loads them: the preset's
 * test skills `/cctoolkit:kit-init` copies there (`tests-unit-tests`…), which `tdd-cycle` loads by name. OpenCode
 * reads `~/.claude/skills` but not a repo's `.claude/skills`.
 */
export const loadRepoSkills = (projectDir: string, lx: Lexicon): KitSkill[] => skillsIn(join(projectDir, ".claude", "skills"), "", lx)

const skillsIn = (root: string, prefix: string, lx: Lexicon): KitSkill[] => {
  if (!existsSync(root)) return []
  const out: KitSkill[] = []
  for (const name of readdirSync(root).sort()) {
    const path = join(root, name, "SKILL.md")
    if (!existsSync(path)) continue
    const { front, body } = parse(readFileSync(path, "utf8"))
    const n = str(front, "name") ?? name
    out.push({
      id: prefix + n,
      name: prefix + n,
      description: str(front, "description"),
      autoinvoke: str(front, "disable-model-invocation") !== "true",
      path,
      content: glossary(lx) + "\n" + translate(body, lx),
      ...(str(front, "context") === "fork" && str(front, "agent") ? { forkAgent: str(front, "agent") } : {}),
    })
  }
  return out
}

/**
 * The kit's workflows as skills, `cctoolkit:run-sync`…: Claude Code offers a plugin's workflows as skills and
 * commands, the kit's texts launch one by `Skill cctoolkit:run-*`. Here the skill says to call the `workflow` tool.
 */
export const loadWorkflowSkills = (kitDir: string, lx: Lexicon): KitSkill[] =>
  kitWorkflows(kitDir).map(({ id, script }) => ({
    id,
    name: id,
    description: script.meta.description,
    autoinvoke: true,
    path: script.path,
    content: glossary(lx) + "\n" + translate(workflowSkillText(id, script.meta), lx),
  }))

export const workflowSkillText = (id: string, meta: Meta): string =>
  [
    `# ${meta.name}`,
    "",
    meta.description ?? "",
    "",
    ...(meta.whenToUse ? [meta.whenToUse, ""] : []),
    ...(meta.phases?.length ? ["Phases:", ...meta.phases.map((p) => `- ${p.title}${p.detail ? ` — ${p.detail}` : ""}`), ""] : []),
    `Run it with one \`workflow\` tool call: \`name\` \`${id}\`, \`args\` the argument text exactly as the user or the launching skill gave it (a string; omit it when there is none). The call returns a run id at once and the workflow runs in the background: end your turn there. Its end comes back as a \`<task-notification>\` message carrying what its script returns, as JSON: report from it then. Never wait on it, never poll its journal, never do the workflow's work yourself beside it, never launch it twice. To stop it: \`workflow_stop\` with the run id.`,
  ].join("\n")

export const loadAgents = (kitDir: string, lx: Lexicon, models: Models): KitAgent[] =>
  mdFiles(join(kitDir, "agents")).map((f) => {
    const { front, body } = parse(readFileSync(join(kitDir, "agents", f), "utf8"))
    const n = str(front, "name") ?? f.replace(/\.md$/, "")
    const alias = str(front, "model")
    const mapped = alias ? models[alias] ?? (alias.includes("/") ? alias : undefined) : undefined
    const turns = Number(str(front, "maxTurns"))
    return {
      id: PREFIX + n,
      description: str(front, "description"),
      system: glossary(lx) + "\n" + translate(body, lx),
      tools: list(front, "tools"),
      ...(mapped && modelRef(mapped) ? { model: modelRef(mapped) } : {}),
      ...(alias ? { alias } : {}),
      ...(Number.isInteger(turns) && turns > 0 ? { steps: turns } : {}),
    }
  })

/**
 * An agent's permissions from its frontmatter `tools`: OpenCode's defaults (`base`, the last matching rule wins),
 * then everything denied, then each OpenCode tool standing for a listed Claude tool allowed (`patch` for Edit or
 * Write, and the permission action a tool is checked under — `edit` for write and patch; a tool marked `always` whatever
 * the list: workflow_result), then the defaults' `read`
 * rules again (the .env asks), then the § private denials. An agent that reads may read outside the repo: the kit's
 * references sit in the plugin's directory.
 */
export const permissions = (h: Harness, tools: string[], base: ReadonlyArray<Permission>): Permission[] => {
  const allowed = new Set<string>()
  for (const [oc, map] of Object.entries(h.tools)) {
    if (!map.always && !map.claude.split("|").some((c) => tools.includes(c))) continue
    allowed.add(oc)
    if (map.permission) allowed.add(map.permission)
  }
  const out: Permission[] = [...base, { action: "*", resource: "*", effect: "deny" }]
  for (const oc of allowed) out.push({ action: oc, resource: "*", effect: "allow" })
  out.push(...base.filter((p) => p.action === "read" && p.resource !== "*"))
  if (["read", "glob", "grep"].some((t) => allowed.has(t))) out.push({ action: "external_directory", resource: "*", effect: "allow" })
  out.push(...privateRules(h))
  return out
}

/** The bridge's own state kept out of reach: read and edit denied on each `harness.json` § private path, last so they win. */
export const privateRules = (h: Harness): Permission[] =>
  (h.private ?? []).flatMap((resource) => [
    { action: "read", resource, effect: "deny" as const },
    { action: "edit", resource, effect: "deny" as const },
  ])

/** The text a `/cctoolkit:<name> <args>` command sends, the skill attached: the command line itself. */
export const commandText = (skill: KitSkill, args: string) => `/${skill.id}${args.trim() ? " " + args.trim() : ""}`

export { lexicon }
