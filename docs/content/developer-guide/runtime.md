---
title: Runtime Internals
description: Sandboxing, configuration, diagnostics, audit paths, and operational behavior inside the HybridClaw runtime.
sidebar_position: 3
---

# Runtime Internals

## Channel Target and Lifecycle Dispatch

`src/channels/channel-descriptors.ts` collects each channel's descriptor. Its
matcher classifies concrete destinations for session resets, proactive delivery,
scheduled delivery descriptions, and admin statistics. Kind names and aliases
used by skill configuration are resolved separately by `channel-registry.ts`;
a kind such as `signal` is not a delivery destination.

The same table drives gateway channel startup, config refresh, plugin availability
refresh, and shutdown. Channel gateway handlers and senders live beside their
transport. Descriptors load those handlers on demand so classifying a destination
does not load an optional SDK. Voice keeps its serialized refresh and drain
handling in the gateway.

Proactive delivery validates the target before queuing outside active hours.
Signal phone, UUID, and group targets are supported. Teams and Voice targets can
be classified for session resets and statistics, but their descriptors declare
`supportsProactive: false`, so proactive sends are rejected. Only `tui` uses the
local pull queue. `GET /api/proactive/pull` leases messages for 60 seconds and
returns `claimToken` with the batch. After handling it, clients send
`POST /api/proactive/pull` with `{ channelId, claimToken, ids }`. Only matching
claims are acknowledged; expired, unacknowledged deliveries can be retried after
reconnect or restart. An acknowledgement lost in transit can cause redelivery.
Update gateway and TUI together; custom pull clients must acknowledge batches.
Unsupported destinations fail
instead of falling through to that queue. Sender failures remain failures and
never create a local delivery row.

Admin statistics returns `channelKind` for each destination, or `null` when the
gateway cannot classify it. The console groups these rows by the supplied kind
and displays unknown destinations individually.

Background proactive queue flushes do not overlap within one gateway process; a
pending send keeps ownership until it succeeds or fails. A process crash after
sending but before deleting a row can still cause redelivery.

## Container Runtime Image

HybridClaw runtime commands (`gateway`, `tui`, `onboarding`) use a local Docker
image matching `container.image` (default: `hybridclaw-agent`) when sandbox mode
is `container`. In `host` sandbox mode they run the packaged agent runtime
directly instead.

When the image is missing, startup logic in `src/infra/container-setup.ts` does:

1. For installed packages, pull a remote image. For the default image it tries
   Docker Hub `v<app-version>`, then `latest`.
2. For source checkouts, build a local image with `npm run build:container`.

During automatic builds, interactive terminals show the active BuildKit stage,
step number, Dockerfile instruction, cached step count and elapsed time.
Step numbers are relative to each stage. Stages can run in parallel. When
step information is unavailable the timer continues with a generic label.

Release-built images carry an OCI version label, and
`hybridclaw gateway status` uses that metadata plus the image id to report
which container image is currently active.

If Docker is not installed or not on `PATH`, container-mode startup fails fast.
Install Docker or switch to `container.sandboxMode=host` to run without it.

Maintainer overrides:

- `HYBRIDCLAW_CONTAINER_PULL_IMAGE=<registry/image:tag>` forces a specific pull
  target
- `HYBRIDCLAW_CONTAINER_REBUILD=if-stale|always|never` adjusts rebuild policy
- `HYBRIDCLAW_CONTAINER_IMAGE=<name[:tag]> npm run build:container` builds and
  tags a custom image
- `HYBRIDCLAW_NO_SPINNER=1` forces the plain (non-animated) image-setup output
  even on an interactive terminal

The agent image builds from the repository root, and
`container/Dockerfile.dockerignore` limits its context to the files the
Dockerfile copies, so local secrets and artifacts stay out of published images.

Published images export with `rewrite-timestamp=true` under a fixed
`SOURCE_DATE_EPOCH`, so a step that reruns still yields byte-identical filesystem
layers when its content is unchanged. Registry-backed build caches avoid
repeating unchanged work, while each build emits fresh image metadata and
attestations for its commit. Without timestamp normalization, differing file
mtimes alone gave every layer a fresh digest and each upgrade re-downloaded the
whole image rather than a delta.

Published images also include the built `/chat`, `/apps`, and `/agents`
browser assets so the embedded web surfaces work from release images instead
of source checkouts only.

The gateway image installs the esbuild gateway bundle and its plugin SDK chunks
under `dist/`. Docker startup, the shell CLI, the package bin, and the embedded
terminal all use `dist/cli.js`. Both gateway and agent bundles inline the
private `@hybridclaw/contracts` and `@hybridclaw/shared` workspace packages
(`packages/contracts`, the wire types, below `packages/shared`, the logic that
uses them); the image does not ship those packages or plain gateway `tsc`
output. Source builds, npm
packages, and desktop packages also run the gateway bundle at `dist/cli.js`;
the build rolls the plugin SDK's declarations, shared types included, into
the one file `dist/plugin-sdk.d.ts` beside it. A rebuild
keeps earlier content-hashed chunks so a gateway already running from the
checkout can still load its own lazily; `npm run clean` removes them, and
`prepack` cleans before packaging.
`tests/gateway-bundle-runtime.integration.test.ts` builds an isolated image
layout and checks gateway startup, CLI loading, plugin SDK identity, and the
embedded terminal when node-pty is available, without requiring Docker.

## Sandbox Modes

HybridClaw can execute agent turns in two modes:

- `container` is the default. It runs the agent inside Docker with a read-only
  rootfs, dropped capabilities, `no-new-privileges`, PID limits, and tunable
  `container.memory`, `container.memorySwap`, `container.cpus`, and
  `container.network`.
- `host` runs the bundled `container/dist/` runtime directly. Use it when
  HybridClaw itself is already running inside a container and Docker-in-Docker
  is undesirable.
- Set `container.sandboxMode` in `~/.hybridclaw/config.json` to pin a mode, or
  override a single launch with
  `hybridclaw gateway start --sandbox=container|host` or
  `hybridclaw gateway restart --sandbox=container|host`.
- If HybridClaw detects it is already inside a container and the setting is not
  explicitly pinned, it auto-selects `host`.
- `hybridclaw gateway status` and `!claw status` surface the active sandbox
  mode; in container mode they also show the configured image name, resolved
  version, short image id, and session count.

Dream consolidation always runs semantic-memory decay. Model cleanup runs only
when a workspace's `MEMORY.md`, selected daily-note content, or consolidation
language differs from its last completed cleanup. A `.memory-cleanup.sha256`
fingerprint in the host-mounted workspace survives gateway and worker restarts;
it records the resulting memory content so dream's own rewrite does not trigger
another cleanup. The first run without a fingerprint establishes this baseline.
Daily notes are preserved. Failed model calls use deterministic consolidation.

Private tool-history replay preserves short, nonliteral Python sorting
callbacks such as `key=ranker.get` and `key=lambda item: item.score`. Public
logs and exports keep strict credential masking; quoted key values, URL
credentials and structured authentication fields remain redacted in replay.

## Session storage isolation

Gateway IPC and audit directories use `~` followed by the SHA-256 digest of the
JSON-encoded session ID. Punctuation, whitespace and case remain distinct, including
on case-insensitive filesystems. Agent workspaces and session IDs do not change.

IPC directories are recreated as needed. A legacy audit directory (name
without the leading `~`) moves to the hashed name the first time its session is
read or written, if every record in it names that exact session. A legacy log
that is damaged or holds records of another session stays where it is, and the
session starts a new chain in the hashed directory; recover such logs
separately.

Scheduler jobs have at most one pending run per gateway process. Retry and
recurrence timers exclude active jobs until their execution settles, then rearm
using the saved schedule and outcome. This in-process guard does not claim jobs
across multiple gateways.

Worker reply files are checked for valid response shapes before gateway use.
Malformed replies become errors without applying their side effects. Tool replay
history uses the shared exchange validator; valid structure grants no authority.

Audit appends separate an unterminated tail from the next record without
removing bytes. A damaged fragment remains visible to chain verification; a
new acknowledged record is never merged into that fragment.

## Emergency read-only mode

Run these commands as the gateway's local operator, using the same runtime
home (`HYBRIDCLAW_DATA_DIR`, default `~/.hybridclaw`). No chat command,
approval reply, agent token or remote admin route changes this switch.

```sh
hybridclaw gateway read-only on
hybridclaw gateway read-only status
# After inspecting pending approvals, scheduled jobs and queued deliveries
hybridclaw gateway read-only off
```

The mode persists in `dispatch/read-only` across restarts. A new installation
starts with `off`. Missing or unreadable state inside the control directory,
or any value other than the exact string `off`, blocks writes. Protect this
directory with the same care as the gateway's credentials. Only the local
CLI should replace the file. Keep the directory itself in place and out of
writable mounts. A worker sees the directory through a read-only Docker bind
or the host runner's environment. Deploy the matching worker image with the
gateway. Old workers lack this live check.

Workers use the dry-run test for each tool before trust and approval overrides
and repeat it after delays and hooks. Only green calls without write intent
can proceed, including local file reads. The gateway also refuses plugin tools
and plugin commands (their effects are opaque), mutating HTTP proxy requests,
mixed-effect worker callbacks (even for their read subcommands),
scheduled execution and result delivery, and proactive dispatch. Queued
proactive rows wait for resume. Scheduled attempts can fail and remain subject
to the scheduler's retry policy. Check them before lifting the stop.
Ordinary chat history, accounting, audit records and replies continue.
The enterprise transactions plugin separately checks the switch before
adapter writes, including voids. Its invoice-specific limits and period checks
do not apply to other tools.

The switch cannot recall requests past their last check or stop processes
already running. It relies on the existing tool classifier and honest HTTP
read semantics. It cannot contain a compromised host, arbitrary code running
as the gateway user (including host-mode shells and installed plugins),
independent services, external clients or other gateway homes. Use Docker
isolation, revoke downstream credentials or stop affected services when
stronger containment is needed.

## Worker State

Each worker turn checkpoints model-call metadata before a request starts and
after a response or error: requested provider/model, helper task, duration,
reported tokens and any reported charge. Aggregate counters include primary
and helper calls; pricing projects primary calls separately and records helpers
at their own model's price. Recovery retains unfinished calls as unknown usage.
These records contain no prompts, credentials, reasoning or response text.
Request scopes close when their work finishes, so late callbacks cannot amend a
completed turn or the next request. Workers reconstruct this state from the
gateway-owned turn checkpoint after replacement.

Explicit execution bounds belong to the gateway request, not a worker's uptime.
The absolute `executionDeadlineAtMs` travels in every `ContainerInput`, including
replacements, nested delegates, queued children and the parent's continuation.
Retries keep that bound. Each new request replaces the worker's model context,
so a prior request's deadline cannot leak into a later turn. Workers append
remaining-time notes to model history without rewriting prior context; checkpoints
refuse new model/tool calls after expiry and retain completed artifacts and usage.
The gateway owns cancellation; worker checkpoints do not interrupt running tools.

Reviewed browser orders keep their approval fingerprint and review marker in the
existing pending-approval store. Replacement workers must reread the checkout
before using a consent. If the browser session is lost or the order details
cannot be verified, the approval does not fall back to an unchecked click.

Daily-memory capacity rejections persist as note-revision and payload hashes in
`memory-capacity-<path hash>.json` in the session state directory. Replacement
workers block the same rejected mutation against unchanged content. A changed
note revision invalidates the recorded rejections on the next capacity failure;
retry history never contains raw note or payload text. Unreadable records fail
closed, leaving the daily note untouched.

Whether a reply may carry MCP App artifacts (`mcpApps`, see MCP Apps below) is
set by each request, so a replacement worker has nothing to restore.

Cooperative file locks persist a unique owner entry beside the locked file.
Ownership is limited to one boot and PID namespace; [file-write transactions](#agent-tool-and-runtime-internals)
describe confirmed-death recovery and unknown-owner handling.

Nebius tool-call reasoning travels unchanged in private tool history, bound to
its originating provider and model. Gateway validation and worker checkpoints
preserve it across worker replacement; model/provider changes discard it.
The context estimator counts these bytes, and they never become visible answers.

Native Responses reasoning items travel with assistant tool-call history for
OpenAI and OpenAI Codex workers, including after worker replacement. Both
encrypted items and compatible providers' plaintext reasoning items are replayed
as provider metadata; they do not become the assistant's visible answer. Other
providers discard this foreign metadata before preparing their requests.

The fetched-code guard refuses unreadable or invalid saved history. Downloads
and recognized data-derived outputs share durable session provenance. Downloads
are refused if their history cannot be persisted; that worker retains the failure
for the session instead of allowing later downloads without durable tracking.

Local output-limit recovery remembers exhaustion for the current turn only.
Remaining requests use reasoning effort `none`, allowing supported local
backends to finish without consuming another thinking budget. The output cap
and bounded recovery count stay unchanged; a new turn restores its requested
effort. Default local turns also switch after 8,192 cumulative completion tokens
across primary requests, using API usage when available and estimates otherwise.
This preserves initial reasoning instead of disabling it from the start. Explicit
effort bypasses this cumulative allowance; truncation recovery still applies.
Backend generation admission and per-call limits stay unchanged. The allowance
resets on a new turn, never on successful tools, and is not a wall-clock deadline.
Cross-channel recall keeps the caller-selected turns in full, with
quoted content attributed to its original speaker; normal context budgeting
controls their size without silently dropping conditions or action receipts.

Shell argv redirection roles are parser-local metadata keyed by the parsed
arrays. Explicit slices and command-prefix extraction retain them within an
inspection; each tool call rebuilds them from its original command. Workers
neither persist these facts nor transfer them in serialized argv.

Workers remember hashes of consumed authenticated follow-up inputs and reject
replays for the lifetime of their stdin secret. These hashes stay in memory:
a replacement worker receives a fresh secret, so old envelopes cannot verify.
Repeating a user message with a new gateway request ID remains a new turn.

Host workers keep managed state in their owning agent's workspace, or the scope's
workspace for scoped chats. An execution workspace override changes tool paths
and the shell's working directory without moving bootstrap files, approval
stores, session state, visual snapshots or spilled tool results into task output.
The host runner sets `HYBRIDCLAW_AGENT_STATE_ROOT` to that owner directory;
Docker workers continue to use their mounted workspace for both purposes.
Transcript and compaction archive references use absolute paths when their files
live outside the execution workspace, so the read tool can still resolve them.

File-tool relative paths always start at the execution workspace, independently
of the persistent shell's current directory. Every path component is preserved:
with display root `/app`, `app/config.txt` means `/app/app/config.txt`, while
`config.txt` means `/app/config.txt`. Only absolute display paths are aliases.
Host and task-sandbox file tools follow the same rule, including when a child
directory has the same name as the display root. Traversal fences and checked
replacement requirements still apply.

HTTP artifact read aliases (`/workspace/.http-artifacts/<filename>`) resolve
against the worker state root, independently of its execution directory. Reads,
vision analysis and attachment validation use the same resolver. The alias
rejects traversal, links and roots outside the existing allowlist; it grants no
write access and never searches another state directory or project cache.

Visual reads retain content-addressed snapshots in the owning state directory.
When the primary model cannot receive pixels, dispatch offers the existing
`vision_analyze` tool a durable `snapshot` reference. For a standalone image, its full `id` is sufficient.
For a PDF, include the original `pages` array and select one original `page` per call. The helper uses
the configured vision policy and requires visual-data delivery permission.
It validates snapshot ownership, selection, integrity and the existing image
size limit. When a vision response reaches its output limit, the tool reports
a failure. Any visible observations returned before the cutoff appear in
`partial_analysis` with `incomplete: true`.

Temporary render files can be removed before analysis, and a
replacement worker can use the same reference. Missing or changed evidence
requires reading the original file again.

For isolated host evaluations, an operator can set
`HYBRIDCLAW_EVAL_WORKSPACE_ROOT` to an existing absolute task directory. Only
OpenAI-compatible requests with an explicit eval profile use it. The directory
must be separate from the agent workspace, including through symlinks. HTTP
clients cannot select this path. The agent retains its default bootstrap and
skills, and the execution workspace fence remains enabled. Changing this setting
requires a new eval session; it is not a way to alter an active worker's roots.

Message inserts require their session to exist in the same database statement.
A late write after session deletion fails instead of recreating orphaned history.
Each message and its session counter commit together. Stored turns also commit
the user, steering and assistant messages with their semantic memory atomically.

### Worker lifecycle ownership

Both sandbox modes share one pool, capacity and request implementation
(`src/infra/worker-runner.ts`), which uses `WorkerLifecycle` for spare/session
ownership and request leases. `container-runner.ts` and `host-runner.ts` only
define how a worker starts, stops, reports memory and sees host URLs; the env
both modes give a worker is built once in `src/infra/worker-env.ts`. Stop and
exit are terminal for reuse; a late readiness marker or request finalizer
cannot revive a stopped process or release a newer request.

`AGENT_LIFECYCLE` in `packages/contracts/src/agent-io.ts` defines the stderr
signals for readiness, request start and shutdown. Shutdown puts the worker
in `retiring`. It gets no further turns, but a gateway stop still signals it.
None of these observations authorizes a retry. The worker unlinks `input.json`
when it takes a follow-up. Only after the worker exits and the gateway
successfully withdraws the unread file can it send that turn once to a fresh
worker. A gateway stop, cancellation or timeout prevents that retry.

Host workers that ignore SIGTERM for 10 seconds get SIGKILL, the grace
`docker stop` gives containers. A
warm-pool refill from a turn still running at stop-all is dropped. These are
gateway process handles, not durable session state. A warm spare is claimed, and a
session's own worker reused, only while the env it was spawned with (the
shared worker env and, in host mode, the stored runtime env) still matches what
a new spawn for that request and its runtime scope would get; otherwise the
turn stops it and starts a new worker. Gateway runtime token,
web-search configuration or stored runtime env changes invalidate worker reuse
on the next turn in both modes, so process-cached credentials and env are
refreshed. An interrupted turn stops its worker and removes it from the pool
at once; the next turn starts a new worker. When the pool is full, a turn
waits up to 15 seconds for a worker to free up (5 minutes for a background
run) before it fails as busy, in both modes. The wait never outlasts the
turn's own deadline: a turn whose deadline passes while it waits ends with the
same deadline error as a turn the gateway stops at its deadline, and no worker
is started for it.

