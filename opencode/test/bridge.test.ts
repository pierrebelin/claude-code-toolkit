// Hook bridge, tool calls: recorded OpenCode events → expected Claude payload; hook output → expected effect.
// Unit level runs the payload and decision mapping alone; the "kit hooks" block runs the real hooks/*.sh.
// Run: npm test (node --test, type stripping).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Bridge, HookDenied, type ToolEvent } from "../src/bridge/bridge.ts"
import { decide, merge } from "../src/bridge/decision.ts"
import { KIT_DIR, loadHarness } from "../src/bridge/harness.ts"
import { HookTable } from "../src/bridge/hooks.ts"
import { fromClaude, splitPatch, toClaude } from "../src/bridge/payload.ts"

const h = loadHarness()
const DIR = "/repo"

test("read: path → absolute file_path, offset and limit kept", () => {
  assert.deepEqual(toClaude(h, "read", { path: "src/a.cs", offset: 10, limit: 5 }, DIR), [
    { tool_name: "Read", tool_input: { file_path: "/repo/src/a.cs", offset: 10, limit: 5 } },
  ])
})

test("shell: background → run_in_background, workdir → cd prefix", () => {
  assert.deepEqual(toClaude(h, "shell", { command: "git status", background: true, workdir: "/repo/sub dir" }, DIR), [
    { tool_name: "Bash", tool_input: { command: "cd '/repo/sub dir' && git status", run_in_background: true } },
  ])
})

test("edit and write: OpenCode field names → Claude's", () => {
  assert.deepEqual(toClaude(h, "edit", { path: "a.ts", oldString: "x", newString: "y", replaceAll: true }, DIR)[0], {
    tool_name: "Edit", tool_input: { file_path: "/repo/a.ts", old_string: "x", new_string: "y", replace_all: true },
  })
  assert.deepEqual(toClaude(h, "write", { path: "/abs/b.ts", content: "c" }, DIR)[0], {
    tool_name: "Write", tool_input: { file_path: "/abs/b.ts", content: "c" },
  })
})

test("subagent: built-in agent → Claude subagent_type, kit agent kept", () => {
  assert.equal(toClaude(h, "subagent", { agent: "explore", description: "d", prompt: "p" }, DIR)[0].tool_input.subagent_type, "Explore")
  assert.equal(toClaude(h, "subagent", { agent: "general", description: "d", prompt: "p" }, DIR)[0].tool_input.subagent_type, "general-purpose")
  assert.deepEqual(toClaude(h, "subagent", { agent: "tdd-cycle", description: "d", prompt: "p", model: "x/y" }, DIR)[0], {
    tool_name: "Agent", tool_input: { subagent_type: "tdd-cycle", description: "d", prompt: "p", model: "x/y" },
  })
})

test("unmapped tool keeps its name and input", () => {
  assert.deepEqual(toClaude(h, "mcp_x", { a: 1 }, DIR), [{ tool_name: "mcp_x", tool_input: { a: 1 } }])
})

test("patch: one Claude call per file — Add → Write, Update → Edit, Delete → Edit, Move → also Write", () => {
  const text = [
    "*** Begin Patch",
    "*** Add File: src/New.cs",
    "+class New {}",
    "+// end",
    "*** Update File: src/Old.cs",
    "@@ class Old",
    " keep",
    "-gone",
    "+came",
    "*** Delete File: src/Dead.cs",
    "*** Update File: src/A.cs",
    "*** Move to: src/B.cs",
    "@@",
    "-a",
    "+b",
    "*** End Patch",
  ].join("\n")
  assert.deepEqual(splitPatch(text, DIR), [
    { tool_name: "Write", tool_input: { file_path: "/repo/src/New.cs", content: "class New {}\n// end" } },
    { tool_name: "Edit", tool_input: { file_path: "/repo/src/Old.cs", old_string: "keep\ngone", new_string: "keep\ncame" } },
    { tool_name: "Edit", tool_input: { file_path: "/repo/src/Dead.cs", old_string: "", new_string: "" } },
    { tool_name: "Edit", tool_input: { file_path: "/repo/src/A.cs", old_string: "a", new_string: "b" } },
    { tool_name: "Write", tool_input: { file_path: "/repo/src/B.cs", content: "b" } },
  ])
})

