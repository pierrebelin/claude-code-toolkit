#!/usr/bin/env python3
"""The knowledge base's derived index — `<root>/.index/`, git-ignored — and `INDEX.md`.

`.index/files.json` keeps per file its stamp, digest and parse; the cross-file fields
(`usecases`, `handlers`) are recomputed over every row on each refresh.

A row, one per object: `id`, `kind` (CU, RM, D, ADR), `context` (none for an ADR),
`contexts` (an ADR's cited prefixes), `title`, `text` (own lines), `status`
(`specified` | `observed`), `level`, `path`, `line`, `end` (1-based), `cites`,
`usecases`, `handlers`, `cited_by`; for a use case, `spans` (the other code spans of its handler
items: exceptions, events, calls); for an ADR, `supersedes` (the ADRs its `kit:supersedes` line
names) and `superseded_by` (the ADR naming it, none while it is in force). `HISTORY.md` is not indexed.

The context map (`context_map`) is derived from the rows and the `kit:relations` section of each
`OVERVIEW.md`, never stored: `INDEX.md` draws it, `cctoolkit ask --context` and `--impact` read it.
"""
import hashlib
import json
import os
import re

import knowledge

INDEX_DIR = ".index"
CACHE = "files.json"
ROWS = "knowledge.jsonl"
VERSION = 3
SKIP = {"INDEX.md", "HISTORY.md"}
SENTENCE = re.compile(r"^(.+?[.!?])(?=\s|$)")


def index_dir(c):
    return os.path.join(knowledge.base_dir(c), INDEX_DIR)


def base_files(c):
    """Repo-relative `.md` paths of the base but `INDEX.md`, `HISTORY.md`, staging and index folders."""
    base = knowledge.base_dir(c)
    return sorted(c.rel(p) for p in knowledge.markdown_files(base) if os.path.basename(p) not in SKIP)


def stamp(path):
    try:
        st = os.stat(path)
    except OSError:
        return None
    return [st.st_mtime_ns, st.st_size]


def parse(c, rel, text):
    """What one file holds, nothing that depends on another file."""
    lines = text.splitlines()
    parts = rel.split("/")
    base_parts = c.knowledge_root.split("/")
    under = parts[len(base_parts):]
    ctx = under[0] if len(under) > 1 and under[0] != knowledge.ADR_DIR else None
    objs = knowledge.objects(text)
    rows = []
    for o in objs:
        own_end = next((p.start for p in objs if o.start < p.start < o.end), o.end)
        own = "\n".join(lines[o.start + 1:own_end]).strip("\n")
        rows.append({
            "id": o.id, "kind": o.kind, "context": ctx, "title": o.title, "text": own,
            "status": "observed" if o.observed else "specified", "level": o.observed,
            "path": rel, "line": o.start + 1, "end": o.end,
            "cites": sorted({i for i in knowledge.ID_RE.findall(own) if i != o.id}),
            **({"supersedes": o.supersedes} if o.kind == "ADR" else {}),
        })
    defined = {r["id"] for r in rows}
    return {
        "rows": rows,
        # A use-case file applies every id it cites, wherever the citation stands in it.
        "cites": sorted(set(knowledge.ID_RE.findall(text)) - defined),
        "handlers": knowledge.handlers(text),
        "spans": knowledge.spans(text),
    }


def derive(c, files):
    """Rows of every file, with the fields that cross files."""
    rows = [r for f in files.values() for r in f["rows"]]
    prefixes = {p: ctx for ctx, p in (c.contexts.items() if isinstance(c.contexts, dict) else [])}
    applies, handlers, spans = {}, {}, {}
    for f in files.values():
        cu = next((r["id"] for r in f["rows"] if r["kind"] == "CU"), None)
        if not cu:
            continue
        handlers[cu] = f["handlers"]
        spans[cu] = f.get("spans", [])
        for oid in [r["id"] for r in f["rows"]] + f["cites"]:
            applies.setdefault(oid, []).append(cu)
    cited_by, successor = {}, {}
    for r in rows:
        for oid in r["cites"]:
            cited_by.setdefault(oid, []).append(r["id"])
        for oid in r.get("supersedes", []):
            successor.setdefault(oid, r["id"])
    for r in rows:
        if r["kind"] == "CU":
            cus = [r["id"]]
            r["spans"] = spans.get(r["id"], [])
        elif r["kind"] == "RM":
            cus = applies.get(r["id"], [])
        else:
            # A decision or an ADR: the use cases it links, and those citing it.
            cus = [i for i in r["cites"] if knowledge.kind_of(i) == "CU"] + applies.get(r["id"], [])
        r["usecases"] = sorted(set(cus))
        r["handlers"] = sorted({h for cu in r["usecases"] for h in handlers.get(cu, [])})
        r["cited_by"] = sorted(set(cited_by.get(r["id"], [])))
        if r["kind"] == "ADR":
            r["contexts"] = sorted({prefixes[p] for p in (i.split("-")[0] for i in r["cites"]) if p in prefixes})
            r["superseded_by"] = successor.get(r["id"])
        else:
            r["contexts"] = [r["context"]] if r["context"] else []
    return sorted(rows, key=lambda r: (r["path"], r["line"]))


