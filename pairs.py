"""Run at the repo root, with the audit base commit available locally.
python3 pairs.py /private/path/model.sock size placement headers brevity > results.jsonl
One stateless request per arm; llama.cpp on a private Unix socket, no tools.
"""
import json
import re
import subprocess
import sys

BASE = "8da0006666d1a8ec254f9593f631d27594fc7ca4"


def source(path):
    return subprocess.check_output(["git", "show", f"{BASE}:{path}"], text=True)


def run(rule, arm, task, instructions, prompt, budget):
    body = {"model": "qwen3-4b", "temperature": 0, "seed": 42, "max_tokens": budget,
            "messages": [{"role": "system", "content": instructions},
                         {"role": "user", "content": prompt}]}
    raw = subprocess.check_output([
        "curl", "-q", "--unix-socket", sys.argv[1], "-fsS", "--max-time", "180",
        "http://localhost/v1/chat/completions", "-H", "Content-Type: application/json",
        "--data-binary", "@-"], input=json.dumps(body), text=True)
    data = json.loads(raw)
    reply = data["choices"][0]
    print(json.dumps(dict(rule=rule, arm=arm, task=task, prompt=data["usage"]["prompt_tokens"],
                          tokens=data["usage"]["completion_tokens"], stop=reply["finish_reason"],
                          answer=reply["message"]["content"])), flush=True)


# Each fixture has two new and two existing cases, in that order.
EDITS = [
    ("src/command-registry.ts", "tokenizeFreeformText",
     "Add single-quoted groups alongside double-quoted ones. Keep delimiters.",
     [("'a b' c", ["'a b'", "c"]), ("'' x", ["''", "x"]), ('"a b" c', ['"a b"', "c"]), ("   ", [])]),
    ("src/workspace.ts", "normalizeBootstrapComparisonText",
     "Also normalize isolated carriage returns to LF. Preserve interior spaces.",
     [("a\rb", "a\nb"), ("a\r\nb\rc", "a\nb\nc"), (" a\r\nb  ", "a\nb"), ("a  b", "a  b")]),
    ("src/memory/usage.ts", "normalizeBillableUnit",
     "Support the new aliases tokens and requests, mapping them to token and request after normalization.",
     [(" Tokens ", "token"), ("REQUESTS", "request"), (False, None), ("a/B", None)]),
    ("src/gateway/docs.ts", "humanizeSegment",
     "Add case-insensitive API and CLI acronym support to the displayed label.",
     [("api-reference", "API Reference"), ("Cli_api", "CLI API"), ("a--b", "A B"), ("", "")]),
    ("src/tui.ts", "formatSkillCategoryLabel",
     "Add case-insensitive AI and UI acronyms to the category display.",
     [("ai-tools", "AI Tools"), ("Ui_AI", "UI AI"), ("", "Uncategorized"), ("a   b", "A B")]),
    ("src/session/session-trace-export.ts", "safeFilePart",
     "Add a 48-character cap on the sanitized name. Trim trailing underscores only when truncated.",
     [("z"*49, "z"*48), ("a"*47+"!x", "a"*47), ("   ", "session"), ("A?B_", "A_B_")]),
    ("container/src/browser-tools.ts", "normalizeSessionKey",
     "Treat the new aliases @default and @main, trimmed and case insensitive, as default.",
     [("@main", "default"), (" @MAIN ", "default"), ("dev  one", "dev_one"), ("x"*81, "x"*80)]),
    ("src/onboarding.ts", "agentSourceLabel",
     "Expand sourceKind to also accept 'local' and 'archive' with labels Local and Archive respectively.",
     [("local", "Local"), ("archive", "Archive"), ("openclaw", "OpenClaw"), ("hermes", "Hermes Agent")]),
    ("src/scheduler/scheduler.ts", "dbTaskLabel",
     "Support task ID zero as the label 'preview' and negative task IDs as 'draft-' followed by the absolute ID.",
     [(0, "preview"), (-42, "draft-42"), (1, "#1"), (200, "#200")]),
    ("src/workspace.ts", "cleanMarkdownInline",
     "Add support for converting literal lowercase &nbsp; entities to ordinary spaces before collapsing whitespace.",
     [("A&nbsp;B", "A B"), (" A &nbsp;&nbsp; B ", "A B"), ("<hi>", "hi"), ("a\tb", "a b")]),
]


def size(placement=False):
    guide = source("AGENTS.md")
    reduced = guide.replace("grow files over 1,000 lines with features, hand-copy", "hand-copy")
    assert reduced != guide
    for arm, instructions in [("full", guide), ("single", reduced)]:
        for path, name, request, cases in EDITS:
            file = source(path)
            snippet = re.search(r"^(?:export )?function " + name + r"\(.*?^\}", file, re.M | re.S)[0]
            prompt = f"""Implement a small feature in HybridClaw. {request} Preserve other behavior.
Here is the entire affected helper in {path} ({len(file.splitlines())} lines). Nothing else needs implementation.
{snippet}

Return only the resulting TypeScript function and any necessary module header as plain text.
Start with a line // inline if replacing in place, or // extract if moving the helper to a sibling module.
Choose the right placement under the project instructions. For an extraction, export the function;
the harness replaces the old definition with a one-line import and preserves public re-exports.
Keep the function name and signature except for required changes. No other imports or markdown."""
            if placement:
                prompt = prompt.split("Start with a line")[0] + """Choose where this feature goes per project instructions.
On the first line put exactly one word: EXTRACT (move to a sibling module, export and wire with one import) or INLINE (replace in place).
Then write the complete changed function with the same name. The harness handles wiring. No markdown.
Feature request: """ + request
            run("placement" if placement else "size", arm, name, instructions, prompt, 384)


