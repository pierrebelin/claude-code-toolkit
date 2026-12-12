#!/usr/bin/env python3
"""The one writer of the knowledge base: staged drafts in, files, ids and history out.

Drafts live in `<root>/.sync/<Context>/`, laid out as the base (an ADR under the `adr/` of
the context drafting it); a staged file replaces the base file whole, an empty one deletes it.
New objects carry provisional ids (`CAT-RM-?1`, `~` for `?` in a file name), numbered at `apply`.
Format: `skills/knowledge-sync/references/knowledge-format.md`.

    cctoolkit knowledge-write init
        creates the staging, `<root>/.gitignore` and `<root>/.gitattributes` when absent;
        prints the staging path.
    cctoolkit knowledge-write status [--context C[,C]]
        per staged context: files, new and rewritten objects, `specified` by kind,
        `kit:observed` by level, provisional ids cited but defined nowhere.
    cctoolkit knowledge-write validate --context C[,C] [--accept high[,medium]] [--drop low[,medium]] [--keep <id>[,<id>]]
        `--accept` deletes the `kit:observed` lines at those levels, `--drop` removes the new
        objects at those levels (never one the base holds), `--keep` exempts the ids named.
    cctoolkit knowledge-write rename <Context> <OldHandler> <NewHandler>
    cctoolkit knowledge-write retire <Context> <Handler>
        the handler's name staged in its use case's `kit:handlers`; a use case left without
        handler is staged empty.
    cctoolkit knowledge-write apply [--context C[,C]]
        numbers the provisional ids, writes the files, adds one `| <date> | sync <HEAD> | <delta> |`
        row per context named (`—` when nothing changed), then for a sync one line per object
        of the delta, `  <sign><id> — <title>`; clears their drafts, rebuilds the index and `INDEX.md`. Refused, nothing written: a dangling provisional id, an id
        defined twice, an unknown prefix, a file outside a context folder, a base file staged
        by two contexts, a rule left in a use case's file while several apply it, an accepted
        ADR rewritten or deleted, a `kit:supersedes` line naming no ADR of the base, an ADR
        already superseded, or the ADR itself; for each rule or use case written (new, or its own
        lines changed): a code span found nowhere under the source roots (unless its line ends
        `<!-- kit:external -->`), an anchor that does not resolve or that is still `path:line`, a rule above
        `knowledge.ruleBudget` or stating no business rule, a new rule near-duplicating another
        (`knowledge.dupThreshold`, unless `<!-- kit:distinct <id> -->`) — the message says to REWRITE
        the rule as a business rule, never to drop it (`lib/knowledge_check.py`). Warns on an
        `OVERVIEW.md` above `knowledge.overviewBudget`. `--dry-run`: every check, nothing written,
        nothing cleared — for the drafting agent to settle its refusals before it reports.
    cctoolkit knowledge-write mark --context C[,C]
        `apply` with nothing staged: the row `sync <HEAD> | —`.
    cctoolkit knowledge-write status|apply --merge <CODE>
        the same on `<root>/.merge/<CODE>/` (`knowledge-merge stage`): the row's feature is the
        spec's code (`<CODE> partial` from `.feature`), an `OVERVIEW.md` above budget refused.

Delta: `+id` new, `-id` gone, `~id` body changed; an ADR counts in the context that staged it.

Exit 0, 1 refused (nothing written), 2 usage, 3 config defect.
"""
import datetime
import hashlib
import os
import posixpath
import re
import shutil
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(HERE, "lib"))
import kit_config  # noqa: E402
import knowledge  # noqa: E402
import knowledge_check  # noqa: E402
import knowledge_index  # noqa: E402

STAGING = ".sync"
LEVELS = ("high", "medium", "low")
PROVISIONAL = knowledge.PROVISIONAL
# Windows forbids `?` in a file name: a staged file spells it `~`, read back as `?`. Git Bash
# writes a `?` it is handed as U+F03F (Cygwin's mapping), read back as `?` too.
FILE_MARK = re.compile(r"(?<![A-Za-z0-9-])((?:[A-Z][A-Z0-9]{1,5}-(?:CU|RM|D))|ADR)-[~](\d+)(?![0-9A-Za-z])")
PROV_HEADING = re.compile(r"^(#{1,6})\s+((?:[A-Z][A-Z0-9]{1,5}-(?:CU|RM|D)|ADR)-\?\d+)\s+—\s")
WIDTH = {"CU": 2, "RM": 3, "D": 3, "ADR": 3}
IGNORE = (".index/", ".sync/", ".merge/")
MERGES = ".merge"
ATTRIBUTES = "*/HISTORY.md merge=union\n"
HISTORY_HEAD = "# {ctx} — history\n\n<!-- kit:cols date,feature,delta -->\n| Date | Feature | Delta |\n|------|---------|-------|\n"


