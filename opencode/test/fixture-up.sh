#!/usr/bin/env bash
# Copies the fixture repo to <dest> (a fresh git repo) and installs the kit there as a user would:
# `cctoolkit opencode-config --write` (the adapter from this checkout). Usage: bash opencode/test/fixture-up.sh <dest>
set -euo pipefail
dest="${1:?usage: fixture-up.sh <dest>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
adapter="$(cd "$here/.." && pwd)"
[ -e "$dest" ] && { echo "fixture-up: $dest exists" >&2; exit 1; }
mkdir -p "$dest"
cp -R "$here/fixture/." "$dest/"
git -C "$dest" init -q
(cd "$dest" && CLAUDE_PROJECT_DIR="$dest" "$adapter/../bin/cctoolkit" opencode-config --write >/dev/null)
git -C "$dest" add -A
git -C "$dest" -c user.name=fixture -c user.email=fixture@example.invalid commit -qm fixture
echo "$dest"