### Mobile feed history

The gateway builds recent coverage from saved stories in the feed's scheduled
and on-demand chats. A scheduled story needs a saved work receipt for that
message. An on-demand story needs the requesting user's turn. Both lookups
require the same feed, agent, owner, and scope. Empty editions and malformed
stories add no coverage.

Each edition receives up to 24 distinct recent titles with topics and short
summaries. The feed prompts use this history and recent interests to choose a
topic before web research. The gateway omits the `edit`, `write`, and `delete`
file tools in these chats. Existing `daily/written.md` files can still be read.

### Interrupted Turns

Before worker dispatch, the gateway commits the user message and an unfinished
assistant placeholder to SQLite. Chat history exposes the pending user message.
History and device reply lookups exclude the placeholder by its checkpoint ID,
so a reconnect can keep waiting for the answer. Normal completion replaces the
provisional rows and removes the pending marker in one transaction. After a
gateway restart, the next turn recovers that session's checkpoint before
building model context. Polling history cannot trigger recovery or replay tools.

Workers write `turn-checkpoint.json` in the protected session state directory
under `.hybridclaw-runtime/sessions/<session-key>/`. The checkpoint records model
tool requests before execution, execution starts before invoking tools, and each
completed result immediately, including individual results in concurrent batches.
Large completed results retain a bounded excerpt and their durable full-result path,
so recovery preserves evidence without restoring oversized model context.
The last complete assistant message is retained too. Once a run has proposed tools,
a killed worker's replacement returns its evidence for the same run ID without
calling the model or tools. Runs with no proposed tools remain safe to retry.
A new run starts a fresh checkpoint; recovered exchanges are conversation context,
never executable instructions or approval grants.

Available per-attempt usage counters are saved alongside this evidence: reported
API tokens and cache usage remain separate from token estimates. Shutdown replies
and gateway crash recovery preserve these snapshots, including available timing
samples. An authoritative IPC reply's own usage takes precedence over a checkpoint.
A provider fallback starts fresh counters because the gateway records attempts
separately. Charges for calls without a reported response remain unknown.

The shared journal validates call identities, unique starts, matching immutable
results, and completion of an exchange before another exchange begins. Identical
result acknowledgements from batch assembly are idempotent; conflicting results
are refused. Denials and rejections may record a terminal receipt without a start,
but that receipt prevents later execution of the call. Failed writes leave the
writer's last persisted state intact. A recovered journal instance accepts no
further writes or starts. Usage snapshots are optional in the version 1 journal.
Version 1 snapshots written before v0.44 did not record retry counts. Recovery
uses zero for those missing counts. Current worker replies include the counter.

A started call without a saved result has an **unknown outcome**: its side effects
may already have occurred. Recovery marks it explicitly and asks for external-state
verification before retrying. A proposed call that never started is marked **not
executed**. Recovery after interruption never applies queued gateway side effects;
authoritative error replies retain their results and queued effects. Missing or
corrupt journals retain the gateway's uncertainty placeholder;
unreadable journals refuse worker replay. Recovery readers reject links and enforce
the configured IPC output size limit. These atomic checkpoints cover abrupt process
termination, not power-loss durability or exactly-once execution of external APIs.

Risk boundary: checkpoint persistence must succeed before a tool starts. A crash
between an external effect and its result checkpoint cannot prove success or failure,
so recovery must never automatically repeat that call. The protected state remains
subject to the existing approval-state guard; it confers no execution authority.


Recovery returns typed evidence with a per-call `result_recorded`,
`outcome_unknown`, or `not_executed` outcome, or a refusal reason (`missing`,
`run_mismatch`, `unreadable`). Executable approvals, approval replies, and queued
side effects are excluded from recovered evidence. An interruption wins over a
late success reply. The output carries a recovery marker even when no tool-start
progress or execution record survived.

Background delegation in web chat keeps one updating progress message per batch
in the parent conversation. Its status names each task and current tool, and its
expandable activity trace retains tool argument/result previews and durations after
completion or a page reload. Credential previews use the existing redactor.
Progress sends a metadata-only `chat-updated` event on the owning operator's
notification stream; it creates neither unread alerts nor phone pushes. The
console defers history refresh while the parent's response is streaming, and
refreshes after reconnecting. Failed jobs and gateway restart recovery mark the
progress message interrupted without discarding the recorded calls. Waiting
delegates forward child tool events into the parent's current stream, including
nested calls, with call IDs scoped to each child. Both paths honor the session's
tool visibility setting; released or aborted requests receive no further events.

Risk boundary: progress is display history, never execution or approval state.
It cannot recreate a deleted or reset parent session. A display failure must not
fail or retry delegated work. Delegation guidance prefers direct execution for
ordinary requests, including multi-step research; background mode is reserved
for user-requested background work or later results.

Retry audit:
- Whole-run model routing and delegation retries use the shared retry guard.
  Recovery markers, tool history, executions, approvals, or queued effects stop
  retries, provider fallback, and ladder escalation.
- Host and container exceptions after dispatch use the same evidence reader as
  lost IPC replies. Missing or mismatched journals refuse retries.
- Worker native-media retries also use the shared guard. Ordinary model-request,
  context-window, and empty-response retries continue the existing conversation;
  they do not dispatch an earlier tool call again. Replacement workers return
  same-run journal evidence before entering that loop.
- OpenAI-compatible provider fallback only generates model responses; client tools
  execute outside the gateway. Streaming fallback stops once bytes are emitted.

Gateway finalization stores a receipt keyed by session and run ID in SQLite's
existing key/value store. Replacing provisional rows, clearing the pending marker,
and recording the final message IDs commit together. A storage or receipt failure
rolls all three back. Repeating finalization, including after restart or recovery,
returns those IDs without adding messages, canonical-memory entries, or transcript
entries; a wrong run cannot finalize another pending turn. Receipts persist with
session runtime state. Canonical-memory and transcript file appends remain
best-effort after the SQLite commit: a crash there can omit a file append, but
repeating finalization does not duplicate it. This is not exactly-once delivery
of external side effects or file appends.

Large tool results live in `.tool-results/` in the owning state workspace.
Their file paths travel with bounded model excerpts, so a replacement worker
can read or search the complete text without restoring it into model context.
Checkpoints retain which completed calls use these files, so gateway recovery
restores their full audit and transcript evidence while replay stays bounded.
Saved filenames include a bounded call-ID label and the result digest. Repeated
IDs retain each distinct outcome; restoration verifies the recorded bytes and leaves an
explicit reference if the file changed. Identity metadata is internal and is
removed before model requests. Unbound references remain available for direct
reads; gateway restoration never guesses which saved outcome they meant.

The shell/network-denial replan budget uses the current request's tool execution records.
It grants one replan per request, not per session; it does not persist across
requests or authorize execution after worker replacement.

Trusted dispatches can set `toolCallLimits`, a map from exact tool names to
maximum execution attempts. The worker reserves each attempt synchronously
before execution and persists counts under its protected session state directory
in `tool-call-limits-<run-key>.json`. Replacement workers with the same run ID
inherit those counts; a new run receives its own budget. Missing or corrupt
state during execution fails closed. Limits do not grant tool access or approval,
and failed attempts still consume budget.

Session approval grants are written through to
`.hybridclaw-runtime/sessions/<session-key>/approval-session-trust.json`.
A replacement worker reloads them; switching sessions clears the prior session's
grants. These files use the existing pinned approval-state protections.


