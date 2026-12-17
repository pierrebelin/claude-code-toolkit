// Catalog: the kit's skills and agents as OpenCode loads them — frontmatter, vocabulary, permissions, models.
// Run: npm test (node --test, type stripping).
import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { KIT_DIR, loadHarness } from "../src/bridge/harness.ts"
import { commandText, lexicon, loadAgents, loadRepoSkills, loadSkills, loadWorkflowSkills, permissions } from "../src/catalog/catalog.ts"
import { parse } from "../src/catalog/frontmatter.ts"
import { configModels, resolveModels, subagentModel } from "../src/catalog/models.ts"
import { glossary, translate, untranslated } from "../src/catalog/vocabulary.ts"

const h = loadHarness()
const lx = lexicon(h)
const body = (text: string) => text.slice(glossary(lx).length)

test("frontmatter: quoted scalars, lists, body after the closing line", () => {
  const p = parse('---\nname: x\ndescription: "Say \\"hi\\": now"\ntools:\n  - Read\n  - Bash\nmodel: sonnet\n---\n# Body\n')
  assert.deepEqual(p.front, { name: "x", description: 'Say "hi": now', tools: ["Read", "Bash"], model: "sonnet" })
  assert.equal(p.body, "# Body\n")
})

test("vocabulary: tool names where they name the tool, verbs left alone", () => {
  const src = [
    "Ambiguous → AskUserQuestion. Via **AskUserQuestion**: one call.",
    "`Agent` with `subagent_type: cctoolkit:adversarial-reviewer`, one `Explore` subagent, `run_in_background: true`.",
    "One `Agent`, `subagent_type: Explore`, `model: sonnet`.",
    "Skill `cctoolkit:quiz`. Edit with the Edit tool; a Bash call; `Read` of the spec.",
    "Read what the mode names. Write `x.md`. ## 3. Write `.claude/kit.config.json`",
  ].join("\n")
  assert.equal(
    translate(src, lx),
    [
      "Ambiguous → `question`. Via `question`: one call.",
      "`subagent` with `agent: cctoolkit:adversarial-reviewer`, one `explore` subagent, `background: true`.",
      "One `subagent`, `agent: explore`, `model: sonnet`.",
      "`skill` `cctoolkit:quiz`. Edit with the `edit` tool; a `shell` call; `read` of the spec.",
      "Read what the mode names. Write `x.md`. ## 3. Write `.claude/kit.config.json`",
    ].join("\n"),
  )
  assert.deepEqual(untranslated(translate(src, lx), lx), [])
  assert.deepEqual(untranslated(src, lx).slice(0, 3), ["run_in_background", "subagent_type", "subagent_type"])
})

test("every kit skill and agent: no Claude tool, agent or field name left in the loaded text", () => {
  const all = [...loadSkills(KIT_DIR, lx), ...loadWorkflowSkills(KIT_DIR, lx)].map((s) => [s.id, s.content]).concat(loadAgents(KIT_DIR, lx, {}).map((a) => [a.id, a.system]))
  assert.ok(all.length >= 21)
  for (const [id, text] of all) {
    assert.ok(text.startsWith(glossary(lx)), id)
    assert.deepEqual(untranslated(body(text), lx), [], id)
  }
})

test("the preset's test skills, as kit-init copies them into a repo: bare names, translated", () => {
  const presets = join(KIT_DIR, "presets")
  for (const preset of readdirSync(presets)) {
    if (!existsSync(join(presets, preset, "skills"))) continue
    const repo = mkdtempSync(join(tmpdir(), "cct-repo-"))
    mkdirSync(join(repo, ".claude"))
    cpSync(join(presets, preset, "skills"), join(repo, ".claude", "skills"), { recursive: true })
    const skills = loadRepoSkills(repo, lx)
    assert.ok(skills.length > 0, preset)
    for (const s of skills) {
      assert.ok(!s.id.includes(":") && s.id === s.name, s.id)
      assert.deepEqual(untranslated(body(s.content), lx), [], `${preset} ${s.id}`)
    }
  }
  assert.deepEqual(loadRepoSkills(mkdtempSync(join(tmpdir(), "cct-empty-")), lx), [])
})

