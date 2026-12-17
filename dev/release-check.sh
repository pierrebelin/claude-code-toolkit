#!/bin/bash
# release-check — run before pushing. Maintainer tool: not shipped as a
# `cctoolkit` command, never run in an installed repo.
#
# Why. Claude Code pins an installed plugin to the `version` of its plugin.json:
# a push that changes shipped files under the same version never reaches the
# users who already installed it. The kit and its mods share one version:
#   FAIL  a plugin.json whose version differs from the others, or package.json (the OpenCode
#         package, installed from this repository at the kit's tag) or opencode/package.json
#         from them (`bash dev/bump.sh`)
#   FAIL  the OpenCode adapter behind the kit (`node dev/opencode-parity.ts`): an event or matcher
#         of hooks/hooks.json missing from opencode/harness.json, a Workflow API global a kit
#         workflow uses and the runner does not give, a Workflow input field not mapped
#   FAIL  the knowledge-pane demo behind examples/docs/business (`bash dev/knowledge-pane-demo.sh`)
#   TODO  a brick of docs/BRICKS.md whose Re-test date is past: measure it again
# Then, for each plugin of the marketplace:
#   FAIL  shipped files changed since the current version was released, or no
#         release found for a committed version (the kit's include opencode/, tests aside,
#         and package.json: OpenCode installs them at the kit's tag)
#   FAIL  a plugin new to the marketplace under a version already released, or
#         one its CHANGELOG section does not name
#   FAIL  a pending version whose release changes rules, with no
#         "Rules changed" in its CHANGELOG section; same for the preset
#         skills and "Skills changed" (both copied into repos by kit-init)
#   TODO  a version committed but not tagged yet: `bash dev/release.sh`
#   TODO  the kit's tag without its GitHub release (one per version, the mods
#         share it): `bash dev/release.sh`; without `gh`, read from
#         GitHub's public API
#   FAIL  that tag's commit red in CI (.github/workflows/ci.yml: hook evals and
#         mod tests) — never released; TODO while its run is not finished
#   OK    otherwise
# A version is released at its tag `<name>--v<version>`, or, before tags existed,
# at the commit that introduced it. Exit 1 on any FAIL.
set -u
# Native Windows (Git Bash outside Claude Code): `jq -b` writes no CRLF, `python3` is a real Python.
. "${BASH_SOURCE[0]%/*}/../lib/platform.sh"
cd "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)" || exit 2
command -v jq >/dev/null || { echo "FAIL  jq missing"; exit 2; }

# Shipped paths per plugin: what changes behaviour once installed.
KIT_PATHS="skills agents hooks lib scripts tools presets rules templates workflows bin opencode package.json"
RULE_PATHS="rules presets/*/rules"
SKILL_PATHS="presets/*/skills"