test("updatedInput back to OpenCode: changed fields only, workdir prefix stripped or workdir dropped", () => {
  const input = { command: "git status", workdir: "/w" }
  const sent = toClaude(h, "shell", input, DIR)[0].tool_input
  assert.deepEqual(fromClaude(h, "shell", input, sent, { command: "cd /w && rtk git status" }), { command: "rtk git status", workdir: "/w" })
  assert.deepEqual(fromClaude(h, "shell", input, sent, { command: "rtk git -C /w status" }), { command: "rtk git -C /w status" })
  const sub = { agent: "explore", description: "d", prompt: "p", model: "x/y" }
  const sentSub = toClaude(h, "subagent", sub, DIR)[0].tool_input
  assert.deepEqual(fromClaude(h, "subagent", sub, sentSub, { ...sentSub, prompt: "p+contract" }), { ...sub, prompt: "p+contract" })
  const read = { path: "a.cs" }
  assert.deepEqual(fromClaude(h, "read", read, toClaude(h, "read", read, DIR)[0].tool_input, { file_path: "/repo/a.cs", limit: 50 }), { path: "a.cs", limit: 50 })
  assert.equal(fromClaude(h, "patch", { patchText: "" }, {}, {}), null)
})

test("decide: Claude Code's exit and JSON contract", () => {
  const deny = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no"}}'
  assert.deepEqual(decide({ status: 0, stdout: deny, stderr: "" }, "PreToolUse"), { permission: "deny", reason: "no" })
  assert.deepEqual(decide({ status: 2, stdout: "", stderr: "stop\n" }, "PreToolUse"), { permission: "deny", reason: "stop" })
  assert.deepEqual(decide({ status: 1, stdout: deny, stderr: "boom" }, "PreToolUse"), {})
  assert.deepEqual(decide({ status: 0, stdout: "", stderr: "" }, "PreToolUse"), {})
  assert.deepEqual(decide({ status: 0, stdout: "plain", stderr: "" }, "PreToolUse"), {})
  assert.deepEqual(decide({ status: 0, stdout: "plain", stderr: "" }, "SessionStart"), { context: "plain" })
  assert.deepEqual(
    decide({ status: 0, stdout: '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"note","updatedInput":{"command":"x"}}}', stderr: "" }, "PreToolUse"),
    { updatedInput: { command: "x" }, context: "note" },
  )
  assert.deepEqual(decide({ status: 0, stdout: '{"decision":"block","reason":"fix it"}', stderr: "" }, "PostToolUse"), { context: "fix it" })
  assert.deepEqual(decide({ status: 0, stdout: '{"decision":"block","reason":"r"}', stderr: "" }, "PreToolUse"), { permission: "deny", reason: "r" })
})

test("merge: deny over ask over allow, last updatedInput, every context", () => {
  assert.deepEqual(
    merge([{ permission: "allow", updatedInput: { a: 1 }, context: "c1" }, { permission: "deny", reason: "d" }, { permission: "ask", reason: "q", context: "c2" }]),
    { permission: "deny", reason: "d", updatedInput: { a: 1 }, context: "c1\nc2" },
  )
})

test("hooks.json: matchers are whole-name regexes", () => {
  const t = HookTable.load(KIT_DIR)
  assert.equal(t.select("PreToolUse", "Edit").length, 1)
  assert.equal(t.select("PreToolUse", "Write").length, 1)
  assert.equal(t.select("PreToolUse", "NotebookEdit").length, 0)
  assert.equal(t.select("PreToolUse", "Bash").length, 1)
  assert.equal(t.select("PreToolUse", "Glob").length, 0)
  assert.equal(t.select("SessionStart", "").length, 3)
})

// --- The kit's own hooks, unchanged, through the bridge ------------------------------------------------------

const repo = () => {
  const dir = mkdtempSync(join(tmpdir(), "cctoolkit-bridge-"))
  mkdirSync(join(dir, "src"))
  writeFileSync(join(dir, "src", "big.cs"), Array.from({ length: 2000 }, (_, i) => `var x${i} = Compute(${i}, "some padding text");`).join("\n"))
  writeFileSync(join(dir, "src", "small.cs"), "class Small {}\n")
  return dir
}

const bridgeOn = (dir: string, parents: Record<string, string> = {}, asked: string[] = []) =>
  new Bridge({
    harness: h,
    hooks: HookTable.load(KIT_DIR),
    env: { pluginRoot: KIT_DIR, projectDir: dir },
    parentOf: async (s) => parents[s] ?? null,
    ask: async (_e, r) => { asked.push(r) },
  })

let n = 0
const denied = (re: RegExp) => (e: Error) => e instanceof HookDenied && re.test(e.message)

const ev = (tool: string, input: object, sessionID = "ses_main", agent = "build"): ToolEvent => ({ tool, input, sessionID, agent, id: `call_${++n}` })

