// Workflow runner: the kit's scripts parsed and compiled; the Workflow API against a fake host (each agent a
// scripted responder submitting through Results, as `workflow_result` does); run-merge and run-sync end to end on
// the fake; the OpenCode host's agent, model and text mapping. Run: npm test.
import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { KIT_DIR, loadHarness } from "../src/bridge/harness.ts"
import { toClaude, fromClaude } from "../src/bridge/payload.ts"
import { agentOf, host, lastAssistantText, modelOf, parentFromInfo, refuseNested } from "../src/workflow/opencode.ts"
import { agentText, NUDGE, Results, Run, type AgentSpec, type Host } from "../src/workflow/runner.ts"
import { callKey, journalPath, newRunId, notification, readCache, RUN_ID } from "../src/workflow/jobs.ts"
import { kitWorkflows, parseScript, compile } from "../src/workflow/script.ts"
import { schemaError, violation } from "../src/workflow/schema.ts"

const h = loadHarness()

type Responder = (spec: AgentSpec, text: string, turn: number) => unknown

/** A host whose agents answer through `respond`: a value is submitted as the structured result, a string without schema is the final text. */
const fake = (results: Results, respond: Responder) => {
  const specs: AgentSpec[] = []
  const texts = new Map<string, string>()
  const turns = new Map<string, number>()
  const hst: Host = {
    async create(spec) {
      specs.push(spec)
      return `ses_${specs.length}`
    },
    async send(sid, text) {
      const n = (turns.get(sid) ?? 0) + 1
      turns.set(sid, n)
      const spec = specs[Number(sid.slice(4)) - 1]
      const out = respond(spec, text, n)
      if (out === undefined) return
      if (spec.schema) {
        const err = results.submit(sid, out)
        if (err) throw new Error(err)
      } else texts.set(sid, String(out))
    },
    async finalText(sid) {
      return texts.get(sid) ?? ""
    },
  }
  return { host: hst, specs }
}

const runWith = (respond: Responder, extra: Partial<ConstructorParameters<typeof Run>[0]> = {}) => {
  const results = new Results()
  const f = fake(results, respond)
  const journal: object[] = []
  const lines: string[] = []
  const run = new Run({ host: f.host, results, kitDir: KIT_DIR, projectDir: "/repo", journal: (o) => journal.push(o), progress: (l) => lines.push(l), ...extra })
  return { run, specs: f.specs, journal, lines }
}

const scriptFile = (body: string) => {
  const dir = mkdtempSync(join(tmpdir(), "cct-wf-"))
  const p = join(dir, "s.js")
  writeFileSync(p, `export const meta = { name: 's', description: 'test' }\n${body}`)
  return p
}

test("every kit workflow: meta read as a pure literal, named after its file, body compiled", () => {
  const all = kitWorkflows(KIT_DIR)
  assert.deepEqual(all.map((w) => w.id), ["cctoolkit:run-audit", "cctoolkit:run-change", "cctoolkit:run-lot", "cctoolkit:run-merge", "cctoolkit:run-plan", "cctoolkit:run-sync"])
  for (const w of all) {
    assert.equal(`cctoolkit:${w.script.meta.name}`, w.id)
    assert.ok(w.script.meta.description)
    assert.doesNotThrow(() => compile(w.script), w.id)
  }
})