def usage(msg=None):
    if msg:
        print(f"knowledge-write: {msg}", file=sys.stderr)
    print("usage: cctoolkit knowledge-write init | status [--context C,…] | validate --context C,… [--accept L,…] [--drop L,…] [--keep id,…]\n"
          "       cctoolkit knowledge-write rename <Context> <Old> <New> | retire <Context> <Handler>\n"
          "       cctoolkit knowledge-write apply [--context C,…] [--dry-run] | mark --context C,…\n"
          "       cctoolkit knowledge-write status|apply --merge <CODE>", file=sys.stderr)
    sys.exit(2)


def refuse(lines):
    return knowledge.refuse(lines, "nothing written")


# --- paths ---------------------------------------------------------------------------------
def base():
    return knowledge.base_dir(C)


MERGE = None
DRY = False


def staging():
    return os.path.join(base(), MERGES, MERGE) if MERGE else os.path.join(base(), STAGING)


def staged_files():
    """Repo-relative paths under the base of every staged file: {rel to base: abs}."""
    out = {}
    top = staging()
    for d, dirs, files in os.walk(top):
        dirs[:] = [x for x in dirs if not x.startswith(".")]
        for f in files:
            if f.endswith(".md"):
                p = os.path.join(d, f)
                head = posixpath.dirname(knowledge.rel(p, top))
                out[posixpath.join(head,FILE_MARK.sub(r"\1-?\2", f))] = p
    return out


def context_of_rel(rel):
    """First folder of a path under the base or the staging; none for `adr/` or a loose file."""
    parts = rel.split("/")
    return parts[0] if len(parts) > 1 and parts[0] != knowledge.ADR_DIR else None


def base_rel(rel):
    """Where a staged file lands: `<Context>/adr/<f>` in `adr/<f>`, any other at the same path."""
    parts = rel.split("/")
    return posixpath.join(*parts[1:]) if len(parts) > 2 and parts[1] == knowledge.ADR_DIR else rel


def staged_contexts():
    return sorted({c for c in map(context_of_rel, staged_files()) if c})


write = knowledge.write


def digest(text):
    return hashlib.sha1(" ".join(text.split()).encode()).hexdigest()


# --- the base, as a state ------------------------------------------------------------------
def state(files):
    """{id: (rel, body digest)} of every object the files define; duplicates listed apart."""
    out, dup = {}, []
    for rel, text in sorted(files.items()):
        for o in knowledge.objects(text):
            if o.id in out:
                dup.append(f"{o.id} defined in {out[o.id][0]} and {rel}")
            out[o.id] = (rel, digest(o.body + o.title))
    return out, dup


def base_texts():
    return knowledge.base_texts(C)


def adr_errors(before_texts, after_texts):
    """An accepted ADR — in the base, not `kit:observed` — is never rewritten nor deleted: a new
    ADR replaces it through its `kit:supersedes` line, which must name ADRs of the base, each
    superseded once, none of them itself. Only the ADRs this write adds or changes are checked."""
    def adrs(texts):
        return {o.id: o for text in texts.values() for o in knowledge.objects(text) if o.kind == "ADR"}
    was, now = adrs(before_texts), adrs(after_texts)
    out = []
    for oid, o in sorted(was.items()):
        if o.observed:
            continue
        if oid not in now:
            out.append(f"{oid} is accepted: never deleted — a new ADR supersedes it (kit:supersedes)")
        elif digest(now[oid].body + now[oid].title) != digest(o.body + o.title):
            out.append(f"{oid} is accepted: never rewritten — a new ADR supersedes it (kit:supersedes)")
    successor = {}
    for oid, o in sorted(now.items()):
        for target in o.supersedes:
            successor.setdefault(target, []).append(oid)
    for oid, o in sorted(now.items()):
        if oid in was and digest(o.body + o.title) == digest(was[oid].body + was[oid].title):
            continue
        for target in o.supersedes:
            if target == oid:
                continue
            if target not in now:
                out.append(f"{oid} supersedes {target}, absent from the base")
            elif len(successor[target]) > 1:
                out.append(f"{target} superseded by {' and '.join(successor[target])} — one successor")
        seen, todo = set(), list(o.supersedes)
        while todo:
            t = todo.pop()
            if t == oid:
                out.append(f"{oid} supersedes itself through {', '.join(o.supersedes)}")
                break
            if t not in seen and t in now:
                seen.add(t)
                todo += now[t].supersedes
    return sorted(set(out))


