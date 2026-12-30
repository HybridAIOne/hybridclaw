---
title: Configuration
description: Runtime files, major config keys, and where HybridClaw stores its state.
sidebar_position: 3
---

# Configuration

HybridClaw creates `~/.hybridclaw/config.json` on first run, and the running
gateway hot-reloads most runtime settings when the file changes. If the
gateway's file watcher cannot run (for example under file-descriptor
pressure), it falls back to detecting config changes via periodic stat
polling. One-shot CLI commands read the config once at startup and do not
watch the file.

A client with an older schema can read compatible settings, such as the
gateway URL, from a newer `config.json` at startup. The client leaves the file
and its revision history intact. Edits, reloads, and revision restores require
a HybridClaw version that supports the schema on disk. Older supported schemas
migrate at startup.

Use `config.example.json` as the reference shape when you need to inspect the
full runtime config surface before editing your local file.

Use `hybridclaw config` to print the active runtime config,
`hybridclaw config check` to validate only the config file itself,
`hybridclaw config reload` to force an immediate in-process hot reload from
disk, `hybridclaw config get <key>` to print one resolved dotted key,
`hybridclaw config set <key> <value>` to edit an existing dotted key path
without rewriting the whole file manually, and
`hybridclaw config revisions [list|rollback <id>|delete <id>|clear]` to audit
or restore tracked config snapshots.

## Runtime Files

- `~/.hybridclaw/config.json` for typed runtime config
- `~/.hybridclaw/credentials.json` for encrypted runtime secrets
- `~/.hybridclaw/credentials.master.key` for the local owner-only fallback
  master key when no external key source is configured
- `./.confidential.yml` or `~/.hybridclaw/.confidential.yml` for optional
  confidential-info rules used before model calls and by audit leak scans
- `~/.hybridclaw/codex-auth.json` for Codex OAuth state
- `~/.hybridclaw/data/hybridclaw.db` for persistent runtime data
- `~/.hybridclaw/data/config-revisions.db` for tracked runtime config history
- `~/.hybridclaw/data/memory-consolidation-state.json` for the last successful
  dream-consolidation timestamp
- `~/.hybridclaw/data/browser-profiles/` for shared browser login state
- `~/.hybridclaw/data/uploaded-media-cache/` for shared locally staged inbound
  media from built-in channel transports such as email, Telegram, WhatsApp,
  and Microsoft Teams
- `~/.hybridclaw/data/agents/` for agent workspaces, session files, and related
  runtime state

HybridClaw does not keep runtime state in the current working directory.
Project-local `.confidential.yml` is an opt-in rule file rather than runtime
state. If `./.env` exists, supported secrets are imported once for
compatibility.
Headless or containerized deployments should prefer `HYBRIDCLAW_MASTER_KEY` or
`/run/secrets/hybridclaw_master_key` instead of the local fallback key file.
If the key is missing or wrong, HybridClaw runs without the stored secrets and
leaves `credentials.json` alone: saving a secret fails until the key is back,
and the gateway does not start while a setting refers to a stored secret. To
give up a secret, run `hybridclaw secret unset <name>`. To start over without
any of them, delete `credentials.json`.
Set `HYBRIDCLAW_DATA_DIR` to an absolute path when you want to relocate the
entire runtime home, including config, credentials, SQLite data, browser
profiles, and agent workspaces.

## Nebius Token Factory

Use `hybridclaw auth login nebius` to configure a Token Factory API key in the
encrypted credential store. Headless deployments can supply `NEBIUS_API_KEY`.
This is a Token Factory key, separate from a Nebius Cloud IAM credential.

The `nebius` configuration section contains `enabled`, `baseUrl`, and `models`.
Its API endpoint is `https://api.tokenfactory.nebius.com/v1`; model IDs use the
`nebius/` prefix, for example `nebius/zai-org/GLM-5.3-Flash`. Model discovery
uses the authenticated `/models` endpoint. Nebius is a cloud provider and uses
the same confidentiality and routing boundaries as other remote providers.

Nebius GLM-5 agent requests use 131,072 output tokens when no model output
limit is discovered. Discovered output limits are honored directly. This
operational fallback is separate from the provider's output ceiling and model
context window. Other Nebius models retain the service default when no output
limit is known. Explicit auxiliary task budgets retain their configured limits.

