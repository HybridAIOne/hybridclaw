---
title: Memory
description: Built-in HybridClaw memory layers, prompt injection paths, compaction, and default limits.
sidebar_position: 5
---

# Memory

HybridClaw's built-in memory is layered. Different stores solve different
problems:

- `MEMORY.md` is curated long-term workspace memory
- `memory/YYYY-MM-DD.md` files are raw daily memory intake; the current note
  and recent prior notes bridge the gap until consolidation
- raw session messages preserve the current conversation
- `session_summary` compresses older current-session history
- semantic memory stores query-recallable interaction summaries
- canonical memory preserves cross-session and cross-channel continuity
- cloud memory sync shares installation- and company-scoped memory through the HybridAI cloud when configured

On a normal turn, HybridClaw does not inject every stored artifact wholesale.
Some layers are loaded through the static bootstrap prompt, some are appended
through the per-turn dynamic context block, some are injected through memory
recall, and some remain storage-only until a later consolidation or recall
step.

New sessions inherit their agent's `enableRag` setting, or
`hybridai.enableRag` (default `false`) when the agent sets none. Existing
session settings remain session-specific; creating a session does not replace
an agent-level choice with the global default.

Tool history preserves `is_error` on failed and unexecuted calls, including
Anthropic `tool_result` error flags. OpenAI-shaped providers convey failures
through result text. Pending approvals and policy denials are not counted in
channel tools-used footers because those tools have not executed.

## At A Glance

```text
user turn
  |
  +--> raw session messages ------------------------------+
  |                                                      |
  |                                                      v
  |                                            recent history in prompt
  |                                            older history -> compaction
  |                                                      |
  |                                                      v
  |                                               session_summary
  |                                                      |
  |                                                      v
  |                                                memory hook
  |
  +--> semantic memory ("User asked ... I responded ...")
  |                                                      |
  |                                                      v
  |                                         query-matched semantic recall
  |                                                      |
  |                                                      v
  |                                                memory hook
  |
  +--> canonical cross-channel log ----------------------+
  |                                                      |
  |                                                      v
  |                               canonical summary + recent other-session recall
  |                                                      |
  |                                                      v
  |                                                memory hook
  |
  +--> memory tool / pre-compaction memory flush ------> memory/YYYY-MM-DD.md
                                                         (current daily note)
                                                                |
                                                                v
                                             dynamic context loads today +
                                             up to seven prior daily notes
                                                                |
                                                   nightly dream / /dream rewrites
                                                                |
                                                                v
                                                            MEMORY.md
                                                                |
                                                                v
                                             bootstrap hook loads MEMORY.md
```

## Prompt-Time View

On a standard built-in-memory turn, HybridClaw assembles memory from four main
places:

1. Static bootstrap files
   This includes durable files such as `MEMORY.md`.
2. Dynamic context block
   This includes current date/time, host metadata, today's
   `memory/YYYY-MM-DD.md` note when it exists, up to seven prior daily notes
   within a shared history budget, the current session summary, and relevant
   retrieval snippets. It is appended after the static system prompt so
   provider prefix caches can reuse the same system prompt bytes across turns.
   A daily note is sent when it is new to the prompt or changed, not repeated
   with every turn.
3. Memory recall
   This includes canonical cross-channel context and relevant semantic recall.
4. Recent raw history
   Recent session messages are passed as normal chat history messages, not as a
   summary block.

That means `MEMORY.md`, recent daily notes, the semantic DB, and the current
session summary are separate sources. They enter the prompt through different
paths and follow different update rules.

## The Memory Layers

### `MEMORY.md`

`MEMORY.md` is the curated long-term memory file in the agent workspace.
HybridClaw loads it as part of the bootstrap prompt on every normal turn.

Important properties:

- it is prompt-time context, not a database row
- it is meant to stay curated and relatively stable
- prompt loading reads at most 160,000 bytes, retaining the beginning and end,
  then applies the 20,000-character bootstrap limit; oversized files do not
  cause full-file allocation or reads
- normal `memory` tool writes should not append to it directly
- `/dream` and the scheduled consolidation pass rewrite it from older daily
  notes

Use `MEMORY.md` for durable, cleaned-up context that should persist across
sessions without carrying all raw intake forever.

### `memory/YYYY-MM-DD.md`

This is the raw daily memory intake file.

Important properties:

- the `memory` tool appends here
- the pre-compaction memory flush writes here before older history is
  summarized away
- today's note enters the per-turn dynamic context block within a
  24,000-character cap, with bounded reads retaining both ends of oversized files
- up to seven prior daily notes are also loaded newest first within the shared
  12,000-character history budget; a note larger than the remaining budget keeps
  its beginning and tail with a visible middle-truncation marker
- older notes beyond that window or budget are not loaded directly
- older daily notes are later folded into `MEMORY.md` during dream
  consolidation

This is the staging area between "the model noticed something worth keeping"
and "the workspace has a cleaned-up long-term memory file."

### Raw Session History

Raw session history lives in the SQLite messages table.

The web chat loads the latest 80 stored messages initially. Scrolling upward
near the top or selecting **Load older messages** fetches an older page while
preserving the visible message's position. New replies do not pull readers
away from older history; **Latest** returns to the bottom.

`GET /api/history?sessionId=<id>&limit=80` returns chronological `history` and
`nextCursor` (a stored-message ID string, or `null` at the beginning). Pass it
as `before=<nextCursor>` for the next older page. The cursor is exclusive and
the gateway caps each page at 200 stored rows. Display filtering can produce
an empty page with a non-null cursor; clients must use the cursor to determine
whether more history exists. Each query remains scoped to the requested
session under the history endpoint's existing authentication and access checks.
Cursors grant no access themselves; malformed, non-positive, or unsafe-integer
cursor values are rejected with HTTP 400 before history is read.
Paging does not change retention, compaction, or the model's context window.

Gateway-managed agent turns retain ordered tool calls and results alongside
their final assistant message in `messages.tool_history_json`. The next turn
replays those exchanges, including call IDs and provider metadata, so a fresh
worker can use data fetched earlier without repeating the tool call. Keeping
the exchange on its owning message preserves pairs during pagination, session
forks, deletion, and compaction. Existing rows without tool history remain
ordinary chat messages; audit events are not used to reconstruct them.

The model receives complete individual tool results. Results above the IPC spill
threshold are written in full to
`.tool-results/<session>/<tool_call_id>.txt` in the workspace and cross IPC as
file references named in `spilledToolCallIds`. This threshold does not truncate
model input or replay. Session directories older than seven days are pruned.
The gateway restores full text for replay, audit and transcripts from regular
files reached without links, within `container.maxOutputBytes` per turn;
unreadable or oversized transport data remains an explicit file reference.
Whole-context compaction can still remove historical evidence when the combined
conversation exceeds its budget, and those edits remain preserved in replay.
The transcript retains the original results. `session_search` searches tool
names, arguments, results, and call IDs and returns a transcript path for further
reading. Use `include_current: true` to search the current session.

Approval pauses and errors retain explicit outcomes. A requested call that
did not execute is recorded as unexecuted, not successful. Tool outputs remain
untrusted data; replay does not grant approval or expand tool access.

Persistence uses credential redaction and the existing agent workspace scope.
The transcript is not an audit authority and is readable only within the same
workspace access boundaries as other agent files. Full outputs increase the
amount of retained conversation data and follow workspace retention/reset
behavior. Live provider compatibility should be checked when changing native
reasoning metadata; signatures and encrypted reasoning are preserved verbatim.

Important properties:

- recent raw turns are passed directly in the conversation history
- the prompt carries the newest whole turns that fit the session token budget
- compaction is triggered by the same budget, so stored turns are either sent
  verbatim or already folded into `session_summary`
- if turns still have to be dropped (compaction disabled, failed, or not yet
  finished), the dynamic context message carries a `## History Window` note
  stating how many turns were omitted and that they are not summarized

This is the highest-fidelity memory for the current session, but it is the
least durable because it is the first thing that gets compacted.

### `session_summary`

When the current session gets large enough, HybridClaw compacts older messages
into `session_summary` and deletes those older raw rows from the active session
history.

Important properties:

- it belongs to the current session only
- it summarizes older turns that were compacted away
- it is injected through the memory hook under `## Session Summary`
- it decays by age and can eventually be dropped when confidence falls too low

This is the bridge between short-term raw history and long-lived workspace
memory files.

### Semantic Memory DB

Semantic memory is stored in SQLite separately from raw messages.

On each normal built-in-memory turn, HybridClaw stores one episodic semantic
memory for the completed interaction, roughly:

