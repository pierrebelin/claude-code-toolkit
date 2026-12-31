#!/usr/bin/env python3
"""The plan page: a plan read before its run, its batches followed live, its gaps and tests judged, in a browser.

    cctoolkit plan-review [PLAN | FOLDER] [--no-open] [--port N] [--idle H]   # address of the page, server started if needed
    cctoolkit plan-review --stop                                              # stop the repository's server
    cctoolkit plan-review PLAN --out FILE.html                                # one frozen page, no server

One server per repository, its worktrees included: it lists every `todo/*/*-PLAN.md`; a plan given opens on it. A plan
delivered and archived (`run.archive`) leaves the list and stays readable, read only, at the address it had.
Prints `page=<address>`, or `page=down — <why>` and exit 1. The server runs detached on 127.0.0.1, and stops after
`--idle` hours (4) with no page asking for data and no plan moving. A server started by another version of this
script is replaced. Its address and token live in `<git common dir>/cctoolkit-plan-review.json`, its errors in the
`.log` beside it.

Everything is computed from the batch sheets and git, never from what an agent declares. The run's work file only
gives progress, times and test cases, the batch reports only why a batch is blocked, audit gaps and decisions. A message
sent to a batch appends a `note` line to `run/.page.jsonl` of its plan (lib/pane_file.py), handed to the batch's agents
at their next tool call; an answer to a decision of the run a `validation` line, applied by `cctoolkit run-validate`;
an answer to the question of a blocked batch a `reply` line, taken by the run that waits for it (`cctoolkit run-question take`).
Nothing else is written in the repository. Test methods are told apart in C# (xUnit) only: in another
language a changed test file is listed whole. A planned test absent under its name is `moved` when the batch wrote it
under another class or module, `explained` when the batch report says why, `missing` otherwise.

The page's words are in `language.docs` when `lib/plan-review.<code>.json` holds them, in English otherwise.
"""
import argparse
import copy
import difflib
import hashlib
import html
import http.client
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

LIB = Path(__file__).resolve().parent.parent / "lib"
sys.path.insert(0, str(LIB))
import kit_config  # noqa: E402
import pane_file  # noqa: E402
import planned_tests  # noqa: E402
from planned_tests import houses, named  # noqa: E402

PORT = 8791
IDLE_HOURS = 4.0
ACTIVE = 1800  # seconds without an event before a run counts as stopped
WORDS = {}


def say(text, *args):
    """`text` in the page's language, `{0}`… filled in."""
    word = WORDS.get(text, text)
    return (word if isinstance(word, str) else word[0]).format(*args)


def load_words(root):
    """(language, words) of the repository's `language.docs`."""
    try:
        lang = kit_config.load(str(root)).data.get("language", {}).get("docs", "en")
    except (kit_config.KitConfigError, AttributeError):
        lang = "en"
    f = LIB / f"plan-review.{lang}.json"
    if not re.fullmatch(r"[A-Za-z-]{2,10}", str(lang)) or not f.is_file():
        return "en", {}
    return lang, json.loads(f.read_text(encoding="utf-8"))


@lru_cache(maxsize=64)
def _roots(repo, _stamp):
    try:
        config = kit_config.load(repo)
        return tuple(config.source_roots), tuple(config.test_roots)
    except kit_config.KitConfigError:
        return ("src",), ("tests",)


def roots(repo):
    """(source roots, test roots) of a repository, segment globs."""
    return _roots(str(repo), stamp(Path(kit_config.config_path(str(repo)))))


@lru_cache(maxsize=64)
def _archive(repo, _stamp):
    try:
        return kit_config.load(repo).archive_dir
    except kit_config.KitConfigError:
        return ""


def paperwork(repo, path):
    """The plans' own documents, live or archived, and the kit's worktrees: no batch is judged on them."""
    archive = _archive(str(repo), stamp(Path(kit_config.config_path(str(repo)))))
    return path.startswith(("todo/", ".claude/worktrees/", *([archive + "/"] if archive else [])))


def under(path, globs):
    return any(re.match(kit_config.glob_to_ere(g) + "/", path) for g in globs)


ASSERT = re.compile(r"\b(?:Assert\w*|Verify\w*)\s*[.(<]")
TEST_ATTR = re.compile(r"^[ \t]*\[(?:\w*Fact|\w*Theory)\b", re.M)
SIGNATURE = re.compile(r"\b(?:public|internal)\s+(?:async\s+)?[\w<>\[\],.? ]+?\s+(\w+)\s*\(")
CLASS = re.compile(r"^[ \t]*(?:(?:public|internal|sealed|abstract|partial|file)\s+)*class\s+(\w+)", re.M)


def git(repo, *args, check=True):
    p = subprocess.run(["git", "--no-optional-locks", "-c", "core.quotepath=off", "-C", str(repo), *args], capture_output=True)
    if check and p.returncode:
        raise SystemExit(f"git {' '.join(args)} ({repo}): {p.stderr.decode('utf-8', 'replace').strip()}")
    return p.stdout.decode("utf-8", "replace") if not p.returncode else ""


def blobs(repo, specs):
    """{`rev:path`: text} in one git process; a missing object is ''."""
    specs = list(dict.fromkeys(specs))
    if not specs:
        return {}
    raw = subprocess.run(["git", "-C", str(repo), "cat-file", "--batch"], capture_output=True,
                         input="".join(x + "\n" for x in specs).encode("utf-8")).stdout
    out, i = {}, 0
    for spec in specs:
        n = raw.index(b"\n", i)
        head, i = raw[i:n].split(b" "), n + 1
        if head[-1] == b"missing":
            out[spec] = ""
            continue
        size = int(head[-1])
        out[spec] = raw[i:i + size].decode("utf-8", "replace").lstrip("\ufeff").replace("\r\n", "\n")
        i += size + 1
    return out


# --- C#: test methods told apart -------------------------------------------------------------------

def skip_literal(s, i):
    """Index after the comment or literal starting at i; i when none does."""
    if s.startswith("//", i):
        n = s.find("\n", i)
        return len(s) if n < 0 else n
    if s.startswith("/*", i):
        n = s.find("*/", i)
        return len(s) if n < 0 else n + 2
    raw = re.compile(r'\$*("{3,})').match(s, i)
    if raw:
        n = s.find(raw[1], raw.end())
        return len(s) if n < 0 else n + len(raw[1])
    verbatim = re.compile(r'(?:@\$?|\$@)"').match(s, i)
    if verbatim:
        m = re.compile(r'(?:[^"]|"")*"').match(s, verbatim.end())
        return m.end() if m else len(s)
    m = re.compile(r'\$?"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])+\'').match(s, i)
    return m.end() if m else i


def matching(s, i):
    """Index after the end of the block opened at i."""
    depth = 0
    while i < len(s):
        j = skip_literal(s, i)
        if j > i:
            i = j
            continue
        if s[i] in "({[":
            depth += 1
        elif s[i] in ")}]":
            depth -= 1
            if not depth:
                return i + 1
        i += 1
    return len(s)


def body_end(s, i):
    """End of the body of a method whose parameter list ends at i."""
    while i < len(s):
        j = skip_literal(s, i)
        if j > i:
            i = j
        elif s[i] == "{":
            return matching(s, i)
        elif s.startswith("=>", i):
            i += 2
            while i < len(s) and s[i] != ";":
                j = skip_literal(s, i)
                i = j if j > i else matching(s, i) if s[i] in "({[" else i + 1
            return i + 1
        else:
            i += 1
    return len(s)


def parse_tests(src):
    """({Class.Method: text}, the rest of the file without its tests)."""
    tests, rest, pos = {}, [], 0
    for m in TEST_ATTR.finditer(src):
        if m.start() < pos:
            continue
        start = m.start()
        while start:
            prev = src.rfind("\n", 0, start - 1) + 1
            if not src[prev:start].strip().startswith("["):
                break
            start = prev
        sig = SIGNATURE.search(src, m.end())
        if not sig:
            continue
        end = body_end(src, matching(src, sig.end() - 1))
        owner = [c for c in CLASS.finditer(src, 0, start)]
        cls = owner[-1][1] if owner else "?"
        tests[f"{cls}.{sig[1]}"] = dedent(src[start:end])
        rest.append(src[pos:start])
        pos = end
    rest.append(src[pos:])
    return tests, "".join(rest)


def dedent(text):
    lines = text.strip("\n").split("\n")
    pad = min((len(x) - len(x.lstrip()) for x in lines if x.strip()), default=0)
    return "\n".join(x[pad:].rstrip() for x in lines)


def squash(text):
    text = re.sub(r"^\s*//.*$", "", text, flags=re.M)
    return re.sub(r"\s+", "", text)


def assertions(text):
    """What the test demands: its assertions and its data rows."""
    cases = [squash(x) for x in re.findall(r"^\s*\[(?:InlineData|MemberData|ClassData)\b.*$", text, re.M)]
    return sorted(cases + [squash(x) for x in text.split(";") if ASSERT.search(x)])


def udiff(old, new):
    return "\n".join(list(difflib.unified_diff(old.split("\n"), new.split("\n"), lineterm="", n=4))[2:])


# --- Changes of a batch -----------------------------------------------------------------------------

