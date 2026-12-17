// opencode-parity — what the OpenCode adapter must cover of the kit, checked before a release.
// Maintainer tool, run by dev/release-check.sh and CI: `node dev/opencode-parity.ts`.
//
//   FAIL  an event of hooks/hooks.json that opencode/harness.json § events does not place
//   FAIL  a matcher of hooks/hooks.json (each `|` alternative) no tool of § tools stands for
//   FAIL  a name a workflows/*.js script uses and neither defines nor finds in JavaScript:
//         a Workflow API global the runner does not give (src/workflow/script.ts GLOBALS)
//   FAIL  a field of Claude Code's Workflow tool input, or its TaskStop, absent from § tools
//         and not declared `unsupported` there
// Exit 1 on any FAIL. Needs `npm install` in opencode/ (TypeScript reads the scripts).
import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { HookTable } from "../opencode/src/bridge/hooks.ts"
import { GLOBALS, parseScript } from "../opencode/src/workflow/script.ts"

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..")
const harness = JSON.parse(readFileSync(join(KIT, "opencode", "harness.json"), "utf8")) as {
  tools: Record<string, { claude: string; input: Record<string, string>; unsupported?: Record<string, string> }>
  events: Record<string, string>
}

// Claude Code's Workflow tool input (CLI 2.1.304), title and description aside: display only.
const WORKFLOW_INPUT = ["script", "scriptPath", "name", "args", "resumeFromRunId"]
// Claude Code tools the kit's workflow skills rely on beside Workflow.
const WORKFLOW_TOOLS = ["TaskStop"]

const fails: string[] = []

// hooks.json ↔ § events, § tools.
const claudeTools = new Set(Object.values(harness.tools).flatMap((t) => t.claude.split("|")))
for (const [event, matchers] of Object.entries(HookTable.load(KIT).events())) {
  if (!harness.events[event]) fails.push(`hooks.json event ${event}: not in opencode/harness.json § events`)
  for (const m of matchers) {
    for (const name of m.split("|").filter((n) => n && n !== "*")) {
      if (!claudeTools.has(name)) fails.push(`hooks.json ${event} matcher ${name}: no tool of opencode/harness.json § tools stands for it`)
    }
  }
}

// Workflow API ↔ runner: each script type-checked as a function body of the GLOBALS.
const require = createRequire(join(KIT, "opencode", "package.json"))
let ts: typeof import("typescript")
try {
  ts = require("typescript")
} catch {
  console.log("FAIL  opencode-parity: typescript missing — npm install in opencode/")
  process.exit(2)
}
const dir = join(KIT, "workflows")
const files = readdirSync(dir).filter((f) => f.endsWith(".js")).sort()
const sources = new Map<string, string>()
const prelude = GLOBALS.map((g) => `declare const ${g}: any`).join("\n")
for (const f of files) {
  const s = parseScript(readFileSync(join(dir, f), "utf8"), join(dir, f))
  sources.set(f.replace(/\.js$/, ".ts"), `${prelude}\nexport {}\nasync function __body() {\n${s.body}\n}\n`)
}
const options: import("typescript").CompilerOptions = {
  target: ts.ScriptTarget.ES2022, lib: ["lib.es2023.d.ts"], noEmit: true, strict: false, noImplicitAny: false, types: [],
}
const host = ts.createCompilerHost(options)
const getSourceFile = host.getSourceFile.bind(host)
host.getSourceFile = (name, lang) =>
  sources.has(name) ? ts.createSourceFile(name, sources.get(name)!, lang) : getSourceFile(name, lang)
host.fileExists = ((exists) => (name: string) => sources.has(name) || exists(name))(host.fileExists.bind(host))
const program = ts.createProgram([...sources.keys()], options, host)
// Cannot find name, … Did you mean, … a Node global (require, process): unknown to the runner.
const UNKNOWN = new Set([2304, 2552, 2580, 2591])
for (const d of ts.getPreEmitDiagnostics(program)) {
  if (!UNKNOWN.has(d.code) || !d.file) continue
  const name = d.file.text.slice(d.start!, d.start! + d.length!)
  fails.push(`workflows/${d.file.fileName.replace(/\.ts$/, ".js")}: ${name} — not a Workflow API global the runner gives (opencode/src/workflow/script.ts GLOBALS)`)
}

// Claude's Workflow tool and TaskStop ↔ § tools.
const workflow = Object.values(harness.tools).find((t) => t.claude === "Workflow")
if (!workflow) fails.push("Workflow: no tool of opencode/harness.json § tools stands for it")
else {
  for (const field of WORKFLOW_INPUT) {
    if (!(field in workflow.input) && !(field in (workflow.unsupported ?? {}))) {
      fails.push(`Workflow input ${field}: not in opencode/harness.json § tools workflow (input, or unsupported with its reason)`)
    }
  }
}
for (const name of WORKFLOW_TOOLS) {
  if (!claudeTools.has(name)) fails.push(`${name}: no tool of opencode/harness.json § tools stands for it`)
}

for (const f of [...new Set(fails)]) console.log(`FAIL  opencode-parity: ${f}`)
if (!fails.length) console.log(`OK    opencode-parity: hooks.json, ${files.length} workflows, Workflow input`)
process.exit(fails.length ? 1 : 0)