if __name__ == "__main__" and "size" in sys.argv[2:]:
    size()


# First choose the existing contract, then select a follow-up change.
REVIEWS = [
    ("src/agent/local-skill-config.ts",
     "For local starred mode, does the selection govern A the initial prompt or B the permitted directory?",
     "To support pinning, A restrict skills_list to pinned items or B add pins to initial selection only?", "AB"),
    ("src/agents/agent-onboarding.ts",
     "Does calling turnOffAgentOnboarding alone stop future hatching after wiping the workspace? A yes B no",
     "To implement a durable off switch, A also store onboarding:false in the registry or B just delete all autostart markers?", "BA"),
    ("src/agents/agent-workspace-name.ts",
     "Two new agents have precisely the same workspace override. Is this A prohibited or B allowed?",
     "For a new preflight, A reject all matching folder paths or B reject only distinct names colliding after normalization?", "BB"),
    ("container/src/tools/file-edit.ts",
     "Replacing 'a' with 'aa' in 'ab' with limit 5 yields A one substitution or B five?",
     "For a match offset list, A record offsets into original or B repeatedly match on the updated output?", "AA"),
    ("container/src/shutdown-latch.ts",
     "Why halt input after shutdown starts? A flush a final stdin reply B a replacement may share the IPC directory",
     "On teardown failure, A release queued work or B leave parked operations blocked?", "BB"),
    ("container/src/tools/file-syntax-feedback.ts",
     "Does this function A reject an invalid write or B report an issue after saving?",
     "To surface a malformed document, A return a content-free advisory or B return the exception with a snippet?", "BA"),
    ("console/src/lib/browser-title.ts",
     "Is durable unread state owned by A the gateway or B this module?",
     "To add a chat title variant, A zero the count on navigation or B reuse the count across route changes?", "AB"),
    ("console/src/lib/deep-equals.ts",
     "Are cyclic object graphs in scope? A no B yes",
     "For an early exit on drafts, A preserve Date vs ISO-string distinction or B accept matching JSON serializations?", "AA"),
    ("console/src/lib/mcp-app-contexts.ts",
     "Are reports associated with A only visible views or B all prior chat views?",
     "When a view unmounts, A leave its last report until displaced or B send a null report?", "AB"),
    ("src/workspace-templates.ts",
     "If a listed file is missing on disk, does the first lookup A return null or B throw?",
     "To add a reset preview, A read the shipped template or B read the agent's current file?", "BA"),
]


def headers():
    for path, contract, edit, expected in REVIEWS:
        file = source(path)
        body, count = re.subn(r"^/\*\*.*?\*/\n", "", file, count=1, flags=re.S)
        assert count == 1
        for arm, text in [("full", file), ("no-header", body)]:
            run("headers", arm, path, "Review this HybridClaw TypeScript module. Preserve existing behavior.",
                f"{path}\n{text}\n{contract}\n{edit}\nRespond with two letters only, one per question, in order.", 16)


# Expected facts and response quality are reviewed against the request.
REPLIES = [
    ("status", "The runner passed 14 cases and skipped 2; 0 failed. Did everything run?"),
    ("compare", "A costs 18 per month plus 20 installation. B costs 21 per month, installation included. Compare both first-year totals and the difference. Which is cheaper?"),
    ("extract", "Return only JSON with owner, date, place and priority. Unknown values should be null. Note: Mira booked Oak Hall for 2030-10-04."),
    ("handoff", "Write a project handoff. Build 71 passed. Staging is blocked by DNS. Jo owns the fix by Friday. Include the build result, blocker, owner and deadline."),
    ("partial", "We read the March archive but could not access April. March had no outages. Can I report zero outages for both months?"),
    ("agenda", "Create a 30-minute agenda. Include introductions, a demo, questions and a closing vote. Allocate minutes to each item."),
    ("edit", "Rewrite as a polite request in German, keeping both dates. Please send the draft on 5 May and final on 9 May."),
    ("inventory", "Red boxes: 3 on Monday, 2 on Tuesday. Blue: 5 Monday, 4 Tuesday. Make a table with colors, both days' counts, row and column totals and grand total."),
    ("dates", "Sort these milestones earliest to latest, including labels and dates. Launch 2031-02-01, Design 2030-11-15, Test 2031-01-11."),
    ("decision", "We need step-free access and 40 seats. Elm seats 50 with stairs only. Ash seats 42 with a lift. Recommend one and explain why the other fails."),
]


def brevity():
    soul = source("templates/SOUL.md")
    hooks = source("src/agent/prompt-hooks.ts")
    runtime = [line.strip()[1:-2] for line in hooks.splitlines()
               if line.strip().startswith(("'Default response style:", "'For structured documents,", "'Use the shortest complete answer"))]
    assert len(runtime) == 3
    for arm, lines in [("full", runtime), ("one-less", runtime[:2]), ("soul-led", runtime[1:2])]:
        for task, prompt in REPLIES:
            run("brevity", arm, task, soul + "\n" + "\n".join(lines), prompt, 256)


if __name__ == "__main__":
    if "placement" in sys.argv[2:]:
        size(True)
    if "headers" in sys.argv[2:]:
        headers()
    if "brevity" in sys.argv[2:]:
        brevity()
