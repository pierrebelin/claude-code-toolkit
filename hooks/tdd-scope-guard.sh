#!/bin/bash
# SubagentStart, PreToolUse Edit|Write and PreToolUse StructuredOutput hook — what the tdd-cycle agent
# may write, checked on the tree (lib/tdd_scope.py holds the why and the checks). On an agent's Edit or
# Write it also delivers a note of the run-lot-pane mod for its batch (lib/run-notes.sh), grafted onto its answer.
# The main thread leaves at the string match below, before lib/platform.sh, jq or python; another agent
# at its event, or at its cached note state on an Edit or Write.
set -u
case "${BASH_SOURCE[0]}" in *\\*) exec "$BASH" "${BASH_SOURCE[0]//\\//}" "$@" ;; esac # Windows: lib/platform.sh
INPUT=$(cat)
case "$INPUT" in *'"agent_id"'*) ;; *) exit 0 ;; esac
tdd=0
case "$INPUT" in *tdd-cycle*) tdd=1 ;; esac

case "$INPUT" in
  *'"SubagentStart"'*) event=start ;;
  *'"StructuredOutput"'*) event=final ;;
  *'"Edit"'*|*'"Write"'*|*'"NotebookEdit"'*) event=edit ;;
  *) exit 0 ;;
esac
[ "$tdd" = 1 ] || [ "$event" = edit ] || exit 0
. "${BASH_SOURCE[0]%/*}/../lib/platform.sh"

due=0
if [ "$event" = edit ]; then
  HOOK_INPUT=$INPUT
  . "${BASH_SOURCE[0]%/*}/../lib/run-notes.sh"
  run_note_ids
  run_note_due "$RN_SID" "$RN_AID" && due=1
fi
[ "$tdd" = 1 ] || [ "$due" = 1 ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0

if [ "$due" = 0 ]; then
  HOOK_INPUT="$INPUT" python3 "$(dirname "${BASH_SOURCE[0]}")/../lib/tdd_scope.py" "$event" 2>/dev/null
  exit 0
fi
out=""
[ "$tdd" = 1 ] && out=$(HOOK_INPUT="$INPUT" python3 "$(dirname "${BASH_SOURCE[0]}")/../lib/tdd_scope.py" "$event" 2>/dev/null)
run_note "$out"
context_graft "$out" "$RUN_NOTE"
exit 0