```text
User asked: ...
I responded: ...
```

Compaction can also store semantic summary memories.

Important properties:

- semantic memories are query-matched, not always injected
- prompt assembly recalls only a small top-N set
- per-turn memories whose source turn is still in the verbatim prompt history
  are skipped at prompt time, so recall never duplicates what the model can
  already see
- compaction summary memories are skipped while the current `session_summary`
  is injected, because that summary already merges them
- recalled rows are rendered under `### Chat Recall` and labeled as chat
  excerpts, not saved memory files
- recalled rows update their access metadata, so recall is stateful
- stale rows decay during dream consolidation

This is the main built-in retrieval layer for "older but still relevant"
context.

### Canonical Cross-Channel Memory

Canonical memory is the cross-session and cross-channel continuity layer keyed
by `(agentId, userId)`.

After each turn, HybridClaw appends the exchange to the canonical log for that
user. At prompt time, it can inject:

- a compacted canonical summary
- a recent window of messages from other sessions or channels for the same user

Important properties:

- it is separate from the current session's raw history
- it is meant for continuity across channels, not only within one thread
- prompt assembly excludes the current session from this recall so it does not
  duplicate the main history window

If a user talks to the same agent in Discord, web chat, and TUI, this is the
layer that helps those sessions remember each other.

### Cloud Memory Sync

Cloud memory sync is an optional layer that shares memory across HybridClaw
installations through the HybridAI cloud. It activates only when
`HYBRIDAI_API_KEY`, `HYBRIDAI_BASE_URL`, and `HYBRIDAI_CHATBOT_ID` are all
configured; `HYBRIDAI_BASE_URL` must use HTTPS. When any of these are missing,
the layer stays disabled and nothing leaves the host.

When enabled, each sync:

- uploads the agent's `MEMORY.md`, `USER.md`, and recent daily notes (up to the last `14` `memory/YYYY-MM-DD.md` files) to the HybridAI memory sync endpoint
- receives back shared memory files scoped to `installation` (this HybridClaw install) or `company` (the whole organization)
- caches the shared files in the agent workspace under `.hybridclaw/cloud-memory.json`

Cached shared memory is injected into prompt assembly alongside the local
bootstrap files, with per-file truncation. Syncs run when a conversation
context is built (rate-limited to once per minute per agent) and periodically
every five minutes from the gateway; periodic runs are serialized so cycles
never overlap. If the cloud reports the feature disabled for the chatbot, the
local cache is cleared.

In the admin console agent file editor, shared installation and company memory
files appear under a separate "Shared memory" group. They are read-only caches:
edits, saves, and revision history are intentionally unavailable there.

## Normal Turn Lifecycle

The built-in path for a successful turn is roughly:

1. Store the user and assistant messages in the session message log.
2. Store one semantic memory for the completed interaction.
3. Append the same exchange to canonical cross-channel memory.
4. On the next turn, load bootstrap files including `MEMORY.md`, today's daily
   note, and recent prior daily notes within the lookback budget.
5. Build the memory hook from canonical context, `session_summary`, and
   semantic recall.
6. Include recent raw session history as chat messages.
7. When the history budget is exceeded, or on `/compact`, run the
   pre-compaction memory flush, then the shared compaction engine: archive the
   transcript, write a structured `session_summary`, and delete older raw
   messages. Automatic and manual compaction use the same retention rule.
8. On `/dream` or the scheduled consolidation run, fold older daily notes into
   `MEMORY.md` and decay stale semantic memories.

## Inspecting And Querying Live Memory

For local diagnostics, HybridClaw exposes:

```text
/memory inspect [sessionId]
/memory query <query>
hybridclaw gateway memory inspect [sessionId]
```

These commands are local-only because they print internal memory state.

`/memory inspect [sessionId]` reports:

- the current workspace `MEMORY.md` file
- today's `memory/YYYY-MM-DD.md` note in the workspace timezone
- recent raw session history and the transcript mirror path
- the stored `session_summary`, compaction count, and last memory flush time
- recent semantic-memory rows stored for the session
- canonical cross-session scope plus the prompt-time cross-channel recall view

`/memory query <query>` shows the exact built-in prompt-memory block the
current session would attach for that query, including:

- whether the stored `session_summary` would be included
- which semantic recalls would attach and their `[mem:n]` citations
- the final attached block exactly as prompt assembly would format it