test("identity: main session has no agent fields; a subagent gets the root session_id, agent_id, agent_type", async () => {
  const b = bridgeOn("/x", { ses_child: "ses_mid", ses_mid: "ses_root" })
  assert.deepEqual(await b.identity("ses_root", "build"), { session_id: "ses_root" })
  assert.deepEqual(await b.identity("ses_child", "explore"), { session_id: "ses_root", agent_id: "ses_child", agent_type: "Explore" })
})

test("read-bounds: unbounded read of a big file denied, the same read again forced, bounded read passes", async () => {
  const dir = repo()
  const b = bridgeOn(dir)
  const sid = `ses_rb${Date.now()}`
  await assert.rejects(b.before(ev("read", { path: "src/big.cs" }, sid)), (e: Error) => e instanceof HookDenied && /^Unbounded Read on /.test(e.message))
  await b.before(ev("read", { path: "src/big.cs" }, sid))
  await b.before(ev("read", { path: "src/big.cs", offset: 1, limit: 20 }, sid))
  await b.before(ev("read", { path: "src/small.cs" }, sid))
})

test("bash-dispatch: guard-git denies a mutation, in the main session and in a subagent", async () => {
  const dir = repo()
  const b = bridgeOn(dir, { ses_sub: "ses_main" })
  await assert.rejects(b.before(ev("shell", { command: "git commit -m x" })), denied(/^git commit blocked/))
  await assert.rejects(b.before(ev("shell", { command: "git push" }, "ses_sub", "general")), denied(/^git push blocked/))
})

test("explore-guard: no model denied; with one, the report contract appended to the prompt", async () => {
  const dir = repo()
  const b = bridgeOn(dir)
  await assert.rejects(b.before(ev("subagent", { agent: "explore", description: "find x", prompt: "find x" })), denied(/^Explore blocked: pass an explicit model/))
  const input = { agent: "explore", description: "find x", prompt: "find x", model: "p/m" }
  const e = ev("subagent", input)
  await b.before(e)
  assert.match(String((e.input as typeof input).prompt), /^find x\n--- Report contract \(explore-guard\) ---/)
  assert.equal((e.input as typeof input).agent, "explore")
})

test("subagent model: explore-guard judges the alias, OpenCode gets its model — or none, the alias unmapped", async () => {
  const dir = repo()
  const b = new Bridge({ harness: h, hooks: HookTable.load(KIT_DIR), env: { pluginRoot: KIT_DIR, projectDir: dir }, parentOf: async () => null, ask: async () => {}, models: { haiku: "opencode/mini" } })
  const mapped = ev("subagent", { agent: "explore", description: "d", prompt: "p", model: "haiku" })
  await b.before(mapped)
  assert.equal((mapped.input as { model?: string }).model, "opencode/mini")
  const unmapped = ev("subagent", { agent: "explore", description: "d", prompt: "p", model: "sonnet" })
  await b.before(unmapped)
  assert.equal("model" in (unmapped.input as object), false)
  const custom = ev("subagent", { agent: "cctoolkit:security-reviewer", description: "d", prompt: "p" })
  await b.before(custom) // its agent file pins `model:`: explore-guard lets it through without one
})

test("PreToolUse context reaches the model with the tool result", async () => {
  const b = bridgeOn("/x")
  const e = ev("read", { path: "a" })
  ;(b as unknown as { pending: Map<string, string[]> }).pending.set(e.id, ["note"])
  const after = { ...e, status: "completed" as const, result: { content: "body" } }
  await b.after(after)
  assert.equal(after.result.content, "body\n\n<system-reminder>\nnote\n</system-reminder>")
  const failed = ev("read", { path: "a" }, "ses_q")
  ;(b as unknown as { pending: Map<string, string[]> }).pending.set(failed.id, ["late"])
  await b.after({ ...failed, status: "error" })
  assert.deepEqual(b.drain("ses_q"), ["<system-reminder>\nlate\n</system-reminder>"])
  assert.deepEqual(b.drain("ses_q"), [])
})

// --- Lifecycle: transcript_path, SessionStart, SubagentStart, InstructionsLoaded, PostToolUse -------------

import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, existsSync, readFileSync, realpathSync } from "node:fs"
import { Transcripts, toLines } from "../src/bridge/transcript.ts"

/** The fixture repo (clean-architecture, product Acme) as a fresh git repo. */
const fixture = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cctoolkit-fx-")))
  cpSync(join(import.meta.dirname, "fixture"), dir, { recursive: true })
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=f", "-c", "user.email=f@example.invalid", ...a])
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "fixture")
  return dir
}

