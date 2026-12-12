#!/usr/bin/env python3
"""The knowledge base against the code and against itself — the one checker, read only.

Used by `scripts/knowledge-write.py apply` (refusals, on the entries being written) and by
`scripts/knowledge-scan.py --check` (report, on the whole base). Format:
`skills/knowledge-sync/references/knowledge-format.md` § Rules.

Four checks, on the rules (`RM`) of the base, and the anchors of rules and use cases:

- spans: each code span of a rule that names a symbol (`ProductNotFoundException`, `Product.Archive`)
  exists as an identifier under the source roots. A line ending `<!-- kit:external -->` is exempt:
  its spans live in an external package.
- anchors: a code span of a `kit:observed` line. `Type` or `Type.Member` resolves through the
  declaration of `Type` under the source roots; the legacy `path:line` is read, reported as such,
  and checked (file and line exist, the rule's spans still sit near the line).
- budget: a rule body above `knowledge.ruleBudget` characters, or one holding only code names and
  no business statement.
- duplicates: a new rule whose BM25 score against another rule (`scripts/ask.py`'s scorer),
  relative to its score against itself, reaches `knowledge.dupThreshold`. `<!-- kit:distinct <id> -->`
  on a line of the rule says the two differ on purpose.
"""
import os
import posixpath
import re
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(HERE, "lib"))
sys.path.insert(0, os.path.join(HERE, "scripts"))
import knowledge  # noqa: E402

EXTERNAL = re.compile(r"<!--\s*kit:external\s*-->\s*$")
DISTINCT = re.compile(r"<!--\s*kit:distinct\s+(" + knowledge.ID + r")\s*-->\s*$")
MARKER = re.compile(r"\s*<!--\s*kit:(?:external|distinct)\b.*?-->\s*$")
SYMBOL = re.compile(r"^[A-Z][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$")
CALL = re.compile(r"^([^\s(<]+)\s*[(<].*$")
LEGACY = re.compile(r"^(?P<path>[^\s:`]+\.\w+):(?P<line>\d+)$")
IDENT = re.compile(r"[A-Za-z_]\w*")
DECL = re.compile(r"\b(?:class|record|interface|struct|enum|trait|type|object|protocol|module)\s+(?:(?:class|struct)\s+)?([A-Za-z_]\w*)")
WINDOW = 10
MIN_WORDS = 5  # words left once the code spans and the label are out: fewer = no business statement

DEAD_SPAN, DEAD_ANCHOR, DRIFT, LEGACY_ANCHOR = "dead span", "dead anchor", "drifted anchor", "legacy anchor"
OVER_BUDGET, BARE, DUPLICATE = "over budget", "no business statement", "near-duplicate"
KINDS = (DEAD_SPAN, DEAD_ANCHOR, DRIFT, LEGACY_ANCHOR, OVER_BUDGET, BARE, DUPLICATE)


class Entry:
    """An object's own lines, up to its first nested object."""
    __slots__ = ("id", "kind", "rel", "title", "line", "lines")

    def __init__(self, o, rel, text_lines, nested_at):
        self.id, self.kind, self.rel, self.title, self.line = o.id, o.kind, rel, o.title, o.start + 1
        self.lines = text_lines[o.start + 1:nested_at]

    def own(self):
        return self.title + "\n" + "\n".join(self.lines)


def entries(texts):
    """{id: Entry} of every rule and use case; the first definition wins (duplicates are `knowledge-write`'s)."""
    out = {}
    for rel, text in sorted(texts.items()):
        lines, objs = text.splitlines(), knowledge.objects(text)
        for o in objs:
            if o.kind not in ("RM", "CU") or o.id in out:
                continue
            nested = min([p.start for p in objs if o.start < p.start < o.end], default=o.end)
            out[o.id] = Entry(o, rel, lines, nested)
    return out


def written(before_texts, after_texts):
    """Ids new or whose own lines changed between the two states."""
    was = {i: e.own() for i, e in entries(before_texts).items()}
    now = entries(after_texts)
    return {i for i, e in now.items() if was.get(i) != e.own()}, now


def symbol(span):
    """The symbol a code span names (`Product.Archive(now)` gives `Product.Archive`), or None."""
    s = span.strip()
    m = CALL.match(s)
    s = m.group(1) if m else s
    return s if SYMBOL.match(s) else None


