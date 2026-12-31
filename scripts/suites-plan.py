#!/usr/bin/env python3
"""cctoolkit suites-plan — the global green of a run-lot batch, resolved: build, suites, commands.

    cctoolkit suites-plan <work> FX [--root DIR] [--lock]
    cctoolkit suites-plan <work> FX --tests-changed [--root DIR]
    cctoolkit suites-plan --failed <output>
    cctoolkit suites-plan --count <output>

Plan: the suites `commands.suites` of kit.config.json requires for the batch diff
(`cctoolkit batch-baseline diff <work> FX --name-only`), each with the shell line that runs it
(`env` prefix, `commands.test`, the filter of a filtered suite, output to a file of
`cctoolkit run-work tmp FX`). A suite entry is `{"name", "when": "<path regex>", "filter":
"<runner filter, {namespace} expanded>", "project": "<test project glob>", "env": "<VAR=value>",
"requires": ["docker"]}`: no `when` = always, `filter` = filtered, its namespaces read off the production folders the diff
touches matched against the first-level folders of `project` (test-scope.md §3). A namespace
not found leaves the suite `unresolved`, its scope a judgement. A `filter` without `{namespace}`
is run as written. A suite named in two entries (a second `when`, its own filter) runs once per
entry that matches, the second output file suffixed `-2`. `commands.suites` unset: the suites of
`commands.finalCheck.suites`, each whole; neither, or `commands.finalCheck.expectedFailures` set (a
suite red by design would stop the batch): `unresolved`. The plan also records the
dirty files under `layout.tests.roots` and their hashes, read back by `--tests-changed`.

Prints one JSON object: {"tmp", "build": {"run", "output"}, "suites": [{"name", "scope",
"run", "output"}], "unresolved": [{"name", "why"}], "notRun": [{"name", "why"}]}.
`--lock`: each run line holds its command under `cctoolkit build-lock` — a batch run beside another
(run-plan, `run.parallelBatches`): the solution builds and whole suites of the two pass one at a time.
`requires` docker: the line opens with `cctoolkit docker-up`, the engine started and waited for, its
`docker=down` line in the output file and exit 1 instead of a Testcontainers run hanging.
`--final <tag>`: every suite whole, for run-plan's final check — {"suites": [{"name", "job", "start",
"log"}], "notRun"}: `start` runs the suite detached as `cctoolkit bg` job `job` (`final-<tag>-<suite>`),
`KIT_FINAL_CHECK=1` (the integration guard's marker), `commands.finalCheck.env` and its env prefix
ahead of `commands.test` without `rtk`, `commands.finalCheck.args` after it: the log fills test by
test, a job stopped at its ceiling shows how far it went; `log` = the job's output. A suite named
twice (two `when` for one suite) runs once. `commands.finalCheck.suites` set: those suites instead,
`[{"name", "run", "env", "requires": ["docker", "postgres"]}]`, each `run` whole after `KIT_FINAL_CHECK=1`
and its `env`, without `rtk`; `postgres` runs it under `cctoolkit with-postgres` (a throwaway database,
`{postgresUrl}` its URL), after `cctoolkit docker-up`. No suite at all: `suites` empty. `uncovered`, only when not
empty: the folders of test files no suite seems to run (lib/test_cover.py), a hint.
`--tests-changed`: {"changed": [{"path", "shared"}]}, the files under the test roots written
since the plan, `shared` = under `layout.tests.shared`.
`--failed`: the failed test names `tdd.failedTest` reads in a suite output, one per line, whole (a theory
case with its arguments, no duration), one line per failure even under one name.
`--failures`: one JSON object for run-plan's final check — `failed` (the runner's number, `tdd.summaryFailed`,
else what the log lists), `total` (`tdd.summaryTotal`, absent unread; `tdd.summaryEach` first, its lines added up), `tests`:
`counted`, `none` (the suite holds no test: its runner counted 0, or its job's command starts none, a lint, a build) or
`unread` (no number of tests in the log), `total` given for `counted` only, `listed`, `fromRunner`, `setup` and
`assertion`: [{"message", "tests"}], the failures grouped by message, `setup` = the message matches
`tdd.setupFailure` (fixture or environment: the test never ran); `expected` = the failed tests
`commands.finalCheck.expectedFailures` names (whole, or the tail after `::` or `.`), counted in none of
the others, `failed` the runner's number less them.
`--count`: `tests=<n>`, the tests `tdd.summaryEach` adds up; ends each run line of a preset that sets it.
Exit 0; 2 on usage error, missing snapshot or unreadable kit.config.json.
"""
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(HERE, "lib"))
import kit_config  # noqa: E402
import test_cover  # noqa: E402
import work_file  # noqa: E402