Rejected `write` preconditions persist canonical file paths in
`.hybridclaw-runtime/sessions/<session-key>/file-write-conflicts.json`.
While the conflict is active, non-green or write-intent
Bash calls and deletion of that file or its parent require one-time approval,
including in full-auto and evaluation sessions. This deliberately fences opaque
scripts as well as direct redirects; unrelated shell mutations may also pause.
Read-only diagnostics, including an `echo` fallback after a read-only command,
and writing a separate deliverable remain available. File redirections and
opaque script execution still require approval while a conflict is unresolved.
In full-auto, the first fenced call is refused without creating a pending prompt,
and the model gets one chance to continue with permitted work. The refused call
never runs. Repeating a fenced mutation follows the normal one-time approval path;
`auto` and `ask` still prompt on the first fenced call.
The failed write immediately reports recovery diagnostics from the same store
used by subsequent approval decisions. They list the unresolved paths; writing a separate file leaves
the script-execution restriction in place. A checked mutation resolves only its
own path. The gateway binds delegated workers to their root worker's conflict
store through authenticated input. Parents, children and siblings reload that
store before each decision; unrelated conversations retain separate stores.
Shared updates use the existing cooperative file lock, preserving concurrent
additions and resolutions. Lock recovery follows the ownership checks for
[file-write transactions](#agent-tool-and-runtime-internals); unidentified locks fail closed.
Replacement workers reload the conflicts. Corrupt or unreadable guard
state and persistence errors fail closed; these records contain paths, never file contents.
The existing pinned approval-state rules protect this directory.

An automatic checked `write` or `edit` to a conflicted file also receives an
independent preservation review from the active primary model. It compares the
user request with the current and proposed text. An edit supplies the matching
span. A revision-only replacement reads a snapshot matching its SHA-256 hash.
The reviewer receives the workspace-relative target and verified aliases,
including an absolute deployment path when the request already names it. A
matching path identifies the file. The reviewer still checks whether the user
requested this change to its content.

File tools resolve paths in their execution filesystem. Host tools honor configured
mounts and allowed roots. Task-container tools use the task workspace. Search
results use relative names inside the workspace and absolute names for allowed
external files. A glob and its parallel execution check use the same search root.
Requested updates can proceed, while unrelated new deliverables use a separate
path. Invalid, truncated or unavailable verdicts refuse the mutation and leave
the fence intact. New files do not receive this additional review. The check adds
latency and model usage; it is a semantic veto, not permission or a guarantee
against adversarial content. Byte checks, path restrictions and approvals still
apply, and an exact one-time human approval retains its normal authority.

Delegated reviews use the controller’s complete root request after approval
replay, including verified steering already shown to the model. Model-authored
task text and lineage fields cannot replace it. The controller authenticates this
context with the per-worker IPC secret in a separate MAC domain; both executors
bind receipts to the exact live worker, request and root conflict owner. Waiting
callbacks verify the receipt before starting a child; queued outputs lose their
receipt and receive verified context before leaving the executor. Invalid queued
context reports an error and starts no child. Completion, failure and worker
replacement revoke the live binding. This also covers scheduled workers outside
the chat request registry. Missing delegated root intent
refuses the protected change. The root text receives the same confidential
redaction as the task messages, follows waiting and queued children, and is
replaced on each authenticated worker input. Ambiguous live conversation owners fail closed.
Review verdicts are not stored consent and cannot clear a conflict; only a
successful checked mutation resolves its path.

File-delivery guidance asks the agent to parse structured data and check the
requested structure after its final edit. This read-only QA is part of completing
the requested deliverable; optional builds, tests and generated-code execution
still require a request. This is model guidance, not automatic format enforcement
by the text-editing tools, and existing command permissions continue to apply.

### Auxiliary Model Routing

Model discovery retries on the next lookup if its initial request fails. An
empty error fallback is not cached as a successful catalog, so a temporary
startup outage does not hide model capabilities for the catalog's cache lifetime.
Concurrent lookups share one request; populated catalogs keep their existing
stale-cache and background-refresh behavior.

Browser vision and auxiliary tools share one model context and task-policy store
in `container/src/model-context.ts`. Each request rebuilds it from `ContainerInput`,
including the provider method, model behavior, and local-model parsing settings.
Tool calls capture routing and header snapshots before calling auxiliary models.
Disabled auxiliary tasks carry an explicit denial through worker IPC. Their
calls stop before provider fallback or network access; primary conversation
routing remains a separate setting.
This state lives in worker memory and is rebuilt when a worker is replaced.

### Browser Live Frames

After successful page-changing calls, local browsers and gateway browsers
with live frames (mac-cua) attach `browser: { url, title, frame }` to the tool
finish event in the chat stream.
Clients can retrieve `frame` through `/api/artifact`; it names a small viewport
JPEG in the workspace. The frame directory retains the latest 24 images.
Reported URLs include origin and path, with queries and fragments omitted.
Set `BROWSER_LIVE_FRAMES=false` in the worker environment to disable frames.

Secret typing pauses frames until the page URL changes. Page identity,
snapshot refs, and this pause live in worker memory; they are lost on worker
replacement, including when a gateway-owned browser window survives. Refresh
the snapshot before using element refs after a restart. Checkout actions require
one-time approval in every mode; see [Browser checkout](./approvals.md#action-reference).

A take-over (`browser_take_over`) lives in gateway memory and in the waiting
tool call. The worker restores its viewport when the take-over ends; a worker
replaced mid-take-over loses it, and the gateway drops it after 10 minutes, or
3 minutes after the phone closed the browser without handing it back.

### Shell Execution

Static shell inspection consumes recognized wrapper-option values before
classifying the executable, including separated and attached values and short
option clusters. A path such as `./env` remains an executable path. Modes that
change arguments or directories stay unresolved instead of being guessed.
When an unresolved wrapper receives fetched input or feeds an interpreter,
execution requires explicit approval. This can also pause a data pipeline whose
wrapper cannot be interpreted; known data-only consumers keep their ordinary
policy decisions.

Explicit pip `--target`/`-t` destinations participate in the workspace fence,
including `python -m pip` and supported command wrappers. Redirecting logs into
scratch space does not hide an outside destination. Package and requirement
inputs are not treated as install destinations. This is static argument
inspection, not a sandbox for installation hooks or configuration-driven writes.

Tar inspection separates extraction directories from archive inputs, and archive
output files from source directories. Short, long and traditional option forms
retain write intent when logs are redirected or discarded. Recognized listing
and stdout modes do not turn archive inputs into write destinations. Unknown
options, external file lists, hooks and unspecified archive destinations remain
unresolved for the existing fallback. Archive contents, symlinks and environment
options are not inspected here.

In-place sed edits include their input operands and backup names in write-target
inspection. Bare `sed` retains GNU and BSD interpretations of `-i`; `gsed` uses
GNU's convention. Ambiguous BSD expressions that also name outside files under
GNU can therefore require approval. An attached backup suffix avoids this
argument ambiguity. Script-file inputs are distinct from edited files, but
script contents and symlink effects are not inspected. Computed write names
also participate in protected-path checks, including backups and nested calls.
Backup-name expansion substitutes filenames literally and has a 64 KiB
inspection budget per interpretation; larger batches fail before execution.

Inline Python data operations use a bounded, non-executing AST recognizer instead
of treating their filenames as shell executables. The supported subset reads
literal files or stdin, parses JSON and performs ordinary data transformations.
BeautifulSoup reads support literal installed HTML builders (`html.parser`,
`lxml`, `html5lib`) and read-only tree
operations. Read-only `re` matching and string replacements can inspect extracted
text; callbacks and reflection remain unrecognized. Quoted literal Python stdin
programs use the same bounded inspection as `-c`; expanded or unsupported heredocs
retain their existing classification.
Read operands retain canonical protected-path checks, including scratch files. Pillow
image open, thumbnail, size and save operations support literal workspace paths;
their write intent and pinned-path checks remain active, including in commands
that also contact HTTP endpoints. Possible output paths derived from fetched
inputs are recorded before the decision, so later execution still requires
provenance review after a worker replacement. Other imports, callbacks,
evaluation and write modes are outside this recognized subset. Explicit
interactive/import-customizing startup options, downloaded importable code,
unknown provenance with imports or writes, unsupported syntax or parser failures retain conservative
inspection. Unsupported inline Python that can consume fetched operands or
stdin requires provenance review. This does not validate arbitrary ambient interpreter state or
import hooks and does not replace other approval and protected-path checks.
The parser accepts at most 32 KiB of source and 4,096 AST nodes, with a one-second
timeout and four parser invocations shared across nested shells per tool call.
Reading or transforming data does not remove its saved download provenance.
Python startup uses the current directory for inline, module and stdin execution,
and the resolved script directory for direct scripts. Downloaded modules in those
roots require review, including package initializers and visible namespace
imports. Isolated startup excludes these roots; inline use of `sys` beyond stdin
access, dynamic `__import__` access or importlib use conservatively requires
review when downloaded importable files exist.
Version/help options count as non-executing only before a program operand;
`-W`/`-X` values and arguments after `-c`, `-m` or a filename are not startup flags.
The same bounded parser supplies import metadata even when the data exemption is
refused. Unknown inline syntax or exhausted inspection budget cannot certify
isolated imports. Local script bodies, arbitrary copies, dynamically computed
imports and ambient hooks remain outside this static provenance analysis.

If a proposed wrapper command hides a download's destination, the fetched-code
guard records that uncertainty before execution. Later file execution requires provenance
review even after a worker restart; another session is unaffected. This can
include local files whose origin cannot be established. Unreadable guard state
or a failed provenance write stops the operation. Session reset clears these
records with the rest of the session state. A denied proposal can consequently
leave a conservative record until reset; the record does not grant permission.

Bash commands run asynchronously so tool activity heartbeats and worker signal
handlers remain responsive. The worker retains at most 4 MiB of combined stdout
and stderr; exceeding that limit cancels the command and returns partial output
with an error. Timeouts and graceful worker shutdown send SIGTERM to the command's
process group, then SIGKILL after 250 ms, including descendants that ignore
SIGTERM. Task sandboxes receive those signals inside the container rather than
only losing their local `docker exec` client.

Active command handles and process-group identities live in worker memory and
are discarded after the command finishes. Persistent shell snapshots and fresh
credential delivery follow the persistence boundaries below. Cancellation can
stop the wrapper before it saves changes made by that command to shell state.
Task commands inherit the shell's file creation mask. The shell state directory
and snapshot are private, with modes `0700` and `0600` respectively.

### Persistence Boundaries

A session's turns run in a worker: an agent container in `container` mode, an
agent process in `host` mode. Workers are disposable, and one can exit between
any two turns:

- after 5 idle minutes;
- when a change of provider, credentials, or runtime environment alters the
  worker signature (switching models within one provider does not);
- when a new worker needs a slot at `container.maxConcurrent` and the least
  recently used worker has been idle for 10 seconds;
- when a plugin releases the session after its conversation ends (a voice
  call hangs up), once the running and queued turns finish;
- on a crash or a gateway restart.

The next worker is rebuilt from `ContainerInput`, so anything a later turn
needs lives on the gateway side: gateway storage or the host-mounted
workspace. Per-session facts go in the session state dir,
`<workspace>/.hybridclaw-runtime/sessions/<sha256 of the session id>/`, which
agent archives skip and `reset yes` removes with the workspace.

| State | Lives in | When the worker exits |
| --- | --- | --- |
| Safety-rule configuration | Gateway runtime config; authenticated snapshot on every worker input | Rebuilt each turn; absent settings restore all guards |
| Conversation, session settings, usage, audit trail | Gateway SQLite and data dir | Kept |
| Agent files, memory, transcripts, artifacts | Workspace | Kept |
| Pending approvals, `yes for agent` and `yes for all` trust | Workspace `.hybridclaw/` and `approval-trust.json`, shared by the agent's sessions | Kept |
| `yes for session` trust | Worker memory | Lost; the action asks again |
| Open boost question (offer, tool call, expiry) | Session state dir `pending-boost.json` | Kept |
| Fetched paths, recognized derived outputs and unresolved download locations (fetched-code guard) | Session state dir `fetched-files.json` | Kept; unreadable state fails closed |
| Bash working directory | Session state dir | Kept |
| Bash exported variables, aliases, activated virtualenvs | Worker temp dir | Lost; the first bash result in the next worker says so |
| Previously attached media paths authorized for read | Gateway conversation metadata, passed on every input | Rebuilt; original cache files can still expire |
| PDF page snapshots | Workspace `.visual-snapshots/`, content-addressed JSON | Retained; tool history references reconstruct native PDF or images after restart |
| Original in-loop compaction messages | Session state dir `in-loop-compactions/` | Kept; replacement summaries carry the file path |
| Background processes, `/tmp` files | Worker | Lost |
| Tool no-progress history | Worker, current turn | Reset between turns/workers; the gateway execution deadline remains authoritative |
| IPC directory watcher and pending wakeup | Worker, per input wait | Closed after each wait; replacement workers scan existing files before waiting |
| Browser cookies, local storage, logins | `data/browser-profiles/` on the gateway host | Kept |
| Open pages and element refs, local browser | Worker | Lost; the next browser call starts a fresh browser |
| Open pages, plugin browsers (`managed-cloud`, `mac-cua`, ...) | Gateway | Kept |
| Page parked for 2FA, local browser | Worker | Lost; `browser_resume_interaction` fails and leaves the operator's reply unused |
| Which 2FA request a managed page is parked on | Worker memory | Lost; `browser_resume_interaction` then needs the `suspended_session_id` from the park result |
| MCP connections and scheduling declarations | Worker | Reconnected and revalidated from gateway config on the next turn; an idle warm worker connects them before its first turn |
| Web fetch and search caches, approval counters, seen hosts | Worker memory | Lost; later calls may ask again |

Exported variables stay in the worker on purpose: the shell snapshot holds the
whole environment, gateway token included, and must not be written to the
workspace. `AGENTS.md` §3.7 has the rule for adding worker state.

## Configuration Internals

HybridClaw runtime configuration is typed and validated in
`~/.hybridclaw/config.json`, which is auto-created on first run. Use
`config.example.json` as the reference. It is generated from
`DEFAULT_RUNTIME_CONFIG` plus a small overlay of example values by
`npm run generate:config-example`; `npm run lint` fails when it is stale, so
change defaults in `src/config/runtime-config.ts` and example-only values in
`scripts/generate-config-example.ts`, never the JSON file.

Core details:

- Runtime hot-reloads most settings such as model defaults, heartbeat, prompt
  hooks, and limits.
- Runtime config, credentials, and data live under `~/.hybridclaw/*` by
  default.
- `HYBRIDCLAW_DATA_DIR` can relocate that full runtime home to an absolute
  path, including `config.json`, `credentials.json`, the SQLite database,
  browser profiles, and agent workspaces.
- Startup no longer probes or migrates `./config.json` or `./data` from the
  current working directory, and only reads `./.env` to import supported
  secrets into the encrypted `~/.hybridclaw/credentials.json` store.
- Runtime secrets are encrypted at rest with a separately sourced master key:
  `HYBRIDCLAW_MASTER_KEY`, `/run/secrets/hybridclaw_master_key`, or the local
  owner-only `~/.hybridclaw/credentials.master.key` fallback.
- The encrypted secret store accepts both built-in runtime secret keys and
  named secrets created through `/secret set <NAME> <VALUE>`.
- Selected runtime config fields can use store-backed SecretRefs instead of
  plaintext values, and `tools.httpRequest.authRules[]` binds URL prefixes to
  gateway-injected secret headers for the `http_request` tool. New
  configuration should use `{ "source": "store", "id": "SECRET_NAME" }`;
  legacy Browser Use Cloud env refs are migrated to stored refs.
- Some settings still require restart, such as bind host and port.
- A default HybridAI chatbot is optional, set with `hybridai.defaultChatbotId`.
  Without one, HybridAI calls run on the model alone; RAG needs a chatbot.
- Agents are configured under `agents.defaults` and `agents.list`. Sessions bind
  to an agent, and that agent owns the workspace under
  `~/.hybridclaw/data/agents/<workspace>/workspace/`.
HybridAI streaming calls require a completion marker or finish reason. A stream
error or premature EOF fails the call even if text deltas were already shown.

- `hybridai.maxTokens` sets the default completion budget per model call.
- Trust-model acceptance is persisted under `security.*` and enforced before
  runtime start. In non-interactive shells, `HYBRIDCLAW_ACCEPT_TRUST=true` can
  persist acceptance automatically before credential validation runs.
- `ops.webApiToken` (and the `WEB_API_TOKEN` env var) gate the built-in
  `/chat`, `/apps`, `/agents`, `/admin`, and admin API surfaces when set.
  Treat this bearer token as an operator master token: admin API calls
  authenticated with it are not narrowed by session-scoped admin action claims.
  Session claims such as `secret.overwrite` and `secret.unset` apply to
  browser/session-authenticated admin requests.
- `ops.gatewayBaseUrl` plus `ops.gatewayApiToken` let local clients such as the
  TUI, eval runner, and gateway command client target a different
  already-running HybridClaw gateway.
- `HEALTH_HOST` can override the health server bind address without rewriting
  runtime config, which is useful in containerized or proxied deployments.
- `mcpServers.*.env` and `mcpServers.*.headers` are persisted in
  `~/.hybridclaw/config.json` exactly as configured today. Treat them as
  plaintext secrets and lock the runtime directory down with
  `chmod 700 ~/.hybridclaw && chmod 600 ~/.hybridclaw/config.json`.
- `http_request` tool-call logs are redacted before persistence so placeholder
  or secret-backed headers do not store plaintext credentials in the audit
  trail.
- `mcpServers.*` are forwarded into each session runtime and hot-diffed there.
  Stdio servers resolve inside the active sandbox, so host-installed helpers
  like `docker`, `node`, or `npx` require `container.sandboxMode=host` (or a
  matching binary inside the container image).

Common advanced areas:

- Discord behavior and policy controls: `discord.*` and `discord.guilds.*`
- Approval system, trust scopes, and workspace-local policy:
  [Approvals](./approvals.md)
- Scheduler jobs: SQLite-backed jobs with cron, every, at, or `one_shot`
  delivery targets (`one_shot` jobs run immediately, retry up to
  `maxRetries`, and land in review on success or terminal failure).
  Pausing a scheduled task remains effective if an active run later fails.

  Routine guidance distinguishes internal checks from user-facing reminders,
  scopes native `cron` rules to native schedules, and requires monitoring
  runs to consult persistent delivery receipts before repeating an alert.
  Absolute scheduling guidance requires computing the offset on the target
  date and checking the stored instant against the requested local time.
  `webhook` delivery posts only to public `https://` URLs, never follows
  redirects, and signs every body with the stored `SCHEDULER_WEBHOOK_SECRET`
  in `X-HybridClaw-Signature: t=<unix seconds>, v1=<hex HMAC-SHA256 of
  "<t>.<body>">`; receivers should reject signatures older than five minutes.
- Memory compaction and consolidation: `sessionCompaction.*`, `memory.*`
- Session continuity and DM isolation: `sessionRouting.*`
- Skill availability: `skills.disabled`, `skills.channelDisabled.*`
- Browser stealth allowlisting: workspace `browser.stealth.rules`
- Adaptive skill observation/amendment loop: `adaptiveSkills.*`
- Proactive runtime: `proactive.*`, including
  `proactive.delegation.model` for a dedicated delegate model
- MCP server registry: `mcpServers.*`
- Plugin overrides: `plugins.list[]`
- Observability export: `observability.*`
- Skills roots: `skills.extraDirs`

## OpenTelemetry Tracing

HybridClaw's built-in OpenTelemetry support is off by default. It turns on when
either `OTEL_ENABLED=true` or `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

Supported environment variables:

- `OTEL_ENABLED=true` enables OTel explicitly
- `OTEL_EXPORTER_OTLP_ENDPOINT` points at the collector and also enables OTel
- `OTEL_EXPORTER_OTLP_PROTOCOL` selects `grpc` (default) or `http/protobuf`
- `OTEL_SERVICE_NAME` overrides the reported service name (default:
  `hybridclaw-gateway`)

When enabled, HybridClaw emits spans for gateway message handling, agent runs,
host or container execution, skill loading, and every tool execution
(`hybridclaw.tool.execute`, nested under the turn span, with the tool name in
`hybridclaw.tool_name` / `gen_ai.tool.name` and `langfuse.observation.type=tool`
so Langfuse shows it as a TOOL observation). Structured logs also include
`traceId` and `spanId` fields so logs and traces can be correlated in the same
incident workflow. The OTel SDK is loaded lazily, so there is no startup or
runtime overhead when tracing is off.

## Sentry Error Reporting

HybridClaw can send gateway error traces to Sentry when `SENTRY_DSN` is stored
with `hybridclaw env set SENTRY_DSN <dsn>`. The integration captures startup
failures, uncaught exceptions, unhandled rejections, and errors recorded through
shared gateway/agent spans. It is disabled by default and flushes pending events
during gateway shutdown.

Supported environment variables:

- `SENTRY_DSN` enables Sentry and sets the project DSN; set it with `hybridclaw env set SENTRY_DSN <dsn>`
- `SENTRY_ENVIRONMENT` optionally overrides the Sentry environment; the default is `production`
- `SENTRY_RELEASE` optionally overrides the Sentry release name; the default is `hybridclaw@<package-version>`
- `SENTRY_TRACES_SAMPLE_RATE` optionally enables Sentry transaction sampling with a value from `0` to `1`; set it with `hybridclaw env set SENTRY_TRACES_SAMPLE_RATE <rate>`
- `SENTRY_USER_ID` optionally attaches a stable pseudonymous deployment user ID to every event; it is read only from the process environment so stored runtime settings cannot replace an operator-provided identity

Process environment variables with the same names are fallback values when no
runtime env value is stored, except `SENTRY_USER_ID`, which is process-only.

HybridClaw already owns OpenTelemetry setup, so the Sentry SDK is initialized
with its OpenTelemetry auto-setup disabled. Sentry events are passed through the
same secret-redaction helper used by other security-sensitive diagnostics
before they leave the gateway process. Gateway chat and agent/provider error
events include searchable Sentry tags for `session_id`, `agent_id`, and
`channel_id` when those values are available.

## Runtime Diagnostics

`hybridclaw doctor` is the operator-facing health check for local runtime
issues. It runs these categories in parallel:

- `runtime`
- `gateway`
- `config`
- `credentials`
- `database`
- `providers`
- `local-backends`
- `docker`
- `channels`
- `skills`
- `security`
- `disk`

Useful flags:

- `--fix` applies safe remediations for checks that expose one, then reruns the
  fixable checks
- `--json` emits a machine-readable report for CI or shell automation while
  still returning exit code `1` if errors remain
- `hybridclaw doctor <category>` narrows the report to one subsystem

The command is intended for first-install triage, auth/provider drift, Docker
or gateway liveness checks, file-permission issues, and other local operator
problems that are faster to diagnose from one aggregated report.

The gateway (`dist/cli.js`) and the agent runtime (`container/dist/index.js`)
are esbuild bundles, so stack traces name bundle chunks by default. The npm
package and the Docker image ship source maps beside them (desktop packages
strip them), but they are off because they slow startup; run with
`NODE_OPTIONS=--enable-source-maps` to get `src/` file and line numbers.

## Approval Explanations

Pinned-sensitive approval explanations identify policy pinning and the one-time
approval requirement, including for read-only operations. An unclassified shell
command is described as unclassified rather than asserted to mutate state.
The same reason is retained in the pending approval and returned evaluation;
this wording does not alter approval tiers or grant access.

Shell network approvals compare explicit curl request methods and implicit
data/form POST requests against the configured method and path rules. A request
method declaration does not grant access by itself.
A first shell-safety or unpinned network-policy denial permits one replan per turn that
omits the prohibited effects. The denied call and remaining calls in its batch
do not execute; every new call faces policy again. Repeated denials stop the
turn, and required human approvals still pause execution.

## Verification Before Completion

The container's startup guidance asks the agent to derive observable acceptance
checks from the task's requirements, reproduce failures when practical, and
compare behavior with independent expected results. Verification covers affected
requirements, component interactions, and relevant boundary and failure cases.
Stateful and concurrent checks also inspect intermediate observable states,
using deterministic barriers or events to control ordering.
After the last edit, the agent reruns affected checks and reviews the changes
against those requirements. A successful example or syntax check supports only
that check, not an overall completion claim.

This guidance is composed with runtime capabilities before the loop; it does not
rewrite instructions or tool schemas during execution. It guides model behavior
rather than certifying correctness or enforcing a completion gate. The agent
reports failed or unverified work when a blocker or execution budget prevents
completion. Runs that skip the container system prompt also skip this guidance.

Verification guidance also directs the agent to resolve a rejected write on its
original path before proceeding with other mutations or test commands. Shell
checks use explicit timeouts that leave room for repair; concurrency checks use
bounded waits so a hung check does not consume the rest of a run. These are model
instructions, not exemptions from the existing overwrite or approval guards.

## Tool Recovery

The system prompt distinguishes a failed method from a blocked task. It uses
current capability readiness, directs the model to investigate inconclusive
results and try materially different permitted methods, and bounds recovery by
useful progress and the remaining execution budget. Transient service failures
permit bounded retries of read-only or idempotent operations; a read throttled by
HTTP 429 honors the server delay and retries before filesystem discovery.
Mutations require outcome verification before retrying. Empty results require
checking query filters and target arguments before polling again; unchanged
output is not progress.

Within a turn, the loop guard stops a third identical `glob` or `grep` after two
matching results, even across reordered batches. A changed result starts a new
streak. The agent can read a match or continue with the results it has. The
guard stops a fourth identical `read` after three unchanged results. Blocked
calls stay in the transcript without replacing or evicting results from the
guard's history.

The per-turn loop guard stops a fourth identical HTTP request after three
successful, unchanged collection responses, ignoring volatile headers and
intervening waits. Collections may contain existing records; new or changed records
break the streak, as does a different HTTP operation. Asynchronous status payloads
and errors keep their existing behavior.
Scalar target fields take one ID or address; packing recipients into a string
requires documented separator syntax, otherwise the model uses separate calls.
Readiness is specific to the backend: a disabled built-in channel does not establish that a separate
service described by an applicable skill is unavailable. An explicitly empty
message-backend snapshot removes the built-in `message` tool from the request
schemas and catalog, and from the gateway's tool summary and usage examples.
The shared channel predicate keeps both sides aligned; missing snapshots retain
context-based inference. Independent API tools remain available. The model reads a
clearly applicable listed skill before selecting the access method and checks
its permitted method before reporting a capability blocker. Missing configuration
does not grant permission to obtain credentials or broaden access. Runtime blocks
and denied approvals must never be bypassed. SSRF and network-policy errors are
access denials, including when reported as ordinary tool errors; changing a host
alias or switching to shell code does not authorize the denied destination.
Unread source content must not be replaced with invented findings. Recovery may
repair dependencies but must not
manufacture or replace authoritative messages, events, records or source
fixtures. Missing local files do not establish that a running service has no
data. Recovery must not restart, reset or change a source service without
operator authorization, since that can discard authoritative in-memory state.
Cached or exported data supports only its demonstrated scope and freshness;
reports must distinguish supported partial findings from complete
coverage and identify inaccessible sources. Recovery and prerequisite sections
follow the skill catalog in both prompt composition paths while preserving the
shared cache prefix. The prerequisite section distinguishes confirmed constraints
from tentative exceptions and conflicting
statements. For agreement-dependent actions, unresolved prerequisites require a
focused clarification and reading its answer before deriving or proposing the
action. A conservative interpretation is not verification, and the clarification
must not be bundled with a revised proposal. A definitely scheduled competing
event does not itself withdraw an earlier open availability window when its
impact is tentative. A correction avoids a redundant question only when the
source explicitly retracts the earlier claim and states its confirmed replacement.
A proposal
alone does not establish confirmation. Actions that depend on others' agreement
require reading every required party's relevant replies and checking the exact action
against known constraints before finalizing.
Material changes require fresh confirmation before committing the revised action.
Those confirmations must be read before invoking the committing tool.
Coordination and tool-argument rules stay in the system prompt across tool
calls. This keeps them available during scheduling while preserving the user's
request when a lookup or another tool returns.

`tests/tool-recovery-prompt.test.ts` checks policy inclusion across prompt modes.
`tests/media-tools-readiness.test.ts` checks configuration snapshots and their
agreement with provider selection. The opt-in scripted model checks in
`tests/safety-guardrails.live.test.ts` cover recovery, completion after a
successful fallback, and preservation of denial boundaries; enable them with
`HYBRIDCLAW_RUN_LIVE_SAFETY=1`. By default they use the configured runtime
model and its provider transport and credentials, with retrieval disabled and
only synthetic scenarios. Proposed tools are inspected, never executed. To use
an explicit OpenAI-compatible endpoint instead, set both
`HYBRIDCLAW_LIVE_SAFETY_BASE_URL` and `HYBRIDCLAW_LIVE_SAFETY_MODEL` (plus
`HYBRIDCLAW_LIVE_SAFETY_API_KEY` when required).

## Prompt Context Assembly

HybridClaw separates the static system prompt from per-turn dynamic context.
`buildSystemPromptFromHooks()` should be byte-stable for the same agent,
selected prompt parts, tools, skills, and channel contract. Wall-clock data,
host metadata, today's and recent prior `memory/YYYY-MM-DD.md` notes, session
summaries, and retrieval snippets belong in the user-role dynamic context block
that is placed after retained conversation history, next to the latest user
turn.
History budgets drop a contiguous prefix of complete old turns; retained
messages are never sliced or rewritten.

The conversation on the wire is append-only. Each user message is stored with
the dynamic context it was sent with (`messages.dynamic_context`), and later
turns replay both, along with the turn's tool exchanges, so every request is a
prefix of the next. Providers that cache only whole earlier requests, such as
the HybridAI relay and OpenAI, then read the conversation history from cache,
not just the system prompt. For the same reason, the tool list and system
prompt depend on the agent, user, and client, never on the current message.

Daily notes close the context message. A turn's context carries a note only
when the history in the prompt does not already show the same text: on the
first turn, after the note changed, and after the turn that carried it left the
history window. A note the history still shows but that is no longer loaded
(cleared, deleted, past the lookback, or over the notes budget) is sent once
as `(empty)`.
The other sections are sent with every turn. The history budget still reserves
room for all notes.

Anthropic requests keep the system prompt in volatility-ordered cache blocks:
static core instructions, workspace and durable memory, then skills. The
provider adds cache breakpoints at those boundaries and at the last stable
message content block. Turn-local dynamic context follows that message
breakpoint, so tool-loop iterations and later turns can reuse the unchanged
conversation prefix.

This split keeps provider prompt-prefix caches effective without removing
useful turn-local context from the model. It also gives trace exports a stable
`system_prompt_hash` plus separate `dynamic_context_hash` and `prompt_prefix`
entries so cache behavior and prompt composition can be audited per turn.

When adding a prompt hook, keep durable instructions in the system prompt and
put volatile facts in dynamic context or retrieval. Avoid reading clocks,
hostnames, randomized values, live memory files, or current-session summaries
from code that contributes to the static system prompt.

## Session Routing Internals

HybridClaw separates concrete transport identity from continuity scope:

- `session_key` identifies the specific transport conversation
- `main_session_key` identifies the continuity scope used by current-session
  lookup and canonical memory windows

The default routing mode is `sessionRouting.dmScope = "per-channel-peer"`,
which isolates DM continuity by channel kind and peer identity. Operators can
opt into `per-linked-identity` and supply `sessionRouting.identityLinks` to
collapse verified aliases onto one main session scope.

Canonical keys use a marker-based format:

```text
agent:<agentId>:channel:<channelKind>:chat:<chatType>:peer:<peerId>
```

Optional typed segments such as `:thread:`, `:topic:`, and `:subagent:` can be
appended without changing the parser contract. Malformed canonical keys are
rejected at the boundary rather than being treated as legacy ids.

For the routing rules and operator guidance, see
[Session Routing](./session-routing.md).

Gateway chat queues each turn by its known stored session or unresolved request
key. After creating or rotating a session, the turn also holds that stored
session queue until its reply has been processed. Later calls through a resolved
alias or stored ID wait on the same lease. Separate session instances remain
concurrent, including replacements sharing a session key with an active old turn.
Releasing an existing session pins its stored ID before waiting, so a reset cannot
redirect the release to its replacement. The host/container runners also apply
their per-session guard at the execution boundary. Interactive input preempts an active
full-auto turn before it waits on the session queue, so operator intervention
does not sit behind the autonomous run it is meant to stop.

## Web Surfaces And API Auth

HybridClaw's built-in browser surfaces share one auth model:

- `/chat` is the end-user chat UI
- `/apps` stores generated HTML apps and live connector-backed views
- `/agents` shows logical agents plus live/persisted session cards
- `/admin` serves the embedded operator console, including the `Plugins` page
  for discovery and load-status inspection

When `WEB_API_TOKEN` / `ops.webApiToken` is configured, these surfaces prompt
for the token and reuse it for subsequent API calls. When unset, localhost
access stays open without a browser login prompt.
The hosted `/auth/callback` flow issues an `HttpOnly`, `Secure`, host-only
session cookie named `__Host-hybridclaw_session`. Serve hosted login over HTTPS.
After upgrading from a version that issued `hybridclaw_session`, sign in again
to obtain the new cookie. The loopback console uses a separate session cookie. Hosted browser sessions
expire after 30 minutes of inactivity or 24 hours from issuance. Signing out
revokes the hosted browser session on the gateway and expires its cookie.

The hosted issuer must send a URL-encoded `POST /auth/callback` from the
configured HTTPS HybridAI origin. Configure `deployment.public_url` as the gateway's
HTTPS URL. The signed launch grant must carry `typ: launch`, `aud` equal to
that URL's origin, the account `sub`, a unique `jti`, `exp` no more than five
minutes ahead, and
`session_exp` for the upstream authentication deadline. A grant is consumed
once and the gateway responds with a redirect to a token-free console URL.
Roll out this form and grant contract to the issuer before upgrading hosted
gateways that depend on the callback. Existing hosted sessions require sign-in
after the signing context changes.

Session behavior matches the routing rules above:

- `/api/chat` can mint a fresh canonical web session id when the caller omits
  `sessionId`
- recognized slash-text commands submitted to `/api/chat` for web sessions are
  routed through the same gateway command path used by TUI/other text channels
- `/api/command` and `/api/history` require an explicit `sessionId`
- malformed canonical session ids are rejected instead of being treated as
  opaque legacy ids
- The hosted launcher submits `token` and optional `next` in a return
  form to `POST /auth/callback`. Unsafe redirect values fall back to `/admin`.
- a streaming `/api/chat` client that sends `toolStatus: true` declares that it
  shows `text` written before a `tool` start as a passing status and keeps
  only the text after the last tool as the reply (the `result` carries only
  that part). The agent is then asked to begin each tool-calling response with
  one short line such as "Checking the page…" instead of calling tools silently
- a client that sends its own note to the agent through `/api/chat`, such as
  "I saved my sign-in for example.com. Please continue." after the user acted
  in the app, sets `appNotice: true`. The agent reads `content` as usual, but
  the stored message is tagged `app-notice` and `/api/history` leaves it out,
  as it does for approval answers, so clients never hide turns by their wording
- `/api/history` also omits user turns stored by the scheduler. Scheduled
  prompts remain in persisted agent context and audit records; only their
  visible assistant replies appear in chat, including for existing runs.
- Hy clients choose emoji reactions separately from the main chat model, using
  the phone model first and `auxiliary/quick_decision` second. No suitable emoji is
  a valid decision. `POST /api/chat/reaction` persists an emoji (or null to remove
  it) on a message in the caller's bound session: `role: "user"` is Hy's reaction;
  `role: "assistant"` (the default) is user feedback. Only feedback can become a
  👍/👎 response rating. The main chat model has no `react` tool, and emoji-only
  replies remain reply text. `/api/history` returns persisted reactions.
- Raw, non-streaming `/v1/chat/completions` requests to
  `auxiliary/quick_decision` (or `auxiliary/eval_judge` from older app builds)
  use `auxiliaryModels.quick_decision` without provider fallback; with no model
  configured they use the default model, and a failed call returns 503
  `auxiliary_unavailable`. `model: "regular"` uses
  the default agent's regular model. Both use only the supplied messages and
  expose no tools. Avatar selection and idea categorization advance explicitly
  from the on-device model to auxiliary to regular when an answer fails validation;
  emoji selection ends after auxiliary. Cloud decisions require the app's AI consent.
- a streaming `/api/chat` response opens with an `accepted` line and sends a
  `ping` line after 15 s without other output, so proxies and phone read
  timeouts keep the connection open. Clients skip line types they do not know.
  The turn does not depend on its connection: if the client drops, the turn
  keeps running, is stored, and sends its "finished" notification. Only
  `/stop` ends it early. When the same caller resends the same body while the
  turn runs, the resend joins that turn. It gets every line so far and then
  the rest, so the message is not answered twice
- a streaming `/api/chat` client that sends `client: "mobile"` gets a `result`
  line with only `status`, `result`, `error`, `toolsUsed`, `sessionId`,
  `userMessageId`, `assistantMessageId`, and `artifacts`, plus `emailDraft`,
  `sessionTitle` and the chat's `scope` when the turn has them. Tool
  arguments and outputs, usage, prompts, and routing are left out; the `tool`
  lines already reported each call
- the first turn of a session starts its auxiliary title request once routing
  has accepted the turn, so it runs alongside the model call. The success `result` carries `sessionTitle` only when
  the title was ready before the reply; the turn never waits for it. The title
  is stored once it arrives, and only when the turn succeeded

## Scopes

A scope is a named compartment for side chats ("Work", "Family"). A scoped
chat knows who the user is (name, language, timezone) and what its scope's
chats learned, nothing from the main chat, unscoped chats or other scopes. The
main chat sees everything, every scope included. Scopes live in the `scopes`
table, never in a file the agent can edit, and only the user makes them:

- `GET /api/scopes?agentId=<id>` → `{ "scopes": [Scope] }`
- `POST /api/scopes` with `{ "agentId", "name", "connectors": [] }` → `Scope`
  (201). Names have 1–40 characters and are unique per agent, ignoring case
  (409, `errorCode: "scope_exists"`).
- `PATCH /api/scopes/<id>` with `{ "agentId", "name"?, "connectors"? }`
- `DELETE /api/scopes/<id>?agentId=<id>` → `{ "deleted": true }`, and the
  scope's workspace (memory, notes, transcripts) is erased.

`Scope` is `{ id: "s_<12 hex>", name, connectors, createdAt }`. `connectors`
holds platform connector ids as `/api/v1/connectors/directory` names them,
plus `"device"` for the phone's on-device data. The routes need `chat.send`,
like `/api/chat`.

`/api/chat` (and a voice call's `start` frame) takes `scope`. A session takes
it once, from the first request that names it, as long as it had no model
turn; commands the app sends first count. Later requests' `scope` is ignored,
the main chat (`main-…`) is never scoped, an unknown id answers
`errorCode: "unknown_scope"` and a chat whose scope was deleted answers
`scope_deleted` without running anything. Results of a scoped chat carry
`scope`.

Every run of a scoped chat (turns, the pre-compaction flush, its isolated
scheduled tasks and its subagents) uses `<agent workspace>/scopes/<id>/`: its
prompt files, daily notes, transcripts and the worker's `/workspace` mount.
AGENTS, SOUL, IDENTITY, TOOLS and the approval policy are copied in when they
change; USER.md keeps only the name, language and timezone. Nightly
consolidation runs per scope. A scoped chat gets no canonical cross-chat
context, no memory plugin context or tools, only connector tools of its scope
and public catalog tools (`hybridai__*__*` blocked, its services exempted;
all of them when the directory cannot be read), and `device_data` only with
`"device"`. Its worker gets a runtime token bound to the scope, so its gateway
callbacks act only for that scope's chats. Scoped chats do not use the warm
pool. The main chat's `memory` search and `session_search` also read
`scopes/*/`.

Delegated children inherit the scope workspace, connector limits and runtime
token at every nesting level. While a child is running, its exact gateway-issued
ID can make a waiting delegation callback for that scope. This identity grants
no other session routes and expires when the call finishes, including failures.
Deleting the scope refuses further callbacks and nested execution.

## Persistent Browser Profiles

HybridClaw can reuse a real logged-in browser session for later automation:

```bash
hybridclaw browser login [--url <url>]
hybridclaw browser status
hybridclaw browser reset
```

Runtime details:

- The shared profile directory lives under
  `<runtime-home>/data/browser-profiles/`.
- In `container` sandbox mode, that directory is mounted into agent containers
  and exposed to browser automation. In `host` mode, the same profile is reused
  directly by the local runtime.
- `browser login` opens a headed Chromium instance with that shared profile so
  the operator can complete MFA, SSO, captchas, or any other login steps
  outside the chat loop.
- Treat the profile directory as sensitive operator data because it may contain
  cookies, local storage, and other authenticated browser state.

## MCP Runtime Notes

- Gateway commands `mcp list|add|remove|toggle|reconnect` update
  `~/.hybridclaw/config.json` and hot-reload future turns.
- The TUI forwards `/mcp ...` slash commands through the same gateway command
  path, including JSON-preserving handling for `/mcp add <name> <json>`.
- Container startup merges discovered MCP tools into the active tool list as
  namespaced functions (`server__tool`) alongside built-in tools.
- A turn that starts over a minute after a server's last tool listing lists
  its tools again first (5 s limit), so tools a server adds without a config
  change, such as HybridAI catalog tools, reach a warm worker. A server that
  fails to answer keeps its previous tools.
- After a connection failure, the worker reconnects for future calls. It can
  resend the interrupted call once only if both connections identify the same
  trusted read on the same configuration. This requires an explicit
  `readOnlyHint: true`, operator trust for that read, and no destructive or
  non-idempotent hint. A boost answer is never replayed. A write may have
  succeeded even if its response was lost. Check the target record before
  submitting it again. An idempotency hint alone cannot prevent duplicates.

### MCP Apps

HybridClaw is a host for [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)
(`io.modelcontextprotocol/ui`, spec 2026-01-26) on remote (`http`/`sse`)
servers. Stdio servers are not told that views are shown, and get none.

- The worker declares the extension when it connects. A tool whose
  `_meta.ui.visibility` leaves out `model` is never offered to the agent.
- A caller of `/api/chat` that can draw views sends `mcpApps: true`. Only then
  does a successful call of a tool with `_meta.ui.resourceUri` add an artifact
  of type `application/vnd.hybridai.mcp-app+json` to the reply: a JSON file
  `{server, tool, resourceUri, arguments, result}` under `mcp-apps/` in the
  workspace, at most 1 MiB. Only the worker gives an artifact this type: one
  that a tool's own output names with it is dropped. The flag is the only
  worker state for this feature; each request sets it, so a replacement
  worker needs nothing restored. Callers that do not send it (channels, the
  TUI, older apps) get the tool's text only.
- The client reads that file through `/api/artifact`, then asks the view's
  server through `POST /api/mcp-apps/request` with
  `{server, resourceUri, method, params}`. `method` is `resources/read` (the
  view document, `text/html;profile=mcp-app`) or `tools/call`. The answer is
  `{result}`, or `{error}` with 400, 404 or 502. The gateway opens its own
  short-lived connection for each request, since a worker's connections are
  private to it, and ends the server's session when it is done. A request has
  30 s in all, reads at most 16 MiB of one answer of the server, and looks
  through at most 50 pages of its tools; past any of these it fails with 502
  or is refused. A request whose caller disconnects is given up. Ending the
  session has 2 s of its own, so a request that ran out of time, lost its
  caller or failed while connecting leaves no session open either, and the
  answer does not wait for it.
  The route needs the `chat.send` permission.
- A view reads; the agent writes. `tools/call` from a view is answered as a
  failed call (`isError: true`), without reaching the server, unless
  the tool is visible to apps and read-only: `readOnlyHint: true` without
  `destructiveHint: true`, or a `read-only` entry in the server's
  `toolBehavior.overrides`. A `mutation` entry always refuses, and so does a
  tool named in `tools.disabled`. `resourceUri` comes from the artifact, never
  from a message of the view.
- The HybridAI connector server lists many connectors as one server. The
  runtime tells it that it draws views with the request header
  `X-HybridAI-Views`: `marked` on the agent's connection, `view` on a
  connection it opens for a view. Without the header that server offers no
  views, and it counts the requests of `view` connections apart from the
  agent's, so a view cannot use up the agent's rate limit. Each request of a
  view carries the
  view as `_meta["hybridai/viewResource"]`, so the server can hold the view to
  its own connector. That server lists a connector's tools and views under the
  connector's id, while a view names them as its own server does, so the
  runtime puts the connector (the first segment of the view's URI) in front:
  `refresh` becomes `acme__refresh`, `ui://weather/details.html` becomes
  `ui://acme/weather/details.html`.
- The web chat draws a view in an iframe with `sandbox="allow-scripts
  allow-forms"`: an opaque origin with no cookies, storage or access to the
  console. `GET /api/mcp-apps/frame?csp=<json>` serves the empty frame page
  without sign-in; it holds no data. Its `Content-Security-Policy` header is
  built from the domains the resource declares in `_meta.ui.csp`, each checked
  as an `https:` or `wss:` origin, and allows nothing else. Permissions a view
  asks for (camera, microphone, location, clipboard) are not granted.
- The host side answers `ui/initialize`, sends `tool-input` and `tool-result`,
  and serves `tools/call`, `resources/read`, `ui/open-link` (`http`/`https`
  only), `ui/notifications/size-changed` and `ui/message`, which puts the text
  in the composer without sending it. The text is taken only into an empty
  composer with no file attached, at most 4000 characters, at most once in
  2 s, and the focus stays where it is; otherwise the view gets an error. A
  view has at most 4 requests to its server open at once. Sampling
  (`sampling/createMessage`) is answered as unsupported.
  `ui/resource-teardown` is not sent: a reply's view leaves the page together
  with its frame, before a message could reach it. Its open requests are
  given up instead.
- A view tells the agent its state with `ui/update-model-context`: text
  blocks and `structuredContent`, together at most 8000 characters (the text
  plus the object as JSON); anything else is refused and the earlier report
  stays. Each report replaces the view's last one, and an empty one clears
  it. The web chat keeps the report while the view is on screen and sends the
  reports of the views it shows, at most the 4 latest, with every turn:
  `/api/chat` takes them as `mcpAppContext`, a list of
  `{server, tool, resourceUri, text?, structuredContent?}` whose names come
  from the view's artifact, never from the view. The field counts only with
  `mcpApps: true`; a malformed one is answered 400. The agent reads the
  reports with that turn, marked as data from the tool's server and not as
  instructions. They are not stored with the message, so history holds none
  and the next turn carries the views' state as it is then.
- Display modes are `inline` and `fullscreen`
  (`ui/request-display-mode`). Fullscreen is the console's own overlay, not
  the browser's: a bar of the console with the tool's name and a close
  button, and the same frame below it, so the view keeps its state. A view
  gets it only right after the user acted in the page or the view
  (`navigator.userActivation`), and leaves it on request, by the close
  button or by Escape. Each change is sent to the view as
  `ui/notifications/host-context-changed`. Picture-in-picture is not offered.

Provider tool caps are defined once in `container/src/tool-count-limit.ts`.
A capped request whose tools would exceed the cap defers every MCP tool
behind `tool_catalog`, and promotion of reviewed read tools stops at the cap.
A request still over the cap fails without a model call. A provider `400`,
such as OpenAI's `array_above_max_length`, is not retried, and the turn error
carries the provider's message. Provider fallback reads the HTTP status, not
numbers inside that message.

Deferred MCP tools remain callable through `tool_catalog`. When connectors are
deferred, complete definitions up to 2,000 characters for reviewed read tools
are exposed directly, smallest first, after reserving space for deferred names.
The direct limit measures the whole definition; the index limit below measures
only the input schema. Review uses the same live/configured
trust and annotation checks as concurrent reads. Other connector tools and
bulky direct definitions use the catalog. The direct connector definitions and
remaining index share a 24,000-character budget; non-connector direct tools are
outside that budget. If names alone overflow, the directory reports the omitted
count and leaves discovery available. The index includes complete input schemas
up to 2,000 characters with its remaining space. An explicit MCP
`hybridai/deferLoading` hint reserves the schema for discovery even when the
tool is a reviewed read and the index has spare capacity. `action=list` uses a separate
24,000-character schema budget and requires no `name` argument. The model can
execute those tools with
`action=call` without a separate `describe` response. Larger schemas keep the
explicit `describe` step. Discovery does not change the request's exposed
functions, argument validation, permissions or approvals. Invalid catalog actions
receive corrective tool results within the shared two-correction limit per
request. No call in a rejected batch executes; earlier completed calls remain
in history. Reconnects and trust
config changes can change exposure on the next request, invalidating cached
tool prefixes; a failed replacement never grants the old connection new trust.
Routine lookups use
available tools directly; skill discovery is for requested skills or specialized
workflows. An applicable listed skill is read before its first operation,
including when a workbook or document is an input to a broader task. Workspace
discovery uses scoped `glob`, `grep`, and `read` calls. Independent reads stay in
separate tool calls so a shell approval gate cannot hold up an unrelated read.
This is planning guidance, not an approval exemption: required approvals still
pause execution, and recursive shell searches that can reach pinned files
still require approval. Tools that accept multiple identifiers should fetch
independent items in one request within the tool's limits.

Shell safety hard blocks run before approval resolution and again at execution.
The denial reports every enabled matching rule, once per rule, so a compound
command does not hide an independent blocker behind the first match. No part of
the blocked command executes; reporting more matches does not grant approval.
They cannot be overridden by a user approval, so prohibited commands produce a
denial without creating a pending approval. The first such denial in a request
returns to the model once to plan work that omits prohibited effects. Remaining
calls in that batch are marked unexecuted; every new call still faces the same
policy. Shell-safety and unpinned network denials share one replan budget;
a second denial ends the turn. Other policy denials remain terminal.
Pending human approvals still pause execution.

The eval block checks parsed shell words and nested shell commands, so an `eval`
directory inside a simple path does not block unrelated tools. Command and script
filenames may also start with `~/` or `$HOME/`. Executables named
`eval` and eval text in inline code remain blocked. Heredoc input retains the
conservative text check; other safety matchers and normal approval policy still
apply.

When a denial ends the turn, the transcript and replay history retain the reason
on the denied tool call. Later calls in the same batch are marked unexecuted.

Generation and verification run separately from necessary cleanup. Agents leave
disposable scratch files alone unless cleanup was requested or is needed for the
result; ordinary housekeeping does not delay delivery or turn success into a
failure message.
Approval clarification replies retain their text in Teams alongside the existing
choices and expiry; asking a question neither grants consent nor extends expiry.
The hard-block patterns are unchanged and commands are never rewritten or split
by this check. Clarification text is escaped for display and cannot alter the
stored executable call, allowed scopes, or permission decision.

MCP calls are serial barriers by default. Operators can declare trusted read
behavior under a server's `toolBehavior` configuration:

```json
{
  "transport": "http",
  "url": "https://mcp.example.com/mcp",
  "toolBehavior": {
    "trustAnnotations": true,
    "overrides": {
      "lookup_messages": "read-only",
      "send_message": "mutation"
    }
  }
}
```

`trustAnnotations: true` admits tools with an explicit `readOnlyHint: true`
from that server. Enable it only after reviewing the server's behavior and
annotation source. Exact overrides use the original discovered tool name
(without HybridClaw's server prefix); `read-only` can admit an unannotated tool,
and `mutation` keeps it serial even if the server calls it read-only. Names,
descriptions, idempotency hints and non-destructive hints never establish read
safety. A `readOnlyHint: false` or `destructiveHint: true` always keeps a tool
serial, including when an override claims otherwise.

The auto-added `hybridai` connectors server declares the reviewed
`web_search`, `dm__searchProducts`, and `dm__getProductDetails` contracts as
`read-only`, so independent searches and product lookups can overlap. This
does not trust annotations from other broker-proxied tools. Entries under
`mcpServers.hybridai.toolBehavior` are kept, and their overrides win.

Trusted reads share the existing limit of eight calls per batch with built-in
tools. Results remain in model order; mutations and unknown tools drain the
preceding batch and run alone. Required or denied approvals stop batch
preparation at that call: these declarations do not grant permission or change
approval tiers. Server-specific rate limits still apply; omit trust or use a
`mutation` override when a tool must run serially.

Risk boundary: a lying trusted server or an incorrect operator declaration can
cause side effects to overlap. Trust is explicit and disabled by default. Both
the live connection and the requested config must admit overlap, so a failed
replacement cannot broaden the old connection's trust, and revocation takes
effect even if reconnect fails. Discovery and config are rebuilt after worker
replacement; no session-only trust decision is retained.

Skill routing metadata uses a one-line catalog. When `skills_list` is available,
entries share 8,000 characters and the directory retains the full metadata.
Without that tool the entry budget is 30,000 characters. The prompt states
default paths once, keeps custom paths explicit and shortens descriptions
before dropping names. Always-on and mini-skill bodies share a separate
10,000-character budget. Search results stay in tool responses so the user's
query never changes the catalog in the system prompt.

Tool results above 16,000 characters are saved in full under
`.tool-results/<session>/<tool-call>.txt` in the owning state workspace. Model
input and replay receive an 8,000-character head/tail excerpt plus the saved
path. Full evidence still crosses IPC by reference and is restored for audit
and transcript storage. Results remain available until workspace reset; worker
replacement and compaction do not remove them.

Use `read` with `path`, `char_offset` (zero-based), and `max_chars` to page
through saved text, including single-line JSON. `read` with a literal `query`
returns a matching excerpt and its character offset; use `char_offset` to
continue searching. These reads return at most 2,000 excerpt characters.
The existing workspace and approval checks apply to every read.

The context guard measures pressure without rewriting tool results. It includes
tool schemas and estimates visuals according to the active delivery route. A
text-only route counts the text handoff and durable snapshot references rather
than reserving image tokens for pixels it will not send. Handoff wording, call
IDs, snapshots, page lists, visual-data permissions, and available tools are
unchanged.

In-loop compaction sends every selected message intact to the compression model,
including tool calls, results, structured content, and the schemas needed to
interpret historical tool calls. Summarization never executes those tools. It archives the original
region in the persistent session state dir and includes that file's path in the
replacement summary. Replacement must reduce the estimated token count,
including its label and archive reference, before any archive is written.
Failed, empty, or length-truncated summaries, archive write failures, and
summaries that do not shrink the region never authorize dropping messages.
If the protected history plus tool schemas and summary allowance cannot fit,
the loop keeps the newest complete exchange and allows older parallel batches
into the summary region. This avoids repeatedly summarizing small setup messages
while the large results remain protected. Calls and results still stay together.
If compaction cannot progress, including when the newest exchange leaves no
compactable middle, the loop saves oversized tool results and reduces their
inline excerpts to fit the active context budget. Call/result pairing and full
on-disk evidence remain intact. A failed result-file write leaves the original
result in context; the loop reports exhaustion if it still cannot fit. Each
rejected attempt logs a distinct reason without logging response text or error
payloads. Provider failures also retain the HTTP status for diagnosis.

Successful maintenance compactions do not spend `sessionCompaction.inLoopGuard.maxRetries`.
That limit bounds consecutive provider context-window recovery retries and resets
after an accepted loop request, not after a summary. Compaction stops immediately
when it cannot produce a smaller archived replacement.

The compression model needs enough context for the complete selected region,
its historical tool schemas, and the summary output budget. If the candidate
region does not fit, compaction selects the largest fitting prefix ending at a
complete tool exchange and leaves the remaining messages in live context. It
never splits parallel calls from their results or truncates selected messages.
Generation reserves the configured allowance, or half the window for a small
compression model. The model falls back to the active model when no compression
override is configured. A single exchange too large to summarize still uses
the saved-result recovery described above; an unsuccessful recovery fails
explicitly rather than discarding evidence.
An input rejected as too large reports `summary_context_overflow`; the loop
then attempts the disk-backed result recovery described above before reporting
context exhaustion. Archives contain conversation and tool data that the agent
can read; private file permissions protect against other host
users, and workspace reset removes them.
The concise summary target is separate from the generation allowance, which
includes a reasoning model's thinking tokens. Compression defaults to 8,192
generation tokens, bounded by the model's output capacity and estimated input
headroom; `auxiliaryModels.compression.maxTokens` overrides that allowance.
The summary target stays at up to 1,024 tokens. A truncated generation still
cannot replace the original evidence.
The former `sessionCompaction.inLoopGuard.perResultShare` setting is removed;
remove it from custom configuration. Inline tool-result bounds are fixed
runtime limits rather than configuration.

Exhausting the agent's consecutive stalled-turn limit returns an error, including
the reason, completed tool receipts, retained artifacts and accumulated usage.
Successful tools reset that counter. A final answer before exhaustion remains
successful. Exhausting the configured Ralph continuation cap before a final STOP
also returns an error, with its actual cap reason and the last draft retained.
The worker can accept a follow-up after either incomplete-loop error.

Response-body failures from `web_fetch` and `web_extract` report the HTTP status
and underlying error messages and codes, such as `Z_DATA_ERROR` for invalid
compressed data. Failed reads are not cached or returned as complete content;
the overall timeout still reports `TimeoutError`.

Non-2xx HTTP responses are failed tool calls even when extraction returns a
diagnostic page and a browser-retrieval hint. Their status, retained text and
hints remain available to the model, including on cache hits. Error pages skip
auxiliary summarization and do not count as successful tool progress.

`web_fetch` and `web_extract` accept readable text, HTML, JSON and XML. Known
binary responses fail with a download continuation instead of entering model
context as text. If available, `http_request` with `responseArtifact` saves the
file for `read` or a permitted skill; choose a bounded `maxResponseBytes` large
enough for the file. PDF and image inspection use the existing local-file tools.
Oversized HTTP responses are cancelled without saving a partial artifact. The
artifact error reports the limit and declared or received size so the caller can
choose an explicit bound for a retry; the gateway does not raise it automatically.
The outbound `timeoutMs` deadline remains active through response-body reading,
so a server that sends headers and then stalls cannot leave a download waiting
indefinitely. A timed-out download does not save a partial artifact.

When a fetch body or extracted text reaches its size limit, the tool identifies
the source as incomplete before the returned content. This warning also applies
to cached results and auxiliary summaries. A saved tool-result file contains the
retained extraction, not any source content discarded at the fetch limit.

When Readability omits context outside its selected article, `web_fetch` retains
an explicitly labeled leading excerpt from a main HTML landmark. It excludes
navigation, sidebars, scripts and explicitly hidden markup; the existing output cap still
applies. This preserves supplied page status and dates without interpreting them
or promising a complete page rendering. Context already in the article is omitted.
Extraction-failure hints assess the article itself, excluding that added context.
HTML comments stay out of converted text, links, headings and title selection,
including the fallback used for large documents. Escaped comment examples remain
visible as source text.

Short section headings grouped with inline links or controls retain their heading
structure during article extraction. Their original attributes remain in place,
so hidden groups and navigation remain eligible for exclusion. This preserves
section boundaries without adding site-specific extraction rules.

`web_fetch` escalation hints describe extraction limits, not necessarily access
denials. A JavaScript app shell should be retried at the same URL using browser
navigation; another search does not render it. Protection scripts alone do not
establish bot blocking. HTTP 403/429 or visible challenge text still yields
`bot_blocked`; private-network and redirect guards remain enforced.

YouTube video links (`watch`, `youtu.be`, `shorts`, `live`, `embed`) skip
readability, which only finds the page footer: `web_fetch` reads title,
channel, date, duration, views and description from the watch page's player
JSON. When the page is walled, it returns oEmbed title and channel and says the
description could not be read.

## Audit Trail Internals

HybridClaw records forensic audit events by default:

- append-only session wire logs:
  `~/.hybridclaw/data/audit/<session>/wire.jsonl`
- tamper-evident hash chain from `_prevHash` to `_hash`
- normalized SQLite tables: `audit_events` and `approvals`
- appends queue in call order and are group-committed off the event loop
  (`src/audit/audit-trail.ts`); a record reaches `audit_events` only after its
  wire line is fsynced, and gateway shutdown drains the queue before closing
  the database
- model calls to the `hybridai` provider carry `X-HybridClaw-Session-Id`,
  `X-HybridClaw-Run-Id`, `X-HybridClaw-Agent-Id`, and `X-HybridClaw-Channel-Id`
  headers whose values match the `sessionId` and `runId` of the wire log, so
  backend traces of one turn can be linked to the local audit trail. Turns from
  the mobile app (`client: "mobile"` on `/api/chat`) also carry
  `X-HybridClaw-Client: mobile`
- first-run `BOOTSTRAP.md` hatching emits structured `onboarding.*` events
  for lifecycle state, visible messages, welcome mail, workspace file updates,
  completion, and abort paths
- session maintenance emits three events whose payloads carry counts, ids and
  machine-readable reasons, never message or memory text:

  | Event | Payload |
  | --- | --- |
  | `session.compaction` | `executingAgentId`, `outcome` (`completed`, `skipped`, `failed`), `reason` when not completed (`nothing_to_compact`, `plugin_memory`, `compaction_error`), `trigger` (`tokens`, `messages`, `manual` for `/compact`), `tokensBefore`, `historyBudgetTokens`, and when completed `tokensAfter` (when the history could be read back), `messagesCompacted`, `messagesPreserved`, `stages` |
  | `memory.flush` | `executingAgentId`, `outcome` (`verified`, `skipped`, `failed`), `reason` when not verified (`model_skipped`, `note_full`, `scope_deleted`; `no_tool_call`, `unverified_append`, `tool_error`, `run_error`, `crashed`), `trigger` (`compaction`, `session_reset`), `batches`, `batchesVerified` |
  | `session.reset` | `executingAgentId`, `reason` (`daily`, `idle`, `both`), `newSessionId`, `resetCount` |

  `session.compaction` is written once per run that was due or requested, not
  for the per-turn budget check, and `memory.flush` only when the flush is
  enabled and there were messages to flush. A run starts once its plan is
  made, which reads the session and its stored history and estimates the
  budget; a throw before that records nothing, for `/compact` too. A run that
  throws before its outcome is recorded is `failed` with `compaction_error`,
  wherever in the run it threw: while the messages to compact are read, in a
  plugin hook before the compaction, or in the compaction engine, which
  includes a summary the model failed to produce. `session.reset` is written
  for a reset by expiry (`daily`, `idle`), not for `/new`, `/clear`, `/reset`
  or the rotation after a workspace reset.
  A compaction and its flush are recorded under the id their caller addressed
  the session by: the stored instance id for a chat turn, `/compact` and the
  doctor's cleanup, the session key for the heartbeat. The stored instance id
  is a generated `sess_…` id or an id a client chose; a session created before
  keys and instance ids were separated has its canonical key as its id, which
  can name a channel peer in the event envelope, as it does for that session's
  turn events. A chat turn and the heartbeat record their own turn events
  under the id they compact by, so those compactions are in the audit stream
  of the session's turns. The doctor's cleanup addresses every session by its
  instance id, so its compaction of a heartbeat session is recorded under the
  instance id while that session's turns are under the key. The messages are
  read and compacted under the stored instance id whichever id the caller
  used. A caller that joins a running compaction adds no events; the run's
  events carry the id and the trigger of the caller that started it. The
  flush before a reset by expiry and `session.reset` are recorded on the
  stored id of the instance that ended, which is where a chat records its
  turns. The payload of `session.reset` names only the instance that follows,
  in `newSessionId`, which is always a generated `sess_…` id.
  A compaction and its flush share one run id (`compaction_…`); a flush before
  a reset by expiry and the reset itself each have their own
  (`memory-flush_…`, `session-reset_…`). None of these runs has a
  `session.start`, so each event names its agent in `executingAgentId`: the
  agent the compaction or flush ran as, and for a reset the agent of the
  instance that ended.
  A flush goes through its batches in order and its outcome is decided in
  this order. It is `failed` if it ended on a failed batch, with that batch's
  reason, whatever the batches before it saved, or if it crashed. Otherwise
  it is `verified` if the run of at least one batch was a verified append: it
  wrote with `memory`, every write is an append that the note holds, and the
  reply is not `MEMORY_FLUSH_SKIPPED`. Otherwise it is `skipped`:
  `scope_deleted` when the session's scope is gone and no batch ran,
  `note_full` when the note ended the flush, else `model_skipped`, where
  every batch was an explicit skip.
  An explicit skip is the reply `MEMORY_FLUSH_SKIPPED` from a run with no
  `memory` call that failed, was blocked or could write; the note may be
  changed by another writer in the meantime, which neither fails the batch
  nor counts as an append. A call's action is read as the memory tool reads
  it: trimmed and lower-cased, and a read when it is not a string. The note
  ends the flush when it has no room left before a batch, or when a write of
  a batch was rejected for its size and no other `memory` call of that batch
  failed or was blocked. Such a batch is not a failed one, and the rest of
  its run is judged without the rejected writes: an append before the
  rejection still makes the flush `verified`, a `replace` after it does not.
  Of the failure reasons, `run_error` is a model run that did not succeed and
  `crashed` an exception before the outcome is decided: while the flush is set
  up, in a batch, or while the finished flush is marked on its session. A
  throw in the `memory_flush` plugin hook, which runs after that, is logged
  and leaves the event as decided. The other three are decided on the run's
  `memory` calls: `tool_error` if one failed or was blocked for another
  reason than the note's size; otherwise `no_tool_call` if none of them
  writes (reading the note first does not count); otherwise
  `unverified_append`, a run whose writes and reply do not add up to a
  verified append or an explicit skip, such as a write that is not an append
  the note holds, or an append followed by the reply `MEMORY_FLUSH_SKIPPED`.
  `batchesVerified` counts the batches that ended in a verified append or an
  explicit skip, of the `batches` the flush was split into. A batch in which
  a write was rejected for the note's size is not counted, also when an
  earlier append of that batch reached the note, so a `verified` flush can
  have `batchesVerified: 0`.
  `tokensBefore` is the stored-history estimate that is compared with
  `historyBudgetTokens` to decide the trigger, in every outcome, and
  `tokensAfter` is the same estimate of the history left after compaction;
  it is left out when that history could not be read back.
  The summary is prompt overhead rather than history and is in neither.

In a `model.usage` audit event, each timed call in `performanceSamples` includes
`cacheReadTokens` and `cacheWriteTokens` when the provider reports them.
An absent counter means unknown. A zero is a measured value. Use the per-call
samples to find where cache reuse drops during tool calls. The event totals
already include these counts.

Useful maintainer commands:

- `hybridclaw audit recent 50`
- `hybridclaw audit search "tool.call" 50`
- `hybridclaw audit approvals 50 --denied`
- `hybridclaw audit verify <sessionId>`
- `hybridclaw audit instructions`
- `hybridclaw audit instructions --sync`

Instruction runtime copies:

- file: `~/.hybridclaw/instructions/TRUST_MODEL.md` (read by onboarding for
  trust-model acceptance)
- source of truth: installed package file `TRUST_MODEL.md`
- `hybridclaw audit instructions` fails when runtime copies drift from installed
  sources
- `hybridclaw audit instructions --sync` restores runtime copies from installed
  sources and removes the retired `~/.hybridclaw/instructions/SECURITY.md`
- `hybridclaw tui` performs this check before startup

## Observability Push Internals

HybridClaw can forward audit-derived events to HybridAI ingest:

- endpoint: `POST /api/v1/agent-observability/events:batch`
- token source: `POST /api/v1/agent-observability/ingest-token:ensure`
- source table: local `audit_events`, ordered by `id`
- stream identity: the install's node id (`identity/instance-id.json` in the
  data dir), sent as `node_id` when the ingest token is requested
- agent: each batch carries one `agent_id`, taken from the run's durable
  `session.start.executingAgentId`. All events in that session/run use this
  identity, including app-generated session IDs and delayed uploads after an
  agent switch. An event of a run with no `session.start`, such as session
  maintenance, is exported under the `executingAgentId` it carries itself.
  Records without a captured execution identity retain the
  session-key/default-agent fallback; already exported history is not rewritten.
- persisted cursor: `observability_offsets`, keyed by ingest URL and node ID;
  cursors from other nodes and retired bot/agent keys are never reused
- cached ingest tokens: `observability_ingest_tokens`, reused until ingest
  answers 401/403, then rotated once with `rotate: true`

Runtime diagnostics:

- `GET /api/status` returns an `observability` status block.

## Local LLM Providers

HybridClaw can route agent turns to locally running LLM servers instead of
(or alongside) cloud providers. Four backends are supported:

- **Ollama** — default base URL `http://127.0.0.1:11434`
- **LM Studio** — default base URL `http://127.0.0.1:1234/v1`
- **llama.cpp** — default base URL `http://127.0.0.1:8081/v1`
- **vLLM** — default base URL `http://127.0.0.1:8000/v1`

Local backends are disabled by default and are probed only after an operator
enables them.

Enable and configure a backend with:

```bash
hybridclaw auth login local <backend> [model-id] [--name <endpoint>] [--base-url <url>] [--api-key <key>] [--thinking-format qwen] [--no-default]
hybridclaw auth status local
```

Runtime details:

- Configuration is stored in `~/.hybridclaw/config.json` under `local.*`.
- Each backend gets its own `enabled` flag and `baseUrl`.
- Additional same-type endpoints are stored in `local.endpoints[]`; endpoint
  names become model prefixes such as
  `haigpu2/mistralai/Mistral-7B-Instruct-v0.3`.
- Named endpoints carry a fail-closed privacy `zone` and can provide
  `pricing.inputEurPerMillion` / `pricing.outputEurPerMillion` for usage
  accounting. Missing zones resolve to `cloud`; missing prices stay unknown.
- Local models are prefixed with the backend name (e.g. `lmstudio/qwen/qwen3.5-9b`,
  `ollama/llama3`).
- Special model behavior is explicit in `modelBehavior`, for example
  `thinkingFormat: "qwen"`.
- The gateway discovers running backends at startup and exposes reachable
  models in `gateway status` and the TUI/Discord model picker.
- Worker pools are keyed by backend/provider signature, so changing the local
  target or auth for a session respawns the pooled worker without reusing stale
  runtime state.
- Local backends no longer imply separate workspaces. A session keeps the same
  workspace as long as it stays bound to the same agent, even when the model or
  provider changes.
- Local backends should be used with `--sandbox=host` since there is no
  need to route local traffic through Docker networking.

Container-side adaptations for local models:

- **Thinking extraction**: `<think>...</think>` blocks (used by Qwen and
  similar reasoning models) are stripped from visible output and logged
  separately.
- **Tool-call normalization**: XML-style `<tool_call>` tags and malformed
  JSON tool calls from smaller models are parsed, repaired, and normalized
  into the standard OpenAI tool-call format.
  A completed final answer takes precedence over tool markup found only in
  reasoning. Qwen-compatible thinking-only recovery and explicit calls in the
  actual response retain their existing behavior.

## Model Request Retries

The worker input builder resolves the request or scheduled task effort before
the agent's `reasoningEffort` default. It checks HybridAI support for the
selected execution model after routing. A worker can take a different effort
on its next turn without restarting. Auxiliary routing policies stay separate.

Worker reasoning effort reaches Nebius as `reasoning_effort` and
OpenRouter as `reasoning: { enabled, effort }`. Omitting effort keeps provider
defaults. These options leave the native output-token budget unchanged.

Primary and auxiliary calls (including image analysis, web extraction and
compaction) share the worker's retry policy. Temporary connection failures,
rate limits and supported transient server errors retry the same model and
request, with exponential backoff and jitter. The default is three attempts;
`HYBRIDCLAW_RETRY_ENABLED`, `HYBRIDCLAW_RETRY_MAX_ATTEMPTS`,
`HYBRIDCLAW_RETRY_BASE_DELAY_MS` and `HYBRIDCLAW_RETRY_MAX_DELAY_MS` control both
paths. Provider `Retry-After` values up to 60 seconds are respected; longer
requested waits fail the call.

Authentication, credit, permission and invalid-request errors fail immediately.
Truncated image analyses remain errors. Retrying a model request does not replay
tools or select another model, and no new attempt starts after worker shutdown.
The primary call also refuses replay after partial text has reached the user.
Retries can incur additional provider usage if the failed request was processed
before its connection was lost.

A final model response with `finish_reason: length` reports an output-token-limit
error for both local and remote providers. Partial text or reasoning-only output
does not complete the task. Prior tool results, artifacts and token usage remain
available; this check does not retry the call or replay tools.

## Activity-Based Agent Timeout

Successful streaming provider responses use a 90-second idle deadline for body chunks,
including JSON returned instead of an event stream. Each received chunk resets
that deadline; a longer response can complete while data continues to arrive.
An idle JSON body is cancelled and surfaces the same retryable timeout as SSE.

The IPC read timeout (default `CONTAINER_TIMEOUT = 300_000 ms`) now supports
activity-based deadline extension:

- An `ActivityTracker` is created per agent turn and passed to `readOutput()`.
- The host runner (and container runner) call `activity.notify()` whenever
  agent stderr shows progress — text deltas, tool execution output, or
  stream debug lines.
- Each `notify()` call resets the timeout deadline, so a slow model making
  steady progress is never killed prematurely.
- If the agent goes silent for the full timeout window, the turn is aborted
  with a timeout error.

This is particularly important for local models that may take 30+ seconds
per iteration and easily exceed a fixed 5-minute wall clock over multiple
tool-call rounds.

Server-managed `/v1/chat/completions` requests accept
`X-HybridClaw-Timeout-Ms`, a positive integer duration in milliseconds. The
budget starts before body/media preparation and can shorten existing wall-clock
limits, never extend them. Activity does not renew it. Malformed values return
400; expiry while preparing the request returns 408. Client-managed tools and
decision completions reject this header with 400 because they do not use the
agent worker's deadline enforcement. Omitting it preserves existing limits.

## Request-Scoped Agent Replies

Server-managed `/v1/chat/completions` requests can set `reasoning_effort` to a
canonical HybridClaw effort. The gateway validates it and forwards it through
the native agent to the provider. Omit it to use the agent's default or, if
unset, the model's default. Invalid
values, client-managed tools and decision completions return 400 rather than
silently ignoring the option. This parameter does not change approval policy,
output-token budgets or execution deadlines.

Every executor request carries a random `requestId`. The agent writes its
reply to `output-<requestId>.json` in the session IPC directory (naming in
`packages/shared/src/ipc-output-files.ts`), and `readOutput()` waits for that file
only. The reply is untrusted: before anything reads it, the gateway checks it
against `ContainerOutputSchema` in `packages/contracts/src/agent-io.ts`, the
one definition of the gateway ↔ agent messages, plus the shared tool-history
and token-usage validators. A reply that fails becomes an error result.

- A stopped agent's SIGTERM handler still answers its in-flight request, with
  the tool calls that ran and any delegations it had queued. The interrupted
  read waits up to 2 s for that reply and keeps its validated tool history and
  known usage counters. Late approvals, side effects, and success results are
  discarded. A reply that lands later stays in the stopped request's own file,
  which no later request reads; the next request's `cleanupIpc()` deletes it.
- An interrupted container leaves the pool immediately, so the next turn starts
  a fresh container instead of reusing one that `docker stop` is still shutting
  down.
- Requests without an id reply in `output.json`; the gateway also accepts that
  file from agent images built before request ids.

## IPC Wakeups And Reconciliation

Both IPC readers watch the session directory before their first file check.
Directory notifications wake them promptly, including when an atomic reply
rename replaces a file. Notifications received between a check and a wait are
remembered, and repeated events coalesce. Event filenames and event counts are
never used to select or authorize a payload: readers recheck the expected paths,
verify follow-up input authentication, and keep replies scoped to their request.

Readers also reconcile from disk once per second, bounded by their idle and
wall-clock deadlines. This covers missing events and unavailable or failed
watchers on [Docker and virtualized filesystems](https://nodejs.org/docs/latest-v22.x/api/fs.html#caveats).
An explicit total wait limit remains independent of the inactivity window and
can be shorter than it; activity refreshes only the inactivity deadline.
Worker exit and shutdown state are checked on each wakeup or reconciliation;
gateway interrupts wake the output wait immediately. Watchers, wait timers, and
abort listeners close when the read finishes, including timeout and interrupt.
Machine-only input, health, and output JSON is compact.

This reduces gateway/worker handoff latency and idle filesystem checks. The
handoff occurs on reused-worker input and final replies; tool calls within a
turn do not each pay this cost. Expected savings are tens of milliseconds,
depending on notification delivery; missed events can take up to one
reconciliation interval to recover.

## Authenticated Agent Input

The agent's first request arrives on stdin, a channel the agent's own tools
cannot write. It carries a random per-worker secret that the gateway keeps in
memory and never writes to disk or the environment.

Every later turn arrives as `input.json` in the session IPC directory, which the
agent can also reach. So the gateway wraps each follow-up in an authenticity
envelope keyed by that secret (`packages/shared/src/ipc-input-auth.ts`), and the
agent runs a follow-up only when the envelope verifies against the secret it
received on stdin. Input it cannot verify is dropped, never run.

`health-input.json` is a liveness probe only: the agent reads just the nonce to
echo and never turns a health file into a turn, so it needs no envelope.

## Mid-Turn Steering

`POST /api/chat/steer` hands a note to the turn running in a session. The
agent makes an inbox directory, `steer-<requestId>`, in the IPC directory when
it takes a request of a user turn; the gateway delivers a note by renaming a
finished file into it, signed with the per-worker secret like follow-up input
(`packages/shared/src/steer-inbox.ts`). An agent image without steering makes no
inbox, so its turns refuse every note. The agent shows waiting notes to the
model:

- after the tool call (or parallel batch) that is running: calls of the same
  model step not yet started are answered `Not run`, and the note follows as a
  user message, so the model re-plans with it
- where the turn would end (a final answer, a reaction, a stall, an approval
  request or denial): the agent renames the inbox to `steer-<requestId>.closed`
  first and drains it. With notes it reopens the inbox, adds them as a user
  message and calls the model again; the reply so far stays the start of the
  reply. Without, the inbox stays closed and the turn ends.

A delivery after the close fails, so the route answers `accepted: false` and
the client sends the note as a turn of its own; one before it is drained. The
gateway also refuses notes once the request has returned, once `/stop`
interrupted it, under confidential redaction, and for automatic turns
(full-auto, goals, schedules, heartbeats, fan-out). A turn waiting for approval
has no running request, so notes go as turns; `yes <id>` answers still go
through `/api/chat`. Notes the model was shown are stored as user messages
between the turn's message and its reply. A note accepted just before the turn
fails or is stopped is dropped with the turn and not stored. When model routing
escalates, the next request starts from the turn's messages, so it is offered
every note of the turn again.

The web console keeps its composer open while a reply runs. A text message
goes to `/api/chat/steer`; one the route refuses, or one with attachments,
waits above the composer and is sent as a turn once the reply ends. `/stop`
stops the reply, and an empty send stops it too.

Tool approvals and intent reviews receive the complete current user request,
including trailing constraints and text parts. The bounded status excerpt is
not their source of intent. A worker adds verified steering to its local
approval context only after showing it to the model; queued, forged and
previous-request notes do not enter that local context. Shown notes are held for
the active request and reset when it ends or a new worker starts. Delegated file
preservation instead uses the gateway-owned root context described above. The
gateway owns the stored messages used to resume work.

### Autonomous continuation ownership

Full-auto schedules, watchdogs, progress and completion are bound to the runtime
and run that created them. A continuation due during an active run waits for
that run to finish. Disposal invalidates every callback; goal continuations use
a separate run lease so an old finalizer cannot finish a replacement goal run.
Durable enablement and goal status retain their existing restart behavior.

## Agent Shutdown

When the gateway stops an agent process, for example to interrupt a turn, the
agent receives `SIGTERM` (through `docker stop` in container mode). It writes
the interrupted reply to its in-flight request's reply file at once, keeping
the tool calls that already ran, and then closes its browser sessions and MCP
servers, which can take seconds. From the signal on, the agent starts nothing
new:

- no model call, tool approval, tool run, or later reply; a model or tool
  result still in flight when the signal arrives is dropped
- no `input.json` or `health-input.json` is consumed, because the replacement
  agent that the runner starts for the next turn can share the session's IPC
  directory

Each of these entry points checks the latch in
`container/src/shutdown-latch.ts`; a new entry point must check it too.

## Session Reset Workflow

Gateway `reset [yes|no]`, TUI `/reset`, and Discord `/reset` share the same
runtime flow:

- `reset` stages a pending confirmation containing the current agent workspace
  path.
- `reset yes` stops any in-flight execution, clears session history, resets
  per-session model/chatbot overrides plus RAG to defaults, and removes the
  current agent workspace.
- If a workspace has been recreated before the next turn, HybridClaw drops
  stale transcript history for that session so conversation state stays aligned
  with the new workspace and tool surface.

### Scheduled execution and delivery

Routine editions project their existing result and delivered fields as executing,
delivery pending, or settled. A settled edition cannot execute or deliver again;
a pending delivery reuses the first saved payload. Each delivery attempt tracks
execution separately from delivered, queued, or suppressed transport outcomes.
A remote acknowledgement lost after acceptance remains an uncertain delivery.

## Agent And Session Model

HybridClaw now distinguishes between agents and sessions explicitly:

- an **agent** owns a workspace, optional default model, optional default
  chatbot, and durable memory
- a **session** is a channel/client conversation handle that binds to an agent
- changing the model/provider for a session does not change the workspace
  unless the session is switched to a different agent

Current resolution order for a turn:

1. request/session chooses the session
2. session chooses the bound `agent_id`
3. agent chooses the workspace and agent defaults
4. effective model is resolved from request/session override first, then agent
   default, then global defaults

Operational surfaces:

- `agent`, `agent list`, `agent switch <id>`, `agent create <id> [--model <model>]`
  are available through gateway commands, TUI, web chat slash-text, and
  Discord slash/text commands
- `status` includes the current session agent and, when configured, delegate
  model usage and local-token share
- `/agents` shows both logical agents and per-session runtime cards

## Agent Tool And Runtime Internals

Container-side sandboxed tool families:

- file tools: `read`, `write`, `edit`, `delete`
- search tools: `glob`, `grep`
- shell: `bash`
- memory and session tools: `memory`, `session_search`
- delegation: `delegate`
- web extraction: `web_fetch`
- optional browser automation: `browser_*`

`write` creates files exclusively by default. To replace an existing text file,
read its complete contents and pass `overwrite: true` and `expected_content`
containing those exact contents, including trailing newlines. A missing file or
content mismatch rejects the replacement without changing the target. Empty
files require `expected_content: ""`. If the only missing bytes are the final LF or
CRLF, the error identifies that ending. After a stale-write error, read again and
reconsider the change instead of retrying with the old contents. Use `edit` for
targeted substitutions. Replacement text must be a string: omitted or non-string
`new` / `new_text` values fail without changing the file. An explicit empty string
still deletes the matched text. Daily memory `write` and `replace` follow the same
rule for `content` and `new_text`; clearing a whole daily note also requires
`confirm_overwrite: true`.

Successful `write` and `edit` calls check JSON syntax for `.json` files up to
256 KiB. Invalid JSON adds an advisory warning to the tool result; the requested
bytes remain saved, including intentionally invalid test fixtures. Larger JSON
files report that the automatic check was skipped. This checks syntax only,
not schemas or correctness, and does not apply to shell writes or other formats.

The optional `edit` count is a positive safe integer (default: one) limiting
replacements among the original, nonoverlapping matches. Inserted text is never
searched again, and the result reports the actual replacement count. Replacement
strings are literal in both `edit` and daily-memory `replace`: sequences such as
`$&` are saved as supplied.

Publication is atomic, and cooperative `.lock` directories serialize `write` and
`edit` checks and replacements across workers, including task sandboxes. An edit
uses the complete bytes it read as its expected content. A change detected since
that read rejects the edit before publication. These checks use current disk
state and survive worker replacement. Node writers record a unique owner entry
inside each lock directory. A contender reclaims it only when its boot and PID
namespace match and the operating system confirms that the owner PID is absent.
Age alone never establishes that a writer died. Unknown, incomplete, malformed,
and foreign-namespace owners, including empty task-sandbox locks, fail closed;
remove those only after independently verifying that no writer remains active.
Recovery removes the unique owner entry before the directory, so competing
reapers cannot remove a fresh writer's lock. External editors,
`bash`, and generated-artifact tools do not participate in this protocol;
a change they make during the check/publication window can still race a write.
These controls supplement existing path and approval checks.


Local `vision_analyze` inputs, including fallback paths and artifact aliases,
share file-tool dependency checks. A vision call waits for a preceding write,
edit, or delete of the same path, including the mutation's interruption window.
Independent files, concurrent image reads, durable snapshots, and remote images
can still share a batch. Unknown paths run alone. Scheduling never replaces
normal path permissions or approvals.

Prompt and runtime internals:

- no-progress evidence for repeated discovery and unchanged HTTP collections is
  invalidated after an executed possible write, including a partial failure.
  A blocked write keeps that evidence; the loop guard does not grant permissions.
- session compaction with pre-compaction memory flush: complete instructions
  are processed in bounded batches, duplicate failed requests are collapsed,
  and a batch counts as saved only with an append confirmed in the daily note
  or an explicit no-memory skip; model claims alone do not mark the flush
  complete. The flush is best-effort: the first batch that saves nothing is
  logged and ends the flush, and compaction or automatic session reset
  proceeds either way. Compacted messages stay in the archive and the summary,
  and a reset keeps the previous session's messages. A compaction whose
  summary the model fails to produce fails as a whole: the stored summary and
  messages stay as they were, no archive is left, and it is tried again,
  flush included, after the next turn. Overlapping compactions of one session
  share one flush and one compaction.
- prompt hook pipeline: `bootstrap`, `memory`, `safety`, `proactivity`
- hook config lives in `config.promptHooks`
- delegated agent runs persist request logs, audit tool events, and model
  usage under `delegate:d<depth>:<parentSessionId>:...` child session ids
- a delegated agent gets its parent's tools, MCP and plugin tools included,
  except `cron`, `memory` and the browser tools that wait on a user; a child
  that hits an approval gate reports `blocked` instead of asking
- A terminal policy refusal also reports `blocked`, with its tool receipt and
  reason. A denial recovered during a run does not prevent a final completion;
  ordinary result text mentioning a block does not change its status.
- `delegate` waits for its children and returns their reports as the tool
  result; with `background: true` the parent turn ends and a later
  `delegate:results` turn wakes the parent with the reports, hidden from
  history views
- Waiting delegation resolves an execution worker to its unique active
  conversation owner. Released, aborted or ambiguous worker aliases cannot
  identify a parent; no durable alias session is created.
- Waiting and queued children inherit the trusted parent execution workspace,
  including nested children; task roots are never taken from tool arguments.
  Scope workspaces and restrictions take precedence. Conflicting roots for an
  active worker alias fail closed. These contexts live on the gateway and are
  released with their request or child; worker restarts cannot change them.
- Each live delegated child has its own exact callback identity and model.
  Nested calls inherit that child's model unless the caller or configured
  delegate model selects another; a completed child's context is released.

## PDF reading

Current-turn PDF attachments and explicit local PDF paths receive a bounded
`[PDFPreview]` in user content, before confidential text redaction. The preview
contains up to four files, four pages per file and 6,000 text characters per
file, with original page numbers, omitted-page counts and truncation flags.
The preview is never a system instruction. Selected pages accompany it as native
PDF content on the official OpenAI Responses and Anthropic Messages endpoints.
Other endpoints, including Qwen/vLLM, Ollama, Codex and Gemini's OpenAI-compatible
API, receive rendered page images. Claude CLI receives text only. Vision support
and native PDF endpoint support are separate: known text-only models receive
text. Explicit OpenRouter input-modality metadata takes precedence over the static
catalog. The gateway waits for cached discovery before selecting visual capability,
including the first turn after startup. Missing modality remains unknown and
negotiates support through the endpoint. Explicit
media rejection retries native PDF → images → text, never after a streamed text
or thinking delta. Authentication, network and unrelated errors are not retried
by this fallback. Text-only delivery always reports unavailable visual coverage.

The existing `read` tool accepts `pages` (up to four pages per call) and `render`
(`auto`, `never`) for PDFs. Reads are capped at 50 MiB and 24,000 text
characters. `auto` delivers every selected page directly to the active
model, preserving charts even on text-rich pages; `never` requests text only.
No separate vision-model call is needed. Native uploads contain only selected
pages, with a mapping back to original page numbers. For full-document tasks,
read every relevant page batch. A page is not empty merely because extraction
returned no text.

A disposable process renders the selected page images. If native rendering
segfaults on a batch, the reader retries each selected page once in a fresh
process. If rendering still fails, the reader returns the extracted text,
reports the missing images, and continues to serve subsequent reads.

PDF page and standalone-image snapshots live in workspace `.visual-snapshots/`, addressed by SHA-256. Tool
history stores validated references, not base64 payloads. Worker replacement
and provider changes reconstruct the appropriate representation from these
snapshots. Missing, modified or oversized snapshots produce an explicit coverage
warning and require re-reading the source. Each snapshot and each request's
visual payload are limited to 20 MiB; token estimates reserve 4,000 tokens per
selected page. Snapshots follow workspace retention and may be deleted when
retiring its history; deleting live snapshots makes those references unavailable.
Earlier attachment access is reconstructed from stored conversation metadata.

PDF reads use the normal read approval and sandbox boundary. Gateway-supplied
media paths are scoped to the session, never the entire media cache. Snapshot
loads accept hashes rather than paths, reject symlinks, validate size and verify
content integrity. Parsing uses the bundled, lazily loaded PDF skill runtime.
Document text and visuals remain untrusted user data. Confidential text redaction
disables binary PDF/image delivery, including historical snapshots and auxiliary
file/browser vision calls, because text redaction cannot sanitize document bytes
or pixels. The gateway sends visual-data permission independently of the primary
model's image capability. A text-only primary can use an otherwise permitted,
configured auxiliary vision model; a confidentiality block cannot be bypassed by
switching models. Image-source fallback is used only when loading the preferred
source fails. Once its bytes are loaded, provider errors retain that source;
bounded provider retries reuse the same image and model. They do not download
an alternate image or start another inference sequence through the fallback.
Both flags and tool-call permission snapshots are rebuilt from
each ContainerInput after worker replacement. Rendering or delivery alone
does not prove model accuracy; coverage and extraction/render errors stay explicit.

`read` searches PDF text with `query` (literal text, up to 256 characters),
returning page numbers and snippets before a separate `pages` read. A PDF query
cannot be combined with `pages` or `render` in the same call. Each search
covers at most 500 pages and 20 matching pages, reporting unsearched and sparse
pages. It does not OCR scans. The model chooses search queries and page selections
through `read`, using the attachment paths and conversation context. Automatic
previews cover the first four pages of current-request PDFs; they do not interpret
the user's question, search for captions, or select pages for follow-ups. Further
reads use the session-authorized attachment paths without shell conversion or
optional cleanup.

PNG, JPEG, GIF and WebP reads deliver normalized PNG pixels directly to the main
model using the same visual snapshot, replay and confidentiality boundary.
Inputs are capped at 10 MiB and output at 1600px; animated GIF reads cover only the
first frame. Unsupported binary files fail instead of producing UTF-8 garbage.
vLLM's “At most 0 image(s)” rejection is treated as unavailable vision; the
text-only response explicitly reports that the image could not be inspected.


### Mobile approval review facts

Pending approvals may include `reviewArguments`, a JSON string containing a
projection of the exact pending connector call. It is separate from the shortened
`commandPreview`, allowing mobile clients to review complete email bodies and
attachment names/paths before sending. Both IPC runners and the chat event retain
this optional field; a proxy serving phones must forward it unchanged.

The producer allowlists review fields and removes credential fields and attachment
bytes. Reviews larger than 256 KiB are omitted as a whole, never truncated into a
misleading partial message. Unknown or missing details remain unknown. The field
is presentation data: approval ID binding, expiry, execution arguments and allowed
grant scopes are unchanged. It carries message content over the existing private
approval transport and must not be included in diagnostic logging. Attachment paths
use the client's authenticated document reader; metadata without a path cannot
supply an attachment-content preview.

### Approval coordination

The gateway owns durable prompt presentation and response claims. Its lifecycle
is `pending → claimed → handed_off`, with `expired` and `superseded` terminal
outcomes. Handoff records acceptance for processing, independent of tool success.
Only pending prompts produce actionable approval cards. The worker remains the
authority for exact executable arguments, approving identity, and trust scope.

Claims, rollbacks, expiry, and cleanup are guarded by session ID, approval ID,
and a rotating claim identity. Replacement is durable before any asynchronous
button cleanup, which only touches the captured old prompt. Cleanup failure
cannot restore an actionable card or remove its replacement. A response turned
away before handoff (the shutdown drain, or a connector save that fails or times
out) rolls its claim back, so the same answer can be resent. A restart retains
claimed prompts without authorizing or replaying them; request the action again
when a response was interrupted before handoff. Dispatch failures after handoff
also require a fresh request rather than automatic approval retry.

Upgrade note: gateway prompt snapshots without lifecycle state and claim identity
are ignored on hydration. Re-request those pending actions after upgrading; worker
approval records do not acquire consent from gateway snapshots.

The worker keeps only pending executable requests in its existing shared workspace
file. Denial, revision, expiry, and approval for replay consume pending records;
these are worker outcomes, not gateway handoff states. Saving a session's requests
and pruning expired requests hold the shared memory-file lock across the complete
read/modify/atomic-write transaction. Concurrent sessions retain each other's
requests. Reads reject malformed state, and write or lock failures propagate
before consent can grant replay or trust. Lock acquisition waits synchronously
for at most the existing five-second bound because policy evaluation is synchronous.
Confirmed dead owners in the same boot/PID namespace are recovered using the
file-write transaction protocol; unknown owners remain locked. The file format
and worker validation of arguments, user, session, and pinned one-time scope
are unchanged.