const lifecycleBridge = (dir: string, parents: Record<string, string> = {}) =>
  new Bridge({
    harness: h,
    hooks: HookTable.load(KIT_DIR),
    env: { pluginRoot: KIT_DIR, projectDir: dir },
    parentOf: async (s) => parents[s] ?? null,
    ask: async () => {},
    transcripts: new Transcripts(join(dir, ".opencode", "cctoolkit", "transcripts"), h),
    envDir: join(dir, ".opencode", "cctoolkit", "env"),
  })

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
const ctxEv = (sessionID: string, agent: string, messages: object[], keys: string[] = []) => ({
  sessionID, agent, messages: messages as never,
  system: [{ type: "text", metadata: { experimental: { instructions: [
    { key: "core/date", text: "Today is…" },
    { key: "core/instructions", text: keys.map((k) => `Instructions from: ${k}\n# body\n`).join("\n") },
  ] } } }],
})

test("toLines: user text, assistant text and tool_use under Claude's names, tool results left out", () => {
  const lines = toLines(h, [
    user("do x"),
    { role: "assistant", id: "m1", content: [{ type: "text", text: "ok" }, { type: "tool-call", id: "c1", name: "shell", input: { command: "ls" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "c1" }] },
  ] as never, false)
  assert.deepEqual(lines, [
    { type: "user", isSidechain: false, message: { role: "user", content: [{ type: "text", text: "do x" }] } },
    { type: "assistant", isSidechain: false, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "ok" }, { type: "tool_use", id: "c1", name: "Bash", input: { command: "ls" } }] } },
  ])
})

test("transcript: written at each request and each call; batching-nudge reads it; prompt_of reads a subagent's", async () => {
  const dir = fixture()
  const b = lifecycleBridge(dir, { ses_kid: "ses_top" })
  const turns = Array.from({ length: 6 }, (_, i) => ({ role: "assistant", id: `m${i}`, content: [{ type: "tool-call", id: `c${i}`, name: "read", input: { path: "x" } }] }))
  await b.context(ctxEv("ses_top", "build", [user("go"), ...turns.slice(0, 5)]))
  const e = { ...ev("glob", { pattern: "*" }, "ses_top"), messageID: "m5" }
  await b.before(e)
  const path = join(dir, ".opencode", "cctoolkit", "transcripts", "ses_top.jsonl")
  const lines = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  assert.equal(lines.length, 7)
  assert.deepEqual(lines[6].message.content, [{ type: "tool_use", id: e.id, name: "Glob", input: { pattern: "*" } }])
  const nudge = spawnSync("bash", [join(KIT_DIR, "lib", "batching-nudge.sh")], {
    env: { ...process.env, HOOK_TRANSCRIPT_PATH: path, HOOK_SESSION_ID: `ses_top_${Date.now()}`, CLAUDE_BATCHING_SAMPLE: "1" }, encoding: "utf8",
  })
  assert.match(nudge.stdout, /^Batching: the last 6 tool-carrying turns each held a single call/)

  await b.context(ctxEv("ses_kid", "tdd-cycle", [user("Workflow run-lot, batch F1. Do it. Run work file: /w/run.md.")]))
  const prompt = spawnSync("python3", ["-c", "import sys; sys.path.insert(0, sys.argv[1]); import tdd_scope; print(tdd_scope.prompt_of(sys.argv[2], 'ses_kid'))", join(KIT_DIR, "lib"), path], { encoding: "utf8" })
  assert.equal(prompt.stdout.trim(), "Workflow run-lot, batch F1. Do it. Run work file: /w/run.md.")
})

test("SessionStart once per root session, with CLAUDE_ENV_FILE; its output stands in every request; shell calls source the env file", async () => {
  const dir = fixture()
  const ran: Array<{ command: string; payload: Record<string, unknown>; envFile?: string }> = []
  const b = new Bridge({
    harness: h, hooks: HookTable.load(KIT_DIR), env: { pluginRoot: KIT_DIR, projectDir: dir }, parentOf: async () => null, ask: async () => {},
    transcripts: new Transcripts(join(dir, "t"), h), envDir: join(dir, "env"),
    run: async (command, payload, env) => {
      ran.push({ command, payload: payload as Record<string, unknown>, envFile: env.envFile })
      if (/windows-env/.test(command) && env.envFile) writeFileSync(env.envFile, "export KIT_X=1\n")
      return { status: 0, stdout: /doctor/.test(command) ? "doctor: 1 warning" : "", stderr: "" }
    },
  })
  assert.deepEqual(await b.context(ctxEv("ses_s", "build", [user("hi")])), ["<system-reminder>\ndoctor: 1 warning\n</system-reminder>"])
  assert.equal(ran.length, 3)
  assert.deepEqual(ran[0].payload, { session_id: "ses_s", transcript_path: join(dir, "t", "ses_s.jsonl"), cwd: dir, source: "startup", hook_event_name: "SessionStart" })
  assert.ok(ran.every((r) => r.envFile === join(dir, "env", "ses_s.sh")))
  assert.deepEqual(await b.context(ctxEv("ses_s", "build", [user("hi")])), ["<system-reminder>\ndoctor: 1 warning\n</system-reminder>"])
  assert.equal(ran.length, 3)
  const e = ev("shell", { command: "ls" }, "ses_s")
  await b.before(e)
  assert.equal((e.input as { command: string }).command, `. ${join(dir, "env", "ses_s.sh")} 2>/dev/null; ls`)
})

