#!/bin/bash
# bash-dispatch module — RTK rewrite, with absolute paths normalized first.
# Reads $HOOK_INPUT (full payload, for `rtk hook claude`) and $HOOK_CMD. Last stage
# of the chain: whatever it prints is the answer. When rtk answers nothing on a
# command we rewrote, the fallback below emits the rewrite without a decision: the
# user's permission rules judge the rewritten command, as they judge rtk's own rewrite.
set -u

input="${HOOK_INPUT:-}"
cmd="${HOOK_CMD:-}"
[ -n "$input" ] || exit 0
# Without rtk, a `rtk dotnet test` prefix would turn a working command into a missing one.
command -v rtk >/dev/null 2>&1 || exit 0

# Pre-filter, no fork: `rtk hook claude` rewrites only the commands of its registry (`rtk rewrite`).
# A command naming none of the words below, needing no path or dotnet normalisation, is left as
# written — the answer rtk would give. The list is generous (a word rtk ignores costs one fork, a
# word missing here costs a rewrite): extend it when `rtk rewrite "<word> …"` starts answering
# (compared with rtk 1.4.0). Left out on purpose: `yadm`, `mvnw`, `rails`, which rtk swaps for another program.
rtk_words='ls|tree|git|gh|glab|aws|psql|pnpm|find|diff|grep|egrep|fgrep|rg|ast-grep|dotnet|docker|podman|kubectl|oc|wget|wc|curl|jest|vitest|ctest|prisma|tsc|eslint|prettier|playwright|npx|npm|bun|bunx|bundle|rspec|rubocop|rake|gradle|gradlew|mvn|make|helm|biome|turbo|nx|stat|du|df|ps|pytest|mypy|ruff|pip|pip3|uv|uvx|go|golangci-lint|cargo|next|php|composer|python|python3|deno|gcloud|az|ping|jq|pio|swift|terraform|tofu|systemctl|journalctl|yarn|ng|sed|rtk|proxy|bypass|err|json|read|smart|summary|log|deps|format|lint|test|env|time|nohup|xargs|sort|uniq|less|ss|lsof|tar|unzip|node|flutter|poetry|mix|cmake|bazel|mise|sqlfluff|sbt|phpunit|phpstan|pest|paratest|ecs|pint|ansible-playbook|brew|hadolint|markdownlint|mvnd|pre-commit|pulumi|quarto|rsync|shellcheck|shopify|nix|trunk|yamllint|gt|liquibase|xcodebuild|basedpyright|gcc|jj|ty|task|oxlint|just'
rtk_re="(^|[^A-Za-z0-9_-])($rtk_words)([^A-Za-z0-9_-]|$)"
if ! [[ $cmd =~ $rtk_re ]] && [ "${cmd%$'\n'}" = "$cmd" ]; then
  case "$cmd" in */bin/*) ;; *) exit 0 ;; esac
fi

# In a linked git worktree (an isolated agent's), a command running git is left as
# written: Claude Code's isolation check refuses `rtk git …`, whose text no longer shows
# that git stays in the worktree. A linked worktree's top level holds a `.git` file.
case " $cmd " in
  *[\ \;\&\|\(]git\ *)
    # cwd by bash regex (`\` unescaped), jq when the key is held twice or another escape is left.
    d="" re_cwd='"cwd"[[:space:]]*:[[:space:]]*"(([^"\\]|\\\\)*)"' rest=${input#*'"cwd"'}
    case "$rest" in
      *'"cwd"'*) ;;
      *) if [[ $input =~ $re_cwd ]]; then d=${BASH_REMATCH[1]//\\\\/\\}; fi ;;
    esac
    [ -n "$d" ] || d=$(printf '%s' "$input" | jq -r '.cwd // ""' 2>/dev/null)
    [ -n "$d" ] || d=$PWD
    kit_path d
    while [ -n "$d" ]; do
      [ -f "$d/.git" ] && exit 0
      [ -d "$d/.git" ] && break
      case "$d" in */*) d=${d%/*} ;; *) break ;; esac
    done ;;
esac

# Every expression fires in command position only (line start or after `; & | (`,
# optionally behind VAR=value assignments): in `ls /usr/bin/grep` the path is an
# argument. An existing `rtk dotnet` / `proxy dotnet` / `bypass dotnet` (rtk 1.0) is parked behind a placeholder so
# it is never prefixed twice. A command carrying `<<` is left whole: sed works per line
# and would rewrite a heredoc body.
# Opt-in CLAUDE_DOTNET_TEST_TIMEOUT=<duration> (Microsoft Testing Platform): inserts
# `--timeout <duration>` right behind `test` when absent; runs before the parking.
sed_args=(-E)
case "$cmd" in
  *'<<'*) ;;
  *) sed_args+=(-e 's#(^|[;&|(])([[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*)/(usr/local/bin|usr/bin|bin)/(grep|rg|find|egrep|fgrep)([[:space:]]|$)#\1\2\5\6#g') ;;
esac
test_timeout="${CLAUDE_DOTNET_TEST_TIMEOUT:-}"
case "$test_timeout" in *[!0-9a-z.]*) test_timeout="" ;; esac
if [ -n "$test_timeout" ]; then
  case "$cmd" in
    *'<<'*|*--timeout*) ;;
    *) sed_args+=(-e 's#(^|[;&|(])([[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*(rtk[[:space:]]+)?((proxy|bypass)[[:space:]]+)?dotnet[[:space:]]+test)([[:space:]]|$)#\1\2 --timeout '"$test_timeout"'\7#g') ;;
  esac
fi
sed_args+=(-e 's#(rtk|proxy|bypass)[[:space:]]+dotnet#\1 @@RTKDOTNET@@#g')
# The final check's line (`KIT_FINAL_CHECK=1`, scripts/suites-plan.py --final) streams its log raw:
# rtk would hold the output until the end, a suite stopped at its ceiling leaving nothing.
case "$cmd" in
  *'<<'*|*KIT_FINAL_CHECK=1*) ;;
  *) sed_args+=(-e 's#(^|[;&|(])([[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*)dotnet[[:space:]]+(test|restore|format)([[:space:]]|$)#\1\2rtk dotnet \4\5#g') ;;
esac
sed_args+=(-e 's#@@RTKDOTNET@@#dotnet#g')
# Every expression needs `/bin/` or `dotnet` (the placeholder aside): without them the sed is
# skipped, its one visible effect — trailing newlines dropped by `$(…)` — kept.
case "$cmd" in
  */bin/*|*dotnet*|*@@RTKDOTNET@@*) normalized=$(printf '%s' "$cmd" | sed "${sed_args[@]}") ;;
  *)
    normalized=$cmd
    while [ "${normalized%$'\n'}" != "$normalized" ]; do normalized=${normalized%$'\n'}; done ;;
esac

# cat, head and tail stay as written: `rtk read` saved 0.5 % on 4 085 calls, and a bare one is
# already bounded by guard-cat-bounds. They are parked behind a placeholder in command position
# (rtk leaves an unknown word alone), so `cat a && git status` still gets `rtk git status`, and
# put back in rtk's answer. Behind a single `|` too: from 0.49, rtk rewrites the command a `cat`,
# `head` or `tail` reads, and its filtered output is not the one asked for (`rtk git log | tail -3`
# ends at the 50th commit, not at the first of the repo). Not knowing the word, rtk leaves that
# pipe as written, whatever its version. Absent from rtk_words: a bare `cat x` never reaches rtk.
parked=$normalized
if [[ $normalized =~ (^|[^A-Za-z0-9_-])(cat|head|tail)([^A-Za-z0-9_-]|$) ]]; then
  case "$normalized" in
    *'<<'*) ;;
    *) parked=$(printf '%s' "$normalized" | sed -E 's#(^|[;&|(])([[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*)(cat|head|tail)([[:space:]]|$)#\1\2@@KIT\4@@\5#g') ;;
  esac
fi

if [ "$parked" != "$cmd" ]; then
  input=$(printf '%s' "$input" | jq --arg c "$parked" '.tool_input.command = $c')
fi

out=$(printf '%s' "$input" | rtk hook claude)
if [ "$parked" != "$normalized" ]; then
  out=${out//@@KITcat@@/cat}
  out=${out//@@KIThead@@/head}
  out=${out//@@KITtail@@/tail}
fi

if [ -n "$out" ]; then
  printf '%s' "$out"
elif [ "$normalized" != "$cmd" ]; then
  jq -cn --arg c "$normalized" '{hookSpecificOutput: {hookEventName: "PreToolUse", updatedInput: {command: $c}}}'
fi
