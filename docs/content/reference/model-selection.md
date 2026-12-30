---
title: Model Selection
description: Model prefixes, selection commands, and scope behavior across global, agent, and session settings.
sidebar_position: 2
---

# Model Selection

Model prefixes:

- Direct OpenAI API models use `openai/`
- Codex models use `openai-codex/`
- Anthropic models use `anthropic/`
- OpenRouter models use `openrouter/`
- Mistral models use `mistral/`
- Hugging Face router models use `huggingface/`
- Google Gemini models use `gemini/`
- DeepSeek models use `deepseek/`
- xAI / Grok models use `xai/`
- Z.AI / GLM models use `zai/`
- Kimi / Moonshot models use `kimi/`
- MiniMax models use `minimax/`
- DashScope / Qwen models use `dashscope/`
- Xiaomi MiMo models use `xiaomi/`
- Kilo Code models use `kilo/`
- local backends use prefixes such as `ollama/`, `lmstudio/`, and `vllm/`;
  named local endpoints use their configured endpoint name as the prefix, for
  example `haigpu2/google/gemma-4-e4b-it`

New HybridAI configurations default to `gpt-6-luna`; existing configurations
keep their saved default.

The shipped default Codex model is `openai-codex/gpt-5-codex`.

Examples:

```text
/model list openai
/model set openai/gpt-5.6-sol
/model set openai-codex/gpt-5-codex
/model list codex
/model default openai-codex/gpt-5-codex
/model list anthropic
/model set anthropic/claude-sonnet-4-6
/model list openrouter
/model set openrouter/anthropic/claude-sonnet-4
/model list mistral
/model set mistral/mistral-large-latest
/model list huggingface
/model set huggingface/meta-llama/Llama-3.1-8B-Instruct
/model list gemini
/model set gemini/gemini-2.5-pro
/model list deepseek
/model set deepseek/deepseek-chat
/model list xai
/model set xai/grok-3
/model list kilo
/model set kilo/anthropic/claude-sonnet-4.6
/model clear
/agent model openrouter/anthropic/claude-sonnet-4
/model info
/concierge info
```

## Provider Names

`/model list <provider>` and `/second-opinion --provider <provider>` take the
provider prefix above or one of these supported vendor names, in any letter
case:

- `hybrid`, `hybrid-ai` → `hybridai`
- `codex` → `openai-codex`
- `claude` → `anthropic`
- `or` → `openrouter`
- `hf`, `hugging-face`, `huggingface-hub` → `huggingface`
- `google-gemini` → `gemini`
- `deep-seek` → `deepseek`
- `grok`, `x-ai` → `xai`
- `z-ai`, `glm`, `zhipu` → `zai`
- `moonshot`, `kimi-coding` → `kimi`
- `mini-max` → `minimax`
- `qwen`, `alibaba` → `dashscope`
- `mimo` → `xiaomi`
- `kilocode`, `kilo-code` → `kilo`

`google` is not one of them: it names the Google Workspace login in
`hybridclaw auth login google`. Use `gemini` to list Gemini models.

## Legacy And Retired Models

A legacy model still works, but `/model list`, the TUI picker, and the
console picker leave it out or fold it away. Add `all` to list legacy models
too, for example `/model list anthropic all`. Your current session model is
always listed. Automatic choices, such as Discord's `/model` suggestions and
capability-based fallbacks, prefer current models.

- HybridAI and Mistral mark models through optional fields on their
  OpenAI-compatible `/models` entries: `deprecation` holds the retirement date
  and `deprecation_replacement_model` names the successor. A model with a
  future `deprecation` date, or a replacement and no date, is legacy. A model
  whose date has passed, or one marked `archived`, is retired.
- Anthropic and Codex publish no such field, so HybridClaw ships a list of
  their superseded models.
- A retired model no longer appears in any list.

`/model set`, `/model default`, and `/agent model` still accept a legacy
model, and their reply names the replacement when its provider gives one.
`hybridclaw doctor providers` warns when the default model is legacy.

## Scope Rules

- `hybridai.defaultModel` in `~/.hybridclaw/config.json` is the global default;
  it can point at a HybridAI model, an `openai/...` model, an
  `openai-codex/...` model, an
  `anthropic/...` model, an `openrouter/...` model, a `mistral/...` model, a
  `huggingface/...` model, a `gemini/...` model, a `deepseek/...` model, a
  `xai/...` model, a `kilo/...` model, or a local backend model such as
  `ollama/...`