def changed_files(repo, base, rev):
    """[(status, old path, new path)]; rev None = the working tree."""
    raw = git(repo, "diff", "-M", "--name-status", base, *([rev] if rev else []))
    out = []
    for line in raw.splitlines():
        p = line.split("\t")
        if len(p) >= 2:
            out.append((p[0][0], p[1], p[-1]))
    if not rev:
        out += [("A", p, p) for p in git(repo, "ls-files", "--others", "--exclude-standard").splitlines()]
    return [x for x in out if not paperwork(repo, x[2])]


def read_disk(repo, path):
    f = Path(repo) / path
    return f.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n") if f.is_file() else ""


def diff_tests(repo, base, rev):
    """(test changes, changed test files, production files, snapshots, files outside the declared folders). A file out
    there is a test by its name or folder, production when it is code, neither otherwise; the last list holds them all."""
    changes, support, production, snapshots, outside = [], [], [], [], []
    files = changed_files(repo, base, rev)
    source, testing = roots(repo)
    declared = (*source, *testing)

    def tested(path):
        return under(path, testing) or not under(path, declared) and planned_tests.is_test(path)

    texts = blobs(repo, [f"{base}:{old}" for s, old, new in files if s != "A" and tested(old)]
                  + [f"{rev}:{new}" for s, old, new in files if rev and s != "D" and tested(new)])
    for status, old, new in files:
        if not (under(new, declared) or under(old, declared)):
            outside.append(new)
        if under(new, source) or under(old, source):
            production.append(new)
            continue
        if not (tested(new) or tested(old)):
            if planned_tests.is_code(new):
                production.append(new)
            continue
        a = "" if status == "A" else texts.get(f"{base}:{old}", "")
        b = "" if status == "D" else texts.get(f"{rev}:{new}", "") if rev else read_disk(repo, new)
        if ".verified." in new:
            if a != b:
                snapshots.append({"path": new, "diff": udiff(a, b)})
            continue
        if not new.endswith(".cs"):
            support.append({"path": new, "diff": udiff(a, b)})
            continue
        ta, ra = parse_tests(a)
        tb, rb = parse_tests(b)
        gone, born = [k for k in ta if k not in tb], [k for k in tb if k not in ta]
        for k in tb.keys() & ta.keys():
            if squash(ta[k]) != squash(tb[k]):
                kind = "assert" if assertions(ta[k]) != assertions(tb[k]) else "setup"
                if kind == "setup" and squash(re.sub(r"\[Trait\(.*?\)\]", "", ta[k])) == squash(
                        re.sub(r"\[Trait\(.*?\)\]", "", tb[k])):
                    kind = "trait"
                changes.append({"test": k, "kind": kind, "path": new, "diff": udiff(ta[k], tb[k])})
        changes += [{"test": k, "kind": "added", "path": new, "diff": udiff("", tb[k])} for k in born]
        changes += [{"test": k, "kind": "removed", "path": new, "diff": udiff(ta[k], "")} for k in gone]
        if (ta or tb) and not (set(ta) ^ set(tb)) and squash(ra) == squash(rb):
            continue
        if squash(ra) != squash(rb):
            support.append({"path": new, "diff": udiff(ra, rb)})
    return changes, support, production, snapshots, outside


_COMMITS, _FOUND, _TEXTS, _LOGS = {}, {}, {}, {}


def commit_tests(repo, sha):
    """`diff_tests` of a commit: it never changes, read once per process."""
    if (repo, sha) not in _COMMITS:
        _COMMITS[repo, sha] = diff_tests(repo, f"{sha}^", sha)
    return copy.deepcopy(_COMMITS[repo, sha])


def attach_snapshots(changes, snapshots):
    """A changed snapshot is a changed assertion of the test reading it (prefix `Class.Method`)."""
    by_name = {c["test"]: c for c in changes}
    for s in snapshots:
        stem = Path(s["path"]).name.split(".verified.")[0]
        m = re.match(r"(\w+\.\w+)", stem)
        full = m[1] if m else stem
        name = next((k for k in sorted(by_name, key=len, reverse=True) if full.startswith(k)), None)
        if not name:
            name = re.match(r"(\w+\.[A-Za-z0-9]+(?:_When[A-Za-z0-9]+)?)", full)[1] if m else stem
            by_name[name] = {"test": name, "kind": "snapshot", "path": s["path"], "diff": ""}
            changes.append(by_name[name])
        c = by_name[name]
        c["snapshot"] = True
        if c["kind"] in ("setup", "trait"):
            c["kind"] = "snapshot"
        c["diff"] += ("\n\n" if c["diff"] else "") + f"@@ snapshot {Path(s['path']).name}\n{s['diff']}"


# --- Plan, sheets, reports --------------------------------------------------------------------------

def table_batches(text):
    """The rows of the plan's batch table, each column found by its title: `Repo` and `RM/CU` are optional."""
    out, at = {}, None
    for line in text.splitlines():
        if not line.startswith("|"):
            if out:
                break
            at = None
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if at is None:
            titles = [kit_config.fold(c) for c in cells]
            at = {name: next((i for i, t in enumerate(titles) if t in known), None) for name, known in COLUMNS.items()}
            if at["id"] is None or at["deps"] is None:
                at = {}
        elif at and re.fullmatch(r"F\d+", cells[at["id"]] if at["id"] < len(cells) else ""):
            row = {name: cells[i] if i is not None and i < len(cells) else "" for name, i in at.items()}
            row["deps"] = [d for d in dict.fromkeys(re.findall(r"F\d+", row["deps"])) if d != row["id"]]
            out.setdefault(row["id"], row)
    return list(out.values())


COLUMNS = {"id": {"batch", "lot"}, "intent": {"intent", "intention"}, "deps": {"depends on", "depend de"}, "repo": {"repo", "depot"}}


def read_plan(plan):
    text = plan.read_text(encoding="utf-8")
    batches = table_batches(text)
    # A batch added along the way may only have a heading, no row in the table.
    seen = {b["id"] for b in batches}
    for bid in dict.fromkeys(re.findall(r"^### (?:Batch|Lot) (F\d+) — ", text, re.M)):
        if bid not in seen:
            batches.append({"id": bid, "intent": "", "repo": "", "deps": []})
    title = re.sub(r"^#\s*\S+\s*—\s*", "", text.splitlines()[0])
    for b in batches:
        head = re.search(rf"^### (?:Batch|Lot) {b['id']} — (.*)$", text, re.M)
        b["title"] = re.sub(r"\s*—\s*[✅⬜🚧⛔❌].*$", "", head[1]) if head else b["intent"]
        b["done"] = bool(head and "✅" in head[1])
    return title, batches


def read_sheet(path):
    if not path.is_file():
        return {"cycles": [], "declaratives": []}, ""
    text = path.read_text(encoding="utf-8")
    section = text.split("\n## Cycles", 1)
    m = re.search(r"```json\n(.*?)```", section[1], re.S) if len(section) > 1 else None
    return (json.loads(m[1]) if m else {"cycles": [], "declaratives": []}), text


def read_cases(run):
    """{batch: {Class.Method: case}} from the run work file, last state of each cycle."""
    cases, journal = {}, run / ".work.jsonl"
    if journal.is_file():
        for line in journal.read_text(encoding="utf-8").splitlines():
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get("kind") == "cycle":
                state = d.get("state") or {}
                for row in (state.get("red") or {}).get("table") or []:
                    cases.setdefault(d["batch"], {})[row.get("test", "")] = (row.get("case", ""), state.get("behaviour"))
    return cases


def read_lines(path):
    out = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines() if path.is_file() else []:
        try:
            out.append(json.loads(line))
        except ValueError:
            pass  # line being written
    return [d for d in out if isinstance(d, dict)]


CYCLE_STEP = re.compile(r"^(RED|GREEN) (.+)$")


def same_start(whole, cut):
    """`cut` is `whole`, or its beginning closed by `…` (`short` of run-lot)."""
    return whole == cut or cut.endswith("…") and whole.startswith(cut[:-1])


def cycle_done(state):
    """Its GREEN passed, or none is due: a behaviour already in place, or a RED that wrote no test and says why."""
    red, green = state.get("red") or {}, state.get("green") or {}
    if green.get("status") == "GREEN" and green.get("exit") in (0, None):
        return True
    if red.get("status") == "ALREADY_GREEN":
        return not red.get("pendingRipple")
    return red.get("table") == [] and bool(red.get("removed") or red.get("unreachable"))


def lot_phases():
    """The phases of run-lot, read off its `meta`: the one list of them."""
    meta = (LIB.parent / "workflows" / "run-lot.js").read_text(encoding="utf-8").split("\n}\n", 1)[0]
    return re.findall(r"\{ title: '([^']+)'", meta)


# An agent the engine gave no phase, by its label (`label:` of run-lot.js).
PHASE_OF = [(r"RED |GREEN |diagnose ", 1), (r"suites", 2), (r"pre-audit", 3), (r"audit|capture|security|fix|review", 4), (r"report", 5)]