test("the kit's SessionStart hooks, InstructionsLoaded → context-log, SubagentStart → tdd-scope snapshot, PostToolUse → rule-sheet reminder", async () => {
  const dir = fixture()
  const b = lifecycleBridge(dir, { ses_tdd: "ses_root2" })
  await b.context(ctxEv("ses_root2", "build", [user("hi")], [join(dir, "AGENTS.md"), "/home/u/.claude/CLAUDE.md", join(dir, "AGENTS.md")]))
  const log = readFileSync(join(dir, ".claude", "context-log.tsv"), "utf8").trim().split("\n")
  assert.equal(log.length, 2)
  assert.match(log[0], new RegExp(`\\tsession_start\\t\\d+\\t\\d+\\t${dir}/AGENTS.md\\tses_root\\t$`))

  await b.context(ctxEv("ses_tdd", "tdd-cycle", [user("cycle")]))
  const rec = spawnSync("python3", ["-c", "import sys; sys.path.insert(0, sys.argv[1]); import tdd_scope; r = tdd_scope.load_record('ses_tdd'); print(r and r['type'], r and r['phase'])", join(KIT_DIR, "lib")], { encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir } })
  assert.equal(rec.stdout.trim(), "tdd-cycle red")

  const uc = "src/Acme.Application/Catalog/Products/RestoreProduct/RestoreProductHandler.cs"
  mkdirSync(join(dir, uc, ".."), { recursive: true })
  writeFileSync(join(dir, uc), "public sealed class RestoreProductHandler {}\n")
  const after = { ...ev("write", { path: uc, content: "public sealed class RestoreProductHandler {}\n" }, "ses_root2"), status: "completed" as const, result: { content: "Wrote file" } }
  await b.after(after)
  assert.match(String(after.result.content), /^Wrote file\n\n<system-reminder>\nReminder: no CLAUDE\.md in Catalog\/Products\/RestoreProduct — create one/)
})

test("§ private: a call on the bridge's state refused before any hook, whatever the agent; other paths untouched", async () => {
  const { privateHit } = await import("../src/bridge/bridge.ts")
  const at = (tool: string, input: Record<string, unknown>) => privateHit(h, toClaude(h, tool, input, DIR), DIR)
  assert.equal(at("read", { path: ".opencode/cctoolkit/debug.jsonl" }), ".opencode/cctoolkit/debug.jsonl")
  assert.equal(at("read", { path: "/repo/.opencode/cctoolkit/transcripts/s.jsonl" }), ".opencode/cctoolkit/transcripts/s.jsonl")
  assert.equal(at("grep", { pattern: "x", path: ".opencode/cctoolkit" }), ".opencode/cctoolkit")
  assert.equal(at("write", { path: ".opencode/cctoolkit/env/s.sh", content: "" }), ".opencode/cctoolkit/env/s.sh")
  assert.equal(at("read", { path: ".opencode/opencode.json" }), null)
  assert.equal(at("grep", { pattern: "x", path: "." }), null)
  assert.equal(at("read", { path: "/elsewhere/.opencode/cctoolkit/x" }), null)
  assert.equal(at("shell", { command: "cd /repo/.opencode/cctoolkit/transcripts && head -c 1500 s.jsonl" }), ".opencode/cctoolkit")
  assert.equal(at("shell", { command: "ls .opencode/" }), null)
  let ran = 0
  const b = new Bridge({ harness: h, hooks: HookTable.load(KIT_DIR), env: { pluginRoot: KIT_DIR, projectDir: DIR }, parentOf: async () => null, ask: async () => {}, run: async () => { ran++; return { status: 0, stdout: "", stderr: "" } } })
  await assert.rejects(b.before({ tool: "read", sessionID: "s", agent: "build", id: "c1", input: { path: ".opencode/cctoolkit/debug.jsonl" } }), (e: Error) => e instanceof HookDenied && /^Permission denied: \.opencode\/cctoolkit\/debug\.jsonl is private/.test(e.message))
  assert.equal(ran, 0)
})