STATE = "tests-state.json"


def batch_files(root, work, batch):
    p = subprocess.run([sys.executable, os.path.join(HERE, "scripts", "batch-baseline.py"), "diff", work, batch,
                        "--name-only", "--root", root], capture_output=True, text=True)
    if p.returncode != 0:
        raise SystemExit(f"suites-plan: {p.stderr.strip() or 'batch-baseline diff failed'}")
    return [l.strip() for l in p.stdout.splitlines() if l.strip()]


def namespaces(c, entry, paths):
    """(namespaces, paths without one): `Catalog.Products` for src/<P>/Catalog/Products/X.cs when the test
    project holds Catalog/Products, `Catalog` when it holds Catalog only."""
    projects = c.dirs([c.expand(entry.get("project", ""))]) if entry.get("project") else []
    found, missing = set(), []
    for p in paths:
        segs = p.split("/")[2:-1]
        ns = None
        for proj in projects:
            for i, s in enumerate(segs):
                if os.path.isdir(os.path.join(proj, s)):
                    deeper = i + 1 < len(segs) and os.path.isdir(os.path.join(proj, s, segs[i + 1]))
                    ns = f"{s}.{segs[i + 1]}" if deeper else s
                    break
            if ns:
                break
        if ns:
            found.add(ns)
        else:
            missing.append(p)
    return sorted(found), missing


ASSIGNMENT = re.compile(r"[A-Za-z_]\w*=")


DOCKER_UP = "cctoolkit docker-up"
# A final suite requiring postgres: a throwaway database for the job's life (scripts/with-postgres.py).
WITH_POSTGRES = "cctoolkit with-postgres"


def needs_docker(entry):
    return "docker" in (entry.get("requires") or [])


def line(cmd, out, lock=False, docker=False, count=False):
    if lock:
        # The command as words after `--`, never one quoted string: the Bash guards read it.
        cmd = f"cctoolkit build-lock -- {'env ' if ASSIGNMENT.match(cmd) else ''}{cmd}"
    if docker:
        cmd = f"{{ {DOCKER_UP} && {cmd}; }}"
    counted = f'; cctoolkit suites-plan --count "{out}"' if count else ""
    return f'{cmd} > "{out}" 2>&1; echo "exit=$?"; tail -15 "{out}"{counted}'


# `rtk` in command position: it holds a run's whole output until the end, a job stopped at its
# ceiling would leave an empty log.
RTK = re.compile(r"(^|&&\s*|\|\|\s*|;\s*)rtk\s+(?:(?:proxy|bypass)\s+)?")


def final_job(tag, name, run):
    job = f"final-{tag}-{name}"
    log = os.path.join(tempfile.gettempdir(), "cctoolkit-bg", job, "log").replace(os.sep, "/")
    return {"name": name, "job": job, "start": f"cctoolkit bg start {job} -- {shlex.quote(run)}", "log": log}


# More than one command: the redirection, or the lock, would hold the last or the first alone.
COMPOUND = re.compile(r"[;&|\n]")


def whole_suites(c, tmp, lock, count):
    """(suites, why): `commands.finalCheck.suites` as the batch's suites, `why` when they cannot be."""
    fc = c.commands.get("finalCheck") if isinstance(c.commands.get("finalCheck"), dict) else {}
    own = fc.get("suites")
    if not isinstance(own, list) or not own:
        return [], "commands.suites unset — suites and scope per test-scope.md §2"
    if fc.get("expectedFailures"):
        return [], ("commands.suites unset, commands.finalCheck.expectedFailures set: its suites are red by design — "
                    "suites and scope per test-scope.md §2")
    suites = []
    for e in own:
        name, run = e.get("name", ""), (e.get("run") or "").strip()
        req = e.get("requires") or []
        if "postgres" in req:
            run = f"{WITH_POSTGRES} -- {shlex.quote(run)}"
        elif COMPOUND.search(run):
            run = f"bash -c {shlex.quote(run)}"
        run = " ".join(x for x in ((e.get("env") or "").strip(), run) if x)
        out = f"{tmp}/test-{name}.txt"
        suites.append({"name": name, "scope": "whole suite", "output": out,
                       "run": line(run, out, lock, "docker" in req or "postgres" in req, count)})
    return suites, ""