def read_agents(mem, waves, working):
    """(phases of the batch's last run, its agents still at work). A phase runs while one of its agents does, or while
    it is the last one begun; an agent silent longer than `ACTIVE` was cut."""
    every = list(mem.get("crew", {}).values())
    run = every[-1]["run"] if every else ""
    every = [a for a in every if a["run"] == run]
    if not every:
        return [], []
    titles, now, by, tries = lot_phases(), time.time(), {}, {}
    for a in every:
        if a["phase"] not in titles:
            a["phase"] = titles[next((i for p, i in PHASE_OF if re.match(p, a["label"])), 0)]
        name = re.sub(r"( \+GREEN)?( (haiku|sonnet|opus))?$", "", a["label"])
        tries[name] = a["n"] = tries.get(name, 0) + 1
        a["name"] = name
        by.setdefault(a["phase"], []).append(a)
    begun = max(titles.index(p) for p in by)
    out = []
    for i, title in enumerate(titles):
        mine = by.get(title, [])
        on = working and (i == begun or any(not a["end"] and now - a["last"] < ACTIVE for a in mine))
        p = {"title": title, "state": "on" if on and mine else "done" if i <= begun else "todo"}
        if mine:
            p["at"], p["end"] = min(a["at"] for a in mine), 0 if on else max(a["end"] or a["last"] for a in mine)
        seen = [int(m[1]) for a in mine if (m := re.match(r"RED \S+ w(\d+)\b", a["label"]))]
        if seen:
            p["wave"] = [max(seen), max(seen + waves)]
        out.append(p)
    return out, [a for a in every if working and not a["end"] and now - a["last"] < ACTIVE]


def pulse(run):
    """{agent id: [last tool, when]} (`run/.agents`), read at each poll: no file of the plan moves with it."""
    out = {}
    for f in (run / ".agents").glob("*"):
        try:
            out[f.name] = [f.read_text(encoding="utf-8"), f.stat().st_mtime]
        except OSError:
            pass
    return out


def method_of(test):
    """The method alone, as the run-lot-pane mod reads it (`methodNameOf`)."""
    return [x for x in re.split(r"::|[.\\/]", re.split(r"[\s(]", test.replace("`", "").strip())[0]) if x and x.lower() != "cs"][-1:]


def tally_tests(cycles, behaviours, written):
    """[green, total] of the batch's tests: planned and written, an unreachable one left out."""
    green = total = 0
    for c, x in zip(cycles, behaviours):
        table, gone = written.get(x["text"], ((), ()))
        names = {n for m in (*c.get("methods", []), *table) for n in method_of(str(m))} - {n for m in gone for n in method_of(str(m))}
        total += len(names)
        green += len(names) if x["progress"] == "green" else 0
    return [green, total]


def progress_of(cycle, seen):
    """`green` or `red` of a cycle among `seen` ({behaviour: progress}), "" when nothing was recorded."""
    now = seen.get(cycle["behaviour"], "")
    return "green" if cycle.get("guard") and now == "red" else now  # a guard has no GREEN: its test passes at once


SUMMARY = "summary.json"


