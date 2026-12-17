// Runs one hooks.json command as Claude Code does: through a shell, the payload on stdin, the plugin's env.
import { spawn } from "node:child_process"
import type { HookRun } from "./decision.ts"

export interface HookEnv {
  /** The kit: ${CLAUDE_PLUGIN_ROOT} in hooks.json. */
  pluginRoot: string
  /** The repo: CLAUDE_PROJECT_DIR, and the hook's working directory. */
  projectDir: string
  /** CLAUDE_ENV_FILE, given to SessionStart hooks: they append `export` lines, the bridge sources it before each shell command. */
  envFile?: string
}

export const runHook = (command: string, payload: object, env: HookEnv, timeoutSec: number): Promise<HookRun> =>
  new Promise((done) => {
    const child = spawn("bash", ["-c", command], {
      cwd: env.projectDir,
      env: {
        ...process.env,
        CLAUDE_PLUGIN_ROOT: env.pluginRoot,
        CLAUDE_PROJECT_DIR: env.projectDir,
        ...(env.envFile ? { CLAUDE_ENV_FILE: env.envFile } : {}),
      },
      stdio: ["pipe", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutSec * 1000)
    child.stdout.on("data", (b) => (stdout += b))
    child.stderr.on("data", (b) => (stderr += b))
    child.on("error", (err) => { clearTimeout(timer); done({ status: null, stdout, stderr: stderr + String(err) }) })
    child.on("close", (status) => { clearTimeout(timer); done({ status, stdout, stderr }) })
    child.stdin.on("error", () => {})
    child.stdin.end(JSON.stringify(payload))
  })