def final_own(suites, tag):
    """`commands.finalCheck.suites`: each its whole command, run as written."""
    result = {"suites": [], "notRun": []}
    for e in suites:
        name, run = e.get("name", ""), RTK.sub(r"\1", (e.get("run") or "").strip())
        req = e.get("requires") or []
        if "postgres" in req:
            run = f"{WITH_POSTGRES} -- {shlex.quote(run)}"
        run = " ".join(x for x in ("KIT_FINAL_CHECK=1", (e.get("env") or "").strip(), run) if x)
        if "docker" in req or "postgres" in req:
            run = f"{DOCKER_UP} && {run}"
        result["suites"].append(final_job(tag, name, run))
    return result


def final(c, tag):
    """Every suite whole, each a detached `cctoolkit bg` job (scripts/bg.py names its folder)."""
    fc = c.commands.get("finalCheck") if isinstance(c.commands.get("finalCheck"), dict) else {}
    if isinstance(fc.get("suites"), list) and fc["suites"]:
        return final_own(fc["suites"], tag)
    result = {"suites": [], "notRun": []}
    entries = c.commands.get("suites")
    seen = set()
    for e in entries if isinstance(entries, list) else []:
        name = e.get("name", "")
        if name in seen:
            continue
        seen.add(name)
        cmd = RTK.sub(r"\1", c.command("test", name))
        if not cmd:
            result["notRun"].append({"name": name, "why": "commands.test unset"})
            continue
        run = " ".join(x for x in ("KIT_FINAL_CHECK=1", (fc.get("env") or "").strip(), (e.get("env") or "").strip(),
                                   cmd, (fc.get("args") or "").strip()) if x)
        if needs_docker(e):
            run = f"{DOCKER_UP} && {run}"
        result["suites"].append(final_job(tag, name, run))
    return result


def plan(c, root, work, batch, lock=False):
    tmp = work_file.tmp_dir(batch)
    tmp.mkdir(parents=True, exist_ok=True)
    files = batch_files(root, work, batch)
    build = c.command("build")
    result = {"tmp": tmp.as_posix(), "build": {"run": line(build, f"{tmp.as_posix()}/build.txt", lock) if build else "",
                                                "output": f"{tmp.as_posix()}/build.txt" if build else ""},
              "suites": [], "unresolved": [], "notRun": []}
    count = bool((c.data.get("tdd") or {}).get("summaryEach"))
    entries = c.commands.get("suites")
    if not isinstance(entries, list) or not entries:
        result["suites"], why = whole_suites(c, tmp.as_posix(), lock, count)
        if why:
            result["unresolved"].append({"name": "*", "why": why})
        return result, tmp
    for e in entries:
        name = e.get("name", "")
        cmd = c.command("test", name)
        if not cmd:
            result["notRun"].append({"name": name, "why": "commands.test unset"})
            continue
        hit = files
        if e.get("when"):
            when = re.compile(c.expand(e["when"]))
            hit = [p for p in files if when.search(p)]
            if not hit:
                result["notRun"].append({"name": name, "why": f"no batch file matches {e['when']}"})
                continue
        scope, filters = "whole suite", ""
        if e.get("filter") and "{namespace}" not in e["filter"]:
            filters = scope = e["filter"]
        elif e.get("filter"):
            found, missing = namespaces(c, e, hit)
            if missing or not found:
                result["unresolved"].append({"name": name, "why": f"no test namespace for {', '.join((missing or hit)[:5])}"})
                continue
            filters = " ".join(e["filter"].replace("{namespace}", ns) for ns in found)
            scope = filters
        env = (e.get("env") or "").strip()
        twice = sum(s["name"] == name for s in result["suites"])
        out = f"{tmp.as_posix()}/test-{name}{f'-{twice + 1}' if twice else ''}.txt"
        run = " ".join(x for x in (env, cmd, filters) if x)
        result["suites"].append({"name": name, "scope": scope, "run": line(run, out, lock, needs_docker(e), count), "output": out})
    return result, tmp