def read_summary(run):
    """{batch: what `write_summary` kept of it}, for a page read once the work file is gone."""
    try:
        kept = json.loads((run / SUMMARY).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return kept if isinstance(kept, dict) else {}


def write_summary(folder):
    """`run/summary.json`: per batch, the state of its cycles, its tests [green, total] and its work time, read off the
    work file before a purge or the archive of the plan drops the lines they come from. What an earlier call kept stays
    when the work file knows less by now."""
    run = Path(folder) / "run"
    journal, kept = read_journal(run)[0], read_summary(run)
    for plan in Path(folder).glob("*-PLAN.md"):
        for b in read_plan(plan)[1]:
            mem, old = journal.get(b["id"]), kept.get(b["id"], {})
            if not mem or not mem["events"]:
                continue
            cycles = read_sheet(plan.parent / f"{plan.stem}-{b['id']}.md")[0]["cycles"]
            seen = {c["behaviour"]: progress_of(c, mem["progress"]) for c in cycles}
            if not any(seen.values()) and not worked(mem["events"]):
                continue
            tests = tally_tests(cycles, [{"text": c, "progress": p} for c, p in seen.items()], mem["written"])
            kept[b["id"]] = {"progress": {**old.get("progress", {}), **{c: p for c, p in seen.items() if p}},
                             "tests": max(tests, old.get("tests", [0, 0])),
                             "worked": max(round(worked(mem["events"])), old.get("worked", 0)),
                             "lastAt": max(last_event(mem), old.get("lastAt", 0))}
    if kept:
        (run / SUMMARY).write_text(json.dumps(kept, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")


def read_journal(run):
    """({batch: progress of its cycles, events, time set aside and why}, {batch: messages}, {entry: answer of the user})
    from the work file and the pane files."""
    batches, taken, notes, applied, beats, start = {}, {}, {}, {}, pulse(run), None

    def of(bid):
        return batches.setdefault(bid, {"progress": {}, "agents": {}, "crew": {}, "written": {}, "events": [], "aside": (0, ""), "launched": 0})
    for d in read_lines(run / ".work.jsonl"):
        said = str(d.get("text", "")) if d.get("kind") == "journal" else ""
        aside, started = ASIDE.match(said), START.match(said)
        b = of(aside[1] if aside else d.get("batch"))
        if aside:
            b["aside"] = (d.get("at", 0), aside[2])
        elif started:
            start = d.get("at", 0), started[1]
        else:
            begun = LAUNCHED.match(said) or TOGETHER.match(said)
            for bid in begun.groups() if begun else ():
                of(bid)["launched"] = d.get("at", 0)
        kind, at, text, bad, ref, step = d.get("kind"), d.get("at", 0), None, False, "", d.get("kind")
        if kind == "cycle":
            state = d.get("state") or {}
            name, green = state.get("behaviour", ""), cycle_done(state)
            b["progress"][name] = "green" if green else "red"
            red = state.get("red") or {}
            b["written"][name] = ([t.get("test", "") for t in red.get("table") or [] if isinstance(t, dict)],
                                  [u.get("method", "") for u in red.get("unreachable") or [] if isinstance(u, dict)])
            if green:
                b["agents"].pop(name, None)
            text, ref, step = say("Green") if green else say("Red test written"), name, "green" if green else "red"
        elif kind == "agent" and d.get("state") == "started":
            b["crew"].setdefault(d.get("id"), {
                "id": d.get("id"), "run": d.get("run", ""), "label": d.get("label") or say("agent"), "phase": d.get("phase", ""),
                "at": at, "end": 0, "tool": beats.get(d.get("id"), ["", 0])[0], "last": max(at, beats.get(d.get("id"), ["", 0])[1])})
        elif kind == "agent":
            if d.get("id") in b["crew"]:
                b["crew"][d["id"]]["end"] = at
        elif kind == "cycle-agent":
            ref, n, on = d.get("behaviour", ""), d.get("n", 1), d.get("state") == "started"
            b["agents"][ref] = {"on": on, "n": n, "at": at}
            step, bad = "start" if on else "refused", not on
            text = (say("Attempt {0} started", n) if on else
                    say("Attempt {0} refused: {1} {2}", n, "", d.get("reason", "")).replace("  ", " ")[:420])
        elif kind == "attempt":
            # Written by attempt n: why the one before it was refused. Its step cuts the behaviour at 60 characters.
            n, cycle = d.get("n"), CYCLE_STEP.match(d.get("step", ""))
            n, ref = n - 1 if isinstance(n, int) else "?", cycle[2] if cycle else ""
            if not (ref and any(e["step"] == "refused" and e["n"] == n and same_start(e["ref"], ref) for e in b["events"])):
                text, bad = say("Attempt {0} refused: {1} {2}", n, d.get("step", "") if not cycle else cycle[1], d.get("reason", ""))[:420], True
        elif kind == "test-edit" and (d.get("removed") or d.get("added")):
            text = say("Expectation changed after the red test: {0}", Path(d.get("file", "")).name)
            ref = d.get("cycle") or ""
        elif kind == "closing":
            text = say("Batch closing")
        elif kind == "question":
            asked = (d.get("payload") or d).get("questions") or []
            text = say("Question from the run: {0}", " / ".join(q.get("question", "") for q in asked))
            b["question"] = {**d, "asked": asked}
        elif kind == "answer":
            b["answer"] = d
        elif kind == "ack" and d.get("what") == "resumed":
            text = say("Resumed with your answer: {0}", said_of(d.get("text", "")))
            b["question"] = None
        elif kind == "ack" and d.get("what") == "note-taken":
            taken.setdefault(d.get("ref"), set()).add(d.get("agent"))
        elif kind == "ack" and d.get("what") == "applied":
            applied[d.get("ref")] = d
            b["reopened"] = b.get("reopened") or bool(d.get("reopened"))
        if text:
            b["events"].append({"at": at, "text": text, "bad": bad, "ref": ref, "step": step, "n": d.get("n")})
    lines, answers = pane_file.read(run), {}
    replies = pane_file.last_by_id(lines, "reply")
    if start:
        # The run takes up every batch of the plan: one an earlier run blocked waits for nobody any more. Under
        # `--only` and `--until`, the batch named; one it depends on, at its own launch.
        at, scope = start
        for bid in {p[1] for p in map(BATCH_FILE.search, map(str, [*run.glob("batches/F*.md"), *run.glob("*-aside-F*.patch")])) if p} | {x for x in batches if x}:
            if scope in (None, bid):
                of(bid)["taken"] = at
    for b in batches.values():
        q = b.get("question")
        if q:
            given = [(a.get("at", 0), t) for a, t in (
                (replies.get(q.get("id"), {}), replies.get(q.get("id"), {}).get("text", "")),
                (b.get("answer") or {}, " ".join(str(x.get("text", "")) for x in (b.get("answer") or {}).get("answers", []))))
                if t and a.get("at", 0) >= q.get("at", 0)]
            b["question"] = {"id": q.get("id"), "text": " ".join(str(x.get("question", "")) for x in q["asked"]),
                             "options": [str(o) for x in q["asked"] for o in x.get("options") or []],
                             "best": " ".join(str(x.get("recommendation") or "") for x in q["asked"]),
                             "answer": max(given)[1] if given else ""}
    for key, v in pane_file.last_by_id(lines, "validation").items():
        done = applied.get(key, {})
        done = done if done.get("at", 0) >= v.get("at", 0) else {}
        answers[key] = {"decision": v.get("decision"), "text": v.get("text", ""), "at": v.get("at", 0),
                        "applied": bool(done), "relaunch": done.get("relaunch", "")}
    said = pane_file.last_by_id(lines, "note").values()
    for n in sorted(said, key=lambda x: x.get("at") or 0):
        notes.setdefault(n.get("batch"), []).append(
            {"at": n.get("at", 0), "text": n.get("text", ""), "taken": len(taken.get(n.get("id"), ()))})
    return batches, notes, answers


def said_of(text):
    return {"RETRY": say("try again as it is"), "STOP": say("leave it aside")}.get(text, text)


def run_state(run):
    """`waiting`: a run waits for an answer now; `on`: one is at work and will look at it; `off`: the next one will."""
    try:
        if time.time() - (run / ".waiting").stat().st_mtime < 150:  # touched every 20 s by `run-question take`
            return "waiting"
    except OSError:
        pass
    lines = read_lines(run / ".work.jsonl")
    stamp = next((d["run"] for d in reversed(lines) if d.get("kind") == "journal" and d.get("run")), None)
    ended = not stamp or (run / f"{stamp}.md").is_file()
    return "off" if ended or time.time() - max((d.get("at", 0) for d in lines), default=0) > ACTIVE else "on"


ASIDE = re.compile(r"^(F\d+) ✗ — set aside — (.*?)(?: — patch (\S+))?$")
START = re.compile(r"^start .* — scope (?:--(?:only|until) (F\d+)|.*)$")
LAUNCHED = re.compile(r"^(F\d+) launched — ")
TOGETHER = re.compile(r"^(F\d+) ∥ (F\d+) — ")
BATCH_FILE = re.compile(r"(F\d+)\.(?:md|patch)$")


def blocked(run, bid, mem):
    """Why a batch without a commit waits for the user, "" when it does not: set aside or its report `BLOCKED`, nothing
    recorded since, no later run having it to do. The journal line goes at the next run, the patch and the report stay."""
    report = run / "batches" / f"{bid}.md"
    text = report.read_text(encoding="utf-8") if report.is_file() else ""
    stopped = re.search(r"^## (?:STATUS|STATUT) — (?:BLOCKED|BLOQUÉ)", text, re.M)
    at = max([mem.get("aside", (0, ""))[0], report.stat().st_mtime if stopped else 0,
              *(p.stat().st_mtime for p in run.glob(f"*-aside-{bid}.patch"))])
    since = max([e["at"] for e in mem.get("events", []) if e["step"] != "question"]
                + [a["at"] for a in mem.get("crew", {}).values()] + [mem.get("taken", 0), mem.get("launched", 0)])
    if not at or at < since - 1:
        return ""
    why = re.search(r"^(?:Reason|Raison)\s*:\s*(.+)$", text, re.M) if stopped else None
    return mem.get("aside", (0, ""))[1] or (why[1].strip() if why else "") or say("Set aside by the run, reason not recorded.")


def shipped(b, commits, mem):
    """Delivered: committed, whatever its heading says, unless an answer of the user reopened it: its commit stays, its
    work is to come until `✅ DONE` is back."""
    return bool(commits) and (b["done"] or not mem.get("reopened"))


def state_of(b, commits, delivered, why, working):
    """The state of a batch, the same on the home page and in its plan; `delivered` is `shipped`, read before the sheet's
    own `✅` counts in `done`."""
    if delivered:
        return "done"
    return "blocked" if why else "running" if working else "nocommit" if b["done"] and not commits else "todo"


def last_event(mem):
    return max([e["at"] for e in mem.get("events", [])] + [max(a["last"], a["end"]) for a in mem.get("crew", {}).values()] + [mem.get("launched", 0)])


def worked(events):
    """Seconds between the events of a batch, a silence over `ACTIVE` left out: the run was stopped."""
    at = sorted(e["at"] for e in events)
    return sum(b - a for a, b in zip(at, at[1:]) if b - a <= ACTIVE)


def entry_id(batch, step, text):
    """The id the run-lot-pane mod gives a `## To validate` entry (`entryIdOf`): an answer given there shows here."""
    h = 0x811C9DC5
    for c in f"{batch}|{step}|{text}":
        h = (h ^ ord(c)) * 0x01000193 & 0xFFFFFFFF
    return f"v-{h:08x}"


def entry_of(batch, bullet):
    """A bullet `<step> — <text> (<why>)`, cut as the mod's `toValidateOf` does."""
    step, dash, body = bullet.partition(" — ")
    step, body = (step.strip(), body.strip()) if dash else ("Entry", bullet)
    why = re.search(r"\s\(([^()]+)\)$", body)
    text = body[:why.start()].strip() if why else body
    return {"id": entry_id(batch, step, text), "step": step, "text": text, "why": why[1] if why else ""}


def read_report(path):
    if not path.is_file():
        return None
    text = path.read_text(encoding="utf-8")

    def section(*names):
        m = re.search(rf"^## (?:{'|'.join(names)})\b[^\n]*\n(.*?)(?=^## |\Z)", text, re.S | re.M)
        lines = [x.strip()[2:].strip() for x in (m[1].splitlines() if m else []) if re.match(r"\s*[-*] ", x)]
        return [x for x in lines if not re.match(r"(?:None|Aucune?)\b", x)]

    status = re.search(r"^## (?:STATUS|STATUT) — (\w+)", text, re.M)
    entries = [entry_of(path.stem, x) for x in section("To validate", "À valider")]
    for x in section("Irreversible choices"):
        e = entry_of(path.stem, x)
        known = next((k for k in entries if k["id"] == e["id"]), None)
        if not known:
            entries.append(known := e)
        known["irreversible"] = True
    kept = "fix objection, gap left as it was: "  # frozen literal, written by run-lot
    gaps, objections, fixed = [], [], []
    for g in section("Audit gaps"):
        body = g.split(" (evidence:")[0]
        gaps.append({"text": body, "open": "; not applied" in g, "full": g})
    for e in [e for e in entries if e["step"] == "Audit"]:
        # The same open gap, listed again to be answered: one line on the page. One fixed with no second audit is no
        # decision of the run: listed apart, the missing audit said.
        same = [g for g in gaps if e["text"].startswith(g["text"])]
        gap = next((g for g in same if g["open"]), None)
        if gap:
            gap["entry"] = e["id"]
        elif same:
            fixed.append({"text": e["text"], "entry": e["id"], "why": e["why"]})
        elif e["text"].startswith(kept):
            objections.append({"text": e["text"][len(kept):], "entry": e["id"]})
        else:
            continue
        e["shown"] = True
    closing = section("Closing summary")
    return {"status": status[1] if status else "?", "gaps": gaps, "objections": objections, "fixed": fixed, "entries": entries,
            "alone": section("Decided alone"),
            # Why a planned test is absent: the run's own list, then what the audit accepted — an open gap never does.
            "unwritten": section("Planned tests not written"),
            "audited": [x for x in closing if x.startswith("Audit minor: ")] + [g["full"] for g in gaps if not g["open"]]}


LOG = "%H%x1f%s%x1f%(trailers:key=Kit-Batch,valueonly,separator=%x2C)%x1f%ad"


def find_commits(log, code, bid):
    out = []
    for line in log.splitlines():
        if code not in line:
            continue
        sha, subject, trailer, date = line.split("\x1f")
        if trailer.strip() == f"{code}/{bid}" or re.match(rf"\w+\({re.escape(code)}\): batch {bid}\b", subject):
            out.append((sha, date))
    return out[::-1]


def log_of(repo):
    """(HEAD, its log) of a repository, the log read again only when HEAD moved; empty without a commit or a folder."""
    head = git(repo, "rev-parse", "-q", "--verify", "HEAD", check=False).strip() if repo.is_dir() else ""
    if head and _LOGS.get(repo, ("",))[0] != head:
        _LOGS[repo] = head, git(repo, "log", "--date=short", f"--format={LOG}", "-3000", head)
    return _LOGS[repo] if head else ("", "")


# --- Assembly ---------------------------------------------------------------------------------------

RULE_ID = r"(?:[A-Z][A-Z0-9]*-)*(?:RM|CU)-\d+"  # `CAT-RM-001` with a knowledge base, `RM-01` without


def cites(text, test):
    """The sheet names this test, `Class.Method` or the method alone."""
    method = re.escape(test.split(".")[-1])
    return bool(re.search(rf"\b{re.escape(test)}\b|(?<![\w.]){method}\b", text))


def assign(changes, sheet, sheet_text, cases, exists):
    """Files each test: under its behaviour, off the sheet, or with no change of behaviour."""
    behaviours, by_test, by_class, cited = [], {}, {}, set()
    for c in sheet["cycles"]:
        ids = list(dict.fromkeys(re.findall(rf"(?<![\w-]){RULE_ID}\b", c.get("rmcu") or "")))
        b = {"id": c["id"], "text": c["behaviour"], "ids": ids, "level": c.get("level", ""), "tests": []}
        behaviours.append(b)
        for m in c.get("methods", []):
            by_test[m] = b
            by_class.setdefault(m.split(".")[0], []).append(b)
    # An existing test the sheet says it replaces, removes or adapts is planned, even outside `methods`.
    for c, b in zip(sheet["cycles"], behaviours):
        text = json.dumps(c, ensure_ascii=False)
        for ch in changes:
            if ch["test"] not in by_test and cites(text, ch["test"]):
                by_test[ch["test"]] = b
                cited.add(ch["test"])
    by_text = {b["text"]: b for b in behaviours}
    planned = set(by_test) - cited
    # A planned test written under another class: the one new test of that name no cycle plans.
    for test in sorted(planned - {ch["test"] for ch in changes}):
        twins = [ch for ch in changes if ch["kind"] == "added" and ch["test"] not in by_test
                 and ch["test"].split(".")[-1] == test.split(".")[-1]]
        if len(twins) == 1:
            twins[0].update(kind="moved", plannedAs=test)
            by_test[twins[0]["test"]] = by_test[test]
            cited.add(twins[0]["test"])
            planned.discard(test)
    for test, (_, behaviour) in cases.items():
        if test not in by_test and behaviour in by_text:
            by_test[test] = by_text[behaviour]
    unexpected, neutral, seen = [], [], set()
    for ch in sorted(changes, key=lambda x: x["test"]):
        ch["case"] = cases.get(ch["test"], ("",))[0]
        seen.add(ch["test"])
        owner = by_test.get(ch["test"])
        if owner:
            ch["planned"] = ch["test"] in planned or ch["test"] in cited
            owner["tests"].append(ch)
        elif ch["kind"] in ("setup", "trait"):
            neutral.append(ch)
        else:
            near = {id(b): b for b in by_class.get(ch["test"].split(".")[0], [])}
            ch["near"] = [b["id"] for b in near.values()]
            ch["planned"] = cites(sheet_text, ch["test"])
            # A single cycle speaks of this class: the test reads with that behaviour.
            (next(iter(near.values()))["tests"] if len(near) == 1 else unexpected).append(ch)
    missing = []
    for test in sorted(planned - seen):
        state, path, why = exists(test)
        entry = {"test": test, "kind": state, "path": path, "why": why, "diff": "", "planned": True, "case": cases.get(test, ("",))[0]}
        by_test[test]["tests"].append(entry)
        if state == "missing":
            missing.append(test)
    order = {m: i for i, m in enumerate(m for c in sheet["cycles"] for m in c.get("methods", []))}
    order |= {ch["plannedAs"]: order.get(ch["plannedAs"], 9999) for ch in changes if ch.get("plannedAs")}
    for b in behaviours:
        b["tests"].sort(key=lambda t: (not t["planned"], order.get(t["test"], 9999), t["test"]))
    return behaviours, unexpected, neutral, missing


def files_with(repo, rev, name, changed=()):
    """The files holding the word `name` at `rev`, in the declared folders and the batch's own `changed` files; rev None
    = the working tree, files not yet added to git included."""
    key = repo, rev, name, tuple(changed)
    if not rev or key not in _FOUND:
        _FOUND[key] = [x.split(":", 1)[-1] if rev else x for x in git(
            repo, "grep", "-lw", *([] if rev else ["--untracked"]), "-e", name, *([rev] if rev else []), "--",
            *planned_tests.pathspecs(sum(roots(repo), ()), changed), check=False).splitlines()]
    return _FOUND[key]


def texts_with(repo, rev, name, changed=()):
    """{path: text} of `files_with`, read once per process at a commit."""
    if not rev:
        return {p: read_disk(repo, p) for p in files_with(repo, rev, name, changed)}
    key = repo, rev, name, tuple(changed)
    if key not in _TEXTS:
        paths = files_with(repo, rev, name, changed)
        texts = blobs(repo, [f"{rev}:{p}" for p in paths])
        _TEXTS[key] = {p: texts[f"{rev}:{p}"] for p in paths}
    return _TEXTS[key]


def written_at(repo, rev, test, changed=()):
    """The test is in the code at `rev`, under its class or module."""
    return any(planned_tests.writes(p, t, test) for p, t in texts_with(repo, rev, named(test)[1], changed).items())


def defined_in(repo, rev, name, changed=()):
    """The files defining `name` at `rev`, a function or a test title: a mere mention does not count."""
    return {p for p, t in texts_with(repo, rev, name, changed).items() if planned_tests.owners(p, t, name)}


def moved_to(repo, rev, base, test, planned, changed=()):
    """The one file where the batch wrote a planned test under another class or module, "" when none or several do.
    Never a file that had it before the batch, nor the file of another planned test of that name. C# tests are told
    apart by class: `assign` pairs them."""
    name = named(test)[1]
    others = [x for x in planned if x != test and named(x)[1] == name]
    found = {p for p, t in texts_with(repo, rev, name, changed).items() if not p.endswith(".cs")
             and planned_tests.owners(p, t, name) and not houses(p, named(test)[0])
             and not any(houses(p, named(x)[0]) or planned_tests.writes(p, t, x) for x in others)}
    found -= defined_in(repo, base, name, changed) if found and base else set()
    return found.pop() if len(found) == 1 else ""


def explained(repo, rev, test, report, changed=()):
    """Why the batch did not write a planned test, in the words of its report; "" when it does not say. The run's own
    list of the tests it did not write is enough; an audit line has to name the test that covers it, written."""
    if not report:
        return ""
    name = re.compile(rf"(?<!\w){re.escape(named(test)[1])}(?!\w)")
    said = next((x for x in report["unwritten"] if name.search(x)), "")
    if said:
        return said.partition(" — ")[2] or said
    for line in report["audited"]:
        if name.search(line):
            others = [w for w in dict.fromkeys(re.findall(r"\w{8,}", line)) if "_" in w and not name.fullmatch(w)]
            if any(defined_in(repo, rev, w, changed) for w in others[:6]):
                return line
    return ""


def batch_tree(repo, bid):
    """The worktree where run-plan runs the batch beside another one, None when it runs in the checkout."""
    tree = Path(kit_config.main_worktree(Path(repo).as_posix())) / ".claude" / "worktrees" / f"cctoolkit-batch-{bid}"
    return tree if (tree / ".git").exists() else None


def tree_changes(repo, tree):
    """`diff_tests` of a working tree; a batch worktree from where it left the checkout, its own commit included."""
    base = git(tree, "merge-base", "HEAD", git(repo, "rev-parse", "HEAD").strip(), check=False).strip() if tree != repo else ""
    changes, support, production, snapshots, outside = diff_tests(tree, base or "HEAD", None)
    attach_snapshots(changes, snapshots)
    return changes, support, production, [], outside


def owners(batches, batch_repo, sheets, mem, why):
    """({batch: changes of its working tree}, [(repository, changes of no batch)]).

    A checkout's changes go to one batch without a commit: the one whose sheet names a changed test, the latest at work
    first; else the one that just recorded something, never a blocked one, whose tree was put back."""
    mine, free = {}, {}
    for b in batches:
        repo = batch_repo[b["id"]]
        if not repo.is_dir():
            continue
        tree = batch_tree(repo, b["id"])
        active = time.time() - last_event(mem(b)) < ACTIVE
        if tree and active and not why[b["id"]]:
            mine[b["id"]] = tree_changes(repo, tree)
        else:
            free.setdefault(repo, []).append((b["id"], active))
    loose = []
    for repo, waiting in free.items():
        parts = tree_changes(repo, repo)
        order = sorted(waiting, key=lambda x: -last_event(mem({"id": x[0]})))
        owner = next((i for i, _ in order if any(cites(sheets[i][1], c["test"]) for c in parts[0])), None)
        owner = owner or next((i for i, active in order if active and not why[i]), None)
        if owner:
            mine[owner] = parts
        elif parts[0] or set(parts[2]) - set(parts[4]):
            loose.append((repo, parts))  # nothing of a batch: a fix made beside the plan
    return mine, loose


def worktrees(folder):
    """[(path, branch)] of the repository, the main checkout first; without the kit's batch worktrees, which serve a plan of another."""
    out = []
    for part in git(folder, "worktree", "list", "--porcelain").split("\n\n"):
        d = dict(x.partition(" ")[::2] for x in part.splitlines())
        path = Path(d.get("worktree", ""))
        if "worktree" in d and path.is_dir() and not path.name.startswith("cctoolkit-batch-"):
            out.append((path.resolve(), d.get("branch", "").removeprefix("refs/heads/") or say("detached")))
    return out


def repo_of(root, cell):
    """The repository of a batch: relative to the worktree, else to the main checkout (`../Other` from a nested worktree)."""
    if cell in ("", "—"):
        return root
    here = (root / cell).resolve()
    if here.is_dir():
        return here
    main = Path(git(root, "worktree", "list", "--porcelain").split("\n", 1)[0].partition(" ")[2])
    return (main / cell).resolve()


def count_files(changes, support, production, outside):
    """(production files, test files, the files outside the declared folders that are neither) of a batch."""
    tests = {x["path"] for x in (*changes, *support)}
    return len(set(production)), len(tests), sorted(set(outside) - tests - set(production))


def archive_of(root):
    """The folder delivered plans are archived in (`run.archive`), None when they stay under `todo/`."""
    try:
        name = kit_config.load(str(root)).archive_dir
    except kit_config.KitConfigError:
        name = ""
    return root / name if name else None


def first_place(plan, root):
    """Where a plan lay before its archive: the page keeps the address it had there."""
    archive = archive_of(root)
    return root / "todo" / plan.parent.name / plan.name if archive and plan.parent.parent == archive else plan


def build(plan):
    plan = plan.resolve()
    root = Path(git(plan.parent, "rev-parse", "--show-toplevel").strip()).resolve()
    code, folder = plan.parent.name, plan.parent
    title, batches = read_plan(plan)
    cases = read_cases(folder / "run")
    rules = {}
    for spec in folder.glob("SPEC-*.md"):
        for m in re.finditer(rf"^### ({RULE_ID}) — (.*?)\s*(?:<!--.*)?$", spec.read_text(encoding="utf-8"), re.M):
            rules[m[1]] = m[2]
    batch_repo = {b["id"]: repo_of(root, b["repo"]) for b in batches}
    logs = {r: log_of(r) for r in set(batch_repo.values())}
    run = folder / "run"
    journal, notes, answers = read_journal(run)
    summary = read_summary(run)
    commits_of = {b["id"]: find_commits(logs[batch_repo[b["id"]]][1], code, b["id"]) for b in batches}
    sheets = {b["id"]: read_sheet(folder / f"{plan.stem}-{b['id']}.md") for b in batches}

    def mem_of(b):
        return journal.get(b["id"], {"progress": {}, "events": []})

    waiting = [b for b in batches if not shipped(b, commits_of[b["id"]], mem_of(b))]
    why = {b["id"]: "" if b["done"] else blocked(run, b["id"], mem_of(b)) for b in waiting}
    mine, loose = owners(waiting, batch_repo, sheets, mem_of, why)

    def fill(b):
        repo = batch_repo[b["id"]]
        b["repoName"] = repo.name
        sheet, sheet_text = sheets[b["id"]]
        b["done"] = b["done"] or "✅" in sheet_text.split("\n", 1)[0]
        report = read_report(run / "batches" / f"{b['id']}.md")
        commits = commits_of[b["id"]]
        changes, support, production, snapshots, outside, rev = [], [], [], [], [], logs[repo][0]
        if b["id"] not in why:
            b["state"] = "done"
            rev = commits[-1][0]
            for sha, _ in commits:
                parts = commit_tests(repo, sha)
                for acc, part in zip((changes, support, production, snapshots, outside), parts):
                    acc += part
            attach_snapshots(changes, snapshots)
        else:
            if b["id"] in mine:
                changes, support, production, _, outside = mine[b["id"]]
                repo, rev = batch_tree(repo, b["id"]) or repo, None
            b["blocked"] = why[b["id"]]
            b["question"] = mem_of(b).get("question") if b["blocked"] else None
            recent = time.time() - last_event(mem_of(b)) < ACTIVE
            b["state"] = state_of(b, commits, False, b["blocked"], b["id"] in mine or recent)

        # What the batch started from: a test absent there is new, even in a file `parse_tests` does not read.
        if rev:
            base = f"{commits[0][0]}^" if commits else ""
        else:
            base = git(repo, "merge-base", "HEAD", logs[batch_repo[b["id"]]][0], check=False).strip()

        planned = [m for c in sheet["cycles"] for m in c.get("methods", [])]
        touched = sorted({*(c["path"] for c in changes), *(x["path"] for x in support), *production, *outside})

        def exists(test, repo=repo, rev=rev, base=base, state=b["state"]):
            """(kind of a planned test no change shows, the file it moved to, why it was not written)."""
            if written_at(repo, rev, test, touched):
                return "added" if base and not written_at(repo, base, test, touched) else "unchanged", "", ""
            path = moved_to(repo, rev, base, test, planned, touched) if state != "todo" else ""
            if path:
                return "moved", path, ""
            if state != "done":
                return "todo", "", ""
            why = explained(repo, rev, test, None if commits and report and report["status"] != "DONE" else report, touched)
            return "explained" if why else "missing", "", why

        b["behaviours"], b["unexpected"], b["neutral"], b["missing"] = assign(
            changes, sheet, sheet_text, cases.get(b["id"], {}), exists)
        mem, over = mem_of(b), b["state"] in ("done", "nocommit")
        kept = summary.get(b["id"], {}) if over else {}
        for c, x in zip(sheet["cycles"], b["behaviours"]):
            x["progress"] = progress_of(c, mem["progress"]) or kept.get("progress", {}).get(x["text"]) or (
                "unrecorded" if over else "todo")
            x["agent"] = mem.get("agents", {}).get(x["text"]) if b["state"] == "running" and x["progress"] != "green" else None
        b["phases"], b["crew"] = read_agents(mem, [c["wave"] for c in sheet["cycles"] if isinstance(c.get("wave"), int)],
                                             b["state"] == "running")
        b["tally"] = max(tally_tests(sheet["cycles"], b["behaviours"], mem.get("written", {})), kept.get("tests", [0, 0]))
        if over:
            green, total = b["tally"]  # one the code does not hold is not green, whatever its cycle says
            green = min(green, total - len(b["missing"]))
            b["tally"] = [green, total] if green > 0 else None  # its run not recorded: unknown, never zero
        texts = {x["id"]: x["text"] for x in b["behaviours"]}

        def whole(ref):
            return texts.get(ref) or next((t for t in texts.values() if ref and same_start(t, ref)), ref)

        b["events"] = [{**e, "ref": whole(e["ref"])} for e in mem["events"][-200:]]
        b["notes"] = notes.get(b["id"], [])
        b["worked"] = max(round(worked(mem["events"])), kept.get("worked", 0)) or (None if over else 0)
        b["lastAt"] = max(last_event(mem), kept.get("lastAt", 0))
        b["hasSheet"] = bool(sheet_text)
        b["support"] = support
        homes = {named(m)[0] for m in planned}
        b["offSheet"] = sorted({p for p in (*production, *outside) if p not in sheet_text and Path(p).name not in sheet_text
                                and not (Path(p).stem in sheet_text and (p not in outside or re.search(r"[A-Z_-]", Path(p).stem)))
                                and not any(houses(p, x) for x in homes)})
        b["production"], b["testFiles"], b["others"] = count_files(changes, support, production, outside)
        b["report"] = report
        for e in report["entries"] if report else []:
            e["answer"] = answers.get(e["id"])
        b["stale"] = bool(report and commits and report["status"] != "DONE")
        b["commits"] = [{"sha": s[:9], "date": d} for s, d in commits]

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(fill, batches))
    for repo, (changes, support, production, _, outside) in loose:
        behaviours, unexpected, neutral, missing = assign(changes, {"cycles": []}, "", {}, None)
        batches.append({"id": "WIP-" + repo.name, "title": say("Uncommitted changes"), "intent": "", "deps": [], "state": "wip",
                        "repoName": repo.name, "behaviours": behaviours, "unexpected": unexpected, "neutral": neutral,
                        "missing": missing, "support": support, "offSheet": [],
                        **dict(zip(("production", "testFiles", "others"), count_files(changes, support, production, outside))),
                        "report": None, "stale": False, "hasSheet": False, "commits": [], "events": [], "notes": [], "worked": 0, "lastAt": 0,
                        "phases": [], "crew": [], "tally": [0, 0]})
    return {"title": title, "code": code, "archived": first_place(plan, root) != plan, "rules": rules, "batches": batches, "run": run_state(run),
            "relaunch": f"/cctoolkit:run-plan {plan.relative_to(root).as_posix()}",
            "apply": f"cctoolkit run-validate apply {(run / '.work.jsonl').relative_to(root).as_posix()}",
            "generated": time.strftime("%Y-%m-%d %H:%M")}


TEMPLATE = (LIB / "plan-review.html").read_text(encoding="utf-8")  # read once: never newer than this code


def script_json(value):
    return json.dumps(value, ensure_ascii=False).replace("</", "<\\/").replace("<!--", "<\\u0021--")


def page(lang, data=None, token=""):
    return (TEMPLATE.replace("__LANG__", lang).replace("__TITLE__", html.escape(data["title"] if data else say("Plans")))
            .replace("__TOKEN__", token).replace("__WORDS__", script_json(WORDS)).replace("__DATA__", script_json(data)))


def stamp(f):
    try:
        st = f.stat()
        return str(f), st.st_mtime_ns, st.st_size
    except OSError:
        return str(f), 0, 0


class Live:
    """A plan, computed again only when a file it reads, HEAD or the working tree changed."""

    def __init__(self, plan, root, branch):
        self.plan, self.root, self.branch = plan, root, branch
        self.lock, self.mark, self.data, self.checked = threading.Lock(), None, None, 0.0
        self.brief_files, self.brief_mark, self.brief, self.repos = None, None, None, {}
        place = first_place(plan, root)
        self.archived = place != plan
        self.key = plan.parent.name + "~" + hashlib.sha1(str(place).lower().encode()).hexdigest()[:6]

    def signature(self):
        folder, sig = self.plan.parent, []
        for f in (*folder.glob("*.md"), folder / "run" / ".work.jsonl", *(folder / "run" / n for n in pane_file.NAMES),
                  *(folder / "run" / "batches").glob("*.md")):
            sig.append(stamp(f))
        batches = read_plan(self.plan)[1]
        repos = {repo_of(self.root, b["repo"]) for b in batches}
        trees = {batch_tree(r, b["id"]) for b in batches for r in [repo_of(self.root, b["repo"])] if r.is_dir()} - {None}
        # A run gone silent changes no file: its age alone turns a batch from running to paused.
        sig += [stamp(p) for p in folder.glob("run/*-aside-*.patch")]
        sig.append([b for b, m in read_journal(folder / "run")[0].items() if time.time() - last_event(m) < ACTIVE])
        sig.append(run_state(folder / "run"))
        for r in sorted(r for r in repos | trees if r.is_dir()):
            status = git(r, "status", "--porcelain", "-uall", "--", ".", ":(exclude)todo")
            sig += [git(r, "rev-parse", "HEAD"), status]
            sig += [stamp(r / x[3:].split(" -> ")[-1].strip('"')) for x in status.splitlines()]
        return sig

    def get(self):
        with self.lock:
            if time.time() - self.checked > 2:
                sig = self.signature()
                if sig != self.mark:
                    data = build(self.plan)
                    data["version"] = str(time.time_ns())
                    self.data, self.mark = data, sig
                self.checked = time.time()
            return self.data

    def summary(self, logs):
        """The plan's line on the home page: its files, its journal and the commits, no diff. `logs` serves every plan of
        one pass: HEAD is read once per repository."""
        folder, run = self.plan.parent, self.plan.parent / "run"
        files = [stamp(f) for f in (*folder.glob("*.md"), run / ".work.jsonl", *run.glob("batches/*.md"), *run.glob("*-aside-*.patch"))]
        if files != self.brief_files:
            self.repos = {b["id"]: repo_of(self.root, b["repo"]) for b in read_plan(self.plan)[1]}
            self.brief_files = files
        for r in set(self.repos.values()) - set(logs):
            logs[r] = log_of(r)
        mark = files, {r: logs[r][0] for r in self.repos.values()}
        if mark != self.brief_mark:
            title, batches = read_plan(self.plan)
            events = read_journal(run)[0]
            seen = {b["id"]: events[b["id"]]["events"][-1] for b in batches if events.get(b["id"], {}).get("events")}
            of, why = {}, {}
            for b in batches:
                mem, commits = events.get(b["id"], {}), find_commits(logs[self.repos[b["id"]]][1], folder.name, b["id"])
                of[b["id"]] = commits, shipped(b, commits, mem)
                why[b["id"]] = "" if b["done"] or of[b["id"]][1] else blocked(run, b["id"], mem)
                sheet = folder / f"{self.plan.stem}-{b['id']}.md"
                b["done"] = b["done"] or sheet.is_file() and "✅" in sheet.read_text(encoding="utf-8").split("\n", 1)[0]
            moved = {b["id"]: last_event(events.get(b["id"], {})) for b in batches}
            crew = {b["id"]: set(events.get(b["id"], {}).get("crew", {})) for b in batches}
            self.brief, self.brief_mark = (title, batches, seen, why, of, moved, crew), mark
        title, batches, seen, why, of, moved, crew = self.brief
        beats = pulse(run)
        now, last = time.time(), max(seen.values(), key=lambda e: e["at"], default=None)
        return {"key": self.key, "title": title, "code": self.plan.parent.name, "branch": self.branch, "where": self.root.name,
                "batches": [{"id": b["id"], "title": b["title"], "blocked": why[b["id"]],
                             "state": state_of(b, *of[b["id"]], why[b["id"]], now - max(moved[b["id"]], *(t for i, (_, t) in beats.items() if i in crew[b["id"]]), 0) < ACTIVE)}
                            for b in batches],
                "at": last["at"] if last else self.plan.stat().st_mtime,
                "last": last and {"text": last["text"], "ref": last["ref"], "bad": last["bad"]}}

    def note(self, batch, text):
        self.get()
        with self.lock:
            states = {b["id"]: b["state"] for b in self.data["batches"]}
            if states.get(batch) not in ("running", "blocked", "todo"):
                raise ValueError(say("this batch is already delivered"))
            self.append({"kind": "note", "id": f"p-{time.time_ns()}", "batch": batch, "text": text})

    def answer(self, batch, entry, decision, text):
        """The user's answer to an entry of the batch's report, read there again: the browser only names it."""
        self.get()
        with self.lock:
            report = next((b["report"] for b in self.data["batches"] if b["id"] == batch), None)
            e = next((e for e in report["entries"] if e["id"] == entry), None) if report else None
            if not e or decision not in ("keep", "reject", "amend"):
                raise ValueError(say("this decision is no longer in the batch's report"))
            if decision != "keep" and not text:
                raise ValueError(say("say what to do instead"))
            sheet = self.plan.parent / f"{self.plan.stem}-{batch}.md"
            self.append({"kind": "validation", "id": entry, "decision": decision, "text": text, "entry": {
                "batch": batch, "step": e["step"], "text": e["text"], "sheet": sheet.as_posix()}})

    def reply(self, batch, question, text):
        """The user's answer to the question of a blocked batch: `RETRY`, `STOP` or their own words."""
        self.get()
        with self.lock:
            q = next((b.get("question") for b in self.data["batches"] if b["id"] == batch), None)
            if not q or q["id"] != question or q["answer"]:
                raise ValueError(say("this question is no longer open"))
            if not text:
                raise ValueError(say("say what to do instead"))
            self.append({"kind": "reply", "id": question, "batch": batch, "text": text})

    def append(self, record):
        if self.archived:
            raise ValueError(say("this plan is archived, nothing reads an answer any more"))
        path = self.plan.parent / "run" / pane_file.PAGE_NAME
        path.parent.mkdir(exist_ok=True)
        glue = "\n" if path.is_file() and path.stat().st_size and not path.read_bytes().endswith(b"\n") else ""
        with path.open("a", encoding="utf-8", newline="\n") as f:
            f.write(glue + json.dumps({**record, "at": time.time()}, ensure_ascii=False) + "\n")
        self.checked = 0.0


class Plans:
    """The plans of the repository and its worktrees, listed again every 5 s: a worktree added or removed shows by itself."""

    def __init__(self, folder):
        self.folder, self.lock, self.live, self.checked = folder, threading.Lock(), {}, 0.0
        self.kept = {}  # the archived plans asked for, by address

    def all(self):
        with self.lock:
            if time.time() - self.checked > 5:
                copies = {}
                for root, branch in worktrees(self.folder):
                    for plan in sorted(root.glob("todo/*/*-PLAN.md")):
                        copies.setdefault((plan.parent.name, plan.name), []).append((plan, root, branch))
                found = {}
                for group in copies.values():
                    # A worktree receives every committed plan: a copy where nothing happened is not one more plan.
                    used = [c for c in group if len(group) == 1 or (c[0].parent / "run" / ".work.jsonl").is_file()
                            or git(c[1], "status", "--porcelain", "--", f"todo/{c[0].parent.name}")]
                    for plan, root, branch in used or group[:1]:
                        live = Live(plan, root, branch)
                        live = found[live.key] = self.live.get(live.key, live)
                        live.branch = branch
                self.live, self.checked = found, time.time()
            return dict(self.live)

    def find(self, key):
        """The plan of an address: one of the list, else the archived one that had it — in any worktree, the one it ran
        in may be gone."""
        live = self.all().get(key)
        if live or not key:
            return live
        with self.lock:
            kept = self.kept.get(key)
            if not kept or not kept.plan.is_file():
                code, found = key.rpartition("~")[0], []
                for root, branch in worktrees(self.folder):
                    archive = archive_of(root)
                    if archive and code and Path(code).name == code:
                        found += [Live(plan, root, branch) for plan in sorted((archive / code).glob("*-PLAN.md"))]
                kept = next((x for x in found if x.key == key), found[0] if found else None)
                if not kept:
                    return None
                kept.key = key
                self.kept[key] = kept
            return kept

    def summaries(self, *more):
        out, logs = [], {}
        for live in (*self.all().values(), *more):
            try:
                out.append(live.summary(logs))
            except (SystemExit, OSError, ValueError, IndexError):
                pass  # plan being written: back at the next pass
        return sorted(out, key=lambda p: -p["at"])


class Server(ThreadingHTTPServer):
    # On Windows, address reuse would let two servers share a port: the older one would answer.
    allow_reuse_address = os.name != "nt"


# --- Server -----------------------------------------------------------------------------------------

APP = "cctoolkit-plan-review"


def build_id():
    """What this code is: a server of another version is replaced."""
    digest = hashlib.sha1()
    for f in (Path(__file__), LIB / "pane_file.py", LIB / "kit_config.py", *sorted(LIB.glob("plan-review.*"))):
        digest.update(f.read_bytes())
    return digest.hexdigest()[:12]


def common_dir(folder):
    return (Path(folder) / git(folder, "rev-parse", "--git-common-dir").strip()).resolve()


def read_state(folder):
    try:
        state = json.loads((common_dir(folder) / f"{APP}.json").read_text(encoding="utf-8"))
        return state if isinstance(state, dict) and state.get("port") and state.get("token") else None
    except (OSError, ValueError):
        return None


def write_state(path, state):
    tmp = path.with_name(f"{path.name}.{os.getpid()}")
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, path)


def call(state, method, path):
    """(status, text) of one request to the server of `state`; None when nothing answers."""
    link = http.client.HTTPConnection("127.0.0.1", state["port"], timeout=5)
    try:
        link.request(method, path, headers={"X-Token": state["token"]})
        answer = link.getresponse()
        return answer.status, answer.read().decode("utf-8", "replace")
    except (OSError, http.client.HTTPException):
        return None
    finally:
        link.close()


def running(folder):
    """The state of the repository's server when it answers, its `build` with it; the port may be another program's now."""
    state = read_state(folder)
    answer = state and call(state, "GET", "/ping")
    if not answer or answer[0] != 200:
        return None
    try:
        said = json.loads(answer[1])
    except ValueError:
        return None
    return {**state, "build": said["build"]} if isinstance(said, dict) and said.get("app") == APP else None


def stop(folder, state):
    call(state, "POST", "/stop")
    for _ in range(50):
        if not running(folder):
            return True
        time.sleep(0.1)
    return False


class Lock:
    """One start at a time per repository: two runs launched together share one server."""

    def __init__(self, path):
        self.path = path

    def __enter__(self):
        for _ in range(300):
            try:
                os.close(os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL))
                return self
            except (FileExistsError, PermissionError):
                try:
                    if time.time() - self.path.stat().st_mtime > 60:  # left by a start that was killed
                        self.path.unlink()
                except OSError:
                    pass
                time.sleep(0.1)
        raise SystemExit("another start is still under way")

    def __exit__(self, *_):
        self.path.unlink(missing_ok=True)


