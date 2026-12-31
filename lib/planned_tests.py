#!/usr/bin/env python3
"""Where a planned test is written: the one rule of the plan page (scripts/plan-review.py) and of the pre-audit gate.

A planned test is `Class.Method` or `module::method`. It is written when a file DEFINES it — a function of that name, or
a test titled `method` or `module.method` (JavaScript, TypeScript) — comments left out: a mere mention is not a test.
The files looked at are those of the declared folders (`layout.sources.roots`, `layout.tests.roots`) and every file the
batch changed, wherever it lies.

    python3 lib/planned_tests.py missing ROOT    # method names on stdin; prints `missing <name>` for one defined nowhere,
                                                 # `outside <path>` for a file beyond the declared folders that holds one
"""
import os
import re
import subprocess
import sys
from pathlib import Path

JS = (".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts")
HASH = (".py", ".rb", ".sh")
CODE = JS + HASH + (".cs", ".fs", ".vb", ".java", ".kt", ".kts", ".scala", ".rs", ".go", ".swift", ".php", ".dart", ".c",
                    ".cc", ".cpp", ".h", ".hpp", ".ex", ".exs", ".vue", ".svelte", ".razor", ".cshtml", ".sql")
TEST_FOLDER = re.compile(r"(?:^|/)(?:tests?|__tests__|specs?|[\w.]+Tests?)/")
TEST_NAME = re.compile(r"(?:\.(?:test|spec)\.\w+|(?:^|/)test_\w+\.py|_test\.\w+|Tests?\.(?:cs|java|kt|fs))$")
LITERAL = r"\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`"
COMMENTS = {True: re.compile(rf"({LITERAL})|#[^\n]*"), False: re.compile(rf"({LITERAL})|//[^\n]*|/\*.*?(?:\*/|\Z)", re.S)}


def is_code(path):
    return path.endswith(CODE)


def is_test(path):
    """A test file by its name or its folder: for the folders the configuration does not declare."""
    return bool(TEST_NAME.search(path)) or is_code(path) and bool(TEST_FOLDER.search(path))


def named(test):
    """(class or module, method) of a planned test."""
    parts = re.split(r"::|\.", test)
    return parts[-2] if len(parts) > 1 else "", parts[-1]


def module_key(name):
    """`week-convictions`, `WeekConvictions` and `week_convictions` are one JavaScript module."""
    return re.sub(r"[-.\s]", "_", re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name)).lower()


def houses(path, cls):
    """The file of a class or module. Rust keeps unit tests in the source file, a module named by its file or its folder
    (`<module>/mod.rs`); a JavaScript test file adds `.test` or `.spec`, and its name often takes dashes."""
    p = Path(path)
    if p.suffix in JS:
        return module_key(re.sub(r"\.(?:test|spec)$", "", p.stem)) == module_key(cls)
    return p.stem == cls or p.stem == "mod" and p.parent.name == cls


def bare(path, text):
    """`text` without its comments, its literals kept."""
    return COMMENTS[path.endswith(HASH)].sub(lambda m: m[1] or " ", text)


def owners(path, text, name):
    """The modules `path` defines the test `name` under: `{"week_convictions"}` read off a title, `{""}` when the
    definition names none; empty when the file defines no such test."""
    if name not in text:
        return set()
    text, n = bare(path, text), re.escape(name)
    title = rf"(?P<q>['\"`])(?P<owner>(?:[\w$-]+(?:\.|::))*){n}(?P=q)"
    if path.endswith(JS):
        call = r"(?:(?<![\w$])(?:test|it|specify|scenario|fit|xit|xtest)(?:\.(?!todo\b)[\w$]+)*|[)`])\s*\(\s*"
        forms = [call + title, rf"\bfunction\s+{n}\s*\(", rf"(?<![\w.$]){n}\s*\([^()]*\)\s*\{{"]
    elif path.endswith(".rs"):
        forms = [rf"\bfn\s+{n}\s*[(<]"]
    elif path.endswith(".py"):
        forms = [rf"\bdef\s+{n}\s*\("]
    else:
        forms = [rf"(?<![\w.:]){n}`?\s*[(<]", title]
    found = set()
    for form in forms:
        for m in re.finditer(form, text):
            owner = m.groupdict().get("owner") or ""
            found.add(named(owner + name)[0])
    return found


def writes(path, text, test):
    """`path` holds the planned test under its own class or module: said by its title, else by the file."""
    cls, name = named(test)
    return any(module_key(o) == module_key(cls) if o else houses(path, cls) for o in owners(path, text, name))


def pathspecs(folders, changed):
    """What `git grep` searches: the declared folders, and the changed files read as they are written."""
    return [*folders, *(f":(literal){p}" for p in sorted(set(changed)))]


def _git(root, *args, stdin=None):
    return subprocess.run(["git", "-c", "core.quotepath=off", *args], cwd=root, capture_output=True, input=stdin).stdout


def missing(root, names):
    """(names defined nowhere in the working tree, files beyond the declared folders that define one)."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import kit_config
    c = kit_config.load(root)
    folders = [*c.source_roots, *c.test_roots]
    changed = [p for p in (_git(root, "diff", "--name-only", "-z", "--diff-filter=d", "HEAD") + _git(
        root, "ls-files", "--others", "--exclude-standard", "-z")).decode("utf-8", "replace").split("\0") if p]
    changed = [p for p in changed if is_code(p) and not p.startswith("todo/")]
    files = _git(root, "grep", "-lwFz", "--untracked", "-f", "-", "--", *pathspecs(folders, changed),
                 stdin="\n".join(names).encode()).decode("utf-8", "replace").split("\0")
    left, outside = set(names), []
    for path in filter(None, files):
        if not (is_code(path) or c.is_source(path)) or set(path.split("/")[:-1]) & set(c.layout.get("skipDirs", ())):
            continue
        text = (Path(root) / path).read_text(encoding="utf-8", errors="replace")
        here = {n for n in names if owners(path, text, n)}
        left -= here
        if here and not c.under(path, folders):
            outside.append(path)
    return sorted(left), sorted(outside)


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "missing":
        sys.exit(__doc__)
    wanted = sorted({line.strip() for line in sys.stdin.read().splitlines()} - {""})
    lost, beyond = missing(sys.argv[2], wanted) if wanted else ([], [])
    sys.stdout.write("".join([f"missing {n}\n" for n in lost] + [f"outside {p}\n" for p in beyond]))
