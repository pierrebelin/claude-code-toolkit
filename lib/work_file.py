#!/usr/bin/env python3
"""The run work file — `<plan folder>/run/.work.jsonl`, the one scratch file of run-plan and run-lot.

One line of JSON per event:

    {"kind": "preexisting", "batch": "F2", "at": 1760000000.0, "files": {"<path>": "<blob sha>"}}
        files dirty when the batch started (hash only); the batch commit and restore leave them alone
    {"kind": "cycle", "batch": "F2", "slug": "<behaviour slug>", "state": {...}}
        RED then GREEN state of one cycle; the last line of a slug wins
    {"kind": "question", "batch": "F2", "id": "F2-1", "at": ..., "payload": {...}}
    {"kind": "answer", "batch": "F2", "id": "F2-1", "at": ..., "answers": [...]}
    {"kind": "journal", "run": "<stamp>", "at": ..., "text": "..."}
    {"kind": "audit-round", "batch": "F2", "round": 1, "open": 3, "files": [...], "contested": [...], "responses": [...], "after": 1, "diverged": false}
        one audit fix round (`after`, `diverged` written once the audit answered); the last line of a round wins
    {"kind": "attempt", "batch": "F2", "step": "GREEN …", "n": 2, "reason": "..."}
        a rejected attempt of a step and why, written with the next attempt
    {"kind": "cycle-agent", "batch": "F2", "slug": "<behaviour slug>", "behaviour": "...", "n": 2, "state": "started"|"refused", "reason"?: "..."}
        attempt `n` of a cycle: its agent at work, or gone out on a BLOCKED RED or a failing GREEN; written by
        lib/tdd_scope.py, read by the plan page
    {"kind": "agent", "batch": "F2", "id": "<agent id>", "state": "started"|"ended", "run"?: "<workflow run>", "label"?: "...", "phase"?: "..."}
        an agent of run-lot at its first Bash, Edit or Write, then at its structured output (lib/run_notes.py); its last
        tool in between: `run/.agents/<agent id>`, the tool's name, the file's date the call's (lib/run-notes.sh)
    {"kind": "breaker", "run": "<stamp>", "asides": [...], "decision": "stop"|"continue", "cause": "..."}
        run-plan's check of the batches set aside for a common cause
    {"kind": "ack", "batch": "F2", "ref": "<id>", "what": "note-taken"|"applied", "agent"?: "<id>", "reopened"?: true}
        a script's answer to a line of a pane file, `run/.pane.jsonl` or `run/.page.jsonl` (lib/pane_file.py);
        `reopened`: the answer put a delivered batch back to `⬜` (`cctoolkit run-validate`)
    {"kind": "test-edit", "batch": "F2", "agent": "<id>", "cycle": "C1", "file": "<test path>", "removed": [...], "added": [...]}
        a test file a GREEN changed after the RED checkpoint, its assertion lines (`tdd.assertion`) on each
        side; written by lib/tdd_scope.py, read by `cctoolkit audit-capture`

Every append and rewrite holds an exclusive `flock`; a rewrite truncates in place (a rename would
strand an appender on the unlinked inode). Windows locks one byte past the content (`msvcrt.locking`).
"""
import hashlib
import json
import os
import re
import tempfile
import time
import unicodedata
from pathlib import Path

if os.name == "nt":
    import msvcrt

    _FAR = 0x7FFFFFF0

    def _lock(f, exclusive: bool) -> None:
        os.lseek(f.fileno(), _FAR, os.SEEK_SET)
        while True:
            try:
                msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
                break
            except OSError:  # LK_LOCK gives up after ten tries, one per second
                time.sleep(0.05)
        f.seek(0)

    def _unlock(f) -> None:
        f.flush()
        os.lseek(f.fileno(), _FAR, os.SEEK_SET)
        msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
else:
    import fcntl

    def _lock(f, exclusive: bool) -> None:
        fcntl.flock(f, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)

    def _unlock(f) -> None:
        fcntl.flock(f, fcntl.LOCK_UN)

NAME = ".work.jsonl"
KINDS = ("preexisting", "cycle", "question", "answer", "journal", "audit-round", "attempt", "breaker", "ack", "closing", "test-edit", "cycle-agent", "agent")


def tmp_dir(name: str, root=None) -> Path:
    """`$TMPDIR/cctoolkit-run/<repo>-<hash>/<name>`: the run's scratch folder, stable per repo, outside it.
    `root` defaults to `kit_config.project_root()`. For the files one side alone reads and writes: a sandboxed
    command and a hook do not have the same `$TMPDIR`; what goes from one to the other lies in `shared_dir`."""
    root = _root(root)
    return Path(tempfile.gettempdir()) / "cctoolkit-run" / _repo(root) / name


def shared_dir(name: str, root=None) -> Path:
    """`<git common dir>/cctoolkit-run/<repo>-<hash>/<name>`: what a hook writes and a `cctoolkit` command reads, or
    the reverse. Hooks run outside Claude Code's Bash sandbox, commands inside it, with another `$TMPDIR` and no
    write to the hooks' one; the git folder is the same for both. `tmp_dir` outside a git repository."""
    root = _root(root)
    common = _git_common_dir(root)
    return common / "cctoolkit-run" / _repo(root) / name if common else tmp_dir(name, root)