The query command is a read-only diagnostic: it mirrors prompt assembly without
updating semantic recall access metadata.

Use these commands when you need to explain why HybridClaw answered with
certain prior context, or when you want to verify which memory layer is missing
something.

## Recall Transparency

Prompt assembly skips semantic query embedding and retrieval when the current
session has no non-deleted memories meeting the confidence cutoff. If no
session summary is included either, no memory activity or `memoryAccess`
metadata is emitted. When eligible memories exist, semantic recall emits
`memory_recall` start and finish activity, including searches with no matches.
Both semantic recall and summary-only access start during prompt assembly,
before the completed context is returned to the gateway.
The finished activity reports whether the session summary was
included and lists every semantic memory attached to the prompt, independently
of whether the assistant cites it in the final answer.

Web chat stores this activity with the assistant turn, so its collapsed
“Recalled N memories” row remains available after reload. The TUI reports the
same access in its activity/footer presentation. Text-channel deliveries append
a compact memory footer with the recalled previews and confidence values. API
clients receive the same data as structured `memoryAccess` result metadata.

Memory transparency remains visible under `/show none`; that setting hides
thinking and ordinary tool activity, not prompt-memory access. Microsoft Teams
deployments can drop the delivered footer with `msteams.showMemoryFooter:
false`; the `memoryAccess` result metadata and the `memory_recall` activity are
unaffected. When a plugin
replaces built-in memory, the plugin owns its own access reporting and the
built-in `memory_recall` event is not emitted.

## Defaults, Caps, And Thresholds

The values below describe the built-in defaults in the current codebase.

### Bootstrap File And Daily Note Caps

| Limit | Default | Meaning |
| --- | ---: | --- |
| bootstrap file read cap | `20,000` chars per file | `MEMORY.md` and other bootstrap files are trimmed before prompt assembly |
| current daily note prompt load | up to `24,000` chars | today's `memory/YYYY-MM-DD.md` is injected when present |
| prior daily note lookback | `7` days | prior notes are loaded newest first |
| prior daily note history budget | `12,000` chars | shared cap for prior notes, head and tail retained when a note is truncated; today's note has its own file cap |

### Session Context Budget

Prompt history and compaction share one budget:

```text
session budget  = model context window × sessionCompaction.budgetRatio
history budget  = max(2,000, session budget − prompt overhead)
```

Prompt overhead is the estimated size of the system blocks plus the dynamic
context message (bootstrap files, daily notes, session summary, recall). The
model context window comes from the model catalog. A non-zero
`sessionCompaction.tokenBudget` clips the window before the ratio applies. For
a model the catalog does not know, the window is `tokenBudget`, or `100,000`
tokens without one.

A larger budget keeps more turns verbatim and compacts less often, and it also
lets each prompt grow: a turn sent after the provider's prompt cache expired
pays for the whole history again. Set `tokenBudget` to bound that cost.
If the scaled cap leaves less than 2,000 tokens after prompt overhead, history
stays at the floor and even short exchanges can trigger repeated compaction.
Set `sessionCompaction.tokenBudget` to `0` to use the model window again.

| Limit | Default | Meaning |
| --- | ---: | --- |
| token budget | `0` (no cap) | optional upper cap on the context window used for the session budget |
| budget ratio | `0.7` | share of the context window given to the session prompt |
| history floor | `2,000` estimated tokens | history budget never drops below this, even when prompt overhead is large |
| history fetch cap | `500` rows | safety cap on stored rows loaded per turn; only reached when compaction is not running |

### Recent Session History

The prompt carries the newest whole turns that fit the history budget. The
newest turn is always kept whole. When turns are dropped, the dynamic context
message includes a `## History Window` note with the omitted turn count.

### Session Compaction

| Limit | Default | Meaning |
| --- | ---: | --- |
| compaction enabled | `true` | current-session compaction runs automatically |
| token trigger | history budget | compaction runs after a turn once stored history exceeds the history budget of the turn that just completed |
| message-count safety cap | `200` messages | compaction also runs on message volume alone |
| keep recent after compaction | `40` messages, at most half the history budget | newest whole turns retained verbatim after older rows are summarized |
| summary max size | `8,000` chars | `session_summary` is truncated to this size |
| summary stages | up to `50,000` tokens per stage | larger regions are summarized in parts and merged |
| transcript archive | `<data dir>/compaction-archives/<session>/` | every compaction writes the full pre-compaction transcript before deleting rows |

