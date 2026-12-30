#!/usr/bin/env python3
"""kit.config.json, resolved over its preset — the one reader every hook and script goes through.

`<repo>/.claude/presets/<name>/` wins over the kit's preset of the same name; `<repo>` is
`project_root()`: `$CLAUDE_PROJECT_DIR`, else the parent of the kit when it sits in a repo's
`.claude/`, else the git top level, else the working directory. A hook judging a file path loads
`root_of(path)` instead: the linked worktree of the project holding it, when it lies in one (a batch
run beside another, `cctoolkit batch-worktree`). `load()` raises `KitConfigError`:
a hook exits 0 on it, a script prints it and stops.

CLI (hooks, shell scripts, and the skills through `cctoolkit root`):
    kit_config.py root                     # the repo root, resolved as above
    kit_config.py validate                 # one `LEVEL name detail` line per finding (tools/doctor)
    kit_config.py shell <root>             # shell assignments for scripts/pre-audit.sh, audit-capture.sh
    kit_config.py command <name> [<suite>] [--version V] [--feed F]
                                           # commands.<name>, {product} and {suite} expanded, and for
                                           # `pack` / `usePackage` {version}, {feed} (packages.feed unless
                                           # --feed) and {property} (packages.versionProperty); empty = unset
    kit_config.py package-feed             # packages.feed, the local package feed folder; empty = unset
    kit_config.py security-guidance        # security.guidance, the repo-relative security rules file (default .claude/claude-security-guidance.md; may not exist)
    kit_config.py parallel-batches         # run.parallelBatches, 1 to 2 (1 when unset or malformed)
    kit_config.py answer-wait              # run.answerWait, minutes, 0 to 1440 (240 when unset, 0 when malformed)
    kit_config.py parallel-cycles          # run.parallelCycles, 1 to 3 (2 when unset, 1 when malformed)
    kit_config.py opencode-models          # opencode.models as JSON, {"haiku"|"sonnet"|"opus": "<provider>/<model>"}; {} when unset or malformed
    kit_config.py archive-dir              # run.archive, where a delivered plan folder is archived; empty = kept in place
    kit_config.py scope-cache [<root>]     # writes the scope cache lib/scope-cache.sh reads, prints its path
    kit_config.py diff-comments <root>     # added comment lines under the source roots (diff on stdin)
    kit_config.py diff-interaction <root>  # added lines of the interaction suites (diff on stdin)
    kit_config.py diff-aggregate-tests <root>  # test files of the interaction suites named after an aggregate (diff on stdin)
    kit_config.py diff-tags <root>         # tag values on added lines (diff on stdin)
    kit_config.py diff-test-classes <root> # classes of the test files the diff touches (diff on stdin)
"""
import fnmatch
import glob
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import time
import unicodedata

KIT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PRESETS = os.path.join(KIT, "presets")
DEFAULT_PRESET = "clean-architecture"
TOP_KEYS = {"language", "preset", "product", "layout", "testTag", "commands", "tdd", "knowledge", "closing", "run", "git", "packages", "security", "opencode"}
# The knowledge base is stack-neutral: its defaults live here, not in a preset.
KNOWLEDGE_DEFAULTS = {"root": "docs/business", "contexts": {}, "overviewBudget": 1500, "syncBudget": 12000, "askBudget": 1500,
                      "ruleBudget": 400, "dupThreshold": 0.8}
# The security pass of the closings (agents/security-reviewer.md) is stack-neutral: its default lives here.
SECURITY_DEFAULTS = {"guidance": ".claude/claude-security-guidance.md"}
# Under OpenCode (opencode/), a Claude model alias of an agent file or an Agent call names the model of this map;
# an alias left out runs on the session's model. Read by the adapter only: Claude Code knows the aliases.
MODEL_ALIASES = ("haiku", "sonnet", "opus")
MODEL_ID = re.compile(r"^[^/\s]+/[^\s]+$")
PREFIX_RE = re.compile(r"[A-Z][A-Z0-9]{1,5}")
# What a preset or the repo leaves unset of `closing` (lib/closing_level.py): no rule, no cap.
CLOSING_DEFAULTS = {"maxProductionFiles": 0, "full": []}
CLOSING_CHANGES = re.compile(r"[AMD]+")
# What a suite of `commands.suites` may require before it starts (scripts/suites-plan.py): `cctoolkit docker-up`.
SUITE_REQUIRES = {"docker"}
# A suite of `commands.finalCheck.suites` may also require a throwaway database: `cctoolkit with-postgres`.
FINAL_REQUIRES = {"docker", "postgres"}
# The final check of a stack the preset gives no `commands.suites`, when no manifest tells it (`final_suites`):
# doctor's example, per `testTag.framework`.
FINAL_EXAMPLES = {"rust": "{\"name\": \"all\", \"run\": \"cargo test --locked --no-fail-fast\"}"}
NO_EXAMPLE = "{\"name\": \"all\", \"run\": \"<the whole test command>\"}"
# `run` is stack-neutral: its defaults live here. One batch at a time; two at most share a checkout, the
# second in a worktree of its own (`cctoolkit batch-worktree`), their long builds one at a time (`build-lock`).
# Inside a batch, cycles whose files do not meet run side by side, `parallelCycles` at most: past 3 the
# builds of one checkout queue behind each other (`build-lock`) and the gain is gone.
# A batch the run cannot settle asks the user: `answerWait` minutes at most once nothing else can run, 0 never asks.
RUN_DEFAULTS = {"parallelBatches": 1, "parallelCycles": 2, "archive": "docs/archives", "answerWait": 240}
MAX_ANSWER_WAIT = 1440
# A plan's batch that another repository's batch consumes as a package (`F1(package)`, run-plan): the local feed the
# producer packs into and the consumer restores from, and the build property the consumer's version is read from.
PACKAGES_DEFAULTS = {"feed": "", "versionProperty": ""}
# Branches a batch of another repository is never committed on: the checkout's branch must be none of them.
GIT_DEFAULT_BRANCHES = ["main", "master", "develop"]
MAX_PARALLEL_BATCHES = 2
MAX_PARALLEL_CYCLES = 3
# A context of `knowledge.contexts` is a folder name, kept as is: the stack's folder convention, read from
# `testTag.framework` (the config's one stack carrier). One form per stack, not both: a key in the other
# casing matches no folder, and the scan would then find nothing without a word.
CONTEXT_NAMES = {"rust": (re.compile(r"[a-z][a-z0-9_]*"), "snake_case (catalog)")}
CONTEXT_DEFAULT = (re.compile(r"[A-Z][A-Za-z0-9]*"), "PascalCase (Catalog)")


class KitConfigError(Exception):
    pass


def _read_json(path, what):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except OSError as e:
        raise KitConfigError(f"{what} unreadable: {path} ({e.strerror})")
    except ValueError as e:
        raise KitConfigError(f"{what} is not valid JSON: {path} ({e})")


def merge(base, over):
    """Objects merge recursively; anything else in `over` replaces `base`."""
    if isinstance(base, dict) and isinstance(over, dict):
        out = dict(base)
        for k, v in over.items():
            out[k] = merge(base.get(k), v) if k in base else v
        return out
    return over


def project_root():
    """The repo the kit serves — same order as lib/project-root.sh."""
    env = os.environ.get("CLAUDE_PROJECT_DIR")
    if env:
        return os.path.abspath(env).replace(os.sep, "/")
    if os.path.basename(KIT) == ".claude":
        return os.path.dirname(KIT)
    try:
        top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
    except OSError:
        top = ""
    return top or os.getcwd()


