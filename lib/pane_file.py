#!/usr/bin/env python3
"""The pane files — what the user said to a run, one file per writer, under `<plan folder>/run/`.

`.pane.jsonl` belongs to the run-lot-pane mod, which reads it and writes it back whole, no lock: a line
another program appended in between would be lost. `.page.jsonl` belongs to `cctoolkit plan-review`, which
only appends lines. Both are read as one; the scripts answer with `ack` lines in the work file.

    {"kind": "note", "id": "<id>", "batch": "F3", "text": "...", "at": ...}
        a note for a batch, delivered once to each of its agents (lib/run_notes.py, `ack` what
        `note-taken`, `agent` the agent's id)
    {"kind": "validation", "id": "<id>", "entry": {"batch", "step", "text", "sheet"?},
     "decision": "keep"|"reject"|"amend", "text": "...", "at": ...}
        the user's answer to one `## To validate` entry; the latest line of an id wins;
        applied once (`cctoolkit run-validate apply`, `ack` what `applied`)
    {"kind": "reply", "id": "<question id>", "batch": "F4", "text": "...", "at": ...}
        the user's answer to a question of the run (`cctoolkit run-question take`, `ack` what
        `resumed`); `RETRY` runs the batch again as it is, `STOP` leaves it set aside

The `ack` line of the work file: `{"kind": "ack", "batch", "ref": "<id>", "what":
"note-taken"|"applied"|"resumed", "at", ...}`.
"""
import json
from pathlib import Path

import work_file

NAME = ".pane.jsonl"
PAGE_NAME = ".page.jsonl"
NAMES = (NAME, PAGE_NAME)


def read(run_root) -> list[dict]:
    out = []
    for path in (Path(run_root) / name for name in NAMES):
        if not path.is_file():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(record, dict) and record.get("kind") in ("note", "validation", "reply"):
                out.append(record)
    return out


def acks(work) -> list[dict]:
    return work_file.of(work_file.read(work), "ack")


def last_by_id(records, kind) -> dict:
    found = {}
    for r in records:
        # Two writers: the latest line wins, whichever file it is in.
        if r.get("kind") == kind and r.get("id") and (r.get("at") or 0) >= (found.get(r["id"], {}).get("at") or 0):
            found[r["id"]] = r
    return found


def pending_notes(run_root, work, batch, agent) -> list[dict]:
    taken = {a.get("ref") for a in acks(work) if a.get("what") == "note-taken" and a.get("agent") == agent}
    return [n for n in last_by_id(read(run_root), "note").values() if n.get("batch") == batch and n["id"] not in taken]


def pending_validations(run_root, work) -> list[dict]:
    applied = {}
    for a in acks(work):
        if a.get("what") == "applied":
            applied[a.get("ref")] = a.get("at", 0)
    return [v for v in last_by_id(read(run_root), "validation").values()
            if v.get("decision") in ("keep", "reject", "amend") and applied.get(v["id"], -1) < v.get("at", 0)]
