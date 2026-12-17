// harness.json, the one mapping table between Claude Code and OpenCode, loaded once.
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export interface ToolMap {
  /** The Claude tool name; `Edit|Write` for patch, whose calls split per file. */
  claude: string
  /** Claude field → OpenCode field. */
  input: Record<string, string>
  extra?: string[]
}

export interface Harness {
  opencode: string
  tools: Record<string, ToolMap>
  /** OpenCode agent name → Claude subagent_type, for the built-in agents. */
  agents: Record<string, string>
  /** Claude model alias → `<provider>/<model>`; empty = the session's model. kit.config.json `opencode.models` overrides it. */
  models?: Record<string, string>
}

export const ADAPTER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
/** The kit (hooks/, skills/, agents/, workflows/): the directory above the adapter. */
export const KIT_DIR = join(ADAPTER_DIR, "..")

export const loadHarness = (file = join(ADAPTER_DIR, "harness.json")): Harness =>
  JSON.parse(readFileSync(file, "utf8")) as Harness
