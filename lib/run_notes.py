#!/usr/bin/env python3
"""A note the user leaves for a batch in the run-lot-pane mod or the plan-review page, delivered to the batch's agents while they work.

Why: a user watching a batch in the pane sees a wrong turn; without a note the only correction is to kill the
run. Called by `lib/run-notes.sh` at a subagent's PreToolUse Bash (`hooks/bash-dispatch.sh`) and Edit|Write
(`hooks/tdd-scope-guard.sh`), only while it has no cached state or its batch's pane file holds a note, and
never on a refusal. Those two hooks already run in the batch's agents: the PostToolUse hook on every tool it
replaces cost ~42 000 bash processes in 53 days for 2 notes delivered (docs/BRICKS.md).

The agent's first prompt opens on run-lot's frame, `Workflow run-lot, batch FX. … Run work file: <path>.`:
every note of FX in the pane files (lib/pane_file.py) this agent has not received is printed as plain text, which the calling
hook grafts onto its answer as additional context, then one `ack` line per note (`what` `note-taken`, `agent`
its id) records it. Every agent of the batch, those running and those to come, gets every note once, at its
next Bash, Edit or Write call.

State: `HOOK_STATE` (`/tmp/claude-runnotes-<session>-<agent>`) caches `<batch>\\t<work file>`,
`-` for an agent outside a run. Not written while the agent's transcript cannot be read.

The same first call writes the agent's `agent` line of the work file, `started`, for the plan page: its label and
phase as the workflow engine names them beside its transcript (`journal.jsonl`, `agent-<id>.meta.json`), left out when they cannot
be read. `run_notes.py end`, at its structured output, writes `ended`.
"""
import glob
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit_config  # noqa: E402
import pane_file  # noqa: E402
import tdd_scope  # noqa: E402
import work_file  # noqa: E402

# Frozen literal (docs/FROZEN-LITERALS.md): the first line of run-lot.js's FRAME.
FRAME = re.compile(r"^Workflow run-lot, batch (\S+)\. .*Run work file: (.+)\.$", re.M)


def named(transcript_path, agent):
    """{run, label, phase} of an agent, what of it can be read."""
    base = os.path.splitext(kit_config._native(transcript_path))[0]
    found = glob.glob(os.path.join(glob.escape(base), "subagents", "**", f"agent-{agent}.jsonl"), recursive=True)
    if not found:
        return {}
    folder = Path(found[0]).parent
    out = {"run": folder.name}
    try:
        meta = json.loads((folder / f"agent-{agent}.meta.json").read_text(encoding="utf-8"))
        out["phase"] = meta.get("workflowPhase")
    except (OSError, ValueError, AttributeError):
        pass
    try:
        for line in (folder / "journal.jsonl").read_text(encoding="utf-8").splitlines():
            if agent in line:
                entry = json.loads(line)
                if entry.get("type") == "started" and entry.get("agentId") == agent:
                    out["label"], out["phase"] = entry.get("label"), out.get("phase") or entry.get("phase")
                    break
    except (OSError, ValueError, AttributeError):
        pass
    return {k: v for k, v in out.items() if isinstance(v, str) and v}


def run_of(d, state):
    try:
        batch, work = Path(state).read_text(encoding="utf-8").rstrip("\n").split("\t", 1)
        return batch, work
    except (OSError, ValueError):
        pass
    prompt = tdd_scope.prompt_of(d.get("transcript_path", ""), d.get("agent_id", ""))
    if not prompt:
        return "-", ""
    m = FRAME.search(prompt)
    # The prompt's path is relative to the project, the hook runs where the agent's shell stands.
    batch, work = (m.group(1), os.path.join(kit_config.project_root(), kit_config._native(m.group(2))).replace(os.sep, "/")) if m else ("-", "")
    try:
        Path(state).write_text(f"{batch}\t{work}\n", encoding="utf-8")
    except OSError:
        pass
    if work:
        try:
            (Path(work).parent / ".agents").mkdir(parents=True, exist_ok=True)
            (Path(work).parent / ".agents" / d["agent_id"]).write_text(d.get("tool_name", ""), encoding="utf-8")
            work_file.append(Path(work), {"kind": "agent", "batch": batch, "id": d["agent_id"], "state": "started",
                                          **named(d.get("transcript_path", ""), d["agent_id"])})
        except (OSError, ValueError):
            pass
    return batch, work


def main():
    try:
        d = json.loads(os.environ.get("HOOK_INPUT") or "{}")
    except ValueError:
        return
    agent, state = d.get("agent_id") or "", os.environ.get("HOOK_STATE") or ""
    if not agent or not state:
        return
    batch, work = run_of(d, state)
    if batch == "-" or not work:
        return
    work = Path(work)
    if sys.argv[1:] == ["end"]:
        work_file.append(work, {"kind": "agent", "batch": batch, "id": agent, "state": "ended"})
        return
    notes = pane_file.pending_notes(work.parent, work, batch, agent)
    if not notes:
        return
    for note in notes:
        work_file.append(work, {"kind": "ack", "batch": batch, "ref": note["id"], "what": "note-taken", "agent": agent})
    text = "\n".join(f"Note from the user for {batch}, binding over the sheet and your contract: "
                     f"{' '.join(str(n.get('text', '')).split())}" for n in notes)
    print(text)


if __name__ == "__main__":
    main()
