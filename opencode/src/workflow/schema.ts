// The JSON Schema subset the kit's workflow scripts write (workflows/*.js: obj/arr/str/int/bool helpers, enum):
// what `workflow_result` checks a structured output against, as Claude Code's StructuredOutput does. Pure.

export type JsonSchema = {
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: unknown[]
  additionalProperties?: boolean | JsonSchema
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  [k: string]: unknown
}

const typeOf = (v: unknown): string => {
  if (v === null) return "null"
  if (Array.isArray(v)) return "array"
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number"
  return typeof v
}

const fits = (want: string, got: string) => want === got || (want === "number" && got === "integer")

/** The first violation of `v` against `schema`, as one line naming its path; null when it conforms. */
export const violation = (schema: JsonSchema, v: unknown, path = "$"): string | null => {
  if (!schema || typeof schema !== "object") return null
  for (const alt of ["anyOf", "oneOf"] as const) {
    const alts = schema[alt]
    if (Array.isArray(alts) && alts.length && alts.every((s) => violation(s, v, path))) return `${path} matches none of its ${alt} schemas`
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const got = typeOf(v)
    if (!types.some((t) => fits(t, got))) return `${path} must be ${types.join(" or ")}, got ${got}`
  }
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) return `${path} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`
  if (typeOf(v) === "object") {
    const o = v as Record<string, unknown>
    for (const k of schema.required ?? []) if (!(k in o)) return `${path}.${k} is required`
    const props = schema.properties ?? {}
    for (const [k, sub] of Object.entries(props)) if (k in o) {
      const e = violation(sub, o[k], `${path}.${k}`)
      if (e) return e
    }
    if (schema.additionalProperties === false) for (const k of Object.keys(o)) if (!(k in props)) return `${path}.${k} is not allowed`
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      for (const k of Object.keys(o)) if (!(k in props)) {
        const e = violation(schema.additionalProperties, o[k], `${path}.${k}`)
        if (e) return e
      }
    }
  }
  if (Array.isArray(v) && schema.items) {
    for (const [i, x] of v.entries()) {
      const e = violation(schema.items, x, `${path}[${i}]`)
      if (e) return e
    }
  }
  return null
}

/** A schema agent() accepts, as Claude Code requires: an object at the root, `required` ⊆ `properties`. */
export const schemaError = (schema: unknown): string | null => {
  if (!schema || typeof schema !== "object") return "schema must be an object"
  const s = schema as JsonSchema
  if (s.type !== "object") return "schema root must be {type: 'object'}"
  const props = Object.keys(s.properties ?? {})
  const extra = (s.required ?? []).filter((k) => !props.includes(k))
  return extra.length ? `schema requires ${extra.join(", ")}, absent from its properties` : null
}
