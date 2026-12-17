// hooks/hooks.json read at run time: the commands an event and a Claude tool name select.
import { readFileSync } from "node:fs"
import { join } from "node:path"

export interface HookCommand {
  command: string
  /** Seconds, Claude Code's default when absent. */
  timeout: number
}

interface HooksFile {
  hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout?: number }> }>>
}

export const DEFAULT_TIMEOUT = 60

export class HookTable {
  private readonly file: HooksFile

  constructor(file: HooksFile) {
    this.file = file
  }

  static load(kitDir: string): HookTable {
    return new HookTable(JSON.parse(readFileSync(join(kitDir, "hooks", "hooks.json"), "utf8")) as HooksFile)
  }

  /** The events hooks.json wires, and each event's matchers: what harness parity checks read. */
  events(): Record<string, string[]> {
    return Object.fromEntries(
      Object.entries(this.file.hooks).map(([ev, groups]) => [ev, groups.map((g) => g.matcher ?? "")]),
    )
  }

  /**
   * Claude Code's rule: a matcher is a regex on the tool name, whole name; absent, empty or `*` matches
   * every tool. An event without tools (SessionStart…) takes target "" and ignores matchers.
   */
  select(event: string, target: string): HookCommand[] {
    const out: HookCommand[] = []
    for (const group of this.file.hooks[event] ?? []) {
      const m = group.matcher ?? ""
      if (target && m && m !== "*" && !new RegExp(`^(?:${m})$`).test(target)) continue
      for (const h of group.hooks) {
        if (h.type !== "command") continue
        out.push({ command: h.command, timeout: h.timeout ?? DEFAULT_TIMEOUT })
      }
    }
    return out
  }
}
