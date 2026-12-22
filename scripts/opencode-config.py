#!/usr/bin/env python3
"""The repo's opencode.json for the kit under OpenCode — what `.claude/settings.json` is under Claude Code.

    cctoolkit opencode-config [--write] [--allow|--deny|--ask RULE]... [--except RULE]... [--plugin SPEC]

Merges into `<repo>/opencode.json`, never removing a key, entry or rule it holds:
- `plugins`: the kit's adapter unless `--plugin` names another spec — the kit's Git repository at the release tag
  of its version (`git+https://…/claude-code-toolkit.git#cctoolkit--v<version>`, from the kit's root `package.json`:
  OpenCode installs it from there, no npm registry), `file://<kit>/opencode` from a checkout (a `.git` at the kit's
  root); an entry already naming the kit (`cctoolkit` in it, or a directory holding `harness.json` beside the kit's
  `hooks/`) is replaced, the others kept;
- `permissions`: the rules of `templates/settings.json` (`permissions.allow`, `deny`, `ask`) plus the
  `--allow` / `--deny` / `--ask` rules, less the template's rules named by `--except` (`Bash(dotnet *)` off a
  .NET repo), all written Claude Code's way (`Bash(cargo *)`, `Read(./target/**)`,
  `Edit(src/**)`), translated through `opencode/harness.json` § tools; then read and edit denied on each
  § private path (the bridge's state). A rule the repo already holds with another effect is kept, and said;
- `instructions`: `.claude/rules/*.md` — OpenCode loads no `.claude/rules/` by itself.
And appends `cctoolkit/` to `.opencode/.gitignore` (the bridge's state, `.opencode/cctoolkit/`).

Prints one line per change, then `opencode.json: written`, `opencode.json: up to date`, or, without
`--write`, `opencode.json: dry run — --write applies it`. A rule with no OpenCode counterpart is listed as
`skipped`. Exit 2 on usage, 3 when opencode.json cannot be read (invalid JSON, or only an opencode.jsonc).
"""
import json
import os
import re
import sys
import urllib.parse
from pathlib import Path

KIT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(KIT / "lib"))
import kit_config  # noqa: E402

RULES_GLOB = ".claude/rules/*.md"
SCHEMA = "https://opencode.ai/v2/cli.json"
RULE = re.compile(r"^([A-Za-z_][\w]*)(?:\((.*)\))?$")
PATH_TOOLS = {"Read", "Edit", "Write", "Glob", "Grep"}


def usage(msg=None):
    if msg:
        print(f"opencode-config: {msg}", file=sys.stderr)
    print("usage: cctoolkit opencode-config [--write] [--allow|--deny|--ask RULE]... [--except RULE]... [--plugin SPEC]",
          file=sys.stderr)
    sys.exit(2)


def parse(argv):
    opts = {"write": False, "allow": [], "deny": [], "ask": [], "except": [], "plugin": None}
    it = iter(argv)
    for a in it:
        if a == "--write":
            opts["write"] = True
        elif a in ("--allow", "--deny", "--ask", "--except", "--plugin"):
            try:
                v = next(it)
            except StopIteration:
                usage(f"{a} expects a value")
            if a == "--plugin":
                opts["plugin"] = v
            else:
                opts[a[2:]].append(v)
        elif a in ("-h", "--help"):
            print(__doc__.strip())
            sys.exit(0)
        else:
            usage(f"unknown argument {a}")
    return opts


def harness():
    with open(KIT / "opencode" / "harness.json", encoding="utf-8") as f:
        return json.load(f)


def actions(h, tool):
    """The OpenCode permission actions a Claude tool name stands for, in harness.json order."""
    out = []
    for oc, m in h["tools"].items():
        if tool in m["claude"].split("|"):
            a = m.get("permission", oc)
            if a not in out:
                out.append(a)
    return out


def resource(tool, spec):
    """A Claude rule's specifier as an OpenCode resource; None when it has no counterpart."""
    if spec is None or spec == "":
        return "*"
    if tool == "Bash":
        return re.sub(r":\*$", " *", spec)
    if tool in PATH_TOOLS:
        if spec.startswith("//"):
            return spec[1:]
        if spec.startswith("./"):
            return spec[2:]
        if spec.startswith("/"):
            return spec[1:]
        return spec
    return None


def translate(h, rule, effect):
    """([{action, resource, effect}], None) or ([], why)."""
    m = RULE.match(rule.strip())
    if not m:
        return [], "not a Claude permission rule"
    tool, spec = m.group(1), m.group(2)
    acts = actions(h, tool)
    if not acts:
        return [], "no OpenCode tool"
    res = resource(tool, spec)
    if res is None:
        return [], "its specifier has no OpenCode counterpart"
    return [{"action": a, "resource": res, "effect": effect} for a in acts], None


