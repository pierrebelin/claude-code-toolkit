#!/usr/bin/env python3
"""Questions a running run-plan workflow asks the user, answered on the plan page or in the session.

Lines of `run/.work.jsonl` (lib/work_file.py): the workflow appends a `question` and waits for
its `answer`, appended by `answer`, or the `reply` the plan page writes in its own file (lib/pane_file.py).

    run-question.py ask <work> FX
        workflow side: appends the question JSON read on stdin as `FX-<n>`, prints that id
    run-question.py wait <work> <id> [--seconds N]
        workflow side: exit 0 printing `{"answers": [...]}` as soon as an answer to <id> at
        least as recent as the question exists, exit 3 printing PENDING after N seconds
        (default 540)
    run-question.py take <work> [--batches FX,FY] [--seconds N]
        workflow side: the answers given to the latest question of each batch (every batch by
        default), whichever file they are in: exit 0 printing one JSON line `{"answers":
        [{"id", "batch", "text", "sheet", "repo", "reason"}]}` as soon as there is one, exit 3
        printing PENDING after N seconds (default 0: one look). While it waits, `run/.waiting`
        is touched: the page tells a run that waits from one that ended
    run-question.py watch <run folder|work> [--since EPOCH] [--seconds N]
        session side: exit 0 printing `QUESTION <work> <id> since=<epoch> next=<epoch>`
        then the question JSON on the next line, for the first unanswered question asked
        after EPOCH (default: start time); exit 3 printing `TIMEOUT since=<epoch>` after N
        seconds (default 0 = never). Re-arm with `--since <next>`.
    run-question.py pending <run folder|work>
        unanswered question ids, one per line
    run-question.py answer <work> <id> <answers-json>
        appends the answer; <answers-json> = [{"id": "q1", "text": "..."}] or
        {"answers": [...]} (the shape `wait` prints), one entry per question id,
        `STOP` as text stops the batch

Question: {"batch", "sheet", "repo", "kind": "stop"|"review", "context" (the reason of the stop),
"questions": [{"id", "severity", "question", "evidence", "options", "recommendation"}]}.
"""
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE / "lib"))
import pane_file  # noqa: E402
import work_file  # noqa: E402

POLL = 2.0
WAITING = ".waiting"  # read by scripts/plan-review.py


def work_of(target: Path) -> Path:
    return work_file.work_path(target) if target.is_dir() else target


def answer_of(records: list[dict], question: dict) -> dict | None:
    return next((r for r in reversed(work_file.of(records, "answer"))
                 if r.get("id") == question["id"] and r.get("at", 0) >= question.get("at", 0)), None)


def unanswered(work: Path, since: float = 0.0) -> list[dict]:
    records = work_file.read(work)
    return [q for q in work_file.of(records, "question") if q.get("at", 0) >= since and not answer_of(records, q)]


def question_of(work: Path, qid: str) -> dict | None:
    return next((q for q in reversed(work_file.of(work_file.read(work), "question")) if q.get("id") == qid), None)


def option(args: list[str], name: str, default: float) -> float:
    if name in args:
        return float(args[args.index(name) + 1])
    return default


def ask(work: Path, batch: str) -> int:
    try:
        payload = json.loads(sys.stdin.read())
    except json.JSONDecodeError as error:
        print(f"question is not JSON: {error}", file=sys.stderr)
        return 1
    n = len(work_file.of(work_file.read(work), "question", batch)) + 1
    qid = f"{batch}-{n}"
    work_file.append(work, {"kind": "question", "batch": batch, "id": qid, "payload": payload})
    print(qid)
    return 0


def wait(work: Path, qid: str, seconds: float) -> int:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        question = question_of(work, qid)
        found = question and answer_of(work_file.read(work), question)
        if found:
            print(json.dumps({"answers": found["answers"]}, ensure_ascii=False))
            return 0
        time.sleep(POLL)
    print("PENDING")
    return 3


