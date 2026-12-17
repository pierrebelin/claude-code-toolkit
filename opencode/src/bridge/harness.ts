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
  /** The permission action the tool is checked under, when it is not the tool's own name (write and patch: edit). */
  permission?: string
  /** Allowed to every kit agent whatever its frontmatter `tools` (workflow_result: Claude Code gives StructuredOutput to any agent owing a result). */
  always?: boolean
  /** Claude fields the tool does not take, each with its reason (dev/opencode-parity.ts reads them). */
  unsupported?: Record<string, string>
}

export interface Harness {
  opencode: string
  tools: Record<string, ToolMap>
  /** OpenCode agent name → Claude subagent_type, for the built-in agents. */
  agents: Record<string, string>
  /** Claude model alias → `<provider>/<model>`; empty = the session's model. kit.config.json `opencode.models` overrides it. */
  models?: Record<string, string>
  /** Paths (globs relative to the repo) no agent reads or edits: the bridge's own state. Denied in every kit agent and, through `cctoolkit opencode-config`, in the repo's opencode.json. */
  private?: string[]
}

export const ADAPTER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
/** The kit (hooks/, skills/, agents/, workflows/): the directory above the adapter. */
export const KIT_DIR = join(ADAPTER_DIR, "..")

export const loadHarness = (file = join(ADAPTER_DIR, "harness.json")): Harness =>
  JSON.parse(readFileSync(file, "utf8")) as Harness
