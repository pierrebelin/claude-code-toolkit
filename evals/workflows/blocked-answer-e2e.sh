#!/bin/bash
# A blocked batch answered on the plan page, for real: work set aside, question asked, `run-question take` waiting, the reply
# posted to the server, the sheet settled, the work put back with the green cycle kept. Usage: <kit> <empty folder>
set -e; K=$1; R=$2; rm -rf "$R"; mkdir -p $R; cd $R; export CLAUDE_PROJECT_DIR=$R
mkdir -p .claude src tests/T todo/cat/run; git init -q; git config user.name x; git config user.email x@example.invalid; git config commit.gpgsign false
echo '{"language":{"docs":"en"}}' > .claude/kit.config.json; echo 'todo/*/run/' > .gitignore; echo 'class A{}' > src/A.cs
printf '# CAT — Archive\n\n| Batch | Intent | Depends on |\n|---|---|---|\n| F1 | Archive | — |\n\n### Batch F1 — Archive — ⬜\n' > todo/cat/CAT-PLAN.md
printf '# F1\n\n## Cycles\n\n```json\n{"cycles":[{"id":"C1","behaviour":"One"},{"id":"C2","behaviour":"Two"}]}\n```\n\n## Assumptions\n' > todo/cat/CAT-PLAN-F1.md
git add -A; git commit -qm init; W=$R/todo/cat/run/.work.jsonl; SH=$R/todo/cat/CAT-PLAN-F1.md; B="python3 $K/scripts/batch-baseline.py"; Q="python3 $K/scripts/run-question.py"
$B snapshot $W F1; echo 'class A{int done;}' > src/A.cs
A="python3 $K/scripts/run-work.py append $W"
echo '{"kind":"cycle","batch":"F1","slug":"one","state":{"behaviour":"One","green":{"status":"GREEN"}}}' | $A; echo '{"kind":"cycle","batch":"F1","slug":"two","state":{"behaviour":"Two"}}' | $A
$B restore $W F1 --save $R/todo/cat/run/2026-01-01-0000-aside-F1.patch --sheet $SH; cat src/A.cs
echo '{"kind":"journal","run":"2026-01-01-0000","text":"F1 ✗ — set aside — clock unclear"}' | $A
echo '{"batch":"F1","sheet":"'$SH'","repo":"","kind":"stop","context":"clock unclear","questions":[{"id":"q1","severity":"Blocking","question":"Which clock?","evidence":"","options":["Server","Client"],"recommendation":"Server"}]}' | $Q ask $W F1
echo "take: $($Q take $W || true)"
($Q take $W --batches F1 --seconds 20 > $R/got.txt) & sleep 1.2
P=$(python3 $K/scripts/plan-review.py todo/cat/CAT-PLAN.md --no-open --port 8870); echo $P
python3 - $R "$P" <<'P'
import json,sys,urllib.request
R,p=sys.argv[1:]; u=p[5:].split("#"); st=json.load(open(R+"/.git/cctoolkit-plan-review.json")); 
def call(path,body=None):
    q=urllib.request.Request(u[0].rstrip("/")+path,data=json.dumps(body).encode() if body else None,headers={"X-Token":st["token"]})
    try: return urllib.request.urlopen(q).read().decode()
    except urllib.error.HTTPError as e: return f"{e.code} {e.read().decode()}"
d=json.loads(call("/data?plan="+u[1]))["data"]; print("page:",d["run"],d["batches"][0]["state"],d["batches"][0]["question"])
print(call("/reply",{"plan":u[1],"batch":"F1","id":"F1-9","text":"x"})); print(call("/reply",{"plan":u[1],"batch":"F1","id":"F1-1","text":"Server"})); print(call("/reply",{"plan":u[1],"batch":"F1","id":"F1-1","text":"Client"}))
P
wait; cat got.txt
sed -i.bak 's/"behaviour":"Two"/"behaviour":"Two","decisions":"Server"/' $SH; rm $SH.bak
$B settled $W F1 --sheet $SH --redo C9 || true; $B settled $W F1 --sheet $SH --redo C2
echo '{"kind":"ack","batch":"F1","ref":"F1-1","what":"resumed","text":"Server"}' | $A
echo "again: $($Q take $W || true)"; $B resume $W F1 --sheet $SH; cat src/A.cs; grep -c '"kind":"cycle"' $W; ls -A todo/cat/run
python3 $K/scripts/plan-review.py --stop; sleep 2.1
python3 $K/scripts/plan-review.py todo/cat/CAT-PLAN.md --out o.html >/dev/null; python3 -c "
import re,json;d=json.loads(re.search(r'id=\"data\">(.*?)</script>',open('o.html').read(),re.S)[1]);b=d['batches'][0];print(b['state'],b['events'][-1]['text'],b.get('question'))"