def ensure(folder, port, idle):
    """The repository's server, started when none answers."""
    home = common_dir(folder)
    with Lock(home / f"{APP}.lock"):
        state = running(folder)
        if state and state["build"] == build_id():
            return state
        if state:
            port = state["port"]
            if not stop(folder, state):
                raise SystemExit(f"the server of another version, pid {state.get('pid')}, does not stop")
        command = [sys.executable, str(Path(__file__).resolve()), str(folder), "--serve", "--port", str(port), "--idle", str(idle)]
        ways = [{"start_new_session": True}]
        if os.name == "nt":
            # A hidden console, which every git call inherits: without one, each would open a window. Out of the
            # caller's job object when it allows it, so that the page outlives the session.
            quiet = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
            ways = [{"creationflags": quiet | subprocess.CREATE_BREAKAWAY_FROM_JOB}, {"creationflags": quiet}]
        log = home / f"{APP}.log"
        with log.open("wb") as out:
            for n, way in enumerate(ways):
                try:
                    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=out, stderr=out, cwd=folder, **way)
                    break
                except OSError:
                    if n == len(ways) - 1:
                        raise
        for _ in range(150):
            state = running(folder)
            if state and state.get("pid") == process.pid:
                return state
            if state is None and process.poll() is not None:
                break
            time.sleep(0.1)
        said = log.read_text(encoding="utf-8", errors="replace").strip().splitlines()
        raise SystemExit(said[-1] if said else "the server did not answer within 15 s")