- `hybridai.onboardingModel` is optional and defaults to an empty string. When
  set, active `BOOTSTRAP.md` hatching turns use that model. When empty,
  onboarding follows the normal session, agent, and global model hierarchy
- `/agent model <name>` sets the persistent model for the current session agent
  (local TUI/web sessions only)
- `/model set <name>` is a session-only override
- `/model clear` removes the session override and falls back to the agent or
  global default
- `/model default [name]` shows or sets the global default model for new
  sessions; setting it needs a local TUI/web session
- `/model info` shows the effective, session, agent, default, and configured
  auxiliary models

## Default reasoning effort

Set **Default reasoning effort** in the agent's configuration tab or set
`agents.list[].reasoningEffort` in `config.json`. For example, an entry for a
support agent can use `{"id":"support","reasoningEffort":"medium"}`.
The setting applies to that agent's turns across channels and scheduled tasks.

- A request overrides the default with `reasoningEffort` on `/api/chat` or
  `reasoning_effort` on server-managed `/v1/chat/completions`.
- A scheduled task uses its own `effort` when set. With `effort: null`, each
  run picks up the agent's current default, including in a fresh session.
- An agent without its own setting follows its parent through `extends`.
  Without either setting, the model keeps its usual behavior.

Valid values are `none`, `minimal`, `low`, `medium`, `high`, and `xhigh`.
`none` explicitly requests thinking off on models that support it. To clear
an agent override, select **Model default** or **Inherit** in the console,
set `"reasoningEffort": null` in the agent entry, or run `hybridclaw agent config '{"id":"support","reasoningEffort":null}'`.

The agent default leaves model routing enabled. HybridClaw checks the winning
value against the selected HybridAI model on each attempt. If the model does
not advertise that level, HybridClaw omits the effort and keeps the model's
usual behavior. Direct providers use their existing adapter support.

## Model Info And Usage

`/model info` also reports configured auxiliary model routes and known model
metadata when HybridClaw can resolve it: context window, maximum output tokens,
capability flags, privacy zone, pricing per 1M tokens, and source references.
Named local endpoints use their configured EUR-per-million token pricing;
unpriced local models are shown with unknown pricing. Codex
subscription-backed models remain zero-cost in local usage summaries, and
remote-provider pricing is shown only when the provider catalog exposes usable
pricing metadata.

The admin Models page combines the same metadata with daily and monthly usage
rollups, so operators can sort by context window or monthly usage and compare
spend across active models.

## Flavour routing

With an empty routing ladder, an agent using a HybridAI flavour routes each unpinned chat or scheduled task within its model pair. Use `/flavour set openai|anthropic|mistral|eu` to choose a family. Hy also recognizes its previously saved Luna and Haiku presets.

| Flavour | Classifier and routine work | Difficult work |
| --- | --- | --- |
| OpenAI | GPT-6 Luna | GPT-6.1 Sol |
| Anthropic | Claude Haiku 5.5 | Claude Opus 5.5 |
| Mistral | Mistral Small | Mistral Large |
| EU Open Weights | Mistral 5 Nano | Mistral 5 Flash |

EU Open Weights uses Melious GLM 5.3 Flash as the backup for Nano and Melious Qwen 3.8 27B for Flash. The runtime skips unavailable models and can retry a provider failure on the same tier before escalating. Existing EU preferences follow the new pair. Custom pairs keep their assignments.

In **Models → Routing → Hy flavours**, select the routine and difficult models and the decision model for each family. The routine model classifies by default. Choose Melious Clef Flash or Clef to use the HybridAI Decisions endpoint. This requires an endpoint with Clef support. Selecting the same execution model for both tiers skips classification.

For file-based configuration, set `routing.flavours.<flavour>` with `small` and `large` HybridAI model IDs and `classifier` set to `small`, `melious/clef-flash` or `melious/clef`. Omitted fields use the defaults above. OpenAI, Anthropic and Mistral use their own families. The EU preset accepts hosted Mistral 5 Nano, Mistral 5 Flash, Melious chat models and Mistral Small 2603. Routine retrieval, summaries and suggestions can start small. Tasks requiring difficult reasoning, conflicting evidence or missing context should start on the full model. The full model also handles unavailable or invalid decisions and inputs withheld by the classifier's disclosure checks. Retry-safe failures can escalate within the pair. A reported tool action or a pending approval ends retries.