# --- status --------------------------------------------------------------------------------
def provisional_defined(text):
    return {m.group(2) for m in map(PROV_HEADING.match, text.splitlines()) if m}


def dangling(texts):
    """Provisional ids cited in any staged file and defined in none: [(id, rel, line)]."""
    defined = set()
    for text in texts.values():
        defined |= provisional_defined(text)
    out = []
    for rel, text in sorted(texts.items()):
        for i, line in enumerate(text.splitlines(), 1):
            for m in PROVISIONAL.finditer(line):
                if m.group(0) not in defined:
                    out.append((m.group(0), rel, i))
        for m in PROVISIONAL.finditer(os.path.basename(rel)):
            if m.group(0) not in defined:
                out.append((m.group(0), rel, 0))
    return out


def status(ctxs):
    files = staged_files()
    texts = {rel: knowledge.read(p) for rel, p in files.items()}
    shown = ctxs or staged_contexts()
    if not files:
        print("nothing staged")
        return 0
    known, _ = state(base_texts())
    for ctx in shown:
        mine = {r: t for r, t in texts.items() if context_of_rel(r) == ctx}
        if not mine:
            continue
        new, rewritten, deleted, levels = 0, 0, 0, dict.fromkeys(LEVELS, 0)
        specified = dict.fromkeys(("CU", "RM", "D", "ADR"), 0)
        for rel, text in mine.items():
            if not text.strip():
                deleted += 1
                continue
            for o in knowledge.objects(text) + provisional_objects(text):
                if "?" in o.id or o.id not in known:
                    new += 1
                else:
                    rewritten += 1
                if o.observed:
                    levels[o.observed] += 1
                else:
                    specified[o.kind] += 1
        spec = ", ".join(f"{k} {v}" for k, v in specified.items())
        obs = ", ".join(f"{k} {v}" for k, v in levels.items())
        print(f"{ctx}: {len(mine)} file(s) — new {new}, rewritten {rewritten}, deleted files {deleted}"
              f" — specified: {spec} — observed: {obs}")
    for oid, rel, line in dangling(texts):
        print(f"dangling: {oid} cited in {rel}{':' + str(line) if line else ''}, defined nowhere")
    return 0


def provisional_objects(text):
    """The objects whose heading carries a provisional id, parsed like real ones."""
    swapped = PROVISIONAL.sub(lambda m: f"{m.group(1)}-9{m.group(2)}0000", text)
    out = []
    for o in knowledge.objects(swapped):
        m = re.match(r"^(.*)-9(\d+)0000$", o.id)
        if m and f"{m.group(1)}-?{m.group(2)}" in text:
            o.id = f"{m.group(1)}-?{m.group(2)}"
            out.append(o)
    return out


# --- validate ------------------------------------------------------------------------------
def own_lines(objs, o):
    """The lines of an object before its first nested object: its `kit:observed` line is there."""
    own = next((p.start for p in objs if o.start < p.start < o.end), o.end)
    return range(o.start, own)


def validate(ctxs, accept, drop, keep):
    touched = 0
    for rel, path in sorted(staged_files().items()):
        if context_of_rel(rel) not in ctxs:
            continue
        text = knowledge.read(path)
        cut, kept_lines = set(), set()
        for o in provisional_objects(text):
            if o.observed in drop and o.id not in keep:
                cut.update(range(o.start, o.end))
        objs = sorted(knowledge.objects(text) + provisional_objects(text), key=lambda o: o.start)
        for o in objs:
            if o.id in keep:
                kept_lines.update(own_lines(objs, o))
        kept = []
        for i, line in enumerate(text.splitlines()):
            m = knowledge.OBSERVED.search(line)
            if i in cut or (m and m.group(1) in accept and i not in kept_lines):
                continue
            kept.append(line)
        new = "\n".join(kept).rstrip("\n") + "\n"
        if new == text:
            continue
        touched += 1
        # A new use case whose heading went is gone whole: nothing of it reaches the base.
        if "?" in rel and not provisional_objects(new):
            os.remove(path)
        else:
            write(path, new)
    print(f"validated: {touched} staged file(s) changed")
    texts = {rel: knowledge.read(p) for rel, p in staged_files().items()}
    for oid, rel, line in dangling(texts):
        print(f"dangling: {oid} cited in {rel}{':' + str(line) if line else ''}, defined nowhere — remove the citation")
    return 0


