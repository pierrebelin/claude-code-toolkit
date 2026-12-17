// Background runs, as Claude Code's Workflow tool launches them: the call returns a run id at once, the script runs
// on, its end comes back to the calling session as a message (`<task-notification>`). A run's journal is one JSONL
// file per run id; a later run resumes from it (`resumeFromRunId`): its agent() calls replay from the journal up to
// the first one that failed or no longer matches.
import { createHash, randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** One agent() call the journal says ended with a value: its place in the run, its fingerprint, its value. */
export interface CachedCall {
  index: number
  key: string
  result: unknown
}

/** What identifies one agent() call for the cache: its prompt and every option that shapes its work. */
export const callKey = (prompt: string, opts: { label?: string; phase?: string; schema?: unknown; model?: string; effort?: string; agentType?: string }): string =>
  createHash("sha256")
    .update(JSON.stringify([prompt, opts.label ?? null, opts.phase ?? null, opts.schema ?? null, opts.model ?? null, opts.effort ?? null, opts.agentType ?? null]))
    .digest("hex")
    .slice(0, 16)

/** `wf_` and a sortable, unique tail: the id the tool returns, the journal's file name, what `workflow_stop` takes. */
export const newRunId = (): string => `wf_${Date.now().toString(36)}${randomBytes(3).toString("hex")}`

export const RUN_ID = /^wf_[a-z0-9]{6,}$/

export const journalPath = (dir: string, runId: string): string => join(dir, `${runId}.jsonl`)

/**
 * The calls of a run's journal a resume may reuse: each `done` line with an index, a key and a non-null result.
 * Throws when the run id is malformed or its journal is missing.
 */
export const readCache = (dir: string, runId: string): Map<number, CachedCall> => {
  if (!RUN_ID.test(runId)) throw new Error(`resumeFromRunId: not a run id: ${runId}`)
  const file = journalPath(dir, runId)
  if (!existsSync(file)) throw new Error(`resumeFromRunId: no journal for ${runId}`)
  const out = new Map<number, CachedCall>()
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue
    let o: { kind?: string; index?: unknown; key?: unknown; result?: unknown }
    try { o = JSON.parse(line) } catch { continue }
    if (o.kind !== "done" || typeof o.index !== "number" || typeof o.key !== "string") continue
    if (o.result === null || o.result === undefined) continue
    out.set(o.index, { index: o.index, key: o.key, result: o.result })
  }
  return out
}

export type RunStatus = "completed" | "failed" | "stopped"

/** The message the calling session receives when a run ends, in the shape of Claude Code's task notification. */
export const notification = (o: { runId: string; workflow: string; status: RunStatus; result?: unknown; error?: string; journal: string; cached?: number }): string =>
  [
    "<task-notification>",
    `<task-id>${o.runId}</task-id>`,
    `<status>${o.status}</status>`,
    `<summary>Workflow ${o.workflow} ${o.status}${o.cached ? ` (${o.cached} agent results reused from the resumed run)` : ""}. Journal: ${o.journal}</summary>`,
    o.status === "completed" ? `<result>\n${JSON.stringify(o.result ?? null, null, 2)}\n</result>` : `<error>${o.error ?? "stopped"}</error>`,
    "</task-notification>",
  ].join("\n")

export interface Job {
  runId: string
  workflow: string
  sessionID: string
  controller: AbortController
  done: Promise<void>
}

/** The runs in progress in this process, by run id. */
export class Jobs {
  private readonly all = new Map<string, Job>()

  add(j: Job) {
    this.all.set(j.runId, j)
    void j.done.finally(() => this.all.delete(j.runId))
  }
  get(runId: string) { return this.all.get(runId) }
  list() { return [...this.all.values()] }

  /** Aborts a run: its live agents interrupted, its next agent() throws. False when no such run is in progress. */
  stop(runId: string): boolean {
    const j = this.all.get(runId)
    if (!j) return false
    j.controller.abort()
    return true
  }
}

export const STARTED = (runId: string, workflow: string, journal: string, cached: number) =>
  `Workflow ${workflow} started in the background: run ${runId}.${cached ? ` Resuming: ${cached} agent results of the earlier run reusable.` : ""} ` +
  `Its result comes back as a <task-notification> message when it ends: do not wait on it, do not poll its journal (${journal}). ` +
  `Stop it with the workflow_stop tool, runId ${runId}.`