Hy's scheduled tasks on the OpenAI flavour start on the routine model without a classifier call, and escalate to the difficult-work model after a retry-safe failure. Pin a model on a timed task to run it on that model. Runs started by an event (`--on mail|slack|webhook`) are classified like a chat.

Model pins and configured routing ladders take precedence. An explicit reasoning effort keeps the chosen execution model. Hosted model access and free allowances still apply. When the catalog says Hy has only the free model for a preset, Hy skips the classifier. The routing trace counts the classifier as a model call.

## Routing Controls

Configure automatic routing in **Models → Routing**. Tiers share capability
order but can assign different models to Auto, Privacy, Speed, and Cost modes.
The privacy boundary limits permitted execution destinations: Local, HybridAI,
EU provider, EU hosting, or World. Save validation rejects unusable routes.
Explicit session or request model pins bypass automatic model selection.

An optional live classifier selects a starting tier. An optional comparison
classifier records a shadow decision without changing execution or failing the
live turn. Both are opt-in and subject to classifier disclosure guards. The
`/concierge info` command reports routing; configuration belongs in the editor.

Cost uses known token rates. Speed uses recent successful tool-free execution
timings; Auto balances known price and timing. Incomplete timing coverage keeps
configured order, so unmeasured candidates remain available. See the
[configuration reference](./configuration.md) for the underlying settings.

Enable **Show routing information in chat** to inspect decisions, attempts,
tokens, cache usage, and costs. The preference defaults off. Routing controls
and visibility are disabled while automatic routing is off; saved preferences
are retained. In web chat, `/escalate <prompt>` immediately runs the supplied
prompt one tier higher; bare `/escalate` queues the next turn. Successful
manual escalations use the configured sticky window, while failed attempts do
not establish a higher floor.

## Deterministic Tier Routing

`routing.enabled` lets unpinned turns use an ordered model ladder instead of
one fixed default. Tier order expresses escalation strength; model order inside
one tier expresses provider fallback order.

```json
{
  "routing": {
    "enabled": true,
    "tiers": [
      {
        "name": "economy",
        "models": ["openai/gpt-5.6-luna"]
      },
      {
        "name": "general",
        "models": [
          "openai/gpt-5.6-terra",
          "anthropic/claude-sonnet-4-6"
        ]
      },
      {
        "name": "advanced",
        "models": ["openai/gpt-5.6-sol"]
      }
    ],
    "defaultStart": "economy",
    "escalationStickyTurns": 3
  }
}
```

Every referenced provider must be configured with its required credential.
Remote models must exist in the configured provider catalogs; named local
models use `<endpoint>/<model-id>`.

Routing follows these rules:

- an explicit request model or `/model set` session override remains a hard pin
  and bypasses the ladder
- in web chat, an unpinned routed session is labeled `Auto · <tier>` in the
  model switcher; opening the switcher shows its starting model, and selecting
  any concrete model pins that session
- an agent's configured model chooses its starting tier when that model appears
  in the ladder; otherwise `routing.defaultStart` applies
- heartbeat, scheduler, and full-auto turns start at the lowest tier
- models later in one tier handle eligible provider fallback before HybridClaw
  moves to the next tier
- provider authentication, rate-limit, or server errors and malformed tool
  calls can escalate to the next tier
- empty or narrate-only output receives one retry on the same rung before
  escalation; buffered deltas from a failed attempt are not shown to the user
- an attempt that ran a tool or stopped at an approval is final: it is not
  retried on a fallback model, the same rung, or the next tier, so tool effects
  never repeat, and a failed turn lists the tool calls that ran
- after a successful escalation, that tier remains the floor for
  `routing.escalationStickyTurns` interactive turns; set the value to `0` to
  disable stickiness
- `/escalate` raises exactly the next unpinned agent turn by one tier

Audit output records `route.escalated` events and adds the route tier, reason,
and escalation state to each model-usage attempt. Enabling routing activates
the bundled `tier-router` middleware automatically.

## Allowed Model Lists

- `openai.models` controls the configured direct OpenAI API model list shown
  in selectors and status output
- `codex.models` controls the allowed Codex model list shown in selectors and
  status output
- `anthropic.models` acts as the pinned Anthropic model list shown in
  selectors and status output
- `openrouter.models` controls the allowed OpenRouter model list shown in
  selectors and status output