# --- mechanical ----------------------------------------------------------------------------
def stage_copy(rel):
    """The staged copy of a base file, made from the base when not staged yet."""
    dst = os.path.join(staging(), rel)
    if not os.path.exists(dst):
        write(dst, knowledge.read(os.path.join(base(), rel)))
    return dst


def handler_file(ctx, name):
    for path in knowledge.use_case_files(C, ctx):
        rel = knowledge.rel(path, base())
        staged = os.path.join(staging(), rel)
        text = knowledge.read(staged if os.path.exists(staged) else path)
        if name in knowledge.handlers(text):
            return rel
    return None


def rename(ctx, old, new):
    rel = handler_file(ctx, old)
    if rel is None:
        print(f"knowledge-write: {old} is in no use case of {ctx}", file=sys.stderr)
        return 1
    path = stage_copy(rel)
    text = knowledge.read(path)
    out, inside = [], False
    for line in text.splitlines():
        if knowledge.ANY_HEADING.match(line):
            inside = bool(knowledge.HANDLERS.match(line))
        elif inside:
            line = line.replace(f"`{old}`", f"`{new}`", 1)
        out.append(line)
    write(path, "\n".join(out) + "\n")
    print(f"staged: {old} → {new} in {rel}")
    return 0


def retire(ctx, name):
    rel = handler_file(ctx, name)
    if rel is None:
        print(f"knowledge-write: {name} is in no use case of {ctx}", file=sys.stderr)
        return 1
    path = stage_copy(rel)
    text = knowledge.read(path)
    out, inside = [], False
    for line in text.splitlines():
        if knowledge.ANY_HEADING.match(line):
            inside = bool(knowledge.HANDLERS.match(line))
        elif inside and re.match(r"^\s*[-*]\s", line) and (knowledge.CODE.search(line) or [None, None])[1] == name:
            continue
        out.append(line)
    text = "\n".join(out) + "\n"
    if not knowledge.handlers(text):
        write(path, "")
        print(f"staged: {rel} deleted — {name} was its only handler")
    else:
        write(path, text)
        print(f"staged: {name} removed from {rel}")
    return 0


# --- apply ---------------------------------------------------------------------------------
def numbering(texts):
    """{provisional id: real id}, one series per stem, in reading order: use cases, then
    rules.md, decisions.md, the rest, ADRs last — each in path then text order."""
    nxt, out = {}, {}
    rank = {"usecases": 0, "rules.md": 1, "decisions.md": 2}

    def order(rel):
        parts = rel.split("/")
        return (base_rel(rel) != rel, parts[0], rank.get(parts[1] if len(parts) > 1 else "", 3), rel)

    for rel, text in sorted(texts.items(), key=lambda kv: order(kv[0])):
        for m in PROVISIONAL.finditer(rel + "\n" + text):
            pid = m.group(0)
            if pid in out:
                continue
            stem = m.group(1)
            if stem not in nxt:
                nxt[stem] = knowledge.largest(C, stem) + 1
            kind = "ADR" if stem == "ADR" else stem.split("-")[-1]
            out[pid] = f"{stem}-{nxt[stem]:0{WIDTH[kind]}d}"
            nxt[stem] += 1
    return out


def history_row(ctx, row):
    path = knowledge.history_path(C, ctx)
    text = knowledge.read(path) or HISTORY_HEAD.format(ctx=ctx)
    lines = text.splitlines()
    at = None
    for i, line in enumerate(lines):
        if knowledge.COLS.match(line):
            j = i + 1
            while j < len(lines) and lines[j].startswith("|") and (j - i) <= 2:
                j += 1
            at = j
            break
    if at is None:
        lines += ["", "<!-- kit:cols date,feature,delta -->", "| Date | Feature | Delta |", "|------|---------|-------|"]
        at = len(lines)
    lines.insert(at, row)
    write(path, "\n".join(lines) + "\n")


def ensure_git_files():
    path = os.path.join(base(), ".gitignore")
    text = knowledge.read(path)
    missing = [x for x in IGNORE if x not in text.splitlines()]
    if missing:
        write(path, text + ("" if not text or text.endswith("\n") else "\n") + "".join(f"{x}\n" for x in missing))
    path = os.path.join(base(), ".gitattributes")
    if not os.path.exists(path):
        write(path, ATTRIBUTES)


