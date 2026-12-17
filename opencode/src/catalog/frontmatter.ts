// The frontmatter of a kit skill or agent file: the subset of YAML they use — `key: scalar` (quoted or not)
// and `key:` followed by `  - item` lines. Pure: no I/O.

export type Front = Record<string, string | string[]>

export interface Parsed {
  front: Front
  body: string
}

const unquote = (v: string) => {
  const t = v.trim()
  if (t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'")))) {
    return t[0] === '"' ? t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\") : t.slice(1, -1).replace(/''/g, "'")
  }
  return t
}

export const parse = (text: string): Parsed => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return { front: {}, body: text }
  const front: Front = {}
  let list: string | null = null
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (item && list) {
      ;(front[list] as string[]).push(unquote(item[1]))
      continue
    }
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (!kv) continue
    if (kv[2] === "") {
      front[kv[1]] = []
      list = kv[1]
    } else {
      front[kv[1]] = unquote(kv[2])
      list = null
    }
  }
  return { front, body: text.slice(m[0].length) }
}

export const str = (f: Front, k: string): string | undefined => (typeof f[k] === "string" ? (f[k] as string) : undefined)
export const list = (f: Front, k: string): string[] => (Array.isArray(f[k]) ? (f[k] as string[]) : [])