- `mistral.models` controls the allowed Mistral model list shown in selectors and status output. Discovery lists `mistral/mistral-5-nano` and `mistral/mistral-5-flash` when available. Choose low, high or xhigh (Mistral max) reasoning.
- Direct Mistral uses `https://api.eu.mistral.ai/v1` for inference and discovery. The old global default migrates to the EU endpoint, which has a [regional surcharge](https://docs.mistral.ai/inference/regional-inference). Custom endpoints are classified as World.
- `huggingface.models` controls the allowed Hugging Face model list shown in
  selectors and status output
- `gemini.models`, `deepseek.models`, `xai.models`, `zai.models`,
  `kimi.models`, `minimax.models`, `dashscope.models`, `xiaomi.models`, and
  `kilo.models` act as user-pinned model lists for their respective providers.
  Pinned entries are merged with the models discovered at runtime (see below),
  so they survive when a provider drops or renames a model upstream
- HybridAI model lists are refreshed from the configured HybridAI base URL
  (`/models`, then `/v1/models` as a compatibility fallback), and discovered
  `context_length` values feed status and model-info output when the API
  exposes them
- Anthropic, Gemini, DeepSeek, xAI, Z.AI, Kimi, MiniMax, DashScope, Xiaomi,
  and Kilo Code model lists are also discovered at runtime via provider model
  endpoints (Kilo Code uses the marketplace endpoint
  `https://api.kilo.ai/api/gateway/models`). Discovery requires the provider
  to be enabled in config and its credential to be available. Responses are
  cached for one hour and gracefully fall back to the pinned
  `<provider>.models` list if the provider returns an error or doesn't
  implement a discovery endpoint

## Provider Routing

- when the selected model starts with `openai/`, HybridClaw calls the OpenAI
  Responses API with `OPENAI_API_KEY`; this direct API-key provider is separate
  from the Codex OAuth provider
- when the selected model starts with `openai-codex/`, HybridClaw resolves
  OAuth credentials through the Codex provider instead of `HYBRIDAI_API_KEY`
  and runs the turn in the standard HybridClaw tool loop
- when the selected model starts with `anthropic/`, HybridClaw resolves
  credentials through `ANTHROPIC_API_KEY` or the configured Claude CLI method
- when the selected model starts with `openrouter/`, HybridClaw resolves
  credentials through `OPENROUTER_API_KEY`
- when the selected model starts with `mistral/`, HybridClaw resolves
  credentials through `MISTRAL_API_KEY`
- when the selected model starts with `huggingface/`, HybridClaw resolves
  credentials through `HF_TOKEN`
- when the selected model starts with `gemini/`, HybridClaw resolves
  credentials through `GOOGLE_API_KEY` or `GEMINI_API_KEY`
- when the selected model starts with `deepseek/`, HybridClaw resolves
  credentials through `DEEPSEEK_API_KEY`
- when the selected model starts with `xai/`, HybridClaw resolves
  credentials through `XAI_API_KEY`
- when the selected model starts with `zai/`, HybridClaw resolves
  credentials through `GLM_API_KEY` or `ZAI_API_KEY`
- when the selected model starts with `kimi/`, HybridClaw resolves
  credentials through `KIMI_API_KEY`
- when the selected model starts with `minimax/`, HybridClaw resolves
  credentials through `MINIMAX_API_KEY`
- when the selected model starts with `dashscope/`, HybridClaw resolves
  credentials through `DASHSCOPE_API_KEY`
- when the selected model starts with `xiaomi/`, HybridClaw resolves
  credentials through `XIAOMI_API_KEY`
- when the selected model starts with `kilo/`, HybridClaw resolves
  credentials through `KILOCODE_API_KEY` or `KILO_API_KEY`

## Concierge Routing

- Concierge routing is provided by the `concierge-router` middleware plugin.
- `/concierge on|off` toggles the global concierge router that can ask users
  about urgency before long-running requests
- `/concierge model [name]` shows or sets the small decision model used for
  concierge routing
- `/concierge profile <asap|balanced|no_hurry> [model]` shows or sets the
  execution model mapped to each concierge urgency profile

Use `HYBRIDAI_BASE_URL` to override `hybridai.baseUrl` for the current process
without rewriting runtime config, which is useful for local or preview
HybridAI deployments.
Use `HYBRIDCLAW_CODEX_BASE_URL` to override the default Codex backend base URL
when needed.

For provider login and default-model setup flows, see
[Authentication](../getting-started/authentication.md).
For local backend selection and picker behavior, see
[Local Providers](../guides/local-providers.md).
