// The text of a frozen plan page (`cctoolkit plan-review --out`), drawn by its own script on a DOM reduced to what it calls.
// Usage: node plan-page-text.js <page.html> [<batch>[/<tab>]]   tabs: beh, oth, chk, live; every fold opened.
const fs = require('fs')
const html = fs.readFileSync(process.argv[2], 'utf8')
class Node {
  constructor(tag) { Object.assign(this, { tag, childNodes: [], dataset: {}, style: {}, attrs: {}, _text: '' }) }
  append(...kids) { this.childNodes.push(...kids) }
  replaceChildren(...kids) { this.childNodes = kids; this._text = '' }
  setAttribute(k, v) { this.attrs[k] = v }
  set textContent(t) { this._text = String(t); this.childNodes = [] }
  get textContent() { return this._text + this.childNodes.map(k => (typeof k === 'string' ? k : k.textContent)).join('') }
  set open(v) { this._open = v }
  get children() { return this.childNodes.filter(k => k instanceof Node) }
  get classList() { return { toggle() {} } }
  querySelector() { return null }
  querySelectorAll() { return [] }
  lines() {
    if (this.tag === 'details' && !this.filled) { this.filled = true; this._open = true; this.ontoggle() }
    const block = ['p', 'h2', 'h3', 'li', 'summary', 'pre', 'button'].includes(this.tag)
    return block ? [this.textContent] : [...(this._text ? [this._text] : []), ...this.childNodes.flatMap(k => (typeof k === 'string' ? [k] : k.lines()))]
  }
}
const ids = { data: html.match(/id="data">(.*?)<\/script>/s)[1], words: html.match(/id="words">(.*?)<\/script>/s)[1] }
const nodes = {}
const document = {
  documentElement: { lang: html.match(/<html lang="([^"]+)"/)[1] }, activeElement: null,
  getElementById: id => (nodes[id] ??= Object.assign(new Node('div'), id in ids ? { _text: ids[id] } : {})),
  createElement: tag => new Node(tag), querySelectorAll: () => [],
}
Object.assign(Node.prototype, { get open() { return !!this._open } })
Object.defineProperty(Node.prototype, 'open', { get() { return !!this._open }, set(v) { this._open = v } })
new Function('document', 'location', 'history', 'setInterval', 'scrollTo', 'scrollY', html.match(/<script>\n(.*?)<\/script>/s)[1])(
  document, { hash: `#${process.argv[3] || ''}` }, { pushState() {} }, () => {}, () => {}, 0)
console.log(nodes.main.lines().map(l => l.trim()).filter(Boolean).join('\n'))