def dirty_tests(c, root):
    """{path: sha1} of the files under the test roots differing from HEAD, untracked included."""
    if not c.test_roots:
        return {}
    p = subprocess.run(["git", "status", "--porcelain", "-z", "-uall", "--", *c.test_roots],
                       cwd=root, capture_output=True)
    out, parts, i = {}, p.stdout.decode("utf-8", errors="replace").split("\0"), 0
    while i < len(parts):
        entry = parts[i]
        i += 1
        if len(entry) < 4:
            continue
        if entry[0] in "RC":
            i += 1
        path = entry[3:]
        try:
            with open(os.path.join(root, path), "rb") as f:
                out[path] = hashlib.sha1(f.read()).hexdigest()
        except OSError:
            out[path] = ""
    return out


DURATION = re.compile(r"\s+[\[(]\s*\d[\d.,\s]*(?:ms|s|m|h|sec)\b[^\])]*[\])]\s*$")
REASON = re.compile(r"\s+-\s.*$")
STREAM_RULE = re.compile(r"\s+(?:stdout|stderr)\s+-+\s*$")
END_OF_BLOCK = re.compile(r"^\s*(?:passed|Passed|PASSED|skipped|Skipped|SKIPPED|Test run summary|at\s|Stack Trace)\b")
HEADER = re.compile(r"^\s*(?:Error Message|Standard Output Messages?):?\s*$")
MESSAGE_LINES = 3
MESSAGE_CHARS = 400


def test_name(line, start):
    """From where `tdd.failedTest` captures the name to the end of the line: its `\\S+` stops at the first space of
    a theory case, whose cases then all read the same. The duration goes, and a ` - reason` outside the arguments."""
    name = STREAM_RULE.sub("", DURATION.sub("", line[start:].rstrip()))
    bare = REASON.sub("", name)
    return bare if bare.count("(") == bare.count(")") else name


def failed_tests(text, rx):
    """[(name, message)], one per failure in the log's order, the message being the first lines of its block."""
    found = []
    block = None
    compiled = re.compile(rx)
    for line in text.splitlines():
        m = compiled.search(line)
        if m:
            block = []
            found.append((test_name(line, m.start(1)), block))
        elif block is not None:
            if END_OF_BLOCK.search(line) or (not line.strip() and block):
                block = None
            elif line.strip() and not HEADER.search(line) and len(block) < MESSAGE_LINES:
                block.append(line.strip())
    return [(name, " ".join(lines)[:MESSAGE_CHARS]) for name, lines in found]


def last_count(rx, text):
    """The number of the last summary line `rx` matches, in whichever group matched: the summary closes the log."""
    if not rx:
        return None
    last = None
    for m in re.finditer(rx, text, re.M):
        last = m
    return int(last.group(last.lastindex)) if last and last.lastindex else None


def added_up(rx, text):
    """(failed, total) over every line `rx` matches, one per test binary (cargo): the last one alone is the doc-tests'."""
    found = list(re.finditer(rx, text, re.M)) if rx else []
    if not found:
        return None, None
    failed = sum(int(m["failed"]) for m in found)
    return failed, failed + sum(int(m["passed"]) for m in found)


def expected_match(name, expected):
    """A failed test declared expected: its name as the log prints it, or its tail after `::` or `.`."""
    return any(name == e or name.endswith(f"::{e}") or name.endswith(f".{e}") for e in expected)