test("skills: cctoolkit:<name>, autoinvoke off for disable-model-invocation, fork agent recorded", () => {
  const skills = loadSkills(KIT_DIR, lx)
  const by = Object.fromEntries(skills.map((s) => [s.id, s]))
  assert.equal(by["cctoolkit:ask"].name, "cctoolkit:ask")
  assert.equal(by["cctoolkit:ask"].autoinvoke, true)
  assert.equal(by["cctoolkit:kit-init"].autoinvoke, false)
  assert.equal(by["cctoolkit:verify-ddd-tdd"].forkAgent, "cctoolkit:ddd-tdd-auditor")
  assert.ok(by["cctoolkit:ask"].path.endsWith("skills/ask/SKILL.md"))
  assert.equal(commandText(by["cctoolkit:ask"], "  why? "), "/cctoolkit:ask why?")
  assert.equal(commandText(by["cctoolkit:kit-init"], ""), "/cctoolkit:kit-init")
})

test("agents: cctoolkit:<name>, maxTurns → steps, model alias → the mapped model, none when unmapped", () => {
  const a = Object.fromEntries(loadAgents(KIT_DIR, lx, { sonnet: "opencode/some-model" }).map((x) => [x.id, x]))
  assert.equal(a["cctoolkit:tdd-cycle"].steps, 60)
  assert.deepEqual(a["cctoolkit:tdd-cycle"].model, { providerID: "opencode", id: "some-model" })
  assert.equal(a["cctoolkit:adversarial-reviewer"].alias, "opus")
  assert.equal(a["cctoolkit:adversarial-reviewer"].model, undefined)
  assert.ok(a["cctoolkit:tdd-cycle"].tools.includes("Skill"))
})

test("permissions: OpenCode defaults, all denied, the agent's tools allowed (patch with Edit/Write, edit under write), .env asks, private paths denied last", () => {
  const base = [
    { action: "*", resource: "*", effect: "allow" as const },
    { action: "read", resource: "*.env", effect: "ask" as const },
  ]
  const ro = permissions(h, ["Read", "Glob", "Grep", "Bash"], base)
  assert.deepEqual(ro.slice(2), [
    { action: "*", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "shell", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "workflow_result", resource: "*", effect: "allow" },
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "external_directory", resource: "*", effect: "allow" },
    { action: "read", resource: ".opencode/cctoolkit/**", effect: "deny" },
    { action: "edit", resource: ".opencode/cctoolkit/**", effect: "deny" },
  ])
  const rw = permissions(h, ["Edit", "Skill"], base).map((p) => p.action)
  assert.ok(rw.includes("edit") && rw.includes("patch") && rw.includes("skill") && !rw.includes("write") && !rw.includes("external_directory"))
  const wo = permissions(h, ["Write"], base).filter((p) => p.effect === "allow" && p.resource === "*").map((p) => p.action)
  assert.deepEqual(wo.slice(1), ["write", "edit", "patch", "workflow_result"])
})

test("models: kit.config.json opencode.models over harness.json, subagent alias set or dropped", () => {
  assert.deepEqual(resolveModels({ ...h, models: { haiku: "a/h", sonnet: "", opus: "" } }, { sonnet: "b/s" }), { haiku: "a/h", sonnet: "b/s" })
  assert.deepEqual(subagentModel({ haiku: "a/h" }, "haiku"), { set: "a/h" })
  assert.deepEqual(subagentModel({}, "sonnet"), { drop: true })
  assert.deepEqual(subagentModel({}, "x/y"), {})
  assert.deepEqual(subagentModel({}, undefined), {})
})

test("models: the repo's kit.config.json read through lib/kit_config.py", () => {
  const repo = mkdtempSync(join(tmpdir(), "cct-models-"))
  mkdirSync(join(repo, ".claude"))
  writeFileSync(join(repo, ".claude", "kit.config.json"), JSON.stringify({ opencode: { models: { haiku: "opencode/mini", opus: "nope" } } }))
  assert.deepEqual(configModels(KIT_DIR, repo), { haiku: "opencode/mini" })
  assert.deepEqual(configModels(KIT_DIR, mkdtempSync(join(tmpdir(), "cct-none-"))), {})
})
