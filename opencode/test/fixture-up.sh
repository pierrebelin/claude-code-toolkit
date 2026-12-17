#!/usr/bin/env bash
# Copies the fixture repo to <dest> (a fresh git repo) and installs the kit there as a user would:
# `cctoolkit opencode-config --write` (the adapter from this checkout).
# --init also does what /cctoolkit:kit-init writes without asking on this repo — the rules and the preset's test
# skills copied, {{PRODUCT}} = Acme, .claude/.gitignore and .gitattributes — so a workflow runs at once (S7);
# without it the fixture is the bare repo kit-init itself is tested on (S5).
# Usage: bash opencode/test/fixture-up.sh [--init] <dest>
set -euo pipefail
init=0
[ "${1:-}" = "--init" ] && { init=1; shift; }
dest="${1:?usage: fixture-up.sh [--init] <dest>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
adapter="$(cd "$here/.." && pwd)"
kit="$(cd "$adapter/.." && pwd)"
[ -e "$dest" ] && { echo "fixture-up: $dest exists" >&2; exit 1; }
mkdir -p "$dest"
cp -R "$here/fixture/." "$dest/"
rm -rf "$dest"/src/*/bin "$dest"/src/*/obj "$dest"/tests/*/bin "$dest"/tests/*/obj
[ "$init" = 1 ] || rm -f "$dest/.claude/kit.config.json"
git -C "$dest" init -q
if [ "$init" = 1 ]; then
  mkdir -p "$dest/.claude/rules" "$dest/.claude/skills"
  for f in "$kit"/rules/*.md "$kit"/presets/clean-architecture/rules/*.md; do
    sed 's/{{PRODUCT}}/Acme/g' "$f" >"$dest/.claude/rules/$(basename "$f")"
  done
  for d in "$kit"/presets/clean-architecture/skills/*/; do
    n="$(basename "$d")"
    cp -R "$d" "$dest/.claude/skills/$n"
    find "$dest/.claude/skills/$n" -type f -name '*.md' -exec sed -i.bak 's/{{PRODUCT}}/Acme/g' {} +
  done
  find "$dest/.claude/skills" -name '*.bak' -delete
  cp "$kit/templates/claude.gitignore" "$dest/.claude/.gitignore"
  cp "$kit/templates/claude.gitattributes" "$dest/.claude/.gitattributes"
  (cd "$dest" && dotnet restore Acme.sln >/dev/null)
fi
(cd "$dest" && CLAUDE_PROJECT_DIR="$dest" "$kit/bin/cctoolkit" opencode-config --write >/dev/null)
git -C "$dest" add -A
git -C "$dest" -c user.name=fixture -c user.email=fixture@example.invalid commit -qm fixture
echo "$dest"
