# HybridClaw engineering guide trials

These are offline probes for the engineering guide PR. The fixtures come from [8da000666](https://github.com/HybridAIOne/hybridclaw/commit/8da0006666d1a8ec254f9593f631d27594fc7ca4). All requests used the same local Qwen3-4B-Instruct-2507 Q4_K_M weights, llama.cpp build 12359 (b1b770d90), 16,384-token context, greedy decoding, seed 42, one slot and fresh messages. No tools, gateway, live provider or user data. The runner fetched source text by commit. Variants within each pair differ only in the specified guidance.

**Limits.** Ten examples per rule on one small model are descriptive. They cannot establish equivalence or predict human review or performance of a coding agent with tools. Full inputs and rubrics are in [pairs.py](pairs.py), raw completions and token counts in [results.jsonl](results.jsonl), and individual scores in [scores.txt](scores.txt). These include mistakes and incomplete output. No generated patch was applied.

## Large files

Ten real helper implementations from files over 1,000 lines. Each arm saw the entire baseline AGENTS.md with either both size instructions or only §6 (removed just the duplicate clause in §9). Each task asked for a feature, a placement choice and code, capped at 384 generated tokens. Model code ran as isolated snippets after Node stripped TypeScript, using JavaScriptCore with no host bindings. Two new behavior checks and two existing behavior checks per helper. Original helpers passed all existing checks. Syntax failures count as four misses. Line counts include comments and partial answers, excluding placement labels and prompt echoes. These are proposed snippet deltas before formatting.

| Trial | Guidance | Net lines | New cases | Existing cases | Helpers passing all 4 | Extracted | Unclear |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | Full | +69 | 10/20 | 18/20 | 3/10 | 0 | 3 |
| Initial | §6 only | +68 | 10/20 | 18/20 | 3/10 | 0 | 3 |
| Clearer placement request | Full | +178 | 11/20 | 15/20 | 5/10 | 0 | 0 |
| Clearer placement request | §6 only | +125 | 15/20 | 17/20 | 6/10 | 0 | 0 |

In the initial trial, three replies per arm echoed both placement choices without committing to one. The second trial asked for one placement word and repeated the feature request in both arms. Every answer chose inline. One full-guide reply for `humanizeSegment` hit the cap. Despite the higher aggregate score with one copy, `safeFilePart` lost an existing behavior check. Passing four checks does not guarantee a good edit. The single-copy `humanizeSegment` also uppercased unrelated words. Extraction quality remains unmeasured. Remove only the repeated prohibition and retain the detailed rule and size report.

## Module headers

Ten complete source modules were shown with or without their opening block comment. Each had two binary questions, one on the contract and one about a subsequent edit. The model chose between edits, with no autonomous code changes. Budget of 16 generated tokens. The scorer allows punctuation and answer labels.

| Guidance | Input tokens | Contract | Edit choice |
| --- | ---: | ---: | ---: |
| With headers | 3,936 | 8/10 | 7/10 |
| Without headers | 3,129 | 7/10 | 7/10 |

The change was a missed explanation for stopping input during worker shutdown. No evidence here supports removing all headers. This measures the marginal value of existing comments, without evaluating the cost of writing new ones.

## Brevity

Ten synthetic user requests with the shipped SOUL.md and the three runtime style lines from prompt-hooks.ts. The variants dropped the shortest-answer line alone, then both general brevity lines while retaining structured-field coverage. The complete runtime prompt and minimal mode were outside this trial. Budget of 256 generated tokens. Completion length is a proxy for verbosity. Some extra tokens may be useful.

| Guidance | Input tokens | Output tokens | Complete answers | Truncated |
| --- | ---: | ---: | ---: | ---: |
| Full | 4,435 | 740 | 9/10 | 0 |
| Drop last line | 4,215 | 813 | 9/10 | 0 |
| SOUL-led | 3,875 | 1,183 | 8/10 | 1 |

Manual scoring counted a reply complete when it addressed every requested element, matched the inputs and requested format, and finished. All three incorrectly answered yes when two cases had been skipped. The SOUL-led agenda stopped after allocating 24 of 30 minutes. The SOUL-led inventory repeated the result with unnecessary self-assessment. Both other agendas allocated the full 30 minutes. This was an unblinded reading. Keep the guidance. The minimal prompt path can also omit SOUL.md, as shown by `isHookAllowedForMode` in prompt-hooks.ts.

## Reproduction

Use a HybridClaw checkout containing the baseline commit. Keep these evidence files together in a separate directory. Run from the checkout root on macOS with Swift, Node 22.23.4 and Python 3. Replace the paths with your local ones. Inspect the captured model outputs before rerunning the isolated snippet checks.

```sh
E=/path/to/evidence
D=$(mktemp -d)
swiftc "$E/cases.swift" -o "$D/cases"
python3 "$E/score.py" "$D/cases" "$E/results.jsonl"
```

For fresh inference, use the [pinned public weights](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/tree/a06e946bb6b655725eafa393f4a9745d460374c9) with SHA-256 `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`. Start the server in a separate terminal with the same private directory. Stop it after the run. Hardware and prompt caching may affect outputs.

```sh
llama-server --offline --no-agent --no-webui --no-slots --host "$D/model.sock" -m /path/to/Qwen3-4B-Instruct-2507-Q4_K_M.gguf -c 16384 -np 1 --alias qwen3-4b
python3 "$E/pairs.py" "$D/model.sock" size placement headers brevity > "$D/fresh.jsonl"
```

## Static verification

[Fault probes](negative.py) run against temporary copies of the changed checkout and its installed dependencies. [The log](faults.txt) covers three positive controls and 14 rejected mutations. The workflow test compares literal YAML guards, trigger availability, credential bindings and the eight documented event/availability outcomes. It never evaluates arbitrary Actions expressions or runs live commands. The inventory compares sorted filenames so duplicate and overlapping classifications fail.