def _native(path):
    """A Git Bash path `/c/x` as Python reads it on Windows, `C:/x`; unchanged elsewhere."""
    return re.sub(r"^/([A-Za-z])(?=/|$)", lambda m: m.group(1).upper() + ":", path) if os.name == "nt" else path


def _same(a, b):
    return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))


def main_worktree(root):
    """The main worktree of the repository `root` belongs to: `root` itself, unless `root` is a linked
    worktree — its `.git` a file `gitdir: <common dir>/worktrees/<name>`. Read off the files, no git call."""
    dot = os.path.join(root, ".git")
    if not os.path.isfile(dot):
        return root
    try:
        with open(dot, encoding="utf-8") as fh:
            line = fh.readline().strip()
    except OSError:
        return root
    if not line.startswith("gitdir:"):
        return root
    gitdir = os.path.normpath(os.path.join(root, _native(line[len("gitdir:"):].strip())))
    try:
        with open(os.path.join(gitdir, "commondir"), encoding="utf-8") as fh:
            common = os.path.normpath(os.path.join(gitdir, _native(fh.readline().strip())))
    except OSError:
        common = os.path.dirname(os.path.dirname(gitdir))
    return os.path.dirname(common).replace(os.sep, "/")


# Frozen literal (docs/FROZEN-LITERALS.md): `scripts/batch-repo.py` writes it, `worktree_of` and
# `lib/guard-auditor.sh` read it — the other repositories a run of this checkout has a batch running in.
LINKED_REPOS = "cctoolkit-linked-repos"


def linked_repos(project=None):
    """The other repositories a run-plan of the project's checkout has a batch running in (`cctoolkit
    batch-repo carry`), one absolute path per line of `<checkout>/.git/cctoolkit-linked-repos`; [] when none."""
    main = main_worktree(project or project_root())
    try:
        with open(os.path.join(_native(main), ".git", LINKED_REPOS), encoding="utf-8") as fh:
            return [_native(line.strip()) for line in fh if line.strip()]
    except OSError:
        return []


def worktree_of(path, project=None):
    """The top level of the tree holding `path` that a batch of the project's run works in, `/`-separated — a
    linked worktree of the project's repository (a batch run beside another one, `run.parallelBatches`), or
    another repository the run registered (a batch of a plan's other repo, `cctoolkit batch-repo`) —, or None:
    a path of the project's own checkout, of any other repository or of none gives None, and the hooks judge
    it as before."""
    if not path:
        return None
    project = project or project_root()
    p = os.path.abspath(_native(str(path)))
    while not os.path.exists(os.path.join(p, ".git")):
        parent = os.path.dirname(p)
        if parent == p:
            return None
        p = parent
    if _same(p, project):
        return None
    if not os.path.isfile(os.path.join(p, ".git")):
        return p.replace(os.sep, "/") if any(_same(p, r) for r in linked_repos(project)) else None
    return p.replace(os.sep, "/") if _same(main_worktree(p), main_worktree(project)) else None


def root_of(path):
    """The repo a hook judges `path` in: the project's linked worktree holding it, else project_root()."""
    return worktree_of(path) or project_root()


def fold(s):
    """Case, accents, outer spaces and the typographic apostrophe folded: how a parser compares titles."""
    return "".join(c for c in unicodedata.normalize("NFD", s.strip().lower().replace("’", "'")) if unicodedata.category(c) != "Mn")