fail=0
versions=$(jq -r '.plugins[].source' .claude-plugin/marketplace.json | while read -r source; do
  dir=${source#./}; [ "$dir" = . ] && dir=""
  printf '%s\t%s\n' "$(jq -r '.version // empty' "${dir:+$dir/}.claude-plugin/plugin.json")" "${dir:-.}"
done)
if [ "$(cut -f1 <<<"$versions" | sort -u | wc -l)" -gt 1 ]; then
  echo "FAIL  versions differ — one version for every plugin: bash dev/bump.sh <version>"
  sed $'s/^/        /; s/\t/  /' <<<"$versions"
  fail=1
fi
# The OpenCode package and the adapter's manifest: the same version, and nothing of the kit it does not cover.
kitver=$(jq -r '.version // empty' .claude-plugin/plugin.json)
for manifest in package.json opencode/package.json; do
  adapter=$(jq -r '.version // empty' "$manifest")
  if [ "$adapter" != "$kitver" ]; then
    echo "FAIL  $manifest $adapter, plugin.json $kitver — bash dev/bump.sh <version>"
    fail=1
  fi
done
if [ -d opencode/node_modules/typescript ]; then
  parity=$(node dev/opencode-parity.ts) || { printf '%s\n' "$parity" | grep -v '^OK'; fail=1; }
else
  echo "TODO  opencode-parity not run: npm install in opencode/"
fi
# The `/knowledge-pane demo` base is a copy of the kit example and of the index it gives.
bash dev/knowledge-pane-demo.sh --check || fail=1
# A brick whose Re-test date is past (docs/BRICKS.md): a reminder, never a block.
awk -v today="$(date +%F)" '
  function cell(i) { v = h[i]; gsub(/^[ \t]+|[ \t]+$/, "", v); return v }
  /^\|/ {
    n = split($0, h, "|")
    if (!col) { for (i = 2; i < n; i++) if (cell(i) == "Re-test") col = i; next }
    d = cell(col)
    if (d ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/ && d <= today) {
      what = (cell(2) ~ /^[0-9][0-9][0-9][0-9]-/) ? cell(4) : cell(2)
      printf "TODO  docs/BRICKS.md: re-test %s (due %s)\n", what, d
    }
    next
  }
  { col = 0 }' docs/BRICKS.md 2>/dev/null
changed_since() { # <ref> <paths…> — committed, staged, unstaged and untracked
  local ref=$1; shift
  { git diff --name-only "$ref" -- "$@"; git ls-files --others --exclude-standard -- "$@"; } | sort -u
}
# Without an authenticated gh, GitHub's public API answers for the origin's repository.
has_gh() { command -v gh >/dev/null && gh auth status >/dev/null 2>&1; }
repo_slug() { git remote get-url origin 2>/dev/null | sed -E 's#^.*github\.com[:/]##; s#\.git$##'; }
has_release() { # <tag> — a GitHub release exists; unknown (no network) counts as present
  if has_gh; then gh release view "$1" >/dev/null 2>&1; return; fi
  [ "$(curl -s -o /dev/null -w '%{http_code}' "https://api.github.com/repos/$(repo_slug)/releases/tags/$1")" != 404 ]
}
ci_state() { # <sha> — success when one CI run of the commit passed, else pending, failure or none
  local runs
  if has_gh; then
    runs=$(gh run list --workflow ci.yml --commit "$1" --json status,conclusion -L 20 2>/dev/null)
  else
    runs=$(curl -fsS "https://api.github.com/repos/$(repo_slug)/actions/runs?head_sha=$1&per_page=20" 2>/dev/null \
      | jq '[.workflow_runs[]? | select(.path == ".github/workflows/ci.yml") | {status, conclusion}]')
  fi
  jq -r '
    if any(.[]; .conclusion == "success") then "success"
    elif any(.[]; .status != "completed") then "pending"
    elif length > 0 then "failure"
    else "none" end' <<<"${runs:-[]}"
}
release_ref() { # <name> <version> <manifest> — tag, else the commit introducing the version
  local tag="$1--v$2"
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then echo "$tag"; return; fi
  git log -1 --format=%H -S"\"version\": \"$2\"" -- "$3"
}

while IFS=$'\t' read -r name source; do
  dir=${source#./}; [ "$dir" = . ] && dir=""
  manifest="${dir:+$dir/}.claude-plugin/plugin.json"
  if [ -z "$dir" ]; then paths=$KIT_PATHS; else paths="$dir"; fi
  ver=$(jq -r '.version // empty' "$manifest")
  committed=$(git show "HEAD:$manifest" 2>/dev/null | jq -r '.version // empty')
  [ -n "$ver" ] || { echo "FAIL  $name: no version in $manifest"; fail=1; continue; }

  # A plugin new to the marketplace has no release yet: nothing shipped to compare with,
  # but it ships with the next version, never under one already released.
  base=""; files=""
  if [ -z "$committed" ]; then
    if git rev-parse -q --verify "refs/tags/cctoolkit--v$ver" >/dev/null; then
      echo "FAIL  $name new under $ver, already released — bump: bash dev/bump.sh <version>"
      fail=1; continue
    fi
  else
    base=$(release_ref "$name" "$committed" "$manifest")
    [ -n "$base" ] || { echo "FAIL  $name $committed: no tag $name--v$committed and no commit introducing it"; fail=1; continue; }
    # shellcheck disable=SC2086
    files=$(changed_since "$base" $paths | grep -v -e '/screenshots/' -e 'README.md$' -e '\.claude-plugin/plugin.json$' -e '^opencode/test/' -e '^opencode/package\(-lock\)\{0,1\}\.json$')
  fi

  if [ "$ver" = "$committed" ]; then
    if [ -n "$files" ]; then
      echo "FAIL  $name $ver: shipped files changed since its release (${base:0:12}) — bump the version in $manifest"
      printf '        %s\n' $files | head -10
      fail=1
    elif ! git rev-parse -q --verify "refs/tags/$name--v$ver" >/dev/null; then
      echo "TODO  $name $ver: not tagged — bash dev/release.sh"
    elif [ -z "$dir" ] && ! has_release "$name--v$ver"; then
      sha=$(git rev-list -n 1 "$name--v$ver")
      case $(ci_state "$sha") in
        success) echo "TODO  $name $ver: no GitHub release — bash dev/release.sh" ;;
        failure) echo "FAIL  $name $ver: CI red on its tag (${sha:0:12}) — fix, bump and tag again, no release"; fail=1 ;;
        *) echo "TODO  $name $ver: CI not finished on its tag (${sha:0:12}) — wait for it before the GitHub release" ;;
      esac
    else
      echo "OK    $name $ver"
    fi
    continue
  fi

  # Pending version: what its release changes.
  section=$(awk -v h="## $ver " 'index($0, h) == 1 {p = 1; next} /^## / {p = 0} p' CHANGELOG.md 2>/dev/null)
  [ -n "$section" ] || { echo "FAIL  $name $ver: no '## $ver — …' section in CHANGELOG.md"; fail=1; continue; }
  if [ -z "$committed" ] && ! grep -q -- "\`$name\`" <<<"$section"; then
    echo "FAIL  $name new under $ver: its CHANGELOG section does not name \`$name\`"
    fail=1; continue
  fi
  if [ -z "$dir" ]; then
    # shellcheck disable=SC2086
    rules=$(changed_since "$base" $RULE_PATHS)
    if [ -n "$rules" ] && ! grep -q 'Rules changed' <<<"$section"; then
      echo "FAIL  $name $ver: rules changed, CHANGELOG section has no 'Rules changed'"
      printf '        %s\n' $rules
      fail=1; continue
    fi
    # shellcheck disable=SC2086
    skills=$(changed_since "$base" $SKILL_PATHS)
    if [ -n "$skills" ] && ! grep -q 'Skills changed' <<<"$section"; then
      echo "FAIL  $name $ver: preset skills changed, CHANGELOG section has no 'Skills changed'"
      printf '        %s\n' $skills | head -10
      fail=1; continue
    fi
  fi
  next="push, then bash dev/release.sh"
  echo "OK    $name ${committed:-new} → $ver (pending: commit, then $next)"
done < <(jq -r '.plugins[] | [.name, .source] | @tsv' .claude-plugin/marketplace.json)

exit $fail
