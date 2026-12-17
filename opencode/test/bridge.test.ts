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
