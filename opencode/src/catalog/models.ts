// Claude model aliases (haiku, sonnet, opus) → an OpenCode model: harness.json § models, overridden by the repo's
// kit.config.json `opencode.models` read through lib/kit_config.py. An alias mapped to nothing runs on the session's model.
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import type { Harness } from "../bridge/harness.ts"

export type Models = Record<string, string>

export const ALIASES = ["haiku", "sonnet", "opus"]

/** kit.config.json `opencode.models`, {} when unset, malformed or unreadable. */
export const configModels = (kitDir: string, projectDir: string): Models => {
  const r = spawnSync("python3", [join(kitDir, "lib", "kit_config.py"), "opencode-models"], {
    cwd: projectDir,
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
    encoding: "utf8",
    timeout: 10_000,
  })
  try {
    const m = JSON.parse(r.stdout || "{}")
    return m && typeof m === "object" ? (m as Models) : {}
  } catch {
    return {}
  }
}

export const resolveModels = (h: Harness, config: Models): Models => {
  const out: Models = {}
  for (const a of ALIASES) {
    const v = config[a] || h.models?.[a] || ""
    if (v) out[a] = v
  }
  return out
}

/** `<provider>/<model>` as OpenCode's agent model; undefined when malformed. */
export const modelRef = (id: string): { providerID: string; id: string } | undefined => {
  const i = id.indexOf("/")
  return i > 0 && i < id.length - 1 ? { providerID: id.slice(0, i), id: id.slice(i + 1) } : undefined
}

/**
 * The `model` of a `subagent` call, once its hooks have seen it: an alias becomes its OpenCode model, or is
 * dropped (the child runs on the session's model) when the alias maps to nothing. Anything else is left as given.
 */
export const subagentModel = (models: Models, model: unknown): { set?: string; drop?: true } => {
  if (typeof model !== "string" || !ALIASES.includes(model)) return {}
  return models[model] ? { set: models[model] } : { drop: true }
}