See the [Token Factory documentation](https://docs.tokenfactory.nebius.com/)
for model availability and billing.

## Seeding Config At Gateway Start

Container hosts can pass deployment settings in `HYBRIDCLAW_CONFIG_SEED`
instead of running CLI commands against a booted gateway. The gateway applies
the seed to `config.json` at start, before it loads plugins:

```json
{
  "set": { "deployment.mode": "cloud", "deployment.public_url": "https://agent.example.com" },
  "disabledTools": ["web_search"],
  "disabledSkills": ["search.web"],
  "plugins": ["/app/plugins/media-tools"]
}
```

Each key behaves like its CLI command: `set` like `config set`,
`disabledTools` like `tool disable`, `disabledSkills` like `skill disable`, and
`plugins` like `plugin reinstall --yes`. Entries that already hold are skipped,
and other disabled tools and skills are kept. An invalid seed or an unknown
config key stops the gateway from starting. Plugin tools register after the
seed, so a `disabledTools` name that is not a built-in tool is written as given
and logged as a warning. Skills are disabled after the seed's `plugins` are
installed, so `disabledSkills` can name a skill a seeded plugin ships; a name
no skill answers to is skipped with a warning.

`pluginConfig` optionally maps installed plugin IDs to configuration objects.
It merges the supplied top-level settings after installation and before plugins
load, preserving other settings and unrelated plugins. A plugin supplied in
`plugins` can be configured in the same seed. An unknown plugin ID is rejected.
Credentials belong in the secret store or process environment, not the seed.

## Config Revision History

HybridClaw records runtime config snapshots whenever `config.json` changes
through the CLI, gateway commands, or background reload paths.

- `hybridclaw config revisions` lists tracked snapshots with actor, route,
  timestamp, and content hash metadata
- `hybridclaw config revisions rollback <id>` restores one saved snapshot back
  into `config.json`
- `hybridclaw config revisions delete <id>` removes one saved snapshot
- `hybridclaw config revisions clear` deletes the stored history for the active
  config file

Tracked routes are sanitized before storage so host-specific home paths do not
leak into the saved revision metadata.

## Recovery From Invalid Config Files

If `~/.hybridclaw/config.json` becomes invalid JSON, HybridClaw records the
load error and falls back to in-memory defaults until the file is repaired.

Interactive `hybridclaw onboarding` and related local setup flows can then:

- restore the last known-good saved config snapshot when one exists
- otherwise roll back to the newest saved config revision from
  `~/.hybridclaw/data/config-revisions.db`
- otherwise tell you to repair `config.json` manually before rerunning setup

Use `hybridclaw config revisions` any time you want to inspect or restore the
saved revision history directly.

## Important Config Areas

- `container.*` for execution isolation, including `sandboxMode`, `memory`,
  `memorySwap`, `cpus`, `network`, `binds`, and `persistBashState`
- `container.persistBashState` controls whether `bash` tool calls reuse shell
  state (`cd`, exported env vars, aliases) for the active runtime session
  (`true`, default) or start fresh on each call (`false`)
- `container.warmPool.*` controls the adaptive idle runtime pool used by host
  and container execution. `enabled` turns the pool on, `minIdlePerActiveAgent`
  and `maxIdlePerAgent` bound per-agent prewarming, `trafficWindowMs` decides
  which agents count as recently active (an agent's idle workers stop within a
  minute of it leaving that window; an agent that the mobile app has reached
  stays active until the gateway restarts), `coldStartBudgetMs` is the target
  startup budget, and `memoryPressureRssMb` trims idle entries under memory
  pressure. Idle workers connect the configured MCP servers while they wait
  for their first turn.
- `container.binds` for explicit host-to-container mounts in
  `host:container[:ro|rw]` format; mounted paths appear inside the sandbox
  under `/workspace/extra/<container>`
- legacy `container.additionalMounts` JSON is migrated into `container.binds`
  on startup; update config files to use `binds` before `additionalMounts` is
  removed
- `browser.provider` selects the browser automation backend. `local` (the
  default) is a Chromium on this host, configured by `browser.local.*`
  (persistent profile root and headed mode). Every other value names a browser
  provider plugin, and browsing fails with an install hint until a plugin
  registers that kind; it never falls back to `local`. HybridClaw bundles four,
  each with the id of its kind: `managed-cloud`, `browser-use-cloud`,
  `camofox`, and `mac-cua`. See
  [Browser Provider Plugins](#browser-provider-plugins). Turns from the mobile
  app (`client: "mobile"`) always use `local`, whatever this is set to: the app
  shows the agent's browser through the page and frame reports that only the
  local browser sends.
- `ui.navigation[]` controls the console top navigation strip. Each entry has
  `label` and `href`; optional `icon` values (`chat`, `agents`, `admin`,
  `docs`) select built-in console icons, and optional `image` values use a
  local image path such as `/icons/hybridai.png` or an HTTP(S) image URL.
- `ops.healthHost` and `ops.healthPort` for the gateway HTTP bind address and
  port; the default is loopback on `127.0.0.1:9090`
- `observability.*` for HybridAI audit-event forwarding, ingest batching, and
  runtime status reporting, including the target base URL, bot and agent ids,
  flush interval, and batch size
- `OTEL_ENABLED`, `OTEL_EXPORTER_OTLP_ENDPOINT`,
  `OTEL_EXPORTER_OTLP_PROTOCOL`, and `OTEL_SERVICE_NAME` for optional built-in
  distributed tracing export to OTLP collectors; see
  [Runtime Internals](../developer-guide/runtime.md)
- `SENTRY_DSN` runtime env value for optional Sentry gateway error reporting; `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`, and `SENTRY_TRACES_SAMPLE_RATE` are optional overrides. Deployments can pass the process-only `SENTRY_USER_ID` to attach a stable pseudonymous user identity. Set runtime values with `hybridclaw env set` and see [Runtime Internals](../developer-guide/runtime.md)
- `hybridai.baseUrl` for the HybridAI API origin; `HYBRIDAI_BASE_URL` can
  override it for the current process without rewriting `config.json`
- `hybridai.maxTokens` for the default completion output budget; the shipped
  default is `4096`; you can change it live with
  `hybridclaw config set hybridai.maxTokens <n>`
- `local.endpoints[]` for additional named local model endpoints. Each entry
  has `name`, `type` (`ollama`, `lmstudio`, `llamacpp`, or `vllm`), `enabled`,
  `baseUrl`, optional `apiKey`, optional `modelBehavior`, a privacy `zone`
  (`local`, `hai`, `region`, or `cloud`), and optional EUR-per-million token
  prices under `pricing.inputEurPerMillion` and
  `pricing.outputEurPerMillion`; omitted or invalid zones fail closed to
  `cloud`, and omitted prices are reported as unknown. Named models use
  `<name>/<model-id>`, for example `haigpu2/mistralai/Mistral-7B-Instruct-v0.3`.
  `modelBehavior` currently supports `thinkingFormat: "qwen"`.
- `routing.enabled`, ordered `routing.tiers[]`, `routing.defaultStart`, and
  `routing.escalationStickyTurns` define the model-routing ladder. Each tier
  has a unique `name` and an ordered, non-empty `models` list; models later in
  one tier are provider fallbacks, while later tiers are stronger escalation
  rungs. Remote model references must exist in the configured provider
  catalogs; named local endpoint references use `<endpoint>/<model-id>`.
  Unpinned agent turns start from the tier containing the agent model or from
  `routing.defaultStart`; heartbeat, scheduler, and full-auto turns start at
  the lowest tier. Retry-safe auth, rate-limit, server, malformed-tool-call,
  empty-output, and narrate-only failures can move to the next tier. A
  successful escalation remains the session floor for
  `routing.escalationStickyTurns` interactive turns (`0` disables stickiness),
  and `/escalate` raises the next unpinned agent turn by one tier. Explicit
  request and session model selections bypass the ladder. Enabling routing
  also enables the bundled `tier-router` middleware and rejects attempts to
  replace it with a custom path.
- **Models → Routing** stores separate model assignments per mode in
  `routing.tiers[].modelsByMode` (`auto`, `privacy`, `speed`, `cost`). Tier names
  and capability order are shared. The editor prefills modes from configured
  alternatives within that capability tier; higher-tier models are not copied
  into backup slots. Retry-safe failures escalate to the next tier automatically.
  The editor does not infer capabilities
  for unrelated catalog models. Changing a model edits only the displayed mode.
  `models` supplies the base pool for modes without explicit assignments.
- `routing.mode`: Cost chooses the lowest known combined input/output token rate
  among capable models. Privacy prefers local, private HybridAI, regional, then
  public cloud endpoints, and fallback never broadens the selected privacy zone.
  Speed chooses the lowest recent median successful execution time. Auto removes
  models dominated on both known price and time, then balances normalized cost
  and time equally. These are estimates: execution times include the work done
  by a turn, and token rates do not predict the final request bill.
- `routing.maximumZone` sets the execution privacy boundary: `local`, `hai`,
  `eu-provider`, `region` (EU hosting), or `cloud` (World, the default). Configure
  it in **Models → Routing** alongside mode-specific assignments. Optional live
  and comparison models are stored in `routing.concierge.model` and
  `routing.concierge.comparisonModel`. An empty value disables that classifier;
  adding a credential alone does not enable it. Comparison decisions do not
  change execution. `routing.showRoutingInfo` controls chat detail visibility
  and defaults to `false`; hiding it preserves stored accounting.
- The `local` maximum zone excludes remote execution models and cloud
  classifiers. Mode preferences cannot broaden the execution privacy boundary.
  Admin saves validate model references across mode assignments and reject
  changes that leave the selected mode without a permitted execution path.
- Speed measurements use the latest 20 successful tool-free executions per
  model in the current gateway process. Classifier calls and failed executions
  are excluded. With incomplete timing coverage, Speed and Auto use configured
  order and report that
  fallback in routing details. Restarting the gateway clears these samples.
- `codex.baseUrl` and `codex.models` for first-class Codex provider behavior.
- `openai.enabled`, `openai.baseUrl`, and `openai.models` configure the direct
  OpenAI Responses API provider. Store its API key as `OPENAI_API_KEY` in the
  encrypted runtime secret store and select models with the `openai/` prefix.
  Webchat read-aloud falls back to this base URL and key for authenticated,
  non-retained OpenAI TTS requests.
- `HYBRIDAI_FALLBACK_CHAIN` accepts a JSON array of fallback entries with
  `model`, optional `baseUrl`, `keyEnv`, `chatbotId`, and `agentId`. Gateway
  model calls use the chain for auth and rate-limit failures, then cool down
  the primary provider before returning to it.
- `anthropic.*` for first-class Anthropic provider enablement, base URL,
  auth method (`api-key` or `claude-cli`), and pinned `anthropic/...` model
  list. Store direct API keys as `ANTHROPIC_API_KEY` in the encrypted runtime
  secret store; Claude CLI credentials are managed by the `claude` CLI.
- `mcpServers.*` for Model Context Protocol servers; HybridClaw connects to
  them per session and exposes their tools as namespaced functions such as
  `server__tool`
- `mcpServers.*.toolBehavior` for operator-trusted MCP read concurrency.
  `trustAnnotations: true` trusts explicit server read-only annotations;
  `overrides` maps exact original tool names to `read-only` or `mutation`.
  Default: serial. Scheduling trust does not grant approval. See
  [MCP runtime notes](../developer-guide/runtime.md#mcp-runtime-notes) for the
  trust boundary, conflicting hints, and the shared eight-call cap.
- `tools.mcpToolMode` (`full` or `deferred`, default `full`) for how remote
  model requests see MCP server tools. `deferred` keeps them out of the
  model-facing tool array and reaches them through `tool_catalog` (list,
  describe, call) with unchanged permissions and approvals, which keeps
  requests under provider tool caps such as OpenAI's 128 definitions.
  In `full` mode, a tool whose server sets `_meta` `"hybridai/deferLoading":
  true` (HybridAI's catalog tools and rarely needed built-ins) still goes
  behind `tool_catalog`. Its input schema is available on discovery and
  stays out of the initial function definitions and catalog prompt.
  The other tools of a server load in the order it
  lists them until their schemas in the request reach 32,000 characters
  (about 8K tokens); the tool that crosses it and every one after it go
  behind `tool_catalog` too. Deferred tools are named in the prompt with their
  parameters, up to 40, so the model can call one without a list or describe
  step; the rest are found with `action=list`.
  Whatever the mode, a request to a provider with a tool cap (128 for
  HybridAI, `openai`, and `openai-codex`) that would exceed it defers every
  MCP tool and logs it; if the tools left still exceed the cap, the turn fails
  before the request is sent with the counts and a hint to disable an MCP
  server or plugin or restrict the agent's tools.
  `agents.list[].mcpToolMode` overrides it per agent. Local model requests use
  `tools.localToolMode` instead.
- `sessionReset.*` for daily and idle reset policy; the default policy resets
  both daily and after 24 hours idle at `04:00` in the gateway host's local
  timezone, and `sessionReset.defaultPolicy.mode = "none"` disables automatic
  resets. Turns that `/api/chat` marks with `client: "mobile"` never reset
  automatically, whatever the policy says: the phone app shows each chat as one
  continuous thread, and session compaction keeps it bounded
- `sessionRouting.*` for DM continuity scope and linked identities; the default
  `per-channel-peer` mode keeps DMs isolated by transport and peer identity,
  while `per-linked-identity` plus `sessionRouting.identityLinks` collapses
  verified aliases onto one shared main session
- `memory.decayRate`, `memory.consolidationIntervalHours`,
  `memory.consolidationLanguage`, `memory.semanticPromptHardCap`,
  `memory.embedding.*`, `memory.queryMode`, `memory.backend`,
  `memory.rerank`, and `memory.tokenizer` for built-in
  memory cleanup, prompt-time semantic recall limits, and live semantic
  retrieval behavior (`memory.backend` accepts `cosine`, `full-text`, or
  `hybrid`, while `memory.tokenizer` accepts `unicode61`, `porter`, or
  `trigram`; `memory.embedding.provider` accepts `hashed` or an id a
  plugin registers, such as `transformers` from the
  `transformers-embeddings` plugin, which holds its own model settings); `0`
  disables scheduled runs, `24` matches `dream on`, and `dream now` triggers
  an immediate local consolidation run
- `agents.defaultAgentId` for the default agent used by new requests, fresh
  web sessions, and channels without a binding when no agent is pinned
  explicitly
- `agents.channels` binds channels to agents, for example
  `{"msteams": "team", "email": "team"}`. A bound channel answers as its agent
  whatever the default is: Teams users without a user mapping, the top-level
  email mailbox, and new chats on the other channels. Changing the default
  first binds every channel that is on and has no binding to the agent it
  answered as, so activating an agent never moves a channel. A channel is on
  when its `enabled` is true; Discord when `DISCORD_TOKEN` is set, WhatsApp once
  linked. Set bindings with
  `hybridclaw agent bind <agent-id> <channel>...`
- `agents.list[].extends` names a parent agent. Model, skills, tools, local
  and MCP tool modes, chatbot ID, RAG, web search, proxy, budget, and A2A
  exposure resolve from the parent whenever the child leaves them unset, at
  read time, so editing the parent changes every child at once. Identity,
  display name, workspace, archived state, and org-chart links never inherit.
  Lists replace rather than merge, inheritance is one level deep, and a parent
  cannot be archived or deleted while active children extend it. A child
  that a channel user is assigned to is that person's personal agent: only
  their own chat reaches it, and `@name`, `@team`, `@all` and `/agent` in other
  chats skip it.
- `agents.list[].proxy` for agents that forward their turns to a hosted
  HybridAI chatbot instead of running the local agent loop. Proxy agents
  require `kind: "hybridai"`, an HTTPS `baseUrl`, `chatbotId`, and a
  SecretRef-backed `apiKey`; `conversationScope` can be `channel` or `user`.
  Proxied turns are still recorded in the local session, so `/thumbs` and
  channel reactions rate them and the feedback is forwarded to that chatbot.
  Other ratings are forwarded only when the session has an explicit chatbot ID;
  unlinked local agents keep ratings locally. Global model and observability
  bot defaults do not determine feedback ownership.
- `agents.list[].skills` and `agents.list[].tools` restrict which skills that
  agent may load and which tools it may call. Omit either key to leave the
  agent unrestricted, including for skills and tools installed later; an empty
  array means none. A tool entry with `*` matches every tool it fits:
  `hybridai__github_api__*` offers the GitHub connector and no other. A
  configured tool allowlist is intersected with the
  caller's allowlist, so it can only narrow a turn's toolset, and globally
  disabled tools (`tools.disabled`) stay off regardless. Edit both from
  `/admin/agents?tab=configure` or `hybridclaw agent config`.
- `agents.list[].webSearch.searxngBaseUrl` and
  `agents.list[].webSearch.searxngBearerTokenRef` override the global SearXNG
  instance and bearer SecretRef for a specific agent
- `agents.list[].budget.cap`, `agents.list[].budget.currency`, and optional
  `agents.list[].budget.unit` set a monthly cap for that agent. `unit`
  accepts `USD`, `EUR`, or `tokens`; when omitted, the budget uses the
  configured currency. The board budget chip shows spend against the cap, a
  soft warning fires at 80%, and at 100% the gateway refuses new turns for the
  agent (user, scheduled, goal, and full-auto) and pauses its active goals
  until the next UTC billing month or until the cap is raised. A turn already
  running when the cap is crossed finishes. The shared agent entry point checks
  the cap before worker startup, including for isolated scheduled tasks.
- `auxiliaryModels.<task>.maxTokens` limits that task's output across providers,
  independently of the model's advertised output capacity. A positive configured
  limit also applies when the task uses the session model. Vision defaults to
  8,192 output tokens when no positive limit is configured; set
  `auxiliaryModels.vision.maxTokens` for longer OCR or image analyses. This does
  not change the primary conversation's output budget. A vision response cut
  off by its output limit is reported as incomplete rather than a successful
  full analysis.
- `channelInstructions.*` for transport-specific prompt guidance injected into
  the runtime prompt; `channelInstructions.voice` is the right place for
  spoken-style rules such as "no markdown" or "keep replies short";
  `channelInstructions.slack_webhook` and
  `channelInstructions.discord_webhook` apply to outbound-only webhook
  delivery
- `skills.disabled` and `skills.channelDisabled.*` for static skill availability; workspace `.hybridclaw/policy.yaml` `skill.rules` route conditional skill-use permission through the generalized policy engine; `skills.installed[]` records lifecycle-managed package manifests; reviewed scanner bypass markers are created by `hybridclaw skill unblock <name>` or the Admin Skills page for one installed copy; `skills.autonomy.defaultLevel` and `skills.autonomy.rules[]` declare the permitted autonomy level for each agent/skill pair (`full-autonomous`, `low-stakes-autonomous`, or `confirm-each`) for upcoming default-action runtime enforcement; the shipped default is the conservative global `confirm-each`, not a per-skill-class default table
- `plugins.list[]` for plugin overrides and config; use `hybridclaw plugin config <plugin-id> [key] [value|--unset]` for focused edits
- `proactive.delegation.model` for pinning delegated subagent work to a dedicated model while the parent turn keeps its own session or agent model; leave it empty to use the parent model
- `auxiliaryModels.session_title` controls optional AI-generated session
  titles. When enabled, HybridClaw forwards up to 500 characters from the first
  user message to the configured auxiliary provider. Set
  `auxiliaryModels.session_title.provider` to `"disabled"` to skip this
  forwarding and leave recent-session titles derived locally from conversation
  previews.
- `auxiliaryModels.btw` routes `/btw` side questions and the web chat
  `/chat/ideas` page. Ideas send the agent's `SOUL.md`, `IDENTITY.md`,
  `USER.md`, and `MEMORY.md` plus excerpts from the requesting user's six most
  recent web chats with that agent to this provider on each generation.
- `auxiliaryModels.second_opinion` controls the default stronger model used by
  `/second-opinion`. Set its `provider`, `model`, and `maxTokens` when the
  automatic strongest-model selection is not the desired validator.
- `adaptiveSkills.*` for skill observation, amendment staging, rollback, and opt-in trajectory capture via `adaptiveSkills.trajectoryCapture.enabledAgentIds`
- Captured trajectories run through PII/secret redaction, and configured confidential-info rules preserve the documented `«CONF:<RULE_ID>»` placeholder format before trajectories are written
- `adaptiveSkills.trajectoryCapture.storeDir` controls trajectory storage; empty stores beside the runtime database, absolute paths are used as-is, and relative paths resolve under the runtime home directory
- Trajectory retention defaults to `adaptiveSkills.trajectoryCapture.retentionDays: 365` and can be overridden per agent with `adaptiveSkills.trajectoryCapture.retentionDaysByTenant`
- `imessage.*` for the dual-backend local or BlueBubbles iMessage transport;
  prefer storing the BlueBubbles password as `IMESSAGE_PASSWORD` in the
  encrypted secret store instead of plaintext config
- `telegram.*` for the Telegram Bot API transport; prefer storing the bot token
  as `TELEGRAM_BOT_TOKEN` or `telegram.botToken` via SecretRef instead of
  plaintext config; a running gateway usually hot-reloads Telegram config
  changes by restarting the integration in place
- `signal.*` for the Signal transport through a separately managed
  `signal-cli` compatible daemon; use `hybridclaw channels signal setup` to
  configure `signal.daemonUrl`, `signal.account`, and private-by-default DM or
  group policies before enabling inbound traffic. `signal.reconnectIntervalMs`
  controls event stream reconnect backoff, and `signal.outboundDelayMs`
  controls pacing between split outbound text chunks. HybridClaw Cloud gateway
  images include `signal-cli` on amd64 hosts for admin QR linking; arm64 and
  custom hosts can use an external daemon or sidecar
- `slackWebhook.*` for outbound-only Slack Incoming Webhook targets. Use
  `hybridclaw channel add slack_webhook --webhook-url <url>` to store each
  full webhook URL as an encrypted runtime secret, create or update
  `slackWebhook.webhooks.<target>.webhook_url`, and add the matching POST-only
  workspace network policy grant. Named targets are addressed as
  `slack_webhook:<target>` from the message tool
- `discordWebhook.*` for outbound-only Discord Incoming Webhook targets. Use
  `hybridclaw channel add discord_webhook --webhook-url <url>` to store each
  full webhook URL as an encrypted runtime secret, create or update
  `discordWebhook.webhooks.<target>.webhook_url`, and add the matching
  POST-only workspace network policy grant. Named targets are addressed as
  `discord_webhook:<target>` from the message tool
- `email.*` for the IMAP/SMTP transport; prefer storing the password as
  `EMAIL_PASSWORD` or `email.password` via SecretRef instead of plaintext
  config, and note that `email.pollIntervalMs` defaults to `30000`
  milliseconds and is clamped to a minimum of `1000`
- `voice.*` for the phone channel, served by the `twilio-voice` plugin
  (`hybridclaw plugin install twilio-voice`; caller policy and prompt settings
  are shared with the `vonage-voice` plugin), including concurrency and Twilio
  number/account settings; the plugin's webhook paths are fixed under
  `/api/plugin-webhooks/twilio-voice/`. `voice.mode` selects `relay`
  (ConversationRelay, `voice.relay.*` voice/STT options) or `realtime`
  (speech-to-speech over Twilio Media Streams, driven by the shared
  `speech.realtime.*` settings below). The auth
  token can stay empty in config when you store `TWILIO_AUTH_TOKEN` in the
  encrypted runtime secret store or use a SecretRef-backed
  `voice.twilio.authToken`
- `speech.realtime.*` for the realtime speech engine shared by realtime phone
  calls, web console voice mode, and plugin realtime sessions:
  `speech.realtime.model`, `speech.realtime.voice`,
  `speech.realtime.greeting`, and `speech.realtime.instructions`.
  `speech.realtime.turnDetection` configures upstream turn taking:
  `type` (`server_vad`, the default, or `semantic_vad`), and for
  `server_vad` the optional `threshold` (0–1), `prefixPaddingMs`, and
  `silenceDurationMs` (`null`, the default, keeps the upstream value); for
  `semantic_vad` the `eagerness` (`auto`, `low`, `medium`, `high`). Calibrate
  these from the `Realtime speech segment` gateway log events of real calls
  (segment length, whether it interrupted a playing response, transcript
  size) rather than by guesswork.
  `speech.realtime.provider` selects the backend: `auto` (the default:
  HybridAI when a HybridAI credential is present, otherwise OpenAI), `openai`
  (requires an `OPENAI_API_KEY`), or `hybridai` (the HybridAI platform's
  `/v1/realtime` proxy at `HYBRIDAI_BASE_URL`, authenticated with your
  signed-in HybridAI credential or `HYBRIDAI_API_KEY` — no OpenAI key
  needed). Web console voice mode needs only the realtime credential and
  works with the Twilio channel disabled. Manage these settings in the admin
  console (`/admin/config?section=speech`, or the Realtime speech section of
  the voice channel editor) or from a local session via
  `/speech provider|model|voice <value>`; `/speech` reports the resolved
  provider and credential status. Configs from v0.29.x that still set the
  legacy `voice.realtime.*` keys are migrated to `speech.realtime.*` on
  startup
- `deployment.mode`, `deployment.public_url`, `deployment.a2a_local_mode`,
  `deployment.a2a_e2ee_required`, `deployment.tunnel.provider`, and
  `deployment.tunnel.health_check_interval_ms` declare whether the gateway runs
  behind a cloud URL or a local tunnel; cloud mode requires
  `deployment.public_url`, while local mode requires a tunnel provider such as
  `manual`, `ssh`, `ngrok`, `cloudflare`, or `tailscale`. Use the dedicated
  tunnel settings page in `/admin` to select a provider, validate and save its
  public URL, start or stop managed providers, reconnect, and inspect health or
  provider errors. Enable `deployment.a2a_local_mode` from `/admin/federation?tab=peers`
  to keep loopback and authenticated admin management available while exposing
  A2A and blocking external chat, APIs, webhooks, channel runtimes, and channel
  delivery. Enable `deployment.a2a_e2ee_required` on the same page to reject
  plaintext from every A2A peer; paired HybridClaw peers already require their
  pinned X25519/JWE encryption independently of this global interoperability
  switch.
- `HYBRIDCLAW_IDENTITY_DISCOVERY_ZONE` enables DNS-style canonical identity discovery for A2A cross-instance delivery; outbound A2A resolves canonical recipients in this order: local canonical agents from `deployment.public_url` or the active tunnel URL, trusted peer instances from the A2A public-key trust ledger, then DNS-style discovery.
- DNS-style A2A identity discovery trusts the returned URL and public key as operator-provided discovery data; use DNSSEC or out-of-band verification for production peers before relying on first-seen DNS records.
- The built-in ngrok tunnel provider reads `NGROK_AUTHTOKEN` from the encrypted runtime secret store and health-checks active tunnels every 30 seconds by default
- The built-in Tailscale Funnel tunnel provider reads `TS_AUTHKEY` from the encrypted runtime secret store when the host is not already logged in to `tailscaled`
- The built-in Cloudflare Tunnel provider reads `CLOUDFLARE_TUNNEL_TOKEN`, or `CLOUDFLARE_CERT_PEM` plus `CLOUDFLARE_TUNNEL_JSON`, from the encrypted runtime secret store and reports `deployment.public_url` as the stable public hostname
- Tunnel health checks call the public tunnel URL, so they consume provider request quota and generate traffic visible to the tunnel provider edge; increase the interval when that cost matters
- `security.confidentialRedactionEnabled` enables `.confidential.yml`
  redaction and outbound leak blocking. It defaults to `false`; turn it on
  from `/admin/config` only when you want configured confidential rules enforced
- `HYBRIDCLAW_CONFIDENTIAL_DISABLE=1` forces confidential-info redaction off for
  local debugging, even when `security.confidentialRedactionEnabled` is enabled
- `ops.webApiToken` or `WEB_API_TOKEN` for `/chat`, `/apps`, `/agents`, and
  `/admin`; when unset, localhost browser access stays open without a login
  prompt
- `ops.gatewayBaseUrl` plus `ops.gatewayApiToken` or `GATEWAY_API_TOKEN` for
  the local TUI, eval workflows, and client-side gateway commands that should
  target an already-running HybridClaw instance; if `ops.gatewayApiToken` is
  unset, the runtime falls back to the web token automatically
- `tools.httpRequest.authRules[]` for gateway-side URL-to-secret header
  injection used by the `http_request` tool, for example mapping a URL prefix
  such as `https://staging.hybridai.one/api/v1/` to an auth header plus a
  stored secret ref
- Web-search API keys for Brave, Perplexity, and Tavily can be stored as
  encrypted runtime secrets named `BRAVE_API_KEY`, `PERPLEXITY_API_KEY`, and
  `TAVILY_API_KEY`; process environment variables with the same names are
  fallback values when no encrypted secret is present
- `web.search.provider`, `web.search.fallbackProviders`,
  `web.search.defaultCount`, `web.search.cacheTtlMinutes`,
  `web.search.searxngBaseUrl`, `web.search.searxngBearerTokenRef`, and
  `web.search.tavilySearchDepth` control the built-in web-search provider
  chain. Set `web.search.searxngBaseUrl` or `SEARXNG_BASE_URL` when using the
  self-hosted SearXNG provider. Use `web.search.searxngBearerTokenRef` for
  authenticated SearXNG instances; plaintext bearer tokens are rejected. Agent
  entries can set `webSearch.searxngBaseUrl` and
  `webSearch.searxngBearerTokenRef` to bind a tenant-specific SearXNG instance
  without exposing the bearer token to the agent context.
- `media.audio` for inbound audio transcription backend selection. Generated
  image and video artifacts are written through the native media-generation
  tools when the corresponding provider credentials and models are configured.

Operator-facing controls for `skills.disabled`, `skills.channelDisabled.*`,
and `adaptiveSkills.*` are covered in
[Skills Internals](../extensibility/skills.md) and
[Adaptive Skills](../extensibility/adaptive-skills.md).
For the dual-backend iMessage workflow, see
[Setting Up iMessage](../channels/imessage.md).
For SSH tunnels, host-managed Tailscale, and the macOS LaunchAgent tunnel
pattern, see [Remote Access](../guides/remote-access.md).

## Browser Provider Plugins

Install the plugin for a browser provider, configure it with
`hybridclaw plugin config <id> <key> <value>`, then select it:

```bash
hybridclaw plugin install managed-cloud
hybridclaw plugin config managed-cloud endpointUrl http://127.0.0.1:8787
hybridclaw config set browser.provider managed-cloud
```

| Plugin (`browser.provider`) | What it drives | Config keys | Credential |
|---|---|---|---|
| `managed-cloud` | Chromium leased from an operator-run HybridClaw browser pool with its navigation guard ([Hetzner recipe](../guides/hetzner-managed-browser.md)) | `endpointUrl`, `defaultTenantId`, `pricing` (`'{"actionUsd":0.002}'`) | `MANAGED_BROWSER_POOL_TOKEN` (optional bearer token) |
| `browser-use-cloud` | Remote Chromium sessions from the Browser Use Cloud API | `baseUrl`, `browser` (session options), `pricing` (`browserUsdPerMinute`, `actionUsd`) | `BROWSER_USE_API_KEY` |
| `camofox` | The Camoufox stealth Firefox build on this host | `profileRoot`, `headed`, `launchOptions` (camoufox-js options) | — |
| `mac-cua` | The operator's own macOS browser through the Cua Driver | `browser`, `driverCommand`, `driverArgs`, `screenshotMode` | — |

Store credentials with `hybridclaw secret set <NAME> <value>`. Browser provider
plugins run in the gateway, so the sandbox drives them through the gateway's
browser tool route; only `local` runs a browser of its own.

- `managed-cloud` adds `/browser-pool doctor` (or
  `hybridclaw gateway browser-pool doctor`), which needs at least one healthy,
  idle, or leased pool node.
- `camofox` downloads the Camoufox browser separately: after installing the
  plugin, run `npx camoufox-js fetch` in `~/.hybridclaw/plugins/camofox`.
  Stealth mode is deny-by-default per host; allow it from the workspace policy
  with `browser.stealth.rules`.
- `mac-cua` only runs on macOS; see the setup below.

`pricing` and `browser` are objects: set them whole with a JSON value, such as
`hybridclaw plugin config managed-cloud pricing '{"actionUsd":0.002}'`.

A config from v0.39 or earlier that selected one of these providers keeps it:
on first start, its `browser.<section>` settings move into the plugin's
`plugins.list[]` entry, which enables the bundled plugin. Values v0.39 saved
for settings that were never set (a 1-minute, 1x1 px Browser Use session and
zero pricing) are dropped, so the plugin defaults apply. A secret reference
becomes the plugin's credential; if it used another secret name, store the
value under the credential name above. Settings of providers that were not
selected are dropped. `camofox` still needs its dependencies after the upgrade:
run `hybridclaw plugin install camofox`, then `npx camoufox-js fetch` in
`~/.hybridclaw/plugins/camofox`.

## mac-cua Driver Setup

The `mac-cua` browser provider drives the operator-owned macOS browser through
the upstream Cua Driver binary. It only supports macOS and requires
Accessibility plus Screen Recording grants for the terminal or app process that
runs HybridClaw. HybridClaw connects to the driver over the driver's MCP stdio
mode and defaults to `cua-driver mcp --no-daemon-relaunch` so macOS attributes
Accessibility and Screen Recording permissions to the HybridClaw host process
instead of opening the `CuaDriver` permissions app on each use.

Install Cua Driver:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/scripts/install.sh)"
```

Verify the binary is available:

```bash
which cua-driver
cua-driver --version
```

If the installed driver is stale, refresh it with the upstream updater or rerun
the installer:

```bash
cua-driver update
```

If `cua-driver` is installed outside `PATH`, point HybridClaw at the executable:

```bash
export HYBRIDAI_CUA_DRIVER_BIN="$HOME/.local/bin/cua-driver"
```

Leave the plugin's `driverArgs` empty to use the default
`["mcp", "--no-daemon-relaunch"]`. Set it only when you need to override the
driver launch mode explicitly.

Grant macOS permissions to the terminal or app that runs HybridClaw, then check
the grants from that same environment:

```bash
cua-driver check_permissions
```

`check_permissions` should report both grants as present:

```text
Accessibility: granted.
Screen Recording: granted.
```

Enable the provider:

```bash
hybridclaw plugin install mac-cua
hybridclaw plugin config mac-cua browser chrome
hybridclaw config set browser.provider mac-cua
```

Then verify readiness from a TUI or web session, which checks the gateway
process that will drive the browser:

```text
/mac-cua doctor
```

Supported `browser` values are `safari`, `chrome`, `firefox`, `brave`, and
`arc`. Supported screenshot modes are `som`, `vision`, and `ax`:

```bash
hybridclaw plugin config mac-cua screenshotMode som
```

`mac-cua` opens and controls its own window in that browser, never one you
already have open. If you close that window, the next browser call opens a new
one; calls other than `browser_navigate` then fail once, asking the agent to
load the page again.

## Shared Inbound Media Staging

When built-in channel transports need to materialize inbound attachments
locally, they stage them under `~/.hybridclaw/data/uploaded-media-cache/`
instead of per-channel temp directories.

- In host sandbox mode, media items point at the host path directly.
- In container sandbox mode, the same files are exposed to the runtime as
  `/uploaded-media-cache/...`.
- The shared cache is pruned automatically: a file goes after a day, and the
  oldest files go earlier once the cache holds more than 5 GiB. These paths
  are meant for short-lived inbound media handling rather than permanent
  storage.
- Later turns of the same session list the eight most recent earlier
  attachments with their paths; once cleanup has pruned a file, the agent is
  told it is no longer available instead of receiving its old path.

## Audio Transcription Notes

`media.audio` auto-detect prefers local CLIs first
(`sherpa-onnx-offline`, `whisper-cli`, `whisper`), then `gemini`, then
provider-backed APIs (`hybridai`, `openai`, `groq`, `deepgram`, `google`).
`hybridai` leads the provider group because it is the default chat provider, so
a signed-in operator gets transcription with no extra credential; it calls
HybridAI's OpenAI-compatible `/v1/audio/transcriptions`. A backend that fails
falls through to the next one in the chain.

`whisper-cli` auto-detect also requires a whisper.cpp model file. If the
binary exists but HybridClaw still skips local transcription, set
`WHISPER_CPP_MODEL` to a local `ggml-*.bin` model path.

If no transcript backend is available, HybridClaw can still fall back to
native model audio input for supported sessions. Today that path is enabled for
`vllm` and attaches the original current-turn audio when no transcript block
was prepended already.

For the Twilio phone channel, see [Twilio Voice](../guides/twilio-voice.md).
For the local speech and fallback workflow, see
[Voice And TTS](../guides/voice-tts.md).

## Secrets And Trust

Keep runtime secrets in the encrypted `~/.hybridclaw/credentials.json` store.
When a tool or channel uses a SecretRef, the model sees the requested action,
secret name, and approval context, not the raw credential value. The gateway
resolves the secret at the execution boundary and injects it only into the
scoped request or channel adapter that needs it.
Common built-in entries include `HYBRIDAI_API_KEY`, `OPENROUTER_API_KEY`,
`ANTHROPIC_API_KEY`, `MISTRAL_API_KEY`, `HF_TOKEN`, `OPENAI_API_KEY`,
`GROQ_API_KEY`, `DEEPGRAM_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`,
`DEEPSEEK_API_KEY`, `XAI_API_KEY`, `ZAI_API_KEY`, `KIMI_API_KEY`,
`MINIMAX_API_KEY`, `DASHSCOPE_API_KEY`, `XIAOMI_API_KEY`, `KILO_API_KEY`,
`VLLM_API_KEY`, `BRAVE_API_KEY`, `PERPLEXITY_API_KEY`, `TAVILY_API_KEY`,
`NGROK_AUTHTOKEN`, `DISCORD_TOKEN`, `DISCORD_WEBHOOK_URL`,
`SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_WEBHOOK_URL`,
`TELEGRAM_BOT_TOKEN`, `EMAIL_PASSWORD`,
`IMESSAGE_PASSWORD`, `TWILIO_AUTH_TOKEN`, `MSTEAMS_APP_PASSWORD`,
`CLOUDFLARE_TUNNEL_TOKEN`, `CLOUDFLARE_CERT_PEM`,
`CLOUDFLARE_TUNNEL_JSON`, `BROWSER_USE_API_KEY`, `WEB_API_TOKEN`, and
`GATEWAY_API_TOKEN`.

Local TUI/web sessions and the local CLI manage this store through:

```bash
hybridclaw secret list
hybridclaw secret set <NAME> <VALUE>
hybridclaw secret status <NAME>
hybridclaw secret unset <NAME>
hybridclaw secret route list
hybridclaw secret route add <url-prefix> <secret-name|google-oauth|microsoft-oauth> [header] [prefix|none]
hybridclaw secret route remove <url-prefix> [header]
```

```text
/secret list
/secret set <NAME> <VALUE>
/secret status <NAME>
/secret unset <NAME>
/secret route list
/secret route add <url-prefix> <secret-name|google-oauth|microsoft-oauth> [header] [prefix|none]
/secret route remove <url-prefix> [header]
```

- secret names must use uppercase letters, digits, and underscores
- built-in runtime keys and arbitrary named secrets share the same encrypted
  store
- `/secret route ...` is a convenience surface for editing
  `tools.httpRequest.authRules[]` without hand-editing `config.json`
- `secret: { "source": "google-oauth" }` routes mint and inject the Google OAuth access token from `hybridclaw auth login google` for matching `*.googleapis.com` requests
- `secret: { "source": "microsoft-oauth" }` routes mint and inject the Microsoft Graph access token from `hybridclaw auth login microsoft365` for matching `graph.microsoft.com` requests
- secrets injected with `bearerSecretName` or `secretHeaders` should have a companion `<NAME>_BOUND_DOMAIN` secret containing the exact hostname they may be sent to; unbound bearer secrets still work during the deprecation window, but runtime logs and `hybridclaw doctor security` warn before unbound injection is removed

Codex OAuth sessions are stored separately in `~/.hybridclaw/codex-auth.json`.
Trust-model acceptance is persisted in `config.json` under `security.*` and is
required before runtime start. In headless environments,
`HYBRIDCLAW_ACCEPT_TRUST=true` can persist acceptance automatically before
credential checks run.

## Security Notes

- selected secret-bearing config fields support store-backed SecretRefs such as
  `{ "source": "store", "id": "SECRET_NAME" }` instead of plaintext values;
  new configuration should not use env-backed SecretRefs
- current built-in SecretRef surfaces include `ops.webApiToken`,
  `ops.gatewayApiToken`, `email.password`, `imessage.password`,
  `voice.twilio.authToken`, `local.backends.vllm.apiKey`,
  `web.search.searxngBearerTokenRef`, and
  per-agent `agents.list[].webSearch.searxngBearerTokenRef`
- `mcpServers.*.env` and `mcpServers.*.headers` are currently stored in plain
  text in `config.json`
- the admin console, the admin API and `/config` show a set secret, including
  every value in those two maps, as a marker such as
  `(hidden: telegram.botToken)`. Saving the marker keeps the stored value.
  Server URLs and arguments are shown as they are, so keep keys out of them
- In `host` sandbox mode, the agent can access the user home directory, the
  gateway working directory, `/tmp`, and any host paths explicitly added
  through `container.binds`
- prefer storing BlueBubbles credentials as `IMESSAGE_PASSWORD` in the
  encrypted secret store instead of plaintext `imessage.password`
- prefer storing email passwords as `EMAIL_PASSWORD` or a SecretRef-backed
  `email.password` value instead of plaintext config
- keep `.confidential.yml` rules narrow and review them like policy: broad
  regexes can redact useful prompt context, while missing client/project labels
  reduce leak-scanner coverage
- keep `~/.hybridclaw/` permissions tight (`0700` on the directory, `0600` on
  secret-bearing files)
- prefer low-privilege tokens
- use `host` sandbox mode for stdio MCP servers that depend on host-installed
  tools

For deeper runtime behavior, see [Runtime Internals](../developer-guide/runtime.md).
For the trust acceptance policy, see [`TRUST_MODEL.md`](https://github.com/HybridAIOne/hybridclaw/blob/main/TRUST_MODEL.md).
For technical security guidelines, see [`SECURITY.md`](https://github.com/HybridAIOne/hybridclaw/blob/main/SECURITY.md).