def git(root, *args, check=True):
    """stdout of a git command in root, paths unquoted; a failure exits naming it unless check is off."""
    r = subprocess.run(["git", "-C", root, "-c", "core.quotePath=false", *args],
                       capture_output=True, text=True, errors="replace")
    if check and r.returncode != 0:
        sys.exit(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout


def git_blobs(root, ref, paths):
    """{path: text} at ref, through one `git cat-file --batch`."""
    stdin = "".join(f"{ref}:{p}\n" for p in paths).encode()
    out = subprocess.run(["git", "-C", root, "cat-file", "--batch"], input=stdin, capture_output=True).stdout
    texts, i = {}, 0
    for p in paths:
        nl = out.index(b"\n", i)
        header = out[i:nl].split()
        i = nl + 1
        if len(header) == 3 and header[1] == b"blob":
            size = int(header[2])
            texts[p] = out[i:i + size].decode("utf-8", errors="replace")
            i += size + 1
    return texts


def porcelain_paths(raw, sources=True):
    """Paths of `git status --porcelain -z`; a rename's source too with sources."""
    paths, entries, i = [], raw.split("\0"), 0
    while i < len(entries):
        entry = entries[i]
        i += 1
        if len(entry) < 4:
            continue
        paths.append(entry[3:])
        if entry[0] in "RC":
            if sources:
                paths.append(entries[i])
            i += 1
    return paths


def script_config(testtag=False):
    """(root, config), plus the test-tag adapter with testtag: a script's start. A broken config exits, naming the doctor."""
    root = project_root()
    try:
        c = load(root)
        if not testtag:
            return root, c
        import kit_testtag
        try:
            return root, c, kit_testtag.adapter(c)
        except kit_testtag.TestTagError as e:
            raise KitConfigError(str(e)) from e
    except KitConfigError as e:
        sys.exit(f"kit.config.json: {e} — cctoolkit doctor")


def config_path(root):
    return os.path.join(root, ".claude", "kit.config.json")


def preset_dirs(root):
    return [os.path.join(root, ".claude", "presets"), PRESETS]


def raw_config(root):
    path = config_path(root)
    if not os.path.isfile(path):
        return {}
    data = _read_json(path, "kit.config.json")
    if not isinstance(data, dict):
        raise KitConfigError("kit.config.json must hold a JSON object")
    return data


def preset_names(root):
    names = set()
    for base in preset_dirs(root):
        try:
            names.update(d for d in os.listdir(base) if os.path.isfile(os.path.join(base, d, "preset.json")))
        except OSError:
            pass
    return sorted(names)


def preset_file(root, name):
    for base in preset_dirs(root):
        path = os.path.join(base, name, "preset.json")
        if os.path.isfile(path):
            return path
    return None


class Config:
    def __init__(self, data, root):
        self.data = data
        self.root = os.path.abspath(root)
        self.product = data.get("product") or None
        layout = data["layout"]
        self.layout = layout
        self.skip = set(layout.get("skipDirs", []))
        self.rule_sheet = layout.get("ruleSheet", "CLAUDE.md")
        self.source_roots = self._list(layout["sources"]["roots"])
        self.source_ext = list(layout["sources"].get("extensions", []))
        self.comment = layout["sources"].get("comment", "//")
        self.imports = layout["sources"].get("imports", "")
        uc = layout["useCase"]
        self.use_case_roots = self._list(uc["roots"])
        self.use_case_label = uc.get("label", "the use cases")
        self.context_depth = uc.get("contextDepth", 1)
        self.markers = [(m["file"], re.compile(m["contains"], re.M) if m.get("contains") else None)
                        for m in uc.get("marker", [])]
        t = layout["tests"]
        self.test_roots = self._list(t["roots"])
        self.bound = self._list(t.get("bound", []))
        self.interaction = self._list(t.get("interaction", []))
        self.aggregate = [self.expand(p) for p in layout.get("aggregate", [])]
        self.commands = data.get("commands", {})
        cl = data.get("closing")
        self.closing = merge(CLOSING_DEFAULTS, cl if isinstance(cl, dict) else {})
        r = data.get("run")
        self.run = merge(RUN_DEFAULTS, r if isinstance(r, dict) else {})
        self.test_tag = data.get("testTag", {})
        p = data.get("packages")
        self.packages = merge(PACKAGES_DEFAULTS, p if isinstance(p, dict) else {})
        g = data.get("git")
        self.git = g if isinstance(g, dict) else {}
        # Kept malformed for validate_knowledge(): a hook must not die over a key it does not read.
        k = data.get("knowledge")
        k = merge(KNOWLEDGE_DEFAULTS, k if isinstance(k, dict) else {})
        self.knowledge_root = self.expand(k["root"]).strip("/") if isinstance(k["root"], str) else k["root"]
        self.contexts = dict(k["contexts"]) if isinstance(k["contexts"], dict) else k["contexts"]
        self.overview_budget = k["overviewBudget"]
        self.sync_budget = k["syncBudget"]
        self.ask_budget = k["askBudget"]
        self.rule_budget = k["ruleBudget"]
        self.dup_threshold = k["dupThreshold"]
        oc = data.get("opencode")
        om = oc.get("models") if isinstance(oc, dict) else None
        self.opencode_models = {k: v for k, v in om.items() if k in MODEL_ALIASES and isinstance(v, str) and MODEL_ID.match(v)} if isinstance(om, dict) else {}
        sec = data.get("security")
        self.security = merge(SECURITY_DEFAULTS, sec if isinstance(sec, dict) else {})
        g = self.security["guidance"]
        self.security_guidance = g.replace(os.sep, "/") if isinstance(g, str) and g else SECURITY_DEFAULTS["guidance"]

    # --- paths ------------------------------------------------------------------
    def expand(self, s):
        return s.replace("{product}", self.product if self.product else "*")

    def _list(self, patterns):
        """Expanded segment globs, deduplicated, order kept."""
        out = []
        for p in patterns:
            p = self.expand(p).strip("/")
            if p and p not in out:
                out.append(p)
        return out

    def dirs(self, patterns):
        """Existing absolute directories matching the segment globs, each once by inode (case-insensitive disks)."""
        found, seen = [], set()
        for p in patterns:
            for d in sorted(glob.glob(os.path.join(self.root, p))):
                try:
                    st = os.stat(d)
                except OSError:
                    continue
                if os.path.isdir(d) and (st.st_dev, st.st_ino) not in seen:
                    seen.add((st.st_dev, st.st_ino))
                    found.append(os.path.normpath(d))
        return found

    def rel(self, path):
        """Relative to the root, always with `/`, on Windows too."""
        path = path if os.path.isabs(path) else os.path.join(self.root, path)
        return os.path.relpath(os.path.normpath(path), self.root).replace(os.sep, "/")

    def under(self, path, patterns):
        """The pattern `path` sits under (segment match), or None."""
        parts = self.rel(path).split("/")
        for p in patterns:
            segs = p.split("/")
            if len(parts) > len(segs) and all(fnmatch.fnmatchcase(a, b) for a, b in zip(parts, segs)):
                return p
        return None

    def root_of(self, path, patterns):
        """Absolute directory of the pattern `path` sits under, or None."""
        p = self.under(path, patterns)
        if p is None:
            return None
        n = len(p.split("/"))
        return os.path.join(self.root, *self.rel(path).split("/")[:n])

    def walk(self, patterns):
        """(base, files) under every matching directory, skipDirs pruned, each visited once."""
        seen = set()
        for top in self.dirs(patterns):
            for base, dirs, files in os.walk(top):
                dirs[:] = [d for d in dirs if d not in self.skip]
                st = os.stat(base)
                if (st.st_dev, st.st_ino) in seen:
                    dirs[:] = []
                    continue
                seen.add((st.st_dev, st.st_ino))
                yield base, files

    # --- use cases ----------------------------------------------------------------
    def is_use_case_dir(self, d):
        """A use-case folder holds a file matching a marker glob whose content matches the marker regex."""
        try:
            names = os.listdir(d)
        except OSError:
            return False
        for f in names:
            for glob_, rx in self.markers:
                if fnmatch.fnmatchcase(f, glob_):
                    if rx is None:
                        return True
                    try:
                        with open(os.path.join(d, f), encoding="utf-8", errors="ignore") as fh:
                            if rx.search(fh.read()):
                                return True
                    except OSError:
                        pass
        return False

    def is_source(self, path):
        return os.path.splitext(path)[1] in self.source_ext

    def comment_of(self, path):
        if isinstance(self.comment, dict):
            return self.comment.get(os.path.splitext(path)[1])
        return self.comment

    def imports_of(self, path):
        """The import-line regex of the file's extension, compiled, or None."""
        rx = self.imports.get(os.path.splitext(path)[1], "") if isinstance(self.imports, dict) else self.imports
        try:
            return re.compile(rx) if rx else None
        except (re.error, TypeError):
            return None

    def suite_of(self, path):
        """First segment under the test root holding `path`, the product prefix dropped."""
        p = self.under(path, self.test_roots)
        parts = self.rel(path).split("/")
        seg = parts[len(p.split("/"))] if p is not None and len(parts) > len(p.split("/")) else parts[0]
        if self.product:
            return seg.replace(self.product + ".", "")
        return seg.rsplit(".", 1)[-1]

    # --- knowledge base ---------------------------------------------------------------
    def prefix_of(self, name):
        """The id prefix of a context given by name or by prefix, or None."""
        if name in self.contexts:
            return self.contexts[name]
        return name if name in self.contexts.values() else None

    @property
    def parallel_batches(self):
        """`run.parallelBatches` within 1..MAX_PARALLEL_BATCHES; 1 when malformed."""
        n = self.run.get("parallelBatches", 1)
        return min(max(n, 1), MAX_PARALLEL_BATCHES) if isinstance(n, int) and not isinstance(n, bool) else 1

    @property
    def parallel_cycles(self):
        """`run.parallelCycles` within 1..MAX_PARALLEL_CYCLES; 2 when unset, 1 when malformed."""
        n = self.run.get("parallelCycles", RUN_DEFAULTS["parallelCycles"])
        return min(max(n, 1), MAX_PARALLEL_CYCLES) if isinstance(n, int) and not isinstance(n, bool) else 1

    @property
    def answer_wait(self):
        """`run.answerWait` in minutes, within 0..MAX_ANSWER_WAIT; 0 when malformed."""
        n = self.run.get("answerWait", RUN_DEFAULTS["answerWait"])
        return min(max(n, 0), MAX_ANSWER_WAIT) if isinstance(n, int) and not isinstance(n, bool) else 0

    @property
    def archive_dir(self):
        """`run.archive`: repo-relative folder a delivered plan folder moves to; empty = kept in place."""
        a = self.run.get("archive", RUN_DEFAULTS["archive"])
        if not isinstance(a, str) or os.path.isabs(a) or ".." in a.replace("\\", "/").split("/"):
            return RUN_DEFAULTS["archive"]  # outside the repo or malformed: the doctor's FAIL says so
        return a.strip().strip("/")

    @property
    def default_branches(self):
        """`git.defaultBranches`: branches a batch of the plan's other repository is never committed on."""
        b = self.git.get("defaultBranches", GIT_DEFAULT_BRANCHES)
        return [x for x in b if isinstance(x, str) and x] if isinstance(b, list) else list(GIT_DEFAULT_BRANCHES)

    def command(self, name, suite=None, version=None, feed=None):
        if name == "testFast" and not self.commands.get("testFast"):
            # Unset: the solution build then the suite command, the run it stands for.
            parts = [self.command("build"), self.command("test", suite)]
            return " && ".join(p for p in parts if p) if parts[1] else ""
        c = self.commands.get(name, "")
        if isinstance(c, dict):
            c = c.get("run", "")
        c = self.expand(c or "")
        if name in ("pack", "usePackage"):
            feed = feed or self.packages.get("feed") or ""
            prop = self.packages.get("versionProperty") or ""
            c = c.replace("{feed}", feed if isinstance(feed, str) else "").replace("{property}", prop if isinstance(prop, str) else "")
            c = c.replace("{version}", version) if version else c
        return c.replace("{suite}", suite) if suite else c


def load(root=None):
    """The resolved Config. `root` defaults to project_root()."""
    if root is None:
        root = project_root()
    cfg = raw_config(root)
    name = cfg.get("preset") or DEFAULT_PRESET
    if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name):
        raise KitConfigError(f"preset must be a preset name, got {name!r}")
    path = preset_file(root, name)
    if not path:
        raise KitConfigError(f"unknown preset '{name}' — available: {', '.join(preset_names(root)) or 'none'}")
    preset = _read_json(path, f"preset {name}")
    data = merge({k: v for k, v in preset.items() if k != "description"}, cfg)
    data["preset"] = name
    try:
        return Config(data, root)
    except (KeyError, TypeError, AttributeError, re.error) as e:
        raise KitConfigError(f"layout incomplete or malformed after merging preset {name}: {e!r}")