def serve(folder, port, idle):
    plans, token, build_of_this = Plans(folder), secrets.token_urlsafe(24), build_id()
    lang, words = load_words(folder)
    WORDS.update(words)
    asked = [time.time()]

    class Handler(BaseHTTPRequestHandler):
        def reply(self, code, body="", kind="text/plain"):
            raw = body.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Frame-Options", "DENY")
            self.end_headers()
            try:
                self.wfile.write(raw)
            except ConnectionError:
                pass  # tab closed or reloaded meanwhile

        def refused(self, need_token):
            # A message is an instruction to agents: neither another site nor another host name may send one.
            at = self.server.server_address[1]
            local = self.headers.get("Host") in (f"127.0.0.1:{at}", f"localhost:{at}")
            given = self.headers.get("X-Token", "").encode("utf-8", "replace")
            if local and (not need_token or secrets.compare_digest(given, token.encode())):
                return False
            self.reply(403, "refused")
            return True

        def do_GET(self):
            url = urlsplit(self.path)
            if url.path not in ("/", "/data", "/ping"):
                return self.reply(404)
            if self.refused(url.path == "/data"):
                return None
            if url.path == "/ping":
                return self.reply(200, json.dumps({"app": APP, "build": build_of_this}), "application/json")
            asked[0] = time.time()
            if url.path == "/":
                return self.reply(200, page(lang, None, token), "text/html")
            q, out = parse_qs(url.query), {}
            key = q.get("plan", [""])[0]
            try:
                live = plans.find(key)
                out["plans"] = plans.summaries(*([live] if live and live.archived else []))
                if key and not live:
                    out["error"] = say("This plan no longer exists: its files are gone, or its worktree removed.")
                elif live:
                    data = live.get()
                    out["pulse"] = pulse(live.plan.parent / "run")
                    if data["version"] != q.get("v", [""])[0]:
                        out["data"] = data
            except (SystemExit, OSError, ValueError, IndexError) as e:  # sheet or commit being written: tried again
                out["error"] = say("Plan unreadable for now, trying again: {0}", e)
            return self.reply(200, json.dumps(out, ensure_ascii=False), "application/json")

        def do_POST(self):
            if self.path not in ("/note", "/answer", "/reply", "/stop"):
                return self.reply(404)
            if self.refused(True):
                return None
            if self.path == "/stop":
                self.reply(200, "ok")
                threading.Thread(target=self.server.shutdown).start()
                return None
            asked[0] = time.time()
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= 20000:
                    raise ValueError(say("empty or too long a message"))
                body = json.loads(self.rfile.read(size))
                text = " ".join(str(body.get("text", "")).split())
                if not text and self.path == "/note":
                    raise ValueError(say("empty or too long a message"))
                live = plans.find(str(body.get("plan") or ""))
                if not live:
                    raise ValueError(say("This plan no longer exists: its files are gone, or its worktree removed."))
                if self.path == "/note":
                    live.note(body.get("batch"), text)
                elif self.path == "/reply":
                    live.reply(body.get("batch"), body.get("id"), text)
                else:
                    live.answer(body.get("batch"), body.get("id"), body.get("decision"), text)
            except (ValueError, OSError, IndexError, SystemExit) as e:
                return self.reply(400, str(e))
            return self.reply(200, "ok")

        def log_message(self, *args):
            pass

    for at in range(port, port + 20):
        try:
            server = Server(("127.0.0.1", at), Handler)
            break
        except OSError:
            pass
    else:
        raise SystemExit(f"no free port from {port} to {port + 19}")

    def watch():
        while True:
            time.sleep(min(60, max(0.2, idle * 900)))
            try:
                if time.time() - asked[0] <= idle * 3600:
                    continue
                moved = max((p["at"] for p in plans.summaries()), default=0)
            except (SystemExit, OSError, ValueError):
                moved = 0
            if time.time() - moved > idle * 3600:
                return server.shutdown()

    state = common_dir(folder) / f"{APP}.json"
    write_state(state, {"port": at, "pid": os.getpid(), "token": token})
    threading.Thread(target=watch, daemon=True).start()
    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    server.server_close()
    mine = read_state(folder)
    if mine and mine["token"] == token:
        state.unlink(missing_ok=True)


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(prog="cctoolkit plan-review", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", type=Path, nargs="?", default=Path("."), help="a plan, or a folder of the repository (default: the current one)")
    ap.add_argument("--port", type=int, default=PORT, help=f"{PORT} by default, the next free one when taken")
    ap.add_argument("--idle", type=float, default=IDLE_HOURS, help="hours without use before the server stops")
    ap.add_argument("--no-open", action="store_true", help="print the address, open no browser")
    ap.add_argument("--stop", action="store_true", help="stop the repository's server")
    ap.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)  # the server itself, in the foreground
    ap.add_argument("--out", type=Path, help="write one frozen page instead")
    a = ap.parse_args()
    path = a.path.resolve()
    if not path.exists():
        raise SystemExit(f"not found: {path}")
    plan = path if path.is_file() else None
    top = Path(git(path.parent if plan else path, "rev-parse", "--show-toplevel").strip()).resolve()
    if a.out:
        if not plan:
            raise SystemExit("--out needs a plan")
        lang, words = load_words(top)
        WORDS.update(words)
        a.out.write_text(page(lang, build(plan)), encoding="utf-8", newline="\n")
        return print(a.out.resolve().as_posix())
    # The main checkout serves its worktrees: one of them can go without taking the server away.
    folder = Path(kit_config.main_worktree(top.as_posix())).resolve()
    if a.serve:
        return serve(folder, a.port, a.idle)
    if a.stop:
        state = running(folder)
        if not state:
            return print("plan-review: not running")
        if not stop(folder, state):
            raise SystemExit(f"plan-review: pid {state.get('pid')} does not stop")
        return print("plan-review: stopped")
    try:
        state = ensure(folder, a.port, a.idle)
    except (SystemExit, OSError) as e:
        print(f"page=down — {e}")
        return sys.exit(1)
    url = f"http://127.0.0.1:{state['port']}/" + (f"#{Live(plan, top, '').key}" if plan else "")
    print(f"page={url}")
    if not a.no_open:
        webbrowser.open(url)
    return None


if __name__ == "__main__":
    main()