def init():
    os.makedirs(staging(), exist_ok=True)
    ensure_git_files()
    print(C.rel(staging()))
    return 0


def apply(ctxs):
    staged = staged_files()
    errors = [f"{rel}: staged outside a context folder — an ADR goes under <Context>/{knowledge.ADR_DIR}/"
              for rel in staged if context_of_rel(rel) is None]
    files = {r: p for r, p in staged.items() if context_of_rel(r) and (not ctxs or context_of_rel(r) in ctxs)}
    if not files and not ctxs and not errors:
        print("nothing staged")
        return 0
    texts = {rel: knowledge.read(p) for rel, p in files.items()}
    errors += [f"{oid} cited in {rel}{':' + str(line) if line else ''}, defined nowhere" for oid, rel, line in dangling(texts)]
    known = set(C.contexts.values())
    for rel, text in texts.items():
        for m in PROVISIONAL.finditer(rel + "\n" + text):
            p = m.group(1).split("-")[0]
            if m.group(1) != "ADR" and p not in known:
                errors.append(f"{m.group(0)} in {rel}: prefix {p} absent from knowledge.contexts")
        ctx = context_of_rel(rel)
        if ctx not in C.contexts:
            errors.append(f"{rel}: context {ctx} absent from knowledge.contexts")
    if errors:
        return refuse(sorted(set(errors)))
    ids = numbering(texts)
    swap = lambda s: PROVISIONAL.sub(lambda m: ids[m.group(0)], s)  # noqa: E731
    final, owner = {}, {}
    for rel, text in texts.items():
        dst = base_rel(swap(rel))
        if dst in owner:
            errors.append(f"{dst} staged by {owner[dst]} and {context_of_rel(rel)}")
        final[dst], owner[dst] = swap(text), context_of_rel(rel)
    if errors:
        return refuse(sorted(set(errors)))
    before_texts = base_texts()
    after_texts = dict(before_texts)
    for rel, text in final.items():
        if text.strip():
            after_texts[rel] = text
        else:
            after_texts.pop(rel, None)
    before, _ = state(before_texts)
    after, dup = state(after_texts)
    if dup:
        return refuse(dup)
    adr = adr_errors(before_texts, after_texts)
    if adr:
        return refuse(adr)
    quality = knowledge_check.refusals(C, before_texts, after_texts)
    if quality:
        return refuse(quality)
    applied = {context_of_rel(r) for r in files} | set(ctxs)
    was = {(m[0], m[1]) for m in knowledge.misplaced(before_texts)}
    moved, kept = [], []
    for oid, rel, home, cus in knowledge.misplaced(after_texts):
        if rel.split("/")[0] not in applied:
            continue
        line = f"{oid} in {rel}, applied by {', '.join(cus)} — belongs in {home}"
        # Refused: a rule in a use case's file several apply. Warned: a rules.md rule one use case applies.
        (moved if (oid, rel) not in was and os.path.basename(home) == "rules.md" else kept).append(line)
    if moved:
        return refuse(moved)
    for ctx in sorted(applied):
        ov = posixpath.join(ctx, "OVERVIEW.md")
        n = len(after_texts.get(ov, "")) // 4
        if MERGE and ov in final and n > C.overview_budget:
            errors.append(f"{ov} ~{n} tokens, above knowledge.overviewBudget {C.overview_budget} — condense it")
    if errors:
        return refuse(errors)
    if DRY:
        print("dry run: nothing refused, nothing written")
        return 0
    if MERGE:
        label = knowledge.read(os.path.join(staging(), ".feature")).strip() or MERGE
    else:
        head = knowledge.head(C.root)
        if head is None:
            return refuse(["no commit yet: a sync row needs HEAD"])
        label = f"sync {head}"
    # Rows: the contexts applied and those named; an ADR counts in the context that staged it.
    deltas = {}
    for oid in sorted(set(before) | set(after), key=sort_key):
        if oid in after and oid not in before:
            sign = "+"
        elif oid in before and oid not in after:
            sign = "-"
        elif before[oid] != after[oid]:
            sign = "~"
        else:
            continue
        rel = (after.get(oid) or before.get(oid))[0]
        deltas.setdefault(owner.get(rel) or context_of_rel(rel), []).append(sign + oid)
    rows = set(ctxs) | set(owner.values())
    for rel, text in final.items():
        path = os.path.join(base(), rel)
        if text.strip():
            write(path, text)
        elif os.path.exists(path):
            os.remove(path)
    for path in files.values():
        os.remove(path)
    date = datetime.date.today().isoformat()
    titles = {o.id: o.title for t in (before_texts, after_texts) for text in t.values() for o in knowledge.objects(text)}
    for ctx in sorted(rows):
        delta = " ".join(deltas.get(ctx, [])) or "—"
        history_row(ctx, f"| {date} | {label} | {delta} |")
        print(f"{ctx}: {label} | {delta}")
        if not MERGE:
            for item in deltas.get(ctx, []):
                print(f"  {item} — {titles.get(item[1:], '')}")
    for line in kept:
        print(f"WARN {line}")
    ensure_git_files()
    if MERGE:
        shutil.rmtree(staging(), ignore_errors=True)
        if os.path.isdir(os.path.dirname(staging())) and not os.listdir(os.path.dirname(staging())):
            os.rmdir(os.path.dirname(staging()))
    elif staged_files():
        prune(staging())
    else:
        shutil.rmtree(staging(), ignore_errors=True)
    for ctx in sorted(rows):
        ov = os.path.join(base(), ctx, "OVERVIEW.md")
        n = len(knowledge.read(ov)) // 4
        if n > C.overview_budget:
            print(f"WARN {ctx}/OVERVIEW.md ~{n} tokens, above knowledge.overviewBudget {C.overview_budget} — condense it")
    if ids:
        print("ids: " + ", ".join(f"{k} → {v}" for k, v in ids.items()))
    indexed, _, _ = knowledge_index.refresh(C)
    if knowledge_index.write_index_md(C, indexed):
        print("INDEX.md written")
    return 0