# --- validation (tools/doctor) ---------------------------------------------------
def _main_checkout_config(root):
    """The main checkout's kit.config.json when root is a linked worktree that has none, else None."""
    try:
        common = subprocess.run(["git", "-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    if not common or os.path.basename(common.rstrip("/\\")) != ".git":
        return None
    path = config_path(os.path.dirname(common.rstrip("/\\")))
    if os.path.isfile(path) and os.path.normcase(os.path.abspath(path)) != os.path.normcase(os.path.abspath(config_path(root))):
        return path
    return None


def validate(root):
    """[(level, name, detail)]; level in ok / NOTE / WARN / FAIL."""
    out = []
    try:
        cfg = raw_config(root)
    except KitConfigError as e:
        return [("FAIL", "kit.config.json", str(e))]
    if not os.path.isfile(config_path(root)):
        out.append(("ok", "kit.config.json", f"absent — preset {DEFAULT_PRESET} defaults (/cctoolkit:kit-init writes one)"))
        main = _main_checkout_config(root)
        if main:
            try:
                mode = json.load(open(main, encoding="utf-8")).get("git", {}).get("mutations", "deny")
            except (OSError, ValueError, AttributeError):
                mode = "deny"
            out.append(("NOTE", "git.mutations", f"{mode} — read from the main checkout's kit.config.json, as lib/guard-git.sh does in a worktree without its own"))
    for k in sorted(set(cfg) - TOP_KEYS):
        out.append(("WARN", "kit.config.json", f"unknown key '{k}' — ignored (typo?); known: {', '.join(sorted(TOP_KEYS))}"))
    if "git" in cfg and not (isinstance(cfg["git"], dict) and cfg["git"].get("mutations", "deny") in ("deny", "ask", "allow")):
        out.append(("FAIL", "kit.config.json git", "expects {\"mutations\": \"deny\" | \"ask\" | \"allow\"}"))
    lang = cfg.get("language", {})
    if not isinstance(lang, dict) or any(not isinstance(lang.get(k, "en"), str) for k in ("docs", "code")):
        out.append(("FAIL", "kit.config.json language", "expects {\"docs\": \"<code>\", \"code\": \"<code>\"}"))
    if "product" in cfg and not (isinstance(cfg["product"], str) and cfg["product"] and "/" not in cfg["product"]):
        out.append(("FAIL", "kit.config.json product", "expects a non-empty name without '/'"))
    try:
        c = load(root)
    except KitConfigError as e:
        return out + [("FAIL", "kit.config.json", str(e))]
    for key in ("roots",):
        for sect, pats in (("sources", c.layout["sources"].get(key)), ("useCase", c.layout["useCase"].get(key)),
                           ("tests", c.layout["tests"].get(key))):
            if not (isinstance(pats, list) and pats and all(isinstance(p, str) for p in pats)):
                out.append(("FAIL", f"layout.{sect}.{key}", "expects a non-empty list of path globs"))
    for i, m in enumerate(c.layout["useCase"].get("marker", [])):
        if not isinstance(m, dict) or not isinstance(m.get("file"), str):
            out.append(("FAIL", f"layout.useCase.marker[{i}]", "expects {\"file\": \"<glob>\", \"contains\": \"<regex>\"}"))
    if not c.markers:
        out.append(("FAIL", "layout.useCase.marker", "empty — no use-case folder can be recognised"))
    try:
        import kit_testtag
        a = kit_testtag.adapter(c)
        out.append(("ok", "testTag", f"{a.name} — {a.example}"))
    except kit_testtag.TestTagError as e:
        out.append(("FAIL", "testTag", str(e)))
    for name in ("build", "test", "testFast", "worktreeSetup", "pack", "usePackage"):
        v = c.commands.get(name, "")
        if not isinstance(v, str):
            out.append(("FAIL", f"commands.{name}", "expects a string"))
    out += validate_packages(c.data.get("packages"), c.commands)
    git_cfg = c.data.get("git")
    if isinstance(git_cfg, dict) and "defaultBranches" in git_cfg and not (
            isinstance(git_cfg["defaultBranches"], list) and all(isinstance(b, str) and b for b in git_cfg["defaultBranches"])):
        out.append(("FAIL", "git.defaultBranches", "expects a list of branch names"))
    at = c.commands.get("architectureTest", {})
    if not isinstance(at, (dict, str)):
        out.append(("FAIL", "commands.architectureTest", "expects {\"run\": \"…\", \"when\": \"<path regex>\"}"))
    elif isinstance(at, dict) and at.get("when"):
        try:
            re.compile(at["when"])
        except re.error as e:
            out.append(("FAIL", "commands.architectureTest.when", f"invalid regex: {e}"))
    suites = c.commands.get("suites", [])
    if not isinstance(suites, list) or not all(isinstance(s, dict) and isinstance(s.get("name"), str) and s["name"] for s in suites):
        out.append(("FAIL", "commands.suites", "expects [{\"name\": \"<suite>\", \"when\": \"<path regex>\", \"filter\": \"…{namespace}…\", \"project\": \"<test project>\", \"env\": \"VAR=value\", \"requires\": [\"docker\"]}]"))
    else:
        for s in suites:
            try:
                re.compile(c.expand(s.get("when") or ""))
            except re.error as e:
                out.append(("FAIL", f"commands.suites.{s['name']}.when", f"invalid regex: {e}"))
            req = s.get("requires", [])
            if not isinstance(req, list) or any(r not in SUITE_REQUIRES for r in req):
                out.append(("FAIL", f"commands.suites.{s['name']}.requires", f"expects a list among {', '.join(sorted(SUITE_REQUIRES))}"))
            if "{namespace}" in (s.get("filter") or "") and not s.get("project"):
                out.append(("FAIL", f"commands.suites.{s['name']}", "a filter by `{namespace}` needs `project`, the test project its namespaces are read from"))
    out += validate_final_check(c, suites)
    out += validate_test_fast(c)
    out += validate_closing(c.data.get("closing"))
    out += validate_run(c.data.get("run"))
    tdd = c.data.get("tdd", {})
    if not isinstance(tdd, dict):
        out.append(("FAIL", "tdd", "expects {\"failedTest\": \"<regex>\", \"setupFailure\": \"<regex>\", \"summaryFailed\": \"<regex>\", \"summaryTotal\": \"<regex>\", \"summaryEach\": \"<regex>\", \"stubFailure\": \"<regex>\", \"stubLogic\": \"<regex>\", \"assertion\": \"<regex>\"}"))
    else:
        for k in ("failedTest", "setupFailure", "summaryFailed", "summaryTotal", "summaryEach", "stubFailure", "stubLogic", "assertion"):
            if tdd.get(k):
                try:
                    rx = re.compile(tdd[k])
                    if k == "summaryEach" and not {"passed", "failed"} <= set(rx.groupindex):
                        out.append(("FAIL", "tdd.summaryEach", "expects the named groups `passed` and `failed`"))
                except (re.error, TypeError) as e:
                    out.append(("FAIL", f"tdd.{k}", f"invalid regex: {e}"))
    imp = c.imports
    for ext, rx in (imp.items() if isinstance(imp, dict) else [("", imp)]):
        try:
            re.compile(rx)
        except (re.error, TypeError) as e:
            out.append(("FAIL", f"layout.sources.imports{' ' + ext if ext else ''}", f"invalid regex: {e}"))
    cd = c.context_depth
    if not isinstance(cd, int) or isinstance(cd, bool) or cd < 0:
        out.append(("FAIL", "layout.useCase.contextDepth", "expects 0 (one context) or the depth of the context folder under a use-case root"))
    ig = c.layout.get("integrationGuard")
    if ig is not None and not (isinstance(ig, dict) and all(
            isinstance(ig.get(k), list) and ig[k] and all(isinstance(p, str) for p in ig[k]) for k in ("sources", "tests"))):
        out.append(("FAIL", "layout.integrationGuard", "expects {\"sources\": [\"<glob>\"], \"tests\": [\"<glob>\"]}"))
    uc = c.dirs(c.use_case_roots)
    if not uc:
        out.append(("WARN", "layout.useCase.roots", f"{', '.join(c.use_case_roots)} matches no directory — traceability, its edit reminder and rules-coverage see nothing"))
    elif not c.product and any("{product}" in p for p in c.layout["useCase"]["roots"]) and len(uc) > 1:
        out.append(("WARN", "product", f"unset and {{product}} matches {len(uc)} directories — set \"product\""))
    else:
        out.append(("ok", "layout.useCase.roots", ", ".join(c.rel(d) for d in uc)))
    if not c.dirs(c.test_roots):
        out.append(("WARN", "layout.tests.roots", f"{', '.join(c.test_roots)} matches no directory"))
    if not c.product:
        out.append(("ok", "product", "unset — {product} expands to * (one match expected)"))
    return out + validate_security(c, cfg.get("security")) + validate_knowledge(c, cfg.get("knowledge")) + validate_opencode(cfg.get("opencode"))


def final_suites(root):
    """`commands.finalCheck.suites` for this repo, off its manifests at the root and two folders down: what a preset
    without `commands.suites` leaves the user to write. Empty when no manifest says how the tests run."""
    found = {}
    for base, dirs, files in os.walk(root):
        rel = os.path.relpath(base, root).replace(os.sep, "/")
        dirs[:] = [] if rel.count("/") + (rel != ".") >= 2 else sorted(
            d for d in dirs if not d.startswith(".") and d not in ("node_modules", "target", "bin", "obj", "dist", "build", "vendor", "venv"))
        for f in files:
            found.setdefault(f, []).append("" if rel == "." else rel)

    def text(folder, name):
        try:
            with open(os.path.join(root, folder, name), encoding="utf-8", errors="ignore") as fh:
                return fh.read()
        except OSError:
            return ""

    def where(name):
        # A manifest at the root drives those below it (a workspace, a multi-module build).
        at = sorted(found.get(name, []), key=lambda d: (d.count("/"), d))
        return at[:1] if "" in at else at

    out = []

    def add(name, run):
        name = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-")[:40]
        if name not in [s["name"] for s in out]:
            out.append({"name": name, "run": run})

    def scoped(folder, name):
        return f"{folder}-{name}" if folder else name

    for d in where("Cargo.toml"):
        add(scoped(d, "cargo"), "cargo test --locked --no-fail-fast" + (f" --manifest-path {shlex.quote(d + '/Cargo.toml')}" if d else ""))
    slns = sorted((d.count("/"), d, f) for f, ds in found.items() if f.endswith((".sln", ".slnx")) for d in ds)
    if slns:
        add("dotnet", f"dotnet test {shlex.quote('/'.join(x for x in slns[0][1:] if x))}")
    for d in where("pom.xml"):
        add(scoped(d, "maven"), "mvn -q test" + (f" -f {shlex.quote(d)}" if d else ""))
    for d in where("gradlew"):
        add(scoped(d, "gradle"), f"{shlex.quote(d + '/gradlew')} -p {shlex.quote(d)} test" if d else "./gradlew test")
    for d in sorted({d for f in ("pyproject.toml", "requirements.txt", "requirements-dev.txt", "pytest.ini", "setup.cfg", "tox.ini")
                     for d in found.get(f, []) if f == "pytest.ini" or re.search(r"\bpytest\b", text(d, f))}):
        add(scoped(d, "pytest"), f"pytest {shlex.quote(d)}" if d else "pytest")
    workspace = False
    for d in sorted(found.get("package.json", []), key=lambda d: (d.count("/"), d)):
        try:
            pkg = json.loads(text(d, "package.json") or "{}")
        except ValueError:
            continue
        if not isinstance(pkg, dict) or d and workspace:
            continue
        workspace = workspace or not d and ("workspaces" in pkg or "" in found.get("pnpm-workspace.yaml", []))
        locks = [t for t, f in (("pnpm", "pnpm-lock.yaml"), ("yarn", "yarn.lock")) if d in found.get(f, []) or "" in found.get(f, [])]
        tool, at = (locks or ["npm"])[0], {"npm": "--prefix", "pnpm": "--dir", "yarn": "--cwd"}
        scripts = pkg.get("scripts") if isinstance(pkg.get("scripts"), dict) else {}
        for s in ("test", "lint", "build"):
            if isinstance(scripts.get(s), str) and "no test specified" not in scripts[s]:
                add(scoped(d, s), f"{tool} {at[tool] + ' ' + shlex.quote(d) + ' ' if d else ''}run {s}")
    return out


def validate_final_check(c, suites):
    fc = c.commands.get("finalCheck", {})
    shape = ("expects {\"env\": \"VAR=value\", \"args\": \"<runner arguments>\", \"suites\": [{\"name\", \"run\", \"env\", "
             "\"requires\": [\"docker\", \"postgres\"]}], \"expectedFailures\": [\"<test>\"]}")
    if not isinstance(fc, dict) or any(not isinstance(fc.get(k, ""), str) for k in ("env", "args")):
        return [("FAIL", "commands.finalCheck", shape)]
    out = []
    own = fc.get("suites", [])
    if not isinstance(own, list) or not all(isinstance(s, dict) and isinstance(s.get("name"), str) and s["name"]
                                            and isinstance(s.get("run"), str) and s["run"].strip()
                                            and isinstance(s.get("env", ""), str) for s in own):
        out.append(("FAIL", "commands.finalCheck.suites", "expects [{\"name\": \"<suite>\", \"run\": \"<whole command>\", \"env\": \"VAR=value\", \"requires\": [\"docker\", \"postgres\"]}]"))
        own = []
    else:
        names = [s["name"] for s in own]
        for n in sorted({n for n in names if names.count(n) > 1}):
            out.append(("FAIL", f"commands.finalCheck.suites.{n}", "named twice: one job per name"))
        for s in own:
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,40}", s["name"]):
                out.append(("FAIL", f"commands.finalCheck.suites.{s['name']}", "a name of letters, digits, '.', '_' or '-' (it names a bg job)"))
            req = s.get("requires", [])
            if not isinstance(req, list) or any(r not in FINAL_REQUIRES for r in req):
                out.append(("FAIL", f"commands.finalCheck.suites.{s['name']}.requires", f"expects a list among {', '.join(sorted(FINAL_REQUIRES))}"))
            elif "{postgresUrl}" in s["run"] + s.get("env", "") and "postgres" not in req:
                out.append(("FAIL", f"commands.finalCheck.suites.{s['name']}", "{postgresUrl} without \"requires\": [\"postgres\"]: nothing replaces it"))
    exp = fc.get("expectedFailures", [])
    named = isinstance(exp, list) and all(isinstance(e, str) and e.strip() for e in exp)
    if not named:
        out.append(("FAIL", "commands.finalCheck.expectedFailures", "expects [\"<test name as the log prints it, or its tail>\"]"))
    if not own and not (isinstance(suites, list) and suites):
        framework = c.test_tag.get("framework") if isinstance(c.test_tag, dict) else None
        own_suites = final_suites(c.root)
        example = (f"from this repo's manifests: {json.dumps(own_suites, ensure_ascii=False)}" if own_suites else
                   f"e.g. [{FINAL_EXAMPLES.get(framework, NO_EXAMPLE)}]")
        out.append(("WARN", "commands.finalCheck", f"no suite: run-plan's final check runs nothing and each run-lot batch opens a repair agent to choose its suites — set commands.finalCheck.suites, {example}"))
    elif own and exp and named and not (isinstance(suites, list) and suites):
        out.append(("WARN", "commands.suites", "unset, and commands.finalCheck.expectedFailures keeps its suites out of the batches: each run-lot batch opens a repair agent to choose its suites — set commands.suites, a run without those tests"))
    return out


def validate_test_fast(c):
    """commands.testFast: its project and, once built, exactly one test assembly per glob."""
    fast = c.commands.get("testFast", "")
    if not isinstance(fast, str):
        return []
    if not fast:
        return [("ok", "commands.testFast", "unset — RED and GREEN run commands.build then commands.test")]
    if not c.dirs(c.test_roots):
        return [("ok", "commands.testFast", "not checked — no test root yet")]
    run = c.command("testFast", "UnitTests")
    out = []
    for token in shlex.split(run.replace("&&", " ")):
        if not re.search(r"\.(csproj|dll|exe)$", token) or token.startswith("-"):
            continue
        found = glob.glob(os.path.join(c.root, token))
        if token.endswith(".csproj") and not found:
            out.append(("WARN", "commands.testFast", f"{token} absent — every RED and GREEN run fails on it: fix the path or unset testFast"))
        elif not token.endswith(".csproj") and len(found) > 1:
            out.append(("WARN", "commands.testFast", f"{token} matches {len(found)} files (several target frameworks or configurations) — narrow the glob"))
    return out or [("ok", "commands.testFast", run)]


def validate_packages(raw, commands):
    """`packages` and the two commands that read it: `pack` (`{version}`, `{feed}`) and `usePackage`."""
    out = []
    if raw is not None and not (isinstance(raw, dict) and all(isinstance(raw.get(k, ""), str) for k in PACKAGES_DEFAULTS)):
        out.append(("FAIL", "packages", "expects {\"feed\": \"<local feed folder>\", \"versionProperty\": \"<build property>\"}"))
        raw = {}
    p = merge(PACKAGES_DEFAULTS, raw or {})
    if p["feed"] and not os.path.isdir(_native(os.path.expanduser(p["feed"]))):
        out.append(("WARN", "packages.feed", f"{p['feed']} is not a folder — a pack writes there, a consumer restores from it"))
    pack, use = commands.get("pack", ""), commands.get("usePackage", "")
    if isinstance(pack, str) and pack and "{version}" not in pack:
        out.append(("FAIL", "commands.pack", "expects {version}: run-plan packs a prerelease of its own"))
    if isinstance(use, str) and use and "{version}" not in use:
        out.append(("FAIL", "commands.usePackage", "expects {version}: the consumer is pointed at the prerelease run-plan packed"))
    if raw is not None and isinstance(use, str) and "{property}" in use and not p["versionProperty"]:
        out.append(("WARN", "packages.versionProperty", "unset, while commands.usePackage reads {property}: a consumer batch cannot pin its package"))
    return out


def validate_run(raw):
    if raw is None:
        return []
    if not isinstance(raw, dict):
        return [("FAIL", "run", "expects {\"parallelBatches\": <n>, \"parallelCycles\": <n>, \"answerWait\": <minutes>, \"archive\": \"<folder>\"}")]
    out = []
    n = raw.get("parallelBatches", 1)
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        out.append(("FAIL", "run.parallelBatches", "expects a count, 1 for one batch at a time"))
    elif n > MAX_PARALLEL_BATCHES:
        out.append(("WARN", "run.parallelBatches", f"{n} capped at {MAX_PARALLEL_BATCHES}: two batches per checkout at most"))
    n = raw.get("parallelCycles", RUN_DEFAULTS["parallelCycles"])
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        out.append(("FAIL", "run.parallelCycles", "expects a count, 1 for one cycle at a time"))
    elif n > MAX_PARALLEL_CYCLES:
        out.append(("WARN", "run.parallelCycles", f"{n} capped at {MAX_PARALLEL_CYCLES}: past it the builds of one checkout queue"))
    n = raw.get("answerWait", RUN_DEFAULTS["answerWait"])
    if not isinstance(n, int) or isinstance(n, bool) or n < 0:
        out.append(("FAIL", "run.answerWait", "expects minutes, 0 never to ask nor wait"))
    elif n > MAX_ANSWER_WAIT:
        out.append(("WARN", "run.answerWait", f"{n} capped at {MAX_ANSWER_WAIT} minutes"))
    a = raw.get("archive", RUN_DEFAULTS["archive"])
    if not isinstance(a, str) or os.path.isabs(a) or ".." in a.replace("\\", "/").split("/"):
        out.append(("FAIL", "run.archive", "expects a folder inside the repo, \"\" to keep delivered plans in todo/"))
    return out


def validate_closing(raw):
    if raw is None:
        return []
    bad = ("FAIL", "closing", "expects {\"maxProductionFiles\": <n>, \"full\": [{\"name\": \"…\", \"path\": \"<regex>\", \"changes\": \"AMD\", \"scope\": \"sources|all\"}]}")
    if not isinstance(raw, dict):
        return [bad]
    out = []
    n = raw.get("maxProductionFiles", 0)
    if not isinstance(n, int) or isinstance(n, bool) or n < 0:
        out.append(("FAIL", "closing.maxProductionFiles", "expects a count, 0 for no cap"))
    rules = raw.get("full", [])
    if not isinstance(rules, list):
        return out + [bad]
    for i, r in enumerate(rules):
        if not (isinstance(r, dict) and isinstance(r.get("name"), str) and isinstance(r.get("path"), str)):
            out.append(("FAIL", f"closing.full[{i}]", "expects {\"name\": \"…\", \"path\": \"<regex>\"}"))
            continue
        try:
            re.compile(r["path"])
        except re.error as e:
            out.append(("FAIL", f"closing.full[{i}].path", f"invalid regex: {e}"))
        if not CLOSING_CHANGES.fullmatch(str(r.get("changes", "AMD"))):
            out.append(("FAIL", f"closing.full[{i}].changes", "expects letters among A (added), M (modified), D (deleted)"))
        if r.get("scope", "sources") not in ("sources", "all"):
            out.append(("FAIL", f"closing.full[{i}].scope", "expects sources (production files) or all"))
    return out


def validate_opencode(raw):
    if raw is None:
        return []
    models = raw.get("models") if isinstance(raw, dict) else None
    if not isinstance(raw, dict) or set(raw) - {"models"} or not isinstance(models, dict):
        return [("FAIL", "opencode.models", "expects {\"models\": {\"haiku\"|\"sonnet\"|\"opus\": \"<provider>/<model>\"}}")]
    bad = [k for k, v in models.items() if k not in MODEL_ALIASES or not isinstance(v, str) or not MODEL_ID.match(v)]
    if bad:
        return [("FAIL", "opencode.models", f"{', '.join(map(str, bad))}: a key haiku, sonnet or opus, a value <provider>/<model>")]
    return [("ok", "opencode.models", ", ".join(f"{k} {v}" for k, v in models.items()) or "none — every alias runs on the session's model")]


def validate_security(c, raw):
    g = c.security.get("guidance") if isinstance(c.security, dict) else None
    if raw is not None and (not isinstance(raw, dict) or not isinstance(g, str) or not g or os.path.isabs(g)):
        return [("FAIL", "security.guidance", "expects {\"guidance\": \"<path relative to the repo root>\"}")]
    if os.path.isfile(os.path.join(c.root, c.security_guidance)):
        return [("ok", "security.guidance", c.security_guidance)]
    return [("ok", "security.guidance", f"{c.security_guidance} absent — the security pass runs on the generic classes")]


def validate_knowledge(c, raw):
    if raw is not None and not isinstance(raw, dict):
        return [("FAIL", "knowledge", "expects {\"root\": \"<path>\", \"contexts\": {\"<Context>\": \"<PREFIX>\"}, \"overviewBudget\": <tokens>, \"syncBudget\": <tokens>, \"askBudget\": <tokens>, \"ruleBudget\": <characters>, \"dupThreshold\": <0 to 1>}")]
    out = []
    root = c.knowledge_root
    if not isinstance(root, str) or not root or root.startswith("..") or os.path.isabs(root):
        out.append(("FAIL", "knowledge.root", "expects a path relative to the repo root"))
        root = None
    contexts = c.contexts
    if not isinstance(contexts, dict):
        return out + [("FAIL", "knowledge.contexts", "expects {\"<Context>\": \"<PREFIX>\"}")]
    framework = c.test_tag.get("framework") if isinstance(c.test_tag, dict) else None
    name_re, name_form = CONTEXT_NAMES.get(framework, CONTEXT_DEFAULT)
    for name, prefix in contexts.items():
        if not name_re.fullmatch(name):
            out.append(("FAIL", "knowledge.contexts", f"context '{name}': a folder name, {name_form}"))
        if not isinstance(prefix, str) or not PREFIX_RE.fullmatch(prefix) or prefix == "ADR":
            out.append(("FAIL", "knowledge.contexts", f"{name}: prefix {prefix!r} — 2 to 6 capitals or digits, not ADR"))
    taken = [p for p in contexts.values() if isinstance(p, str)]
    for p in sorted({p for p in taken if taken.count(p) > 1}):
        out.append(("FAIL", "knowledge.contexts", f"prefix {p} given to several contexts"))
    for key, b in (("overviewBudget", c.overview_budget), ("syncBudget", c.sync_budget), ("askBudget", c.ask_budget)):
        if not isinstance(b, int) or isinstance(b, bool) or b <= 0:
            out.append(("FAIL", f"knowledge.{key}", "expects a positive number of tokens"))
    if not isinstance(c.rule_budget, int) or isinstance(c.rule_budget, bool) or c.rule_budget <= 0:
        out.append(("FAIL", "knowledge.ruleBudget", "expects a positive number of characters"))
    if not isinstance(c.dup_threshold, (int, float)) or isinstance(c.dup_threshold, bool) or not 0 < c.dup_threshold <= 1:
        out.append(("FAIL", "knowledge.dupThreshold", "expects a number above 0, at most 1"))
    if out or root is None:
        return out
    base = os.path.join(c.root, root)
    if not os.path.isdir(base):
        return [("ok", "knowledge.root", f"{root} absent — no knowledge base yet")]
    folders = sorted(d for d in os.listdir(base)
                     if os.path.isdir(os.path.join(base, d)) and not d.startswith(".") and d != "adr")
    for d in folders:
        if d not in contexts:
            out.append(("WARN", "knowledge.contexts", f"{root}/{d} has no prefix — add \"{d}\": \"<PREFIX>\""))
    out.append(("ok", "knowledge.root", f"{root} — {len(folders)} context{'s' if len(folders) != 1 else ''}"))
    return out


# --- scope cache (lib/scope-cache.sh) ------------------------------------------------
# What handler-claude-md-check.sh needs to tell, in bash, a file outside every use-case root from one Python must judge.
SCOPE_SAFE = re.compile(r"[A-Za-z0-9._*?\[\]!/ -]+")


def _slashed(path):
    """Absolute, `/`-separated, the drive letter upper-cased: how lib/platform.sh's kit_path writes it."""
    p = os.path.abspath(_native(str(path))).replace(os.sep, "/")
    return p[0].upper() + p[1:] if re.match(r"[a-z]:/", p) else p


def scope_cache_path(root):
    """`<temp dir>/cctoolkit-scope-<root, each character outside [A-Za-z0-9._-] as _>`: the temp dir is
    bash's `/tmp` on Windows (gettempdir), `${TMPDIR:-/tmp}` elsewhere."""
    tmp = tempfile.gettempdir() if os.name == "nt" else (os.environ.get("TMPDIR") or "/tmp")
    key = _slashed(root).rstrip("/") or "/"
    return os.path.join(tmp, "cctoolkit-scope-" + re.sub(r"[^A-Za-z0-9._-]", "_", key))


def write_scope_cache(c):
    """Writes the scope cache of `c.root`, or nothing: a pattern bash would not match as fnmatch does, or a
    watched file changed less than 2 s ago (its mtime and the cache's would share a second). The cache's
    mtime is set 1 s past the newest watched file: any later change is newer, at any clock granularity."""
    name = c.data.get("preset") or DEFAULT_PRESET
    watched = [config_path(c.root), os.path.join(c.root, ".claude", "presets", name, "preset.json"),
               os.path.join(PRESETS, name, "preset.json")]
    patterns = c.use_case_roots
    if not all(isinstance(x, str) and SCOPE_SAFE.fullmatch(x) for x in patterns):
        return None
    mtimes = [os.path.getmtime(w) for w in watched if os.path.isfile(w)]
    newest = max(mtimes, default=0)
    if time.time() - newest < 2:
        return None
    lines = [f"root\t{_slashed(c.root).rstrip('/') or '/'}", f"kit\t{_slashed(KIT)}"]
    lines += [f"watch\t{_slashed(w)}\t{1 if os.path.isfile(w) else 0}" for w in watched]
    lines += [f"uc\t{x}" for x in c.use_case_roots]
    if isinstance(c.rule_sheet, str) and c.rule_sheet and not set(c.rule_sheet) & set("\t\n/\\"):
        lines.append(f"sheet\t{c.rule_sheet}")
    path = scope_cache_path(c.root)
    tmp = f"{path}.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")
    t = int(newest) + 1
    os.utime(tmp, (t, t))
    os.replace(tmp, path)
    return path


