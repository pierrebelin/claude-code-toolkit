# Sourced by hooks/bash-dispatch.sh (PreToolUse Bash) and hooks/tdd-scope-guard.sh (PreToolUse Edit|Write):
# a note the user leaves for a batch in the run-lot-pane mod or the plan-review page reaches each agent of that batch at its next Bash,
# Edit or Write call, grafted onto the hook's own answer (lib/run_notes.py holds the why).
# Agents only. The cached state and the pane files (lib/pane_file.py) are read without a fork; python runs only while the agent has
# no state yet or one of its batch's pane files holds a note. Never on a refusal: the note waits for the next call.

# run_note_ids — RN_SID, RN_AID from $HOOK_INPUT: a bash regex, jq when the payload holds either key twice.
run_note_ids() {
  RN_SID="" RN_AID=""
  local re_aid='"agent_id"[[:space:]]*:[[:space:]]*"([A-Za-z0-9_.-]+)"'
  local re_sid='"session_id"[[:space:]]*:[[:space:]]*"([A-Za-z0-9_.-]+)"'
  local r1=${HOOK_INPUT#*'"agent_id"'} r2=${HOOK_INPUT#*'"session_id"'} once=1
  [ "$r1" != "$HOOK_INPUT" ] || return 0
  case "$r1" in *'"agent_id"'*) once=0 ;; esac
  case "$r2" in *'"session_id"'*) once=0 ;; esac
  if [ "$once" = 1 ] && [ "$r2" != "$HOOK_INPUT" ] && [[ $HOOK_INPUT =~ $re_aid ]]; then
    RN_AID=${BASH_REMATCH[1]}
    if [[ $HOOK_INPUT =~ $re_sid ]]; then RN_SID=${BASH_REMATCH[1]}; return 0; fi
    RN_AID=""
  fi
  command -v jq >/dev/null 2>&1 || return 0
  IFS=$'\x1f' read -r RN_SID RN_AID <<<"$(printf '%s' "$HOOK_INPUT" | jq -j '[(.session_id // "unknown"), (.agent_id // "")] | join("\u001f")' 2>/dev/null)"
}

# run_note_due SID AID — RN_STATE set; 0 when lib/run_notes.py has something to do: no cached state yet, or the
# batch's pane files hold a note. 1 for the main thread, an agent outside a run, a batch without a note.
run_note_due() {
  RN_STATE=""
  [ -n "${2:-}" ] || return 1
  RN_STATE="/tmp/claude-runnotes-${1:-unknown}-$2"
  [ -f "$RN_STATE" ] || return 0
  local batch="" work="" body="" name
  IFS=$'\t' read -r batch work <"$RN_STATE" || true
  [ "$batch" != - ] && [ -n "$work" ] || return 1
  # The agent's last tool, for the plan page: a redirection, no fork.
  [ -d "${work%/*}/.agents" ] && printf '%s' "${HOOK_TOOL_NAME:-Edit}" 2>/dev/null >"${work%/*}/.agents/$2"
  for name in .pane.jsonl .page.jsonl; do
    [ -f "${work%/*}/$name" ] || continue
    body=""
    IFS= read -r -d '' body <"${work%/*}/$name" || true
    case "$body" in *'"note"'*) return 0 ;; esac
  done
  return 1
}

# run_note DECISION — RUN_NOTE = the text of the notes delivered now, after run_note_due returned 0. Empty on a
# refusal (`deny` or `ask` in DECISION): python is not run, nothing is acked, the note waits.
run_note() {
  RUN_NOTE=""
  [[ ${1:-} =~ \"permissionDecision\"[[:space:]]*:[[:space:]]*\"(deny|ask)\" ]] && return 0
  command -v python3 >/dev/null 2>&1 || return 0
  RUN_NOTE=$(HOOK_INPUT="$HOOK_INPUT" HOOK_STATE="$RN_STATE" python3 "${BASH_SOURCE[0]%/*}/run_notes.py" 2>/dev/null) || RUN_NOTE=""
}

# run_agent_end SID AID — the `ended` line of an agent of a run, once its structured output passes.
run_agent_end() {
  RN_STATE="/tmp/claude-runnotes-${1:-unknown}-${2:-}"
  [ -n "${2:-}" ] && [ -f "$RN_STATE" ] || return 0
  local batch="" work=""
  IFS=$'\t' read -r batch work <"$RN_STATE" || true
  [ "$batch" != - ] && [ -n "$work" ] && command -v python3 >/dev/null 2>&1 || return 0
  HOOK_INPUT="$HOOK_INPUT" HOOK_STATE="$RN_STATE" python3 "${BASH_SOURCE[0]%/*}/run_notes.py" end >/dev/null 2>&1 || return 0
}

# context_graft DECISION TEXT — DECISION with TEXT added to its additionalContext (a PreToolUse answer made of
# TEXT alone when DECISION is empty); an answer without hookSpecificOutput passes untouched.
context_graft() {
  if [ -z "${2:-}" ]; then
    [ -n "${1:-}" ] && printf '%s\n' "$1"
    return 0
  fi
  if [ -z "${1:-}" ]; then
    jq -n --arg c "$2" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $c}}'
    return 0
  fi
  local merged
  merged=$(printf '%s' "$1" | jq --arg c "$2" \
    'if type == "object" and has("hookSpecificOutput")
     then .hookSpecificOutput.additionalContext =
       (((.hookSpecificOutput.additionalContext // "") | if . == "" then "" else . + "\n" end) + $c)
     else . end' 2>/dev/null) || merged=""
  printf '%s\n' "${merged:-$1}"
}