def spans_of(e):
    """[(symbol, line number)] of a rule's code spans, the `kit:external` lines and the anchors left out."""
    out = []
    if e.kind != "RM":
        return out
    for i, line in enumerate(e.lines):
        if knowledge.OBSERVED.search(line) or EXTERNAL.search(line) or DISTINCT.search(line):
            continue
        out += [(s, e.line + 1 + i) for s in map(symbol, knowledge.CODE.findall(line)) if s]
    return out


def anchors_of(e):
    """[(raw span, line number)] of the code spans of the `kit:observed` lines."""
    out = []
    for i, line in enumerate(e.lines):
        if knowledge.OBSERVED.search(line):
            out += [(s.strip(), e.line + 1 + i) for s in knowledge.CODE.findall(line) if s.strip()]
    return out


def body_of(e):
    """The rule's body without its marker lines."""
    out = [MARKER.sub("", l).rstrip() for l in e.lines if not knowledge.OBSERVED.search(l)]
    return "\n".join(out).strip()


def prose_words(body):
    """Words of the body once code spans are out and each line's label (`Outcome:`) dropped."""
    n = 0
    for line in body.splitlines():
        line = knowledge.CODE.sub(" ", line)
        line = re.sub(r"^\s*(?:[-*]\s+)?[^\W\d_][^:.]{0,40}:\s*", "", line)
        n += len(re.findall(r"[^\W\d_]{2,}", line))
    return n


class Code:
    """Identifiers and declarations of the source roots, for the names asked about only."""

    def __init__(self, c, names):
        self.c, self.files, self.decl = c, {}, {}
        need = set(names)
        if not need:
            return
        for base, files in c.walk(c.source_roots):
            for f in files:
                if not c.is_source(f):
                    continue
                try:
                    with open(os.path.join(base, f), encoding="utf-8", errors="ignore") as fh:
                        text = fh.read()
                except OSError:
                    continue
                path = posixpath.join(c.rel(base), f)
                for n in need.intersection(IDENT.findall(text)):
                    self.files.setdefault(n, set()).add(path)
                for m in DECL.finditer(text):
                    if m.group(1) in need:
                        self.decl.setdefault(m.group(1), set()).add(path)

    def has(self, sym):
        parts = sym.split(".")
        files = self.files.get(parts[0], set())
        for p in parts[1:]:
            files = files & self.files.get(p, set())
        return bool(files)

    def declares(self, sym):
        head, *rest = sym.split(".")
        files = self.decl.get(head, set())
        for p in rest:
            files = files & self.files.get(p, set())
        return bool(files)


def anchor_kind(raw):
    m = LEGACY.match(raw)
    if m:
        return "legacy", m.group("path"), int(m.group("line"))
    s = symbol(raw)
    return ("symbol", s, 0) if s else (None, raw, 0)


def read_lines(c, path):
    try:
        with open(os.path.join(c.root, path), encoding="utf-8", errors="ignore") as fh:
            return fh.read().splitlines()
    except OSError:
        return None


def code_findings(c, ents, only=None):
    """[(kind, id, rel, line, detail)] of the spans and anchors of `ents` (`only`: the ids looked at)."""
    todo = [e for i, e in ents.items() if only is None or i in only]
    names = set()
    for e in todo:
        for s, _ in spans_of(e):
            names.update(s.split("."))
        for raw, _ in anchors_of(e):
            k, v, _ = anchor_kind(raw)
            if k == "symbol":
                names.update(v.split("."))
    code = Code(c, names)
    roots = ", ".join(c.source_roots)
    out = []
    for e in todo:
        spans = spans_of(e)
        for s, line in spans:
            if not code.has(s):
                out.append((DEAD_SPAN, e.id, e.rel, line, f"`{s}` found nowhere under {roots}"))
        for raw, line in anchors_of(e):
            k, v, n = anchor_kind(raw)
            if k == "symbol" and not code.declares(v):
                out.append((DEAD_ANCHOR, e.id, e.rel, line, f"`{v}` declared nowhere under {roots}"))
            elif k == "legacy":
                out.append((LEGACY_ANCHOR, e.id, e.rel, line, f"`{raw}`"))
                lines = read_lines(c, v)
                if lines is None or n > len(lines):
                    out.append((DEAD_ANCHOR, e.id, e.rel, line, f"`{raw}` — " + ("file gone" if lines is None else f"file has {len(lines)} lines")))
                elif spans:
                    near = "\n".join(lines[max(0, n - 1 - WINDOW):n + WINDOW])
                    if not any(s.split(".")[-1] in near for s, _ in spans):
                        out.append((DRIFT, e.id, e.rel, line, f"`{raw}` no longer holds {', '.join('`' + s + '`' for s, _ in spans[:3])}"))
    return out