def job_command(log):
    """The command of the `cctoolkit bg` job a log belongs to, without what `--final` puts around it; "" when unknown."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(log)), "command"), encoding="utf-8") as f:
            run = f.read().strip()
    except OSError:
        return ""
    run = run.removeprefix(f"{DOCKER_UP} && ")
    at = run.find(f"{WITH_POSTGRES} -- ")
    return run if at < 0 else "".join(shlex.split(run[at + len(WITH_POSTGRES) + 4:])[:1])


def failures(text, tdd, expected=(), no_test=False):
    tests = failed_tests(text, tdd["failedTest"]) if tdd.get("failedTest") else []
    hit = sorted({name for name, _ in tests if expected_match(name, expected)})
    tests = [(name, message) for name, message in tests if name not in hit]
    setup_rx = re.compile(tdd["setupFailure"]) if tdd.get("setupFailure") else None
    groups = {"setup": {}, "assertion": {}}
    for name, message in tests:
        kind = "setup" if setup_rx and setup_rx.search(message) else "assertion"
        groups[kind].setdefault(message, []).append(name)
    runner, total = added_up(tdd.get("summaryEach"), text)
    if total is None:
        runner = last_count(tdd.get("summaryFailed"), text)
        total = last_count(tdd.get("summaryTotal"), text)
    # The runner counts the expected failures too: taken off, never below what the log lists besides them.
    failed = len(tests) if runner is None else max(runner - len(hit), len(tests))
    out = {"failed": failed, "listed": len(tests), "fromRunner": runner is not None}
    out["tests"] = "none" if no_test or total == 0 and not failed else "counted" if total else "unread"
    if out["tests"] == "counted":
        out["total"] = total
    if hit:
        out["expected"] = hit
    for kind, by_message in groups.items():
        out[kind] = [{"message": message, "tests": names} for message, names in by_message.items()]
    return out


def main(argv):
    args = argv[1:]
    if len(args) == 2 and args[0] in ("--failed", "--failures", "--count"):
        try:
            text = open(args[1], encoding="utf-8", errors="replace").read()
            c = kit_config.load()
        except (OSError, kit_config.KitConfigError) as e:
            print(f"suites-plan: {e}", file=sys.stderr)
            return 2
        tdd = c.data.get("tdd") or {}
        if args[0] == "--count":
            total = added_up(tdd.get("summaryEach"), text)[1]
            print(f"tests={'' if total is None else total}")
            return 0
        if args[0] == "--failures":
            fc = c.commands.get("finalCheck") if isinstance(c.commands.get("finalCheck"), dict) else {}
            expected = [e for e in fc.get("expectedFailures") or [] if isinstance(e, str) and e]
            print(json.dumps(failures(text, tdd, expected, test_cover.runs_no_test(c.root, job_command(args[1]))), ensure_ascii=False))
            return 0
        names = sorted(name for name, _ in failed_tests(text, tdd["failedTest"])) if tdd.get("failedTest") else []
        print("\n".join(names))
        return 0
    if len(args) == 2 and args[0] == "--final":
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,40}", args[1]):
            print("suites-plan: --final takes a tag of letters, digits, '.', '_' or '-'", file=sys.stderr)
            return 2
        try:
            c = kit_config.load()
        except kit_config.KitConfigError as e:
            print(f"kit.config.json: {e} — cctoolkit doctor", file=sys.stderr)
            return 2
        result, bare = final(c, args[1]), test_cover.lines(c)
        print(json.dumps({**result, **({"uncovered": bare} if bare else {})}, ensure_ascii=False))
        return 0
    root = None
    if "--root" in args:
        i = args.index("--root")
        if i + 1 >= len(args):
            print(__doc__, file=sys.stderr)
            return 2
        root = args[i + 1]
        del args[i:i + 2]
    changed = "--tests-changed" in args
    lock = "--lock" in args
    args = [a for a in args if a not in ("--tests-changed", "--lock")]
    if len(args) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    work, batch = args
    root = root or kit_config.project_root()
    try:
        c = kit_config.load(root)
    except kit_config.KitConfigError as e:
        print(f"kit.config.json: {e} — cctoolkit doctor", file=sys.stderr)
        return 2
    state = work_file.tmp_dir(batch) / STATE
    if changed:
        try:
            before = json.loads(state.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            print(f"suites-plan: no test snapshot at {state.as_posix()} — run the plan first", file=sys.stderr)
            return 2
        now = dirty_tests(c, root)
        shared = c._list(c.layout["tests"].get("shared", []))
        paths = sorted(p for p in set(before) | set(now) if before.get(p) != now.get(p))
        print(json.dumps({"changed": [{"path": p, "shared": c.under(p, shared) is not None} for p in paths]}, ensure_ascii=False))
        return 0
    try:
        result, tmp = plan(c, root, work, batch, lock)
    except SystemExit as e:
        print(str(e), file=sys.stderr)
        return 2
    (tmp / STATE).write_text(json.dumps(dirty_tests(c, root)), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