def _root(root) -> Path:
    import kit_config
    return Path(root or kit_config.project_root()).resolve()


def _repo(root: Path) -> str:
    return f"{root.name}-{hashlib.sha1(str(root).encode()).hexdigest()[:8]}"


def _git_common_dir(root: Path) -> Path | None:
    """What `git rev-parse --git-common-dir` answers from `root`, read off the files: no git call in a hook."""
    import kit_config
    for folder in (root, *root.parents):
        dot = folder / ".git"
        if dot.is_dir():
            return dot
        if not dot.is_file():
            continue
        try:
            line = dot.read_text(encoding="utf-8").strip()
            if not line.startswith("gitdir:"):
                return None
            gitdir = (folder / kit_config._native(line[len("gitdir:"):].strip())).resolve()
            common = gitdir / "commondir"
            if common.is_file():
                return (gitdir / kit_config._native(common.read_text(encoding="utf-8").strip())).resolve()
            return gitdir if gitdir.is_dir() else None
        except OSError:
            return None
    return None


def work_path(run_root) -> Path:
    return Path(run_root) / NAME


# The lines that describe a batch's code: dropped together when that code is gone and the batch starts over.
START_OVER = ("cycle", "test-edit", "closing", "attempt", "cycle-agent", "agent")


def aside_ref(work, batch: str) -> str:
    """The ref `batch-baseline restore --save` keeps a set-aside batch's work under, named after the plan folder
    of `<plan folder>/run/.work.jsonl`."""
    plan = re.sub(r"[^A-Za-z0-9_-]+", "-", Path(work).resolve().parent.parent.name).strip("-") or "plan"
    return f"refs/cctoolkit/aside/{plan}/{batch}"


def slug(text: str) -> str:
    """Same as run-lot.js and sheet-cycles.py `slug`: the key of a cycle."""
    plain = "".join(c for c in unicodedata.normalize("NFD", text) if not ("\u0300" <= c <= "\u036f"))
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")[:60]


def _parse(lines) -> list[dict]:
    records = []
    for line in lines:
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(record, dict) and record.get("kind") in KINDS:
            records.append(record)
    return records


def _dump(record: dict) -> str:
    return json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"


def read(path) -> list[dict]:
    path = Path(path)
    if not path.is_file():
        return []
    with open(path, encoding="utf-8") as f:
        _lock(f, exclusive=False)
        try:
            return _parse(f)
        finally:
            _unlock(f)


def append(path, record: dict) -> dict:
    if record.get("kind") not in KINDS:
        raise ValueError(f"kind must be one of {', '.join(KINDS)}")
    record.setdefault("at", time.time())
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        _lock(f, exclusive=True)
        try:
            f.write(_dump(record))
            f.flush()
        finally:
            _unlock(f)
    return record


def keep(path, predicate) -> int:
    """Rewrites the file with the records `predicate` keeps; returns how many were dropped.
    Never removes the file: an appender blocked on the lock would write to the unlinked inode."""
    path = Path(path)
    if not path.is_file():
        return 0
    with open(path, "r+", encoding="utf-8") as f:
        _lock(f, exclusive=True)
        try:
            records = _parse(f)
            kept = [r for r in records if predicate(r)]
            f.seek(0)
            f.truncate()
            f.writelines(_dump(r) for r in kept)
            f.flush()
        finally:
            _unlock(f)
    return len(records) - len(kept)


def of(records, kind: str, batch: str | None = None) -> list[dict]:
    return [r for r in records if r.get("kind") == kind and (batch is None or r.get("batch") == batch)]


def cycle_states(records, batch: str) -> dict:
    """Last saved state per behaviour slug of a batch."""
    found = {}
    for r in of(records, "cycle", batch):
        if isinstance(r.get("state"), dict) and r.get("slug"):
            found[r["slug"]] = r["state"]
    return found


def red_complete(red) -> bool:
    """A saved RED a resume may trust: its table is there, and empty only when `removed` or `unreachable` says why
    (no test written on purpose). The same rule as `checkRed` of run-lot and the RED checkpoint of lib/tdd_scope.py."""
    if not isinstance(red, dict) or not isinstance(red.get("table"), list):
        return False
    return bool(red["table"] or red.get("removed") or red.get("unreachable"))


def preexisting(records, batch: str) -> dict | None:
    """Files dirty at the batch start: the FIRST snapshot of the batch, a resumed batch keeps it."""
    lines = of(records, "preexisting", batch)
    return lines[0].get("files", {}) if lines else None


def keep_summary(folder) -> None:
    """`run/summary.json` of a plan folder brought up to date (`write_summary` of scripts/plan-review.py), before the lines
    it is read from go. It only serves the plan page: a failure is said, and stops neither a purge nor an archive."""
    import importlib.util
    import sys
    if not work_path(Path(folder) / "run").is_file():
        return
    try:
        spec = importlib.util.spec_from_file_location("plan_review", Path(__file__).resolve().parent.parent / "scripts" / "plan-review.py")
        page = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(page)
        page.write_summary(folder)
    except (Exception, SystemExit) as e:
        print(f"run/summary.json not written: {e}", file=sys.stderr)
