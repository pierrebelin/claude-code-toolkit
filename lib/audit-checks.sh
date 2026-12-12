#!/usr/bin/env bash
# Mechanical diff checks shared by scripts/pre-audit.sh (gate) and scripts/audit-capture.sh (rows
# the auditor takes as settled). Sourced, never run. The caller has eval'd `kit_config.py shell`
# and defines KIT_PY, ROOT, SOURCE_DIRS (array), SOURCE_INCLUDES (array).

# scan_interactions <diff-file> — added lines of the interaction suites holding a spy or a double-state
# assertion (test-scope.md §5), one `path:line: code` per line. Spy names: identifiers holding
# Received/CallCount/Called that the sources do not already use.
scan_interactions() {
    local added domain l code spy w state
    added="$(python3 "$KIT_PY" diff-interaction "$ROOT" <"$1" | grep -E 'Received|CallCount|Called|_fixture\.')"
    domain="$(grep -rhoE "${SOURCE_INCLUDES[@]}" '\b[A-Za-z]*(Received|CallCount|Called)[A-Za-z]*\b' "${SOURCE_DIRS[@]}" 2>/dev/null | sort -u)"
    while IFS= read -r l; do
        [[ -z "$l" ]] && continue
        code="${l#*: }"
        spy=""
        while IFS= read -r w; do
            [[ -n "$w" ]] && ! grep -qxF -- "$w" <<<"$domain" && spy="$w"
        done < <(grep -oE '\b[A-Za-z]*(Received|CallCount|Called)[A-Za-z]*\b' <<<"$code")
        state="$(grep -oE 'Assert\.[A-Za-z]+\(_fixture\.[A-Za-z]*(Repository|Service|Client|Gateway)\.[A-Za-z]+' <<<"$code" | grep -vE '\.(Saved[A-Za-z]*)?Events$')"
        [[ -n "$spy" || -n "$state" ]] && printf '%s\n' "$l"
    done <<<"$added"
    return 0
}

# scan_persistence <sheet> <changed files, newline-separated> — `layout.integrationGuard`
# {"sources": [globs], "tests": [globs]}. Prints nothing (untouched), TESTED, WAIVED, or the
# touched files lacking both. Returns 3 when the repo declares no guard.
scan_persistence() {
    CHANGED_FILES="$2" python3 - "$ROOT" "$(dirname "$KIT_PY")" "$1" <<'PY'
import os, re, sys
root, lib, sheet = sys.argv[1:4]
sys.path.insert(0, lib)
try:
    import kit_config
    cfg = kit_config.load(root)
except Exception:
    sys.exit(3)
guard = cfg.layout.get("integrationGuard")
if not isinstance(guard, dict):
    sys.exit(3)
sources, tests = cfg._list(guard.get("sources", [])), cfg._list(guard.get("tests", []))
if not sources or not tests:
    sys.exit(3)
changed = [l.strip() for l in os.environ.get("CHANGED_FILES", "").splitlines() if l.strip()]
touched = [p for p in changed if cfg.under(p, sources)]
if not touched:
    sys.exit(0)
if any(cfg.under(p, tests) for p in changed):
    print("TESTED")
    sys.exit(0)
with open(sheet, encoding="utf-8", errors="ignore") as fh:
    if re.search(r"Integration test waiver:|Dérogation TI :", fh.read()):
        print("WAIVED")
        sys.exit(0)
print("\n".join(touched))
PY
}