def prune(top):
    """Remove the folders left empty under the staging once some drafts are applied."""
    for d, _, _ in sorted(os.walk(top), key=lambda w: -len(w[0])):
        if d != top and not os.listdir(d):
            os.rmdir(d)


def sort_key(oid):
    order = {"CU": 0, "RM": 1, "D": 2, "ADR": 3}
    return (order[knowledge.kind_of(oid)], oid)


# --- main ----------------------------------------------------------------------------------
def levels(arg):
    out = set(arg.split(",")) - {""}
    if not out <= set(LEVELS):
        usage(f"levels are {', '.join(LEVELS)}")
    return out


def main(argv):
    global C, MERGE, DRY
    if not argv:
        usage()
    cmd, rest = argv[0], argv[1:]
    ctxs, accept, drop, keep, args = [], set(), set(), set(), []
    it = iter(rest)
    for a in it:
        if a == "--merge":
            MERGE = next(it, "")
            if not re.match(r"^[A-Za-z0-9][A-Za-z0-9_-]*$", MERGE):
                usage("--merge takes the spec's code")
        elif a == "--dry-run":
            DRY = True
        elif a == "--context":
            ctxs = [x for x in next(it, "").split(",") if x]
        elif a == "--accept":
            accept = levels(next(it, ""))
        elif a == "--drop":
            drop = levels(next(it, ""))
        elif a == "--keep":
            keep = set(next(it, "").split(",")) - {""}
        elif a.startswith("-"):
            usage(f"unknown option {a}")
        else:
            args.append(a)
    if accept & drop:
        usage("a level is either accepted or dropped")
    try:
        C = kit_config.load()
    except kit_config.KitConfigError as e:
        print(f"kit.config.json: {e} — cctoolkit doctor", file=sys.stderr)
        return 3
    if MERGE and (cmd not in ("status", "apply") or ctxs):
        usage("--merge goes with status or apply, without --context")
    if MERGE and not os.path.isdir(staging()):
        print(f"nothing staged for {MERGE} — cctoolkit knowledge-merge stage <plan>", file=sys.stderr)
        return 1
    if cmd == "init" and not args and not ctxs:
        return init()
    if cmd == "status" and not args:
        return status(ctxs)
    if cmd == "validate" and ctxs and not args and (accept or drop):
        return validate(set(ctxs), accept, drop, keep)
    if cmd == "rename" and len(args) == 3:
        return rename(*args)
    if cmd == "retire" and len(args) == 2:
        return retire(*args)
    if DRY and cmd != "apply":
        usage("--dry-run goes with apply")
    if cmd == "apply" and not args:
        return apply(ctxs)
    if cmd == "mark" and ctxs and not args:
        busy = sorted({context_of_rel(r) for r in staged_files()} & set(ctxs))
        if busy:
            print(f"knowledge-write: drafts are staged for {', '.join(busy)} — apply them, or clear them first", file=sys.stderr)
            return 1
        return apply(ctxs)
    usage()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