### Pre-Compaction Memory Flush

The gateway checks the append receipt against the expected daily note and the
text added on disk. The tool can report remaining space on a second line.
Unexpected output leaves the append unverified. Compaction can still proceed,
and the audit trail records the flush outcome.

| Limit | Default | Meaning |
| --- | ---: | --- |
| memory flush enabled | `true` | run a memory-writing pass before compaction |
| flush source window | `80` messages | max older messages shown to the memory flush turn |
| flush source cap | `24,000` chars | max transcript chars shown to the memory flush turn |

### Semantic Memory

| Limit | Default | Meaning |
| --- | ---: | --- |
| semantic write cap | `1,200` chars | stored semantic memory content is normalized and truncated to this size |
| prompt recall default | `5` memories | normal prompt assembly asks for up to five semantic matches |
| prompt recall hard cap | `12` memories | `buildPromptMemoryContext()` clamps prompt injection to at most `memory.semanticPromptHardCap` memories |
| low-level recall hard cap | `50` memories | lower-level semantic recall API maximum for non-prompt callers |
| embedding provider | `hashed` | `memory.embedding.provider` selects the semantic vector source: the built-in `hashed` provider, or an id registered by a plugin such as `transformers` |
| query prep mode | `no-stopwords` | `memory.queryMode` can keep the raw query or strip common stopwords before recall |
| recall backend | `hybrid` | `memory.backend` selects cosine retrieval, full-text BM25 retrieval, or a hybrid fusion of both |
| rerank mode | `bm25` | `memory.rerank` can BM25-rerank the chosen candidate set before the final prompt slice |
| tokenizer | `porter` | `memory.tokenizer` selects the SQLite FTS tokenizer used for lexical matching: `unicode61`, `porter`, or `trigram` |
| semantic min confidence | `0.2` | rows below this are not recalled by default |
| semantic decay rate | `0.1` | nightly decay multiplies stale confidence by `0.9` |
| semantic stale threshold | `7` days | only memories not accessed for at least seven days are decayed |
| semantic decay floor | `0.1` | nightly decay never pushes confidence below this floor |

Semantic lexical recall uses durable, contentless FTS5 indexes for each supported
tokenizer. Database migration backfills active memories once; transactional
triggers keep inserts, content edits, soft deletes, and hard deletes synchronized.
Recall performs no index creation or population. Text candidate reads omit
embedding blobs; only vector scoring and the final returned memories decode them.

BM25 reranking retains statistics from the selected candidate corpus, including
nonmatching candidates. Memories in other sessions or excluded by recall filters
do not affect those scores. Equal computed scores retain candidate order;
last-bit floating-point differences from SQLite's native scorer may change the
order of otherwise tied results. The scorer reads SQLite's documented FTS5 size
records and recovers native phrase occurrence counts before applying candidate
corpus statistics, preserving tokenizer and overlapping-phrase behavior.

Local model embeddings ship as the `transformers-embeddings` plugin, so the
ONNX runtime is only installed where it is used:

```bash
hybridclaw plugin install transformers-embeddings
hybridclaw config set memory.embedding.provider transformers
```

The plugin config holds `model`, `revision` (pinned so vectors stay
comparable), `dtype` (`fp32`, `q8`, or `q4`), and an optional `cacheDir`. The
first cosine query downloads the model into `~/.hybridclaw/cache/transformers`.
Gated Hugging Face models follow the standard `HF_TOKEN` / `HF_ACCESS_TOKEN`
environment variables supported by Transformers.js. A provider id that no
plugin registers fails memory writes and recall with an install hint; it never
falls back to `hashed`, because vectors from different providers are not
comparable.

Plugins supply a provider with `api.registerEmbeddingProvider({ id, model,
create })`, where `create()` returns an object with synchronous
`embedQuery(text)` and `embedDocument(text)` methods.

### Session Summary Decay

| Limit | Default | Meaning |
| --- | ---: | --- |
| summary decay rate | `0.04` | summary confidence decays by age before prompt injection |
| summary min confidence | `0.1` | minimum decayed summary confidence |
| summary discard threshold | `0.22` | summaries below this confidence are omitted from the prompt |

### Canonical Cross-Channel Memory

