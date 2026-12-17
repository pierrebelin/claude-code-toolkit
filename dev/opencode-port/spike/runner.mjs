// Spike: a Workflow-like shim (agent / parallel / phase) on the embedded OpenCode SDK,
// with schema-checked structured output through a plugin tool.
import { OpenCode } from "@opencode/client"


const t0 = Date.now()
const oc = OpenCode.make({ baseUrl: process.env.OC_URL, headers: { Authorization: "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_PASSWORD).toString("base64") } })
const sessions = oc.session
const model = { providerID: "opencode-go", id: "deepseek-v4.1-flash" }
const directory = process.cwd()

async function agent(prompt, { label, agent: agentID = "tdd-cycle", schema } = {}) {
  const s = await sessions.create({ agent: agentID, model, location: { directory }, title: `wf:${label}`, metadata: schema ? { workflowSchema: schema } : undefined })
  const id = s.id ?? s.data?.id
  let text = prompt
  if (schema) {
    await sessions.update({ sessionID: id, metadata: { workflowSchema: schema } })
    text += `\n\nWhen done, call the workflow_result tool with {"result": <object>} where <object> matches this JSON schema:\n${JSON.stringify(schema)}`
  }
  await sessions.prompt({ sessionID: id, text })
  await oc.experimental.session.wait({ sessionID: id })
  const got = async () => (await sessions.get({ sessionID: id }))?.metadata?.workflowResult
  if (schema && !(await got())) {          // one nudge, like a StructuredOutput retry
    await sessions.prompt({ sessionID: id, text: "You have not called workflow_result with a valid result yet. Do it now." })
    await oc.experimental.session.wait({ sessionID: id })
  }
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${label} done (${id})`)
  if (schema && !(await got())) { const msgs = await sessions.context({ sessionID: id }); console.log(JSON.stringify(msgs).slice(0, 3000)) }
  if (schema) { const v = await got(); if (!v) throw new Error(`${label}: no valid structured result`); return v }
  return null
}
const parallel = (fns) => Promise.all(fns.map((f) => f()))

const schema = {
  type: "object",
  properties: { verdict: { type: "string", enum: ["PASS", "FAIL"] }, files: { type: "array", items: { type: "string" } }, blocked: { type: "array", items: { type: "string" } } },
  required: ["verdict", "files", "blocked"], additionalProperties: false,
}
const out = await parallel([
  () => agent("List the files under src/Catalog with the glob tool, then try to read each one. verdict PASS if every read succeeded, FAIL otherwise; files = files found; blocked = files whose read was refused.", { label: "scan-catalog", schema }),
  () => agent("Read tests/Product.test.ts. verdict PASS if it contains at least one real test, FAIL otherwise; files = files read; blocked = [].", { label: "check-tests", schema }),
])
console.log(JSON.stringify(out, null, 2))