def slop_findings(c, ents, only=None):
    out = []
    for i, e in ents.items():
        if e.kind != "RM" or (only is not None and i not in only):
            continue
        body = body_of(e)
        if len(body) > c.rule_budget:
            out.append((OVER_BUDGET, i, e.rel, e.line, f"body {len(body)} characters, knowledge.ruleBudget {c.rule_budget}"))
        # A title alone states the rule; a body of code names and no sentence restates the code.
        if knowledge.CODE.search(body) and prose_words(body) < MIN_WORDS:
            out.append((BARE, i, e.rel, e.line, "only a title and code names"))
    return out


def duplicate_findings(c, ents, only=None):
    """[(DUPLICATE, id, rel, line, detail)] — the other id and the ratio in the detail, `only` rules asked about."""
    import ask  # the one scorer: BM25 over title and text

    rules = {i: e for i, e in ents.items() if e.kind == "RM"}
    rows = [{"id": i, "title": e.title, "text": body_of(e), "kind": "RM", "handlers": []} for i, e in rules.items()]
    out, seen = [], set()
    for i, e in rules.items():
        if only is not None and i not in only:
            continue
        ranked = ask.rank(rows, e.title + " " + body_of(e))
        own = next((s for s, r in ranked if r["id"] == i), 0)
        if not own:
            continue
        exempt = {m.group(1) for l in e.lines for m in [DISTINCT.search(l)] if m}
        for s, r in ranked:
            j = r["id"]
            ratio = s / own
            if j == i or ratio < c.dup_threshold or j in exempt:
                continue
            other = rules[j]
            if i in {m.group(1) for l in other.lines for m in [DISTINCT.search(l)] if m}:
                continue
            pair = tuple(sorted((i, j)))
            # Two rules written together: reported once, on the later one.
            if (only is not None and j in only and i < j) or pair in seen:
                continue
            seen.add(pair)
            out.append((DUPLICATE, i, e.rel, e.line, f"{j} at {ratio:.2f}"))
    return out


def report(c, texts):
    """Every finding of the whole base."""
    ents = entries(texts)
    return code_findings(c, ents) + slop_findings(c, ents) + duplicate_findings(c, ents)


def refusals(c, before_texts, after_texts):
    """Refusal lines for the entries `after_texts` writes (new, or own lines changed); duplicates for new rules only."""
    changed, ents = written(before_texts, after_texts)
    new = changed - set(entries(before_texts))
    out = []
    for kind, i, rel, line, detail in (code_findings(c, ents, changed) + slop_findings(c, ents, changed)
                                       + duplicate_findings(c, ents, new)):
        where = f"{i} ({rel}:{line})"
        if kind == DEAD_SPAN:
            out.append(f"{where}: {detail} — fix the span, or end its line with `<!-- kit:external -->` when it lives in an external package")
        elif kind in (DEAD_ANCHOR, DRIFT):
            out.append(f"{where}: {kind}, {detail} — anchor it as `Type.Method` (or `Type`) of the code")
        elif kind == LEGACY_ANCHOR:
            out.append(f"{where}: legacy anchor {detail} — anchor it as `Type.Method` (or `Type`) of the code")
        elif kind == OVER_BUDGET:
            out.append(f"{where}: {detail} — REWRITE it as a business rule within the budget: the business why, the user-visible effect; never restate the code; do not drop it")
        elif kind == BARE:
            out.append(f"{where}: states no business rule, {detail} — REWRITE it as a business rule: why the business wants it, what the user sees; never restate the code; do not drop it")
        else:
            j = detail.split()[0]
            out.append(f"{where}: near-duplicate of {j} ({detail.split()[-1]}, knowledge.dupThreshold {c.dup_threshold}) — modify {j} instead of adding a rule; "
                       f"or, if they differ on purpose, say what sets this one apart in its body and end a line with `<!-- kit:distinct {j} -->`")
    return out
