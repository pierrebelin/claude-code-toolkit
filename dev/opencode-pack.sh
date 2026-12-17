#!/bin/bash
# opencode-pack — the npm package of the OpenCode adapter, built from HEAD. Maintainer tool:
# dev/release.sh publishes its tarball, never a `cctoolkit` command.
#
#   bash dev/opencode-pack.sh [<out dir>]     prints the tarball's path (default out dir: a temp dir)
#
# The adapter finds the kit one directory above itself (opencode/src/bridge/harness.ts KIT_DIR):
# the package is the kit's shipped folders at its root, the adapter under opencode/, its entry
# ./opencode/index.ts. Read from HEAD with `git archive`, as dev/release.sh reads the version:
# an uncommitted change never reaches npm. opencode/package.json stays private (no publish from
# there); the package's own manifest is derived from it: no private, no scripts, no dependencies
# (the adapter imports only node:* at run time, effect optionally for the debug log).
set -eu
. "${BASH_SOURCE[0]%/*}/../lib/platform.sh"
cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
command -v jq >/dev/null || { echo "jq missing" >&2; exit 2; }
command -v npm >/dev/null || { echo "npm missing" >&2; exit 2; }

# What the kit ships (dev/release-check.sh KIT_PATHS), the worked example and the frozen literals
# its texts point to, and the adapter without its tests.
KIT_PATHS="skills agents hooks lib scripts tools presets rules templates workflows bin examples docs/FROZEN-LITERALS.md LICENSE"
ADAPTER_PATHS="opencode/index.ts opencode/src opencode/harness.json opencode/README.md"

out=${1:-$(mktemp -d)}
mkdir -p "$out"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
# shellcheck disable=SC2086
git archive --format=tar HEAD $KIT_PATHS $ADAPTER_PATHS | tar -x -C "$stage"
cp "$stage/opencode/README.md" "$stage/README.md"
git show HEAD:opencode/package.json | jq '
  del(.private, .scripts, .dependencies, .devDependencies)
  | .exports = {".": "./opencode/index.ts"}
  | .repository = {"type": "git", "url": "git+https://github.com/'"$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')"'.git", "directory": "opencode"}
  | .keywords = ["opencode", "opencode-plugin", "claude-code", "tdd", "ddd"]' >"$stage/package.json"
version=$(jq -r .version "$stage/package.json")
# The kit and its mods share one version: the package carries the same.
kit=$(git show HEAD:.claude-plugin/plugin.json | jq -r .version)
[ "$version" = "$kit" ] || { echo "opencode/package.json $version, plugin.json $kit at HEAD — bash dev/bump.sh, commit" >&2; exit 1; }
(cd "$stage" && npm pack --silent --pack-destination "$out" >/dev/null)
echo "$out/$(jq -r '.name' "$stage/package.json")-$version.tgz"
