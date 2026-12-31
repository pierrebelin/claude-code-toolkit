#!/usr/bin/env python3
"""A delivered plan folder moved out of `todo/`, so the repo keeps its trace and `todo/` only what is in flight.

    cctoolkit plan-archive <todo/<code>/<CODE>-PLAN.md>
        moves every `.md` of the plan folder (spec, plans, sheets, and the run and batch reports of `run/`), with
        `run/summary.json` (progress, tests and work time per batch, for the plan page, written first), to
        `<run.archive>/<code>/`, same relative paths, and prints `archived: <dir> (<n> file(s))`; the reports'
        own `<plan folder>/run/` paths follow. The first archive writes `<run.archive>/.ignore` (`*`): Grep and
        Glob, ripgrep underneath, never return an archived plan into an agent's context. The rest of the folder
        (work file, patches, temporary files) only served the run: it stays until --purge, a batch commit still
        reads the work file.
        `run.archive` empty: prints `archive off: <folder> kept`, nothing moves.
    cctoolkit plan-archive <plan> --where
        prints the folder the plan's files live in once archived (the plan folder itself when the archive is off).
    cctoolkit plan-archive <plan> --purge
        removes what is left of the plan folder, its work file and patches included, once its `.md` are archived;
        prints `purged: <folder>`.
    cctoolkit plan-archive <plan> --commit [--knowledge]
        archives, then commits in one commit the archive, the plan folder's tracked files now gone and,
        with --knowledge, every file changed under `knowledge.root` (its `.merge/` and `.sync/` staging
        left out), then purges. Message `docs(<code>): plan archived[, knowledge base updated]`. Archive off:
        the knowledge files alone, message `docs(<code>): knowledge base updated`, nothing moved.
        Prints `committed <hash>: <n> file(s)`, or `nothing to commit`.

Run from the repo (kit_config.project_root()). Exit 0; 1 when the archive folder already holds this plan
while the plan folder still has files to move, a move fails or git refuses the commit; 2 on usage or an
unreadable kit.config.json.
"""
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "lib"))
import kit_config  # noqa: E402
import work_file  # noqa: E402

ROOT = Path(kit_config.project_root()).resolve()
IGNORE = "# Delivered plans (cctoolkit plan-archive): kept out of Grep and Glob, opened on purpose only.\n*\n"


def usage(msg):
    print(f"plan-archive: {msg}", file=sys.stderr)
    print("usage: cctoolkit plan-archive <todo/<code>/<CODE>-PLAN.md> [--where | --purge | --commit [--knowledge]]",
          file=sys.stderr)
    sys.exit(2)


def rel(p: Path) -> str:
    return p.resolve().relative_to(ROOT).as_posix()


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], capture_output=True, text=True, cwd=ROOT)


def target_of(folder: Path, archive: str) -> Path:
    return ROOT / archive / folder.name if archive else folder


def to_archive(folder: Path) -> list[Path]:
    """The plan's documents: every `.md` of the folder, the reports of its run folder included, and the run's summary."""
    return sorted(p for p in (*folder.rglob("*.md"), folder / "run" / "summary.json") if p.is_file())


def follow(report: Path, folder: Path, target: Path) -> None:
    """A report names the reports beside it by path: those paths moved with it. Its patches did not, they are purged."""
    text = report.read_bytes().decode("utf-8", errors="surrogateescape")
    old, new = (re.escape(folder.relative_to(ROOT).as_posix()), target.relative_to(ROOT).as_posix())
    moved = re.sub(rf"(?<![\w.-]){old}(/run/[\w./-]+\.md)", lambda m: new + m[1], text)
    if moved != text:
        report.write_bytes(moved.encode("utf-8", errors="surrogateescape"))


def archive(folder: Path, target: Path) -> int:
    work_file.keep_summary(folder)
    files = to_archive(folder)
    if target.exists() and files:
        print(f"archive exists: {rel(target)} — {len(files)} file(s) of {rel(folder)} not moved", file=sys.stderr)
        return 1
    for src in files:
        dst = target / src.relative_to(folder)
        dst.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.move(str(src), str(dst))
        except OSError as e:
            print(f"move failed: {rel(src)} — {e}", file=sys.stderr)
            return 1
        if folder / "run" in src.parents:
            follow(dst, folder, target)
    # Out of the agents' searches: Grep and Glob (ripgrep) skip what an `.ignore` names; git still tracks it all.
    ignore = target.parent / ".ignore"
    if not ignore.exists():
        ignore.parent.mkdir(parents=True, exist_ok=True)
        ignore.write_text(IGNORE, encoding="utf-8", newline="\n")
    print(f"archived: {target.relative_to(ROOT).as_posix()} ({len(files)} file(s))")
    return 0


