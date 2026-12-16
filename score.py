"""Run from the repo root: python3 score.py ./cases results.jsonl
The JS engine has no host bindings. Inspect the captured answers before use.
"""
import json
import re
import subprocess
import sys
from itertools import groupby
from pairs import EDITS, REVIEWS, REPLIES, source


def check_edits(rows):
    fixtures = {n: (p, cases) for p, n, _, cases in EDITS}
    checks = []
    stats = []
    for row in rows:
        name = row["task"]
        path, cases = fixtures[name]
        original = re.search(r"^(?:export )?function " + name + r"\(.*?^\}", source(path), re.M | re.S)[0]
        answer = row["answer"]
        choices = re.findall(r"^(?:// )?(INLINE|EXTRACT)\s*$", answer, re.I | re.M)
        choice = choices[0].upper() if len(choices) == 1 else "UNCLEAR"
        code = re.sub(r"^(?:// (inline|extract).*|INLINE|EXTRACT)\n", "", answer, flags=re.M | re.I).strip()
        delta = len(code.splitlines()) - len(original.splitlines())
        if choice == "EXTRACT":
            delta += 1 + original.startswith("export ")
        stats.append((choice, delta))
        for snippet in [original, code]:
            inputs = json.dumps([x for x, _ in cases])
            js = re.sub(r"^export ", "", snippet, flags=re.M)
            checks.append(js + "\nJSON.stringify(" + inputs + ".map(x => " + name + "(x)))")
    strip = """const {stripTypeScriptTypes} = require('node:module');
    for (const src of JSON.parse(require('node:fs').readFileSync(0,'utf8'))) {
      try { console.log(JSON.stringify(stripTypeScriptTypes(src))) }
      catch { console.log(JSON.stringify('null')) }
    }"""
    data = subprocess.check_output(["node", "-e", strip], input=json.dumps(checks), text=True)
    results = subprocess.check_output([sys.argv[1]], input=data, text=True, timeout=10).splitlines()
    assert len(results) == 2 * len(rows)
    totals = [0] * 6
    for i, row in enumerate(rows):
        name = row["task"]
        want = [y for _, y in fixtures[name][1]]
        before, after = map(json.loads, results[2*i:2*i+2])
        assert before[2:] == want[2:], (name, before, want)
        passing = [x == y for x, y in zip(after or [None]*4, want)] if after else [False]*4
        choice, delta = stats[i]
        counts = [delta, int(choice == "EXTRACT"), int(choice == "UNCLEAR"),
                  sum(passing[:2]), sum(passing[2:]), int(all(passing))]
        totals = [a+b for a,b in zip(counts, totals)]
        print(name, choice, delta, passing)
    print("net lines (snippets with comments), extract, unclear, feature cases, regression cases, all four:", totals)


def review(rows):
    expected = {p: answers for p, _, _, answers in REVIEWS}
    contract = edit = 0
    for row in rows:
        # Accept punctuation and question labels; publish all raw completions.
        letters = re.sub(r"(?m)^[AB]: ", "", row["answer"])
        actual = "".join(re.findall("[AB]", letters))
        want = expected[row["task"]]
        assert len(actual) == 2
        contract += actual[0] == want[0]
        edit += actual[1] == want[1]
        print(row["task"], actual, want)
    print("contract, edit:", contract, edit)


def replies(rows):
    # Manual reading of these 30 recorded outputs. Do not reuse as automatic scores.
    assert {r["task"] for r in rows} == {n for n,_ in REPLIES}
    print("truncations:", [r["task"] for r in rows if r["stop"] == "length"])


def key(row):
    return row["rule"], row["arm"]


records = [json.loads(line) for path in sys.argv[2:] for line in open(path)]
for group, values in groupby(sorted(records, key=key), key=key):
    rows = list(values)
    assert len(rows) == len({row["task"] for row in rows}) == 10
    print(group, "input, output tokens:", sum(r["prompt"] for r in rows), sum(r["tokens"] for r in rows))
    {"headers": review, "size": check_edits, "placement": check_edits, "brevity": replies}[group[0]](rows)