| Limit | Default | Meaning |
| --- | ---: | --- |
| canonical storage window | `50` messages | recent canonical messages kept before another compaction cycle |
| canonical compaction threshold | `100` messages | canonical summary refresh can trigger after this many stored messages |
| canonical summary cap | `4,000` chars | max size of compacted canonical summary |
| canonical message cap | `220` chars | each canonical message is shortened before summary building |
| prompt fetch window | `12` messages | prompt-time canonical recall window before excluding current session |
| prompt display window | `6` messages | only the last six canonical messages are rendered into the prompt section |

### Dream Consolidation

| Limit | Default | Meaning |
| --- | ---: | --- |
| scheduled interval | `24` hours | default nightly consolidation cadence |
| disable scheduled runs | `0` hours | disables automatic consolidation |
| consolidation language | `en` | language hint for model-backed cleanup passes |
| semantic decay rate source | `memory.decayRate` | scheduled consolidation reuses this runtime config value |

## What Operators Can Tune

These areas are explicitly configurable:

- `sessionCompaction.tokenBudget`
- `sessionCompaction.budgetRatio`
- `sessionCompaction.threshold`
- `sessionCompaction.keepRecent`
- `sessionCompaction.summaryMaxChars`
- `sessionCompaction.preCompactionMemoryFlush.*`
- `memory.decayRate`
- `memory.consolidationIntervalHours`
- `memory.consolidationLanguage`

These commonly noticed caps are currently code defaults rather than normal
operator config:

- bootstrap file cap of `20,000` chars
- history budget floor of `2,000` estimated tokens
- prompt history fetch cap of `500` rows
- prompt-time semantic recall hard cap of `12`
- prompt-time canonical fetch window of `12`

## Plugin Caveat

This page describes HybridClaw's built-in memory layer.

If a plugin declares that it replaces built-in memory behavior, the gateway can
skip parts of the native memory injection and compaction flow. Plugins that
layer on top of native memory, such as additive external memory providers, do
not change the built-in behavior described above unless they explicitly replace
it.

### Concurrent memory writes

The memory tool and consolidation coordinate file updates through a sibling
`<filename>.lock` directory shared by the host and container mount. The lock
covers reading, validation, and atomic replacement, so independent chat,
heartbeat, and scheduled sessions cannot silently overwrite each other's
read/modify/write updates. Tools retry contention for up to five seconds;
consolidation skips a busy file. Model cleanup discards its result if the source
MEMORY.md changed during the model call.

Locks are cooperative: shell commands and external editors do not participate.
A crashed writer can leave a lock directory behind. Remove that directory only
after verifying that no writer is running; locks are never stolen based on age.

### Saving daily notes

`memory append` without a target saves to today's `memory/YYYY-MM-DD.md`.
Reads without a target use `MEMORY.md`. Prefer `append` to save additional notes;
`write` replaces the entire daily note and requires `confirm_overwrite: true`.
Explicit targets remain subject to the today-only write restriction.

Daily reads and successful mutations report `current_chars`, `limit_chars`,
`remaining_chars`, and `append_capacity_chars`. The last field accounts for the
blank-line separator and final newline, after trimming existing trailing
whitespace. Counts use JavaScript string length (UTF-16 code units).

An oversized mutation leaves the note unchanged and returns
`MEMORY_CAPACITY_EXCEEDED`, the attempted size and overflow, and recovery steps.
Read today's note, condense duplicate or verbose entries with exact `replace`
operations while preserving unique facts, and append only new durable facts that
fit. Do not blindly overwrite or truncate a note, write another date, or bypass
the cap with another tool. If safe condensation is impossible, report the unsaved
memory and continue the user task. Dream consolidation does not free daily-note
space because it never rewrites source daily files.

Repeating a rejected effective payload against the same note revision returns
`MEMORY_RETRY_BLOCKED`. Changing the payload or note permits a fresh attempt.
Rejection hashes persist per session and daily file across worker replacement;
raw note and payload text are not stored in retry records.

Daily filenames use the timezone in `USER.md`. An empty or invalid timezone uses
the host's resolved timezone, which the gateway passes to Docker as `TZ`.
Dynamic context states the exact daily-note filename even when the UTC date
falls on a different day.


### Consolidation intake and preservation

