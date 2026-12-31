#!/usr/bin/env python3
"""The test files no suite of the final check seems to run, for `cctoolkit suites-plan --final` and `cctoolkit doctor`.

A hint, never a gate: each suite's command is read down to the runner it starts (`npm run` followed into the
`package.json` it names). One word not understood — a script, `make`, a task runner — and nothing is said: a suite whose
reach is unknown may run everything.
"""
import json
import os
import re
import shlex
import subprocess

JS_TEST = re.compile(r"\.(?:test|spec)\.[cm]?[jt]sx?$")
PY_TEST = re.compile(r"(?:^|/)(?:test_\w+|\w+_test)\.py$")
RS_TEST = re.compile(r"(?:^|/)tests/(?:.*/)?\w+\.rs$")
SKIP = {"node_modules", "vendor", "fixtures", "__fixtures__", "testdata", "dist", "build", "target"}
JS_RUNNERS = {"vitest", "jest", "mocha", "ava", "tap", "playwright", "cypress", "karma", "jasmine"}
NO_TEST = {"tsc", "vue-tsc", "eslint", "prettier", "stylelint", "biome", "oxlint", "vite", "next", "webpack", "rollup", "esbuild",
           "tsup", "astro", "echo", "true", "rm", "rimraf", "mkdir", "cp", "ruff", "black", "mypy", "flake8", "pyright"}
MANAGERS = {"npm": "--prefix", "pnpm": "--dir", "yarn": "--cwd", "bun": "--cwd"}
SCRIPT_WORDS = {"run", "run-script"}
CARGO_NO_TEST = {"build", "check", "clippy", "fmt", "doc", "deny", "audit"}
DOTNET_NO_TEST = {"build", "restore", "format", "publish", "pack"}


class Unknown(Exception):
    """A command whose reach cannot be told."""


def _join(base, path):
    return os.path.normpath(os.path.join(base, path)).replace(os.sep, "/")


def _reach(root, run, cwd=".", depth=0):
    """{(family, folder)} a shell line runs tests of; `*` as folder: everywhere."""
    if depth > 6 or re.search(r"[`\n]|\$\(", run):
        raise Unknown(run)
    lexer = shlex.shlex(run, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        words = list(lexer)
    except ValueError as e:
        raise Unknown(run) from e
    out, part = set(), []
    for w in [*words, ";"]:
        if w not in (";", "&&", "||"):
            if re.fullmatch(r"[()|&<>;]+", w):
                raise Unknown(w)
            part.append(w)
            continue
        while part and (part[0] in ("rtk", "env", "npx", "bunx", "exec", "command") or re.match(r"\w+=", part[0])):
            part.pop(0)
        if part and part[0] == "cd":
            if len(part) != 2:
                raise Unknown("cd")
            cwd = _join(cwd, part[1])
        elif part:
            out |= _command(root, part, cwd, depth)
        part = []
    return out


def _command(root, words, cwd, depth):
    head, args = os.path.basename(words[0]), words[1:]
    first = next((a for a in args if not a.startswith(("-", "+"))), "")
    if head in ("bash", "sh") and len(args) == 2 and args[0] in ("-c", "-lc"):
        return _reach(root, args[1], cwd, depth + 1)
    if head == "cargo":
        if first in ("test", "nextest", "llvm-cov"):
            return {("rust", "*")}
        if first in CARGO_NO_TEST:
            return set()
    elif head == "dotnet":
        if first == "test":
            return {("dotnet", "*")}
        if first in DOTNET_NO_TEST:
            return set()
    elif head == "pytest" or head.startswith("python") and args[:2] == ["-m", "pytest"]:
        return {("python", "*")}
    elif head in MANAGERS:
        return _manager(root, head, args, cwd, depth)
    elif head == "node" and "--test" in args:
        paths = [a for a in args if not a.startswith("-")]
        return {("js", _join(cwd, re.split(r"[*?{\[]", p)[0] or ".")) for p in paths} or {("js", cwd)}
    elif head in JS_RUNNERS:
        return {("js", cwd)}
    elif head in NO_TEST:
        return set()
    raise Unknown(head)


def _manager(root, head, args, cwd, depth):
    rest, at = [], cwd
    args = args[:args.index("--")] if "--" in args else list(args)
    while args:
        a = args.pop(0)
        if a in (MANAGERS[head], "-C") and args:
            at = _join(cwd, args.pop(0))
        elif a.startswith(MANAGERS[head] + "="):
            at = _join(cwd, a.split("=", 1)[1])
        elif a in ("--silent", "-s", "--if-present"):
            continue
        elif a.startswith("-"):
            raise Unknown(a)  # --workspaces, -r, --filter…
        else:
            rest.append(a)
    if not rest or rest[0] in ("ci", "install", "i"):
        return set()
    if head == "bun" and rest[0] == "test":
        return {("js", at)}
    if rest[0] in ("exec", "x", "dlx"):
        return _command(root, rest[1:], at, depth) if rest[1:] else set()
    name = "test" if rest[0] in ("t", "tst") else (rest[1:] or [""])[0] if rest[0] in SCRIPT_WORDS else rest[0]
    try:
        with open(os.path.join(root, at, "package.json"), encoding="utf-8") as f:
            scripts = json.load(f).get("scripts", {})
    except (OSError, ValueError, AttributeError) as e:
        raise Unknown(f"{at}/package.json") from e
    if not isinstance(scripts, dict) or not isinstance(scripts.get(name), str):
        raise Unknown(name)
    out = set()
    for s in (f"pre{name}", name, f"post{name}"):
        if isinstance(scripts.get(s), str):
            out |= _reach(root, scripts[s], at, depth + 1)
    return out


def runs_no_test(root, run):
    """The command is known, understood and starts no test runner: a lint, a build."""
    try:
        return bool(run.strip()) and not _reach(root, run)
    except Unknown:
        return False


def uncovered(root, commands):
    """[(folder, number of test files)] no command of `commands` seems to run; empty when one of them is not understood,
    or there is none."""
    reach = set()
    try:
        for run in commands:
            reach |= _reach(root, run)
    except Unknown:
        return []
    if not commands:
        return []
    listed = subprocess.run(["git", "-c", "core.quotepath=off", "ls-files", "-z"], cwd=root, capture_output=True).stdout
    found = {}
    for path in listed.decode("utf-8", "replace").split("\0"):
        if set(path.split("/")[:-1]) & SKIP:
            continue
        family = "js" if JS_TEST.search(path) else "python" if PY_TEST.search(path) else "rust" if RS_TEST.search(path) else ""
        if family and not any(f == family and (d in ("*", ".") or path == d or path.startswith(d.rstrip("/") + "/")) for f, d in reach):
            folder = os.path.dirname(path) or "."
            found[folder] = found.get(folder, 0) + 1
    return sorted(found.items())


def final_commands(c):
    """The commands of the final check as written: `commands.finalCheck.suites`, else `commands.suites`."""
    fc = c.commands.get("finalCheck") if isinstance(c.commands.get("finalCheck"), dict) else {}
    own = fc.get("suites")
    if isinstance(own, list) and own:
        return [s["run"] for s in own if isinstance(s, dict) and isinstance(s.get("run"), str)]
    suites = c.commands.get("suites")
    return [x for x in (c.command("test", s.get("name", "")) for s in (suites if isinstance(suites, list) else []) if isinstance(s, dict)) if x]


def lines(c):
    """`uncovered`, one phrase per folder."""
    return [f"{folder} ({n} test file{'s' if n > 1 else ''})" for folder, n in uncovered(c.root, final_commands(c))]
