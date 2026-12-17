#!/usr/bin/env bash
# Copies the fixture repo to <dest> (a fresh git repo) with an opencode.json loading this adapter
# from the checkout. Usage: bash opencode/test/fixture-up.sh <dest>
set -euo pipefail
dest="${1:?usage: fixture-up.sh <dest>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
adapter="$(cd "$here/.." && pwd)"
[ -e "$dest" ] && { echo "fixture-up: $dest exists" >&2; exit 1; }
mkdir -p "$dest"
cp -R "$here/fixture/." "$dest/"
cat > "$dest/opencode.json" <<JSON
{
  "\$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["file://$adapter"]
}
JSON
git -C "$dest" init -q
git -C "$dest" add -A
git -C "$dest" -c user.name=fixture -c user.email=fixture@example.invalid commit -qm fixture
echo "$dest"