test("script: meta not a literal or missing is refused", () => {
  assert.throws(() => parseScript("const x = 1", "a.js"), /no `export const meta/)
  assert.throws(() => parseScript("export const meta = { name: x }", "a.js"), /not a pure literal/)
  assert.throws(() => parseScript("export const meta = { description: 'd' }", "a.js"), /meta.name is required/)
  const s = parseScript("export const meta = { name: 'n', d: '} {' } // }\nreturn meta.name", "a.js")
  assert.equal(s.meta.name, "n")
})

test("schema: the kit's helpers' subset — types, required, items, enum, additionalProperties", () => {
  const s = { type: "object", properties: { a: { type: "integer" }, b: { type: "array", items: { type: "string" } }, c: { type: "string", enum: ["x"] } }, required: ["a", "b"], additionalProperties: false }
  assert.equal(violation(s, { a: 1, b: ["q"] }), null)
  assert.equal(violation(s, { a: 1.5, b: [] }), "$.a must be integer, got number")
  assert.equal(violation(s, { a: 1 }), "$.b is required")
  assert.equal(violation(s, { a: 1, b: [2] }), "$.b[0] must be string, got integer")
  assert.equal(violation(s, { a: 1, b: [], c: "y" }), '$.c must be one of "x"')
  assert.equal(violation(s, { a: 1, b: [], d: 0 }), "$.d is not allowed")
  assert.equal(schemaError({ type: "object", properties: {}, required: ["z"] }), "schema requires z, absent from its properties")
  assert.equal(schemaError({ type: "array" }), "schema root must be {type: 'object'}")
})

test("agent(): structured result through Results, one nudge when missing, null when still missing", async () => {
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] }
  const p = scriptFile(`
    const a = await agent('first', { schema: ${JSON.stringify(schema)}, label: 'a' })
    const b = await agent('second', { schema: ${JSON.stringify(schema)}, label: 'b' })
    const c = await agent('third', { label: 'c' })
    return { a, b, c }`)
  const { run, journal } = runWith((spec, text, turn) => {
    if (spec.label === "a") return turn === 2 && text === NUDGE ? { ok: true } : undefined
    if (spec.label === "b") return undefined
    return "plain text"
  })
  assert.deepEqual(await run.workflow({ scriptPath: p }, undefined), { a: { ok: true }, b: null, c: "plain text" })
  assert.deepEqual(journal.filter((j) => (j as { kind: string }).kind === "done").map((j) => (j as { label: string }).label), ["a", "b", "c"])
})

test("agent(): the prompt carries the result instruction; invalid schema throws; a failed session is null", async () => {
  assert.match(agentText("do", { type: "object" }), /call the `workflow_result` tool exactly once/)
  assert.match(agentText("do", { type: "object", properties: { n: { type: "integer" } } }), /\n\{"type":"object","properties":\{"n":\{"type":"integer"\}\}\}\n/)
  assert.match(agentText("do"), /return value/)
  const p = scriptFile(`
    let bad = ''
    try { await agent('x', { schema: { type: 'array' } }) } catch (e) { bad = e.message }
    const dead = await agent('y', { label: 'dead' })
    return { bad, dead }`)
  const { run } = runWith(() => { throw new Error("provider down") })
  assert.deepEqual(await run.workflow({ scriptPath: p }, undefined), { bad: "agent(): schema root must be {type: 'object'}", dead: null })
})

test("parallel, pipeline: a throwing thunk or stage is null, stages get (prev, item, index), phases and logs journaled", async () => {
  const p = scriptFile(`
    phase('One')
    const par = await parallel([() => 1, () => { throw new Error('x') }, async () => 3])
    const pipe = await pipeline([10, 20, 30], (v, item, i) => v + i, (v, item) => { if (item === 20) throw new Error('y'); return v * 2 })
    log('done ' + args.n)
    return { par, pipe }`)
  const { run, journal, lines } = runWith(() => "")
  assert.deepEqual(await run.workflow({ scriptPath: p }, { n: 7 }), { par: [1, null, 3], pipe: [20, null, 64] })
  assert.deepEqual(lines, ["One", "done 7"])
  assert.deepEqual(journal.map((j) => (j as { kind: string }).kind), ["start", "phase", "log", "end"])
})

test("workflow(): nested one level, a second level throws, an unknown name throws", async () => {
  const inner = scriptFile(`let e = ''; try { await workflow('cctoolkit:run-merge', 'x') } catch (x) { e = x.message } ; return { got: args, e }`)
  const outer = scriptFile(`
    const r = await workflow({ scriptPath: ${JSON.stringify(inner)} }, 'hello')
    let u = ''; try { await workflow('cctoolkit:nope') } catch (x) { u = x.message }
    return { r, u }`)
  const { run } = runWith(() => "")
  assert.deepEqual(await run.workflow({ scriptPath: outer }, undefined), { r: { got: "hello", e: "workflow(): nesting is one level only" }, u: "unknown workflow: cctoolkit:nope" })
})

test("concurrency: at most `limit` agents at once", async () => {
  let live = 0, peak = 0
  const results = new Results()
  const hst: Host = {
    async create() { return `s${Math.random()}` },
    async send() { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live-- },
    async finalText() { return "" },
  }
  const p = scriptFile(`return await parallel(Array.from({ length: 9 }, (_, i) => () => agent('a' + i)))`)
  await new Run({ host: hst, results, kitDir: KIT_DIR, projectDir: "/repo", limit: 3 }).workflow({ scriptPath: p }, undefined)
  assert.equal(peak, 3)
})

test("run-merge: draft staged, apply exit 0 → written; the agents as the script asks them", async () => {
  const { run, specs } = runWith((spec) => {
    if (spec.label === "merge draft") return { staged: true, stagedLine: "staged: .merge/AB", files: ["+3 −0 Catalog/rules.md"], warnings: [], blocked: "" }
    if (spec.label === "merge apply") return { exit: 0, lines: ["written: 1 file"] }
  })
  const out = await run.workflow("cctoolkit:run-merge", "todo/ab/AB-PLAN.md")
  assert.deepEqual(out, { state: "written", lines: ["staged: .merge/AB", "+3 −0 Catalog/rules.md", "written: 1 file"], warnings: [], next: null })
  assert.deepEqual(specs.map((s) => [s.label, s.phase, s.agentType, s.model, s.effort, s.workflow]), [
    ["merge draft", "Merge", "cctoolkit:knowledge-merger", undefined, undefined, "run-merge"],
    ["merge apply", "Merge", undefined, "haiku", "low", "run-merge"],
  ])
  assert.match(specs[1].prompt, /cctoolkit knowledge-write apply --merge AB/)
})

test("run-merge: nothing to merge stops after the draft agent", async () => {
  const { run, specs } = runWith(() => ({ staged: false, stagedLine: "", files: [], warnings: [], blocked: "nothing to merge: no delta" }))
  assert.deepEqual(await run.workflow("cctoolkit:run-merge", { plan: "todo/ab/AB-PLAN.md", caller: "run-change" }), { state: "nothing", lines: ["nothing to merge: no delta"], warnings: [], next: null })
  assert.equal(specs.length, 1)
  assert.match(specs[0].prompt, /^Workflow run-change, knowledge-base merge\./)
})

test("run-sync: scan, one part extracted, apply → DONE with the row and objects", async () => {
  const plan = { root: "docs/business", head: "abc123", unassigned: [], contexts: [{ name: "Catalog", prefix: "CAT", mode: "incremental", parts: [{ part: 1 }], mechanical: [], staged: false }] }
  const { run, specs } = runWith((spec) => {
    if (spec.label === "scan") return { exit: 0, staging: "docs/business/.sync", plan: JSON.stringify(plan), error: "" }
    if (spec.label === "Catalog · part 1/1") return { blocked: "", status: "ok", adr: [], removed: [], retire: [], overview: "", conflicts: [], notCovered: [] }
    if (spec.label === "Catalog · apply") return { exit: 0, lines: ["Catalog: 2 rules", "  +CAT-R12 — price never negative", "WARN thin overview"] }
  })
  const out = (await run.workflow("cctoolkit:run-sync", "Catalog")) as { status: string; contexts: Array<{ state: string; row: string; objects: string[]; warnings: string[] }>; next: string }
  assert.equal(out.status, "DONE")
  assert.deepEqual([out.contexts[0].state, out.contexts[0].row, out.contexts[0].objects, out.contexts[0].warnings], ["written", "Catalog: 2 rules", ["+CAT-R12 — price never negative"], ["WARN thin overview"]])
  assert.deepEqual(specs.map((s) => [s.label, s.phase, s.agentType ?? "", s.model ?? ""]), [
    ["scan", "Scan", "", "haiku"],
    ["Catalog · part 1/1", "sync: Catalog", "cctoolkit:knowledge-extractor", ""],
    ["Catalog · apply", "sync: Catalog", "", "haiku"],
  ])
  assert.match(specs[0].prompt, /knowledge-scan --plan --context Catalog/)
})

test("run-sync: a scan without result → BLOCKED, no other agent", async () => {
  const { run, specs } = runWith(() => undefined)
  const out = (await run.workflow("cctoolkit:run-sync", "")) as { status: string; reason: string }
  assert.deepEqual([out.status, out.reason], ["BLOCKED", "scan agent without result"])
  assert.equal(specs.length, 1)
})

test("bridge: workflow_result is StructuredOutput, its input whole", () => {
  const r = { red: { exit: 1 }, files: ["a.cs"] }
  assert.deepEqual(toClaude(h, "workflow_result", r, "/repo"), [{ tool_name: "StructuredOutput", tool_input: r }])
  assert.deepEqual(fromClaude(h, "workflow_result", r, r, { ...r, files: [] }), { ...r, files: [] })
  assert.deepEqual(toClaude(h, "workflow", { name: "cctoolkit:run-sync", args: "Catalog" }, "/repo"), [{ tool_name: "Workflow", tool_input: { name: "cctoolkit:run-sync", args: "Catalog" } }])
})

test("host: agent, model and variant of an agent(); its child session; the last assistant text", async () => {
  assert.equal(agentOf(h, undefined), "general")
  assert.equal(agentOf(h, "Explore"), "explore")
  assert.equal(agentOf(h, "cctoolkit:knowledge-merger"), "cctoolkit:knowledge-merger")
  const d = { models: { haiku: "p/small" }, agentModels: { "cctoolkit:x": { providerID: "p", id: "big" } } }
  const parent = { providerID: "p", id: "main", variant: "high" }
  const spec = (o: Partial<AgentSpec>): AgentSpec => ({ label: "l", phase: "", prompt: "", workflow: "w", ...o })
  assert.deepEqual(modelOf(spec({ model: "haiku" }), d, parent), { providerID: "p", id: "small" })
  assert.deepEqual(modelOf(spec({ model: "sonnet" }), d, parent), { providerID: "p", id: "main" })
  assert.deepEqual(modelOf(spec({ agentType: "cctoolkit:x" }), d, parent), { providerID: "p", id: "big" })
  assert.deepEqual(modelOf(spec({}), d, parent), { providerID: "p", id: "main" })

  const calls: Array<[string, object]> = []
  const session = {
    create: async (i: object) => { calls.push(["create", i]); return { id: "ses_c" } },
    prompt: async (i: object) => { calls.push(["prompt", i]) },
    wait: async (i: object) => { calls.push(["wait", i]) },
    get: async () => ({ model: parent }),
    context: async () => ({ data: [{ role: "user", content: [{ type: "text", text: "q" }] }, { role: "assistant", content: [{ type: "reasoning", text: "…" }, { type: "text", text: "the answer" }] }] }),
  }
  const hst = host({ session, harness: h, models: d.models, agentModels: d.agentModels, variants: async () => ["low", "high"], projectDir: "/repo", parentID: "ses_p" })
  const sid = await hst.create(spec({ model: "haiku", effort: "low", label: "apply", workflow: "run-merge" }))
  await hst.send(sid, "go")
  assert.deepEqual(calls, [
    ["create", { title: "run-merge · apply", agent: "general", model: { providerID: "p", id: "small", variant: "low" }, location: { directory: "/repo" }, metadata: { cctoolkit: { parentID: "ses_p", workflow: "run-merge", label: "apply" } } }],
    ["prompt", { sessionID: "ses_c", text: "go" }],
    ["wait", { sessionID: "ses_c" }],
  ])
  assert.equal(await hst.finalText(sid), "the answer")
  assert.equal(lastAssistantText([{ type: "assistant", text: "t" }]), "t")
  // Done: archived, out of the session lists.
  const updated: object[] = []
  await host({ session: { ...session, update: async (i: object) => { updated.push(i) } }, harness: h, models: {}, agentModels: {}, variants: async () => [], projectDir: "/repo", parentID: "ses_p" }).release?.("ses_c")
  assert.deepEqual(updated, [{ sessionID: "ses_c", archived: true }])
  // The bridge's parent: OpenCode's parentID, else the caller in a workflow agent's metadata.
  assert.equal(parentFromInfo({ parentID: "ses_a" }), "ses_a")
  assert.equal(parentFromInfo({ data: { metadata: { cctoolkit: { parentID: "ses_p" } } } }), "ses_p")
  assert.equal(parentFromInfo({ id: "ses_root" }), null)
})

test("a workflow agent's own `workflow` or `workflow_stop` call is refused (Code Mode still offers them)", () => {
  assert.match(refuseNested("workflow", true) ?? "", /^workflow: refused — you are an agent of a running workflow/)
  assert.ok(refuseNested("workflow_stop", true))
  assert.equal(refuseNested("workflow", false), null)
  assert.equal(refuseNested("shell", true), null)
})

test("resume: agent() calls replay from the journal up to the first failed or changed one, every later call runs again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cct-jr-"))
  const body = (third: string) => scriptFile(`
    const a = await agent('one', { label: 'a' })
    const [b, c] = await parallel([() => agent('two', { label: 'b' }), () => agent('${third}', { label: 'c' })])
    const d = await agent('four', { label: 'd' })
    return [a, b, c, d]`)
  const first = newRunId()
  assert.match(first, RUN_ID)
  const file = journalPath(dir, first)
  const r1 = runWith((spec) => (spec.label === "c" ? undefined : `${spec.label}1`), { journal: (o) => appendFileSync(file, JSON.stringify(o) + "\n") })
  // c returns "" (no text): kept; a run where b failed would stop the reuse at b.
  assert.deepEqual(await r1.run.workflow({ scriptPath: body("three") }, undefined), ["a1", "b1", "", "d1"])
  const cache = readCache(dir, first)
  assert.deepEqual([...cache.keys()].sort(), [0, 1, 2, 3])
  assert.equal(cache.get(0)?.key, callKey("one", { label: "a", phase: "" }))

  // Same script: everything reused, no agent created.
  const r2 = runWith(() => "new", { cache })
  assert.deepEqual(await r2.run.workflow({ scriptPath: body("three") }, undefined), ["a1", "b1", "", "d1"])
  assert.equal(r2.specs.length, 0)
  assert.equal(r2.run.reused, 4)

  // Third call edited: a and b reused, c and every call after it (d) run again.
  const r3 = runWith((spec) => `${spec.label}3`, { cache })
  assert.deepEqual(await r3.run.workflow({ scriptPath: body("THREE") }, undefined), ["a1", "b1", "c3", "d3"])
  assert.deepEqual(r3.specs.map((x) => x.label), ["c", "d"])
  assert.ok(r3.journal.some((j) => (j as { cached?: boolean; label: string }).cached && (j as { label: string }).label === "b"))

  // A failed call (null) is never reused.
  const failed = newRunId()
  writeFileSync(journalPath(dir, failed), [JSON.stringify({ kind: "done", index: 0, key: callKey("one", { label: "a", phase: "" }), result: null }), "not json", ""].join("\n"))
  assert.equal(readCache(dir, failed).size, 0)
  assert.throws(() => readCache(dir, "wf_nothere1"), /no journal/)
  assert.throws(() => readCache(dir, "../x"), /not a run id/)
})

test("stop: an aborted run interrupts its live agents, skips the nudge, and its next agent() throws", async () => {
  const results = new Results()
  const controller = new AbortController()
  const interrupted: string[] = []
  let n = 0
  const hst: Host = {
    async create() { return `s${++n}` },
    async send(sid) { if (sid === "s1") { controller.abort(); await new Promise((r) => setTimeout(r, 1)) } },
    async finalText() { return "" },
    async interrupt(sid) { interrupted.push(sid) },
  }
  const p = scriptFile(`
    const a = await agent('x', { schema: { type: 'object' }, label: 'a' })
    let e = ''; try { await agent('y') } catch (x) { e = x.message }
    return { a, e }`)
  const out = await new Run({ host: hst, results, kitDir: KIT_DIR, projectDir: "/repo", signal: controller.signal }).workflow({ scriptPath: p }, undefined)
  assert.deepEqual(out, { a: null, e: "workflow aborted" })
  assert.deepEqual(interrupted, ["s1"])
  assert.equal(n, 1)
})

test("notification: Claude Code's task-notification shape, the result as JSON or the error", () => {
  const ok = notification({ runId: "wf_abc123", workflow: "cctoolkit:run-merge", status: "completed", result: { state: "written" }, journal: "/j.jsonl", cached: 2 })
  assert.match(ok, /^<task-notification>\n<task-id>wf_abc123<\/task-id>\n<status>completed<\/status>/)
  assert.match(ok, /2 agent results reused/)
  assert.match(ok, /<result>\n\{\n {2}"state": "written"\n\}\n<\/result>/)
  assert.match(notification({ runId: "wf_abc123", workflow: "w", status: "failed", error: "boom", journal: "/j" }), /<error>boom<\/error>/)
})