# --- unified diff helpers ------------------------------------------------------------
def added_lines(diff):
    """(file, line number, text) of every added line; the file resets on `+++ b/` only."""
    file, line = None, 0
    for raw in diff.splitlines():
        if raw.startswith("+++ b/"):
            file = raw[6:]
            continue
        if raw.startswith("@@"):
            m = re.search(r"\+(\d+)", raw)
            line = int(m.group(1)) - 1 if m else 0
            continue
        if file is None:
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            line += 1
            yield file, line, raw[1:]
        elif raw.startswith("-") and not raw.startswith("---"):
            continue
        elif raw.startswith(" "):
            line += 1


def _cli(argv):
    if len(argv) < 2:
        sys.exit(__doc__)
    cmd = argv[1]
    if cmd == "root":
        print(project_root())
        return 0
    if cmd == "security-guidance":
        try:
            print(load().security_guidance)
        except KitConfigError:
            print(SECURITY_DEFAULTS["guidance"])
        return 0
    if cmd == "parallel-batches":
        try:
            print(load().parallel_batches)
        except KitConfigError:
            print(1)
        return 0
    if cmd == "parallel-cycles":
        try:
            print(load().parallel_cycles)
        except KitConfigError:
            print(1)
        return 0
    if cmd == "answer-wait":
        try:
            print(load().answer_wait)
        except KitConfigError:
            print(0)
        return 0
    if cmd == "opencode-models":
        try:
            m = load().opencode_models
        except KitConfigError:
            m = {}
        print(json.dumps(m))
        return 0
    if cmd == "archive-dir":
        try:
            print(load().archive_dir)
        except KitConfigError:
            print(RUN_DEFAULTS["archive"])
        return 0
    if cmd == "scope-cache":
        try:
            path = write_scope_cache(load(argv[2] if len(argv) > 2 else None))
        except (KitConfigError, OSError):
            path = None
        if path:
            print(path.replace(os.sep, "/"))
        return 0
    if cmd == "package-feed":
        try:
            feed = load().packages.get("feed") or ""
        except KitConfigError:
            feed = ""
        if isinstance(feed, str) and feed:
            print(feed.replace(os.sep, "/"))
        return 0
    if cmd == "validate":
        root = argv[2] if len(argv) > 2 else None
        for level, name, detail in validate(root or project_root()):
            print(f"{level}\t{name}\t{detail}")
        return 0
    try:
        if cmd == "command":
            opt = {k: argv[argv.index(k) + 1] for k in ("--version", "--feed") if k in argv[:-1]}
            pos = [a for i, a in enumerate(argv) if i >= 2 and a not in opt.values() and a not in ("--version", "--feed")]
            run = load().command(pos[0], pos[1] if len(pos) > 1 else None, opt.get("--version"), opt.get("--feed"))
            if run:
                print(run)
            return 0
        c = load(argv[2])
    except KitConfigError as e:
        print(f"kit.config.json: {e}", file=sys.stderr)
        return 3
    except IndexError:
        sys.exit(__doc__)
    if cmd == "shell":
        at = c.commands.get("architectureTest", {})
        when = at.get("when", "") if isinstance(at, dict) else ""
        exts = " ".join(f"--include=*{e}" for e in c.source_ext)
        vals = {
            "KIT_SOURCE_DIRS": " ".join(c.source_roots),
            "KIT_TEST_DIRS": " ".join(c.test_roots),
            "KIT_SCOPE_LABEL": ", ".join(r + "/" for r in c.source_roots + [t for t in c.test_roots if t not in c.source_roots]),
            "KIT_NEITHER_LABEL": " nor ".join(r + "/" for r in c.source_roots + [t for t in c.test_roots if t not in c.source_roots]),
            "KIT_SOURCE_INCLUDES": exts,
            "KIT_CODE_RE": "(" + "|".join(glob_to_ere(r) for r in c.source_roots + c.test_roots) + ")/",
            "KIT_BUILD": c.command("build"),
            "KIT_ARCH_RUN": c.command("architectureTest"),
            "KIT_ARCH_WHEN": when,
            "KIT_RULE_SHEET": c.rule_sheet,
        }
        for k, v in vals.items():
            print(f"{k}={shlex.quote(v)}")
        return 0
    diff = sys.stdin.buffer.read().decode("utf-8", errors="replace")
    if cmd == "diff-comments":
        for f, n, text in added_lines(diff):
            mark = c.comment_of(f)
            if mark and c.under(f, c.source_roots) and text.lstrip().startswith(mark):
                print(f"{f}:{n}: {text}")
        return 0
    if cmd == "diff-aggregate-tests":
        names = {os.path.splitext(os.path.basename(f))[0]
                 for pat in c.aggregate for f in glob.glob(os.path.join(c.root, pat))}
        seen = set()
        for f, n, text in added_lines(diff):
            stem = os.path.splitext(os.path.basename(f))[0]
            if f in seen or not c.under(f, c.interaction):
                continue
            if any(stem == a or re.fullmatch(re.escape(a) + r"(Tests?|Specs?)", stem) for a in names):
                seen.add(f)
                print(f"{f}:{n}")
        return 0
    if cmd == "diff-interaction":
        for f, n, text in added_lines(diff):
            if c.under(f, c.interaction):
                print(f"{f}:{n}: {text}")
        return 0
    import kit_testtag
    try:
        a = kit_testtag.adapter(c)
    except kit_testtag.TestTagError as e:
        print(f"kit.config.json: {e}", file=sys.stderr)
        return 3
    if cmd == "diff-tags":
        found = set()
        for raw in diff.splitlines():
            if raw.startswith("+") and not raw.startswith("+++"):
                found.update(a.values_in(raw[1:]))
        for v in sorted(found):
            print(v)
        return 0
    if cmd == "diff-test-classes":
        found = set()
        for raw in diff.splitlines():
            if not raw.startswith("+++ b/"):
                continue
            f = raw[6:]
            if c.under(f, c.test_roots) and a.is_test_file(f):
                found.update(a.classes_of(os.path.join(c.root, f)))
        for v in sorted(found):
            print(v)
        return 0
    sys.exit(__doc__)


def glob_to_ere(pattern):
    """Segment glob -> POSIX ERE fragment (`*` stays inside one segment)."""
    out = []
    for ch in pattern:
        if ch == "*":
            out.append("[^/]*")
        elif ch == "?":
            out.append("[^/]")
        elif ch in ".^$+()[]{}|\\":
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "".join(out)


sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

if __name__ == "__main__":
    sys.exit(_cli(sys.argv))