The memory tool, today's prompt note, and consolidation share a `24,000`
character daily-file cap. Notes within the cap are read completely, including
prose and entries after the sixth bullet. Oversized externally written notes
retain their beginning and tail with a visible middle-truncation marker.
Consolidation selects recent source notes within a separate `24,000` character
input budget; older source files remain on disk.

Model cleanup receives the existing memory document and replaces managed bullets
under Facts, Decisions, and Patterns (heading case is ignored). Other headings,
free text, and fenced examples are preserved verbatim; template placeholder
lines are dropped once a section holds bullets and a single placeholder remains
while it is empty. If the result exceeds the `12,000` character durable-file
budget, deterministic consolidation is used instead of trimming operator
content. Its digest gives every selected day a fair share of the remaining
budget, so one large day is truncated at both ends rather than evicting smaller
days; when even a shared budget is too small, the oldest days are dropped first.
Source daily files are never rewritten by consolidation.

### Dream journal

When consolidation changes an agent's `MEMORY.md`, it appends a human-readable
entry to that workspace's `dreams/YYYY-MM-DD.md`. This applies to scheduled,
startup catch-up, and `/dream now` runs, as well as deterministic consolidation.
The directory is created on the first memory change; no workspace reset is
needed. The filename uses the same `USER.md` timezone as daily notes, and each
entry has a UTC timestamp.

Entries name the cleanup method (model, deterministic, or deterministic fallback),
link the daily notes reviewed, and quote lines added to and removed from durable
memory. Source links describe the notes considered, not a guarantee that every
note was retained. Unchanged runs, locked files, and discarded stale rewrites
produce no entry. Multiple changes on the same day append to the same file.

Dream journals are history for human review, not current memory: they are not
automatically injected into prompts or indexed for semantic recall. They can
contain superseded facts removed from `MEMORY.md`; deleting a memory item does
not erase its journal history. A journal write failure is logged and does not
undo a successful memory update. Journal entries use the existing consolidation
output and require no extra model call.

New journal files are owner-readable/writable (`0600`). Symlinked journal
directories, symlinked files, hard links, and non-regular file targets are
rejected to prevent workspace entries from redirecting host appends. As with
memory updates, the workspace lock coordinates runtime writers, not external
editors; journal history is a separate write from the memory commit and can be
missing after an I/O failure or a gateway crash between those writes.

## Person and group memory views

Open **Memory** in the console sidebar (`/admin/memory`) to inspect what Hy
remembers for a relationship. **People** lists direct conversation audiences;
**Groups** lists group and channel audiences, preserving thread/topic keys;
**Sessions** lists audiences whose relationship type cannot be determined.
Labels use stored peer IDs, not names guessed from message text. Search covers
loaded relationships; **Load more relationships** includes older entries.

The view groups current and retired session instances by agent and their stored
`main_session_key` (falling back to `session_key`, then the instance ID). It
shows semantic memories with confidence and source session/message IDs,
conversation summaries, source session keys, and the existing canonical
continuity window and summary. Memories and session sources are paginated, and
inspection does not increase recall access counters. Deleted semantic rows are
excluded. This view does not synthesize a profile or change memory retrieval.

The audience key is distinct from semantic `scope` (a category such as `fact`
or `episodic`). Semantic recall stays within a session instance; canonical
continuity uses the stored audience key. Explicitly linked DM identities appear
together only where persisted routing already joined them. Changing identity
link configuration does not retroactively regroup stored audiences in this view.
`MEMORY.md` and daily workspace notes are shared by an agent's sessions and are
not private person/group stores; their contents are not attributed to a
relationship. External memory plugins and cloud stores are not included.

### Access and failure boundaries

`GET /api/admin/memory/relationships` lists audiences; add `agentId` and
`audienceKey` to inspect one. `offset`, `sessionOffset`, and `memoryOffset` are
nonnegative integer pagination offsets. Each page contains at most 50 rows;
responses include the next offset or `null`. Detail returns 404 for an unknown
agent/audience pair and 400 for incomplete or malformed selectors.

This is an operator inventory protected by `admin.sessions.read`, with the same
installation-wide trust as session inspection. It is not a participant-facing
endpoint or a grant to recall another relationship's memory. Cross-agent and
cross-audience content must stay excluded from detail queries. No mutation
method is supported; malformed audience keys remain unclassified rather than
being labelled private. The existing workspace-sharing boundary still applies.