def load_cache(c):
    try:
        with open(os.path.join(index_dir(c), CACHE), encoding="utf-8") as fh:
            data = json.load(fh)
        if data.get("version") == VERSION and isinstance(data.get("files"), dict):
            return data["files"]
    except (OSError, ValueError, AttributeError):
        pass
    return {}


def refresh(c, save=True):
    """(rows, parsed, unchanged). Writes `.index/` only when a file moved and `save` is set."""
    cache = load_cache(c)
    files, parsed, unchanged, moved = {}, 0, 0, False
    for rel in base_files(c):
        path = os.path.join(c.root, rel)
        st = stamp(path)
        old = cache.get(rel)
        if old and old.get("stamp") == st:
            files[rel] = old
            unchanged += 1
            continue
        text = knowledge.read(path)
        sha = hashlib.sha1(text.encode("utf-8", errors="replace")).hexdigest()
        moved = True
        if old and old.get("sha") == sha:
            files[rel] = dict(old, stamp=st)
            unchanged += 1
            continue
        files[rel] = dict(parse(c, rel, text), stamp=st, sha=sha)
        parsed += 1
    moved = moved or set(cache) != set(files)
    rows = derive(c, files)
    out = index_dir(c)
    if save and (moved or not os.path.exists(os.path.join(out, ROWS))):
        try:
            os.makedirs(out, exist_ok=True)
            with open(os.path.join(out, CACHE), "w", encoding="utf-8") as fh:
                json.dump({"version": VERSION, "files": files}, fh)
            with open(os.path.join(out, ROWS), "w", encoding="utf-8") as fh:
                for r in rows:
                    fh.write(json.dumps(r, ensure_ascii=False) + "\n")
        except OSError:
            pass
    return rows, parsed, unchanged


def summary(c, ctx):
    """First sentence of the context's `OVERVIEW.md`: the line after its title."""
    text = knowledge.read(os.path.join(knowledge.base_dir(c), ctx, "OVERVIEW.md"))
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or line.startswith("<!--"):
            continue
        m = SENTENCE.match(line)
        return (m.group(1) if m else line).replace("|", "\\|")
    return "—"


# --- context map ------------------------------------------------------------------------
EDGE_KINDS = ("cites", "code", "adr", "declared")


def context_map(c, rows):
    """{(A, B): [(kind, detail)]}, A < B, one entry per pair of contexts of the base an edge joins.

    - `cites`: an object of A cites an id of B, or a use case of A applies a rule of B — `STU-CU-01 cites CAT-RM-004`;
    - `code`: a code span the handler items of a use case of A and of one of B both name — `` `ProductArchived` (CAT-CU-02, STU-CU-01) ``;
    - `adr`: an ADR in force whose ids cite both — `ADR-001`;
    - `declared`: B named in the `kit:relations` section of A's `OVERVIEW.md`, or A in B's — `Catalog`.
    Undirected: a pair is one edge, its reasons sorted by kind, then by detail.
    """
    ctxs = knowledge.contexts(c)
    prefixes = {p: ctx for ctx, p in (c.contexts.items() if isinstance(c.contexts, dict) else [])}
    by_id = {r["id"]: r for r in rows}
    edges = {}

    def add(a, b, kind, detail):
        if a and b and a != b and a in ctxs and b in ctxs:
            edges.setdefault(tuple(sorted((a, b))), set()).add((kind, detail))

    def ctx_of(oid):
        r = by_id.get(oid)
        return r["context"] if r else prefixes.get(oid.split("-")[0]) if not oid.startswith("ADR-") else None

    for r in rows:
        if not r["context"]:
            continue
        for oid in r["cites"]:
            add(r["context"], ctx_of(oid), "cites", f"{r['id']} cites {oid}")
        if r["kind"] == "RM":
            # A use case applying a rule from anywhere in its file — its handler items included.
            for cu in r["usecases"]:
                add(ctx_of(cu), r["context"], "cites", f"{cu} cites {r['id']}")
    names = {h for r in rows for h in r["handlers"]}
    holders = {}
    for r in rows:
        if r["kind"] == "CU" and r["context"]:
            for s in r.get("spans", []):
                if s not in names:
                    holders.setdefault(s, []).append(r)
    for s, cus in holders.items():
        for a in cus:
            for b in cus:
                if a["context"] < b["context"]:
                    ids = ", ".join(sorted(x["id"] for x in cus if x["context"] in (a["context"], b["context"])))
                    add(a["context"], b["context"], "code", f"`{s}` ({ids})")
    for r in rows:
        if r["kind"] == "ADR" and not r.get("superseded_by"):
            for a in r["contexts"]:
                for b in r["contexts"]:
                    if a < b:
                        add(a, b, "adr", r["id"])
    base = knowledge.base_dir(c)
    for a in ctxs:
        section = knowledge.relations(knowledge.read(os.path.join(base, a, "OVERVIEW.md")))
        for b in ctxs:
            if b != a and re.search(rf"(?<![A-Za-z0-9_]){re.escape(b)}(?![A-Za-z0-9_])", section):
                add(a, b, "declared", a)
    order = {k: i for i, k in enumerate(EDGE_KINDS)}
    return {pair: sorted(v, key=lambda x: (order[x[0]], x[1])) for pair, v in sorted(edges.items())}


