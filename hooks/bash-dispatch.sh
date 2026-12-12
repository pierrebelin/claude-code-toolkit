#!/bin/bash
# PreToolUse Bash hook — single entry point for every Bash guard.
# Payload parsed once; modules run in MODULES order and the first that answers wins.
# Module contract: reads HOOK_* from the environment, prints the hook JSON when it
# decides, nothing when it passes. Sourced inside the command substitution, so a
# module's `exit` and `set -u` stay in that subshell.
set -u
case "${BASH_SOURCE[0]}" in *\\*) exec "$BASH" "${BASH_SOURCE[0]//\\//}" "$@" ;; esac # Windows: lib/platform.sh
. "${BASH_SOURCE[0]%/*}/../lib/platform.sh"

LIB="${BASH_SOURCE[0]%/*}/../lib"

HOOK_INPUT=$(cat)

# Fast path, no fork: a bash regex reads each key held once whose value carries no JSON escape
# beyond \\ \" \/ \n \t (unescaped by hand). A key held twice, another escape (\uXXXX, \r…) or a
# non-string value sends the whole payload to the jq below; an absent key takes jq's default.
# `json_str KEY VAR [DEFAULT]` returns 1 when the regex cannot tell.
json_str() {
  local key=$1 rest re s
  rest=${HOOK_INPUT#*"\"$key\""}
  if [ "$rest" = "$HOOK_INPUT" ]; then printf -v "$2" '%s' "${3-}"; return 0; fi
  case "$rest" in *"\"$key\""*) return 1 ;; esac
  re="\"$key\"[[:space:]]*:[[:space:]]*\"(([^\"\\\\]|\\\\[\\\\\"/nt])*)\""
  [[ $HOOK_INPUT =~ $re ]] || return 1
  s=${BASH_REMATCH[1]}
  case "$s" in *\\*)
    s=${s//\\\\/$'\x01'}; s=${s//\\\"/\"}; s=${s//\\\//\/}; s=${s//\\n/$'\n'}; s=${s//\\t/$'\t'}
    case "$s" in *\\*) return 1 ;; esac
    s=${s//$'\x01'/\\} ;;
  esac
  printf -v "$2" '%s' "$s"
}
json_bool() {
  local rest=${HOOK_INPUT#*'"run_in_background"'} re='^[[:space:]]*:[[:space:]]*(true|false)([[:space:],}]|$)'
  HOOK_BACKGROUND=false
  [ "$rest" != "$HOOK_INPUT" ] || return 0
  case "$rest" in *'"run_in_background"'*) return 1 ;; esac
  [[ $rest =~ $re ]] || return 1
  HOOK_BACKGROUND=${BASH_REMATCH[1]}
}

if json_str tool_name HOOK_TOOL_NAME "" && json_str session_id HOOK_SESSION_ID unknown \
  && json_str agent_id HOOK_AGENT_ID "" && json_str transcript_path HOOK_TRANSCRIPT_PATH "" \
  && json_str agent_type HOOK_AGENT_TYPE "" && json_str command HOOK_CMD "" && json_bool; then
  # What the jq path yields: `$(…)` drops the trailing newlines of the command.
  while [ "${HOOK_CMD%$'\n'}" != "$HOOK_CMD" ]; do HOOK_CMD=${HOOK_CMD%$'\n'}; done
else
  # One jq. US (\x1f) separator, not a tab: bash collapses IFS-whitespace runs, so an
  # empty field would shift the rest. The command follows an RS (\x1e), split on the
  # FIRST one. -j, not -r: no trailing newline injected into the command.
  PARSED=$(printf '%s' "$HOOK_INPUT" | jq -j '([(.tool_name // ""), (.session_id // "unknown"), (.agent_id // ""), (.transcript_path // ""), (.agent_type // ""), (.tool_input.run_in_background // false | tostring)] | join("\u001f")) + "\u001e" + (.tool_input.command // "")')

  IFS=$'\x1f' read -r HOOK_TOOL_NAME HOOK_SESSION_ID HOOK_AGENT_ID HOOK_TRANSCRIPT_PATH HOOK_AGENT_TYPE HOOK_BACKGROUND <<<"${PARSED%%$'\x1e'*}"
  HOOK_CMD="${PARSED#*$'\x1e'}"
fi

[ "$HOOK_TOOL_NAME" = "Bash" ] || exit 0
[ -n "$HOOK_CMD" ] || exit 0

export HOOK_INPUT HOOK_CMD HOOK_SESSION_ID HOOK_AGENT_ID HOOK_TRANSCRIPT_PATH HOOK_AGENT_TYPE HOOK_BACKGROUND

. "$LIB/run-notes.sh"

# A note of the run-lot-pane mod for this agent's batch: checked here without a fork (agents only), delivered by
# emit, grafted onto the chain's answer — never onto a refusal, the note then waits for the next call.
NOTE_DUE=0
if [ -n "$HOOK_AGENT_ID" ] && run_note_due "$HOOK_SESSION_ID" "$HOOK_AGENT_ID"; then NOTE_DUE=1; fi

# Advisory, outside the chain: merged into whatever the chain answers. Main chain with a
# transcript only — the module's own first two exits, tested here so a subagent pays no fork.
NUDGE=""
if [ -z "$HOOK_AGENT_ID" ] && [ -n "$HOOK_TRANSCRIPT_PATH" ]; then
  NUDGE=$(. "$LIB/batching-nudge.sh" 2>/dev/null || true)
fi

emit() {
  # $1 = the module's JSON, or empty when no module decided. The nudge and the note are grafted onto it
  # (lib/run-notes.sh context_graft); an answer without hookSpecificOutput passes untouched.
  local extra=$NUDGE
  if [ "$NOTE_DUE" = 1 ]; then
    run_note "${1:-}"
    [ -n "$RUN_NOTE" ] && extra=${extra:+$extra$'\n'}$RUN_NOTE
  fi
  context_graft "${1:-}" "$extra"
}

# Each entry: the module, then the filter it needs to run — `cmd=<ERE>` on the command,
# `agent=<ERE>` on agent_type, `-` always. A module whose filter fails is never forked (a
# subshell costs ~20 ms on Windows). The filter is the module's own bail-out, written once
# here; the module keeps its own copy for a run alone (an eval).
MODULES=(
  "guard-git.sh                 cmd=git"
  "guard-cat-stdin.sh           cmd=cat"
  "guard-tdd-scope.sh           agent=tdd-cycle$"
  "guard-cat-bounds.sh          cmd=cat|head|tail|sed|awk"
  "guard-diff-bounds.sh         cmd=git"
  "guard-integration-filter.sh  cmd=dotnet test|IntegrationTests[.](dll|exe)"
  "guard-auditor.sh             agent=ddd-tdd-auditor$"
  "rewrite-piped-filter.sh      cmd=git.*grep"
  "rewrite-rtk.sh               -"
)

for entry in "${MODULES[@]}"; do
  module=${entry%% *}
  filter=${entry#"$module"}
  filter=${filter#"${filter%%[! ]*}"}
  case "$filter" in
    cmd=*) [[ $HOOK_CMD =~ ${filter#cmd=} ]] || continue ;;
    agent=*) [[ $HOOK_AGENT_TYPE =~ ${filter#agent=} ]] || continue ;;
  esac
  out=$(. "$LIB/$module")
  if [ -n "$out" ]; then
    emit "$out"
    exit 0
  fi
done

emit ""
exit 0
