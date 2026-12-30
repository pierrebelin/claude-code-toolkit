#!/usr/bin/env bash
# PostToolUse hook (Workflow): the address of the plan page as soon as a run it follows is
# launched: `run-plan`, `run-lot`, `run-change`. A run says it at best in its own log, which the user
# only sees by opening /workflows. Here the page is
# started (`cctoolkit plan-review`, one server per repository, reused) and its address handed to
# the session through additionalContext, to give with the launch.
# Another workflow (nothing of it on the page), plan not found, page down, missing python3: silent, exit 0.

case "${BASH_SOURCE[0]}" in *\\*) exec "$BASH" "${BASH_SOURCE[0]//\\//}" "$@" ;; esac # Windows: lib/platform.sh
INPUT=$(cat)

# Cheap bail-out before lib/platform.sh and any python.
case "$INPUT" in *run-plan* | *run-lot* | *run-change*) ;; *) exit 0 ;; esac
. "${BASH_SOURCE[0]%/*}/../lib/project-root.sh" 2>/dev/null || exit 0

HOOK_INPUT="$INPUT" KIT_DIR="$KIT_DIR" PROJECT_ROOT="$PROJECT_ROOT" python3 <<'PYEOF' 2>/dev/null
import json, os, re, subprocess, sys

payload = json.loads(os.environ["HOOK_INPUT"])
call = payload.get("tool_input") or {}
# By name (`cctoolkit:run-plan`), or by the script file a resumed run is launched from.
script = re.split(r"[\\/]", str(call.get("scriptPath") or ""))[-1]
flow = re.match(r"run-(plan|lot|change)(?![a-z])", str(call.get("name") or "").split(":")[-1] or script)
if not flow:
    sys.exit(0)
args = call.get("args")
if isinstance(args, dict):
    args = args.get("plan") or args.get("sheet") or args.get("change")
words = str(args or "").replace("\\", "/").split()
if not words:
    sys.exit(0)
# A batch sheet stands for its plan: the page opens on the plan, the batch in it.
given = re.sub(r"-PLAN-F\d+\.md$", "-PLAN.md", words[0].removeprefix("@"))
bases = [b for b in (payload.get("cwd"), os.environ["PROJECT_ROOT"]) if b]
if given.endswith("-PLAN.md"):
    target = next((p for p in (os.path.join(b, given) for b in bases) if os.path.isfile(p)), None)
    label = "Plan page, live during this run"
elif flow[1] == "change":
    # The change in words: its plan is not drafted yet, the list of plans shows it once written.
    target, label = bases[0], "Plan page, the list of plans: this change appears in it once its plan is drafted"
else:
    target = None
if not target:
    sys.exit(0)
out = subprocess.run([sys.executable, os.path.join(os.environ["KIT_DIR"], "scripts", "plan-review.py"), target, "--no-open"],
                     stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8", timeout=20).stdout
page = re.search(r"^page=(http://\S+)$", out, re.M)
if page:
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
                      "additionalContext": f"{label}: {page[1]} — give the user this address, "
                                           "in full, in your message announcing the launch."}}, ensure_ascii=False))
PYEOF

exit 0