def default_spec():
    """A checkout's own adapter; else the kit's repository at its release tag, as OpenCode installs a Git package."""
    if (KIT / ".git").exists():
        return Path(KIT / "opencode").as_uri()
    try:
        pkg = json.loads((KIT / "package.json").read_text(encoding="utf-8"))
        url, ver = (pkg.get("repository") or {}).get("url"), pkg.get("version")
        if url and ver:
            return f"{url}#cctoolkit--v{ver}"
    except (OSError, ValueError, AttributeError):
        pass
    return Path(KIT / "opencode").as_uri()


def file_path(uri):
    """The path of a `file://` entry: escapes decoded, and on Windows `/C:/x` (a URI) or `/c/x` (Git Bash) as `C:/x`."""
    path = urllib.parse.unquote(uri[len("file://"):])
    if os.name == "nt":
        path = kit_config._native(re.sub(r"^/(?=[A-Za-z]:)", "", path))
    return Path(path)


def is_kit_plugin(entry):
    spec = entry if isinstance(entry, str) else (entry or {}).get("package", "")
    if not isinstance(spec, str):
        return False
    if "cctoolkit" in spec:
        return True
    if spec.startswith("file://"):
        p = file_path(spec)
        # The checkout's adapter directory, or an installed package's root (the adapter under opencode/).
        return any((d / "harness.json").is_file() and (d.parent / "hooks" / "hooks.json").is_file() for d in (p, p / "opencode"))
    return False


def main(argv):
    opts = parse(argv)
    root = Path(kit_config.project_root())
    target = root / "opencode.json"
    if not target.exists() and (root / "opencode.jsonc").exists():
        print("opencode-config: the repo has an opencode.jsonc — merge by hand, or rename it opencode.json", file=sys.stderr)
        return 3
    try:
        cfg = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {}
    except (OSError, ValueError) as e:
        print(f"opencode-config: {target.name} unreadable ({e}) — fix it first", file=sys.stderr)
        return 3
    if not isinstance(cfg, dict):
        print(f"opencode-config: {target.name} is not a JSON object", file=sys.stderr)
        return 3

    h = harness()
    with open(KIT / "templates" / "settings.json", encoding="utf-8") as f:
        perms = json.load(f).get("permissions", {})
    claude_rules = [(r, e) for e in ("allow", "deny", "ask")
                    for r in [x for x in perms.get(e, []) if x not in opts["except"]] + opts[e]]

    lines = []
    wanted = []
    for rule, effect in claude_rules:
        rs, why = translate(h, rule, effect)
        if why:
            lines.append(f"skipped {rule} ({effect}): {why}")
        wanted += rs
    for p in h.get("private", []):
        wanted += [{"action": "read", "resource": p, "effect": "deny"}, {"action": "edit", "resource": p, "effect": "deny"}]

    out = dict(cfg) if "$schema" in cfg else {"$schema": SCHEMA, **cfg}

    # plugins: the kit's entry replaced in place, or appended.
    spec = opts["plugin"] or default_spec()
    plugins = list(cfg.get("plugins") or [])
    kit_at = [i for i, p in enumerate(plugins) if is_kit_plugin(p)]
    if kit_at:
        if plugins[kit_at[0]] != spec:
            lines.append(f"~ plugin {spec}")
        plugins[kit_at[0]] = spec
        plugins = [p for i, p in enumerate(plugins) if i not in kit_at[1:]]
    else:
        plugins.append(spec)
        lines.append(f"+ plugin {spec}")
    out["plugins"] = plugins

    # permissions: a union; OpenCode applies the last matching rule, so a new rule goes after the repo's own.
    have = list(cfg.get("permissions") or [])
    held = {(p.get("action"), p.get("resource")): p.get("effect") for p in have if isinstance(p, dict)}
    for r in wanted:
        key = (r["action"], r["resource"])
        if key in held:
            if held[key] != r["effect"]:
                lines.append(f"= kept {r['action']} \"{r['resource']}\" {held[key]} (kit: {r['effect']})")
            continue
        held[key] = r["effect"]
        have.append(r)
        lines.append(f"+ permission {r['action']} \"{r['resource']}\" {r['effect']}")
    out["permissions"] = have

    instr = list(cfg.get("instructions") or [])
    if RULES_GLOB not in instr:
        instr.append(RULES_GLOB)
        lines.append(f"+ instructions {RULES_GLOB}")
    out["instructions"] = instr

    ignore = root / ".opencode" / ".gitignore"
    ignored = ignore.is_file() and "cctoolkit/" in ignore.read_text(encoding="utf-8").split()
    if not ignored:
        lines.append("+ .opencode/.gitignore cctoolkit/")

    changed = out != cfg or not ignored
    for line in lines:
        print(line)
    if not changed:
        print("opencode.json: up to date")
        return 0
    if not opts["write"]:
        print("opencode.json: dry run — --write applies it")
        return 0
    target.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if not ignored:
        ignore.parent.mkdir(parents=True, exist_ok=True)
        prev = ignore.read_text(encoding="utf-8") if ignore.is_file() else ""
        ignore.write_text(prev + ("" if prev.endswith("\n") or not prev else "\n") + "cctoolkit/\n", encoding="utf-8")
    print("opencode.json: written")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