def given(work: Path, batches: list[str]) -> list[dict]:
    records, replies = work_file.read(work), pane_file.last_by_id(pane_file.read(work.parent), "reply")
    latest = {q.get("batch"): q for q in work_file.of(records, "question") if not batches or q.get("batch") in batches}
    out, resumed = [], {a.get("ref"): a.get("at", 0) for a in work_file.of(records, "ack") if a.get("what") == "resumed"}
    for batch, q in latest.items():
        if resumed.get(q["id"], -1) >= q.get("at", 0):
            continue  # already taken: the run stopped before the batch dropped its question
        a, r = answer_of(records, q), replies.get(q["id"])
        text = "\n".join(str(x.get("text", "")) for x in a["answers"]) if a else ""
        if r and r.get("at", 0) >= max(q.get("at", 0), a.get("at", 0) if a else 0):
            text = str(r.get("text", ""))
        if text.strip():
            p = q.get("payload") or {}
            out.append({"id": q["id"], "batch": batch, "text": text.strip(), "sheet": p.get("sheet", ""),
                        "repo": p.get("repo", ""), "reason": p.get("context", "")})
    return out


def take(work: Path, batches: list[str], seconds: float) -> int:
    deadline, mark, touched = time.monotonic() + seconds, work.parent / WAITING, 0.0
    while True:
        found = given(work, batches)
        if found:
            mark.unlink(missing_ok=True)
            print(json.dumps({"answers": found}, ensure_ascii=False))
            return 0
        if time.monotonic() >= deadline:
            print("PENDING")
            return 3
        if time.monotonic() - touched > 20 or not touched:
            mark.touch()
            touched = time.monotonic()
        time.sleep(min(POLL, max(0.05, deadline - time.monotonic())))


def watch(work: Path, since: float, seconds: float) -> int:
    deadline = time.monotonic() + seconds if seconds > 0 else None
    while deadline is None or time.monotonic() < deadline:
        pending = unanswered(work, since)
        if pending:
            q = pending[0]
            print(f"QUESTION {work} {q['id']} since={since:.0f} next={q['at'] + 0.001:.3f}")
            print(json.dumps(q["payload"], ensure_ascii=False))
            return 0
        time.sleep(POLL)
    print(f"TIMEOUT since={since:.0f}")
    return 3


def answer(work: Path, qid: str, raw: str) -> int:
    question = question_of(work, qid)
    if not question:
        print(f"no question {qid} in {work}", file=sys.stderr)
        return 1
    asked = {q["id"] for q in question["payload"]["questions"]}
    try:
        answers = json.loads(raw)
    except json.JSONDecodeError as error:
        print(f"answers are not JSON: {error}", file=sys.stderr)
        return 1
    if isinstance(answers, dict) and "answers" in answers:
        answers = answers["answers"]
    if not isinstance(answers, list) or not all(isinstance(a, dict) for a in answers):
        print('answers must be a JSON array of {"id", "text"} objects', file=sys.stderr)
        return 1
    given = {a["id"] for a in answers if str(a.get("text", "")).strip()}
    if given != asked:
        print(f"answers must cover exactly {sorted(asked)}, got {sorted(given)}", file=sys.stderr)
        return 1
    work_file.append(work, {"kind": "answer", "batch": question.get("batch", ""), "id": qid, "answers": answers})
    print(f"{qid} answered")
    return 0


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    command, work, rest = argv[0], work_of(Path(argv[1])), argv[2:]
    if command == "ask" and rest:
        return ask(work, rest[0])
    if command == "wait" and rest:
        return wait(work, rest[0], option(rest, "--seconds", 540))
    if command == "take":
        only = rest[rest.index("--batches") + 1].split(",") if "--batches" in rest else []
        return take(work, only, option(rest, "--seconds", 0))
    if command == "watch":
        return watch(work, option(rest, "--since", time.time()), option(rest, "--seconds", 0))
    if command == "pending":
        for q in unanswered(work):
            print(q["id"])
        return 0
    if command == "answer" and len(rest) >= 2:
        return answer(work, rest[0], rest[1])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
