"""Check engineering instructions against the checkout and report PR growth."""
import html
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", *args])


def check_guide():
    guide = Path("AGENTS.md").read_text()
    if "@AGENTS.md" not in Path("CLAUDE.md").read_text().splitlines():
        sys.exit("CLAUDE.md: missing @AGENTS.md import")

    scripts = json.loads(Path("package.json").read_text())["scripts"]
    for name in ("check", "format"):
        command = f"npm run {name}"
        examples = re.findall(rf"^{command}\s+# (.+)$", guide, re.MULTILINE)
        if examples != [scripts[name]]:
            sys.exit(f"AGENTS.md: {command} should show {scripts[name]}")

    tracked = {os.fsdecode(p) for p in git("ls-files", "-z").split(b"\0") if p}
    # A re-export points at a real path but does not own the inventory.
    inventory = "WORKSPACE_BOOTSTRAP_FILES"
    references = {
        "AGENTS.md §7.5": guide.partition("### 7.5 ")[2].partition("\n### ")[0],
        "templates/README.md": Path("templates/README.md").read_text(),
    }
    for file, text in references.items():
        paths = re.findall(r"`(src/[\w./-]+\.ts)`", text)
        if f"`{inventory}`" not in text or not any(
            re.search(rf"^export const {inventory}\b", Path(p).read_text(), re.MULTILINE)
            for p in paths if p in tracked
        ):
            sys.exit(f"{file}: reference {inventory} and the module that defines it")

    roots = {p.split("/")[0] for p in tracked if "/" in p}
    for number, line in enumerate(guide.splitlines(), 1):
        for ref in re.findall(r"`([\w./-]+)`", line):
            # Only literal source paths. Runtime homes, generated outputs,
            # example names and globs do not identify checked-in source.
            if "/" in ref and ref.split("/")[0] in roots and not ref.startswith("."):
                if ref not in tracked and not any(p.startswith(ref.rstrip("/") + "/") for p in tracked):
                    sys.exit(f"AGENTS.md:{number}: missing repository path {ref}")


def report_growth(base):
    fields = iter(git("diff", "--numstat", "-z", "-M", base, "HEAD").split(b"\0"))
    rows = []
    for field in fields:
        if not field:
            break
        added, removed, path = field.split(b"\t", 2)
        old, new = (path, path) if path else (next(fields), next(fields))
        if added in (b"-", b"0") or not new.endswith((b".ts", b".tsx", b".js", b".mjs", b".py")):
            continue
        after = len(git("show", "HEAD:" + os.fsdecode(new)).splitlines())
        before = after - int(added) + int(removed)
        if max(before, after) > 1000:
            rows.append(f"{os.fsdecode(old)} → {os.fsdecode(new)}" if old != new else os.fsdecode(new))
            rows[-1] += f"  +{int(added)} / −{int(removed)}  ({before} → {after} lines)"
    report = "\n".join(rows) or "No additions to source or test files over 1,000 lines."
    print(report)
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as output:
            print("### Large-file changes\n\n<pre>" + html.escape(report) + "</pre>", file=output)


if __name__ == "__main__":
    check_guide()
    if len(sys.argv) > 1:
        report_growth(sys.argv[1])