def purge(folder: Path) -> None:
    if folder.is_dir():
        shutil.rmtree(folder, ignore_errors=True)
    print(f"purged: {folder.relative_to(ROOT).as_posix()}")


def changed(prefix: str) -> list[str]:
    out = subprocess.run(["git", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", prefix],
                         capture_output=True, cwd=ROOT).stdout.decode("utf-8", errors="replace")
    return sorted(set(kit_config.porcelain_paths(out)))


def commit(folder: Path, target: Path | None, knowledge: bool, cfg) -> int:
    """One commit: the archive and the plan folder's tracked files gone (none when `target` is None, the archive
    off), and with `knowledge` the files changed under `knowledge.root`."""
    paths = []
    if target is not None:
        paths = changed(rel(target)) if target.exists() else []
        paths += [p for p in changed(rel(target.parent / ".ignore")) if p not in paths] if (target.parent / ".ignore").exists() else []
        gone = folder.relative_to(ROOT).as_posix()
        tracked = set(git("ls-files", "-z", "--", gone).stdout.split("\0"))
        # The plan folder's tracked files only (moved, so gone): its work file and patches never enter the commit.
        paths += [p for p in changed(gone) if p in tracked and p not in paths]
    root = (cfg.knowledge_root or "") if knowledge else ""
    if root and (ROOT / root).is_dir():
        staging = (f"{root}/.merge/", f"{root}/.sync/")
        paths += [p for p in changed(root) if not p.startswith(staging) and p not in paths]
    if not paths:
        print("nothing to commit")
        return 0
    added = git("add", "-A", "--", *paths)
    message = (f"docs({folder.name}): plan archived{', knowledge base updated' if root else ''}" if target is not None
               else f"docs({folder.name}): knowledge base updated")
    done = added.returncode == 0 and git("commit", "-q", "--only", "-m", message, "--", *paths)
    if not done or done.returncode != 0:
        print((done.stderr if done else added.stderr).strip() or "git refused the commit", file=sys.stderr)
        return 1
    print(f"committed {git('rev-parse', '--short', 'HEAD').stdout.strip()}: {len(paths)} file(s)")
    return 0


def main(argv: list[str]) -> int:
    flags = {a for a in argv if a.startswith("--")}
    args = [a for a in argv if not a.startswith("--")]
    if len(args) != 1 or not flags <= {"--where", "--purge", "--commit", "--knowledge"}:
        usage("one plan path, then --where, --purge or --commit [--knowledge]")
    if "--knowledge" in flags and "--commit" not in flags:
        usage("--knowledge goes with --commit")
    plan = (ROOT / args[0].replace("\\", "/").lstrip("@")).resolve()
    folder = plan.parent
    try:
        folder.relative_to(ROOT)
    except ValueError:
        usage(f"{args[0]} is outside the repo")
    if folder == ROOT:
        usage(f"{args[0]} is not in a plan folder")
    try:
        cfg = kit_config.load(str(ROOT))
    except kit_config.KitConfigError as e:
        print(f"plan-archive: {e}", file=sys.stderr)
        return 2
    target = target_of(folder, cfg.archive_dir)
    if "--where" in flags:
        print(target.relative_to(ROOT).as_posix())
        return 0
    if not cfg.archive_dir:
        print(f"archive off: {folder.relative_to(ROOT).as_posix()} kept")
        return 1 if "--commit" in flags and commit(folder, None, "--knowledge" in flags, cfg) else 0
    if "--purge" in flags:
        if to_archive(folder):
            print(f"not archived yet: {rel(folder)} — nothing purged", file=sys.stderr)
            return 1
        purge(folder)
        return 0
    if folder.is_dir() and archive(folder, target):
        return 1
    if "--commit" in flags:
        # What is left of the run folder goes before the commit: a run file someone committed leaves with it, not after it.
        shutil.rmtree(folder / "run", ignore_errors=True)
        if commit(folder, target, "--knowledge" in flags, cfg):
            return 1
        purge(folder)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