def neighbours(cmap, ctx):
    """[(neighbour, reasons)] of one context, sorted by name."""
    return sorted((b if a == ctx else a, reasons) for (a, b), reasons in cmap.items() if ctx in (a, b))


def edge_label(reasons):
    """`2 cites · 1 code · 1 ADR · declared` — what joins two contexts, counted by kind."""
    n = {k: sum(1 for kind, _ in reasons if kind == k) for k in EDGE_KINDS}
    bits = [f"{n['cites']} cites"] if n["cites"] else []
    bits += [f"{n['code']} code"] if n["code"] else []
    bits += [f"{n['adr']} ADR"] if n["adr"] else []
    bits += ["declared"] if n["declared"] else []
    return " · ".join(bits)


def map_md(c, rows):
    """The `## Context map <!-- kit:context-map -->` block of `INDEX.md`: Mermaid, one node per context,
    a solid link for an edge the base proves, a dotted one for a relation only declared. None under two contexts."""
    ctxs = knowledge.contexts(c)
    if len(ctxs) < 2:
        return []
    node = {ctx: f"c{i}" for i, ctx in enumerate(ctxs)}
    out = ["## Context map <!-- kit:context-map -->", "",
           "<!-- generated by cctoolkit knowledge-index: why each link — cctoolkit ask --context <C> -->", "",
           "```mermaid", "graph LR"]
    out += [f'    {node[ctx]}["{ctx}"]' for ctx in ctxs]
    for (a, b), reasons in context_map(c, rows).items():
        link = "-.-" if all(kind == "declared" for kind, _ in reasons) else "---"
        out.append(f'    {node[a]} {link}|"{edge_label(reasons)}"| {node[b]}')
    return out + ["```", ""]


def index_md(c, rows):
    out = [
        "# Business knowledge", "",
        "<!-- generated by cctoolkit knowledge-index — do not edit -->", "",
        "<!-- kit:cols context,prefix,usecases,rules,decisions,summary -->",
        "| Context | Prefix | Use cases | Rules | Decisions | Summary |",
        "|---------|--------|-----------|-------|-----------|---------|",
    ]
    base = knowledge.base_dir(c)
    prefixes = c.contexts if isinstance(c.contexts, dict) else {}
    for ctx in knowledge.contexts(c):
        n = {k: sum(1 for r in rows if r["context"] == ctx and r["kind"] == k) for k in ("CU", "RM", "D")}
        name = f"[{ctx}]({ctx}/OVERVIEW.md)" if os.path.isfile(os.path.join(base, ctx, "OVERVIEW.md")) else ctx
        out.append(f"| {name} | {prefixes.get(ctx, '—')} | {n['CU']} | {n['RM']} | {n['D']} | {summary(c, ctx)} |")
    # The ADRs in force: a superseded one stays in the base, out of the count.
    out += ["", f"ADR: {sum(1 for r in rows if r['kind'] == 'ADR' and not r.get('superseded_by'))}.", ""]
    out += map_md(c, rows)
    return "\n".join(out)


def index_stale(c):
    """`INDEX.md` lags the base; writes nothing. Read by `knowledge-index --check` and `cctoolkit doctor`."""
    rows, _, _ = refresh(c, save=False)
    return knowledge.read(os.path.join(knowledge.base_dir(c), "INDEX.md")) != index_md(c, rows)


def write_index_md(c, rows):
    path = os.path.join(knowledge.base_dir(c), "INDEX.md")
    text = index_md(c, rows)
    if knowledge.read(path) == text:
        return False
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    return True
