# Changelog

## Unreleased

## [0.49.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.49.4) - 2026-12-30

### Security

- The console, admin API and `/config` hide configured credentials. Saving a
  hidden value preserves it, even when you reorder mailboxes. Plugin settings
  and MCP URLs and arguments remain visible (#2542).
- Paired phones and limited tokens need the corresponding
  [admin permissions](docs/content/developer-guide/admin-access-control.md#local-only-slash-commands)
  for commands such as exporting another chat or resetting a workspace (#2543).
- Checkout actions that could place an order ask for approval, including
  ambiguous buttons on payment pages. Force pushes and remote branch
  deletions also prompt when wrapped in common shell commands (#2535, #2536).
- Chat attachments and agent pictures are checked at their real file paths.
  Chat `@url:` references accept only public HTTPS addresses. In Linux
  containers running as root, agent commands cannot read the gateway’s
  credentials directly from its process environment (#2531, #2538, #2539).

### Changed

- Hy’s timed OpenAI tasks start on GPT-6 Luna and use GPT-6.1 Sol after a
  failure that is safe to retry. Pin a different model with `--model`.
  Event-triggered runs keep chat routing (#2525).
- Package and sent-mail watches skip agent runs when there is no new mail.
  They still check daily and after failures. “For your attention” checks
  every three hours and sooner when mail arrives (#2526, #2530).

### Fixed

- A missing or incorrect master key leaves stored secrets intact. Restore
  the key before starting a gateway that depends on them. Settings changes
  stop if the configuration cannot be read (#2534, #2541).
- Backups are private to the user who created them and list skipped folders
  and links. Restore handles large archives and preserves file permissions
  while restricting writes to the owner (#2540).
- Maintenance keeps chats with “eval” or “locomo” in their IDs. Maintenance
  and New Conversation preserve chats that hold scheduled tasks (#2532).
- Downloads support non-Latin filenames. Malformed requests receive HTTP 400.
  Closing a browser takeover on a phone without handing it back shortens
  the wait to three minutes (#2528, #2529, #2533).

### Upgrading

- Upgrade the gateway and worker together. Review permissions on limited
  tokens and replace any private or HTTP `@url:` references with public
  HTTPS links to content intended for public access.
- Rotate credentials if earlier configuration readers should not have had
  access. Check who can read older backup archives, which may contain
  both credentials and their key.

## [0.49.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.49.3) - 2026-12-22

### Added

- Set a [default reasoning effort](docs/content/reference/model-selection.md#default-reasoning-effort)
  for each agent across channels and scheduled tasks. A child agent can inherit
  its parent’s setting. Individual requests and tasks can override it on
  supported models (#2519).
- Inspect cache reads and writes for each model call in the
  [`model.usage` audit event](docs/content/developer-guide/runtime.md#audit-trail-internals).
  A zero means the provider reported zero tokens. Missing counters mean the
  provider supplied no measurement (#2510).

### Changed

- Hy’s [EU Open Weights flavour](docs/content/reference/model-selection.md#flavour-routing)
  prefers Mistral 5 Nano for routine work and Mistral 5 Flash for harder tasks.
  If your catalog omits either model or a request can safely retry, Melious
  GLM 5.3 Flash backs up Nano and Melious Qwen 3.8 27B backs up Flash (#2520).

### Fixed

- The built-in [email channel](docs/content/channels/email.md) attaches generated
  files to the reply that describes them. If a long reply spans several
  messages, the first carries all the files (#2522).
- Auxiliary tasks that inherit a [named local model](docs/content/guides/local-providers.md)
  keep using its server even when the default backend is disabled. Automatic
  vision routing prefers a model on that server that supports images (#2516).
- [Daily memory saves](docs/content/developer-guide/memory.md#pre-compaction-memory-flush)
  accept the tool’s report of remaining space. An error after the receipt
  leaves the write unverified, and compaction can still proceed (#2512).

### Upgrading

- Deploy the gateway and worker together. The original EU model pair updates
  automatically. Custom pairs and classifier choices stay in place (#2520).
- Direct Mistral inference and discovery move from the global default to
  `https://api.eu.mistral.ai/v1`. Review the
  [10% regional surcharge](https://docs.mistral.ai/inference/regional-inference)
  and allow the new host if you restrict outbound traffic. Custom URLs stay
  unchanged (#2520).

## [0.49.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.49.2) - 2026-12-19

### Added

- Paste an [Apps gallery link](docs/content/guides/apps.md#update-an-app)
  into web chat with the same agent to edit the original HTML file. Even
  when you convert the app to React, it keeps its gallery link and runs
  as a single page (#2517).
- Interactive terminals show the current Docker step, cache hits and
  elapsed time during automatic agent image builds (#2505).
- The [audit trail](docs/content/developer-guide/runtime.md#audit-trail-internals)
  records session compaction, memory saves and resets due to expiry as
  `session.compaction`, `memory.flush` and `session.reset`. The events
  omit message and memory text (#2509).

### Changed

- Hy can suggest a check before a decision without scheduling it just
  because you mentioned a deadline. Agreed follow-ups take later
  corrections and your backup plan into account (#2503).
- Large skill catalogs take up less prompt space. Searches prioritize
  exact names and distinctive keywords, and repeated file searches stop
  sooner when the results stay the same (#2515, #2514).
- Output Guard skips model calls for empty profiles. If a policy file or
  pattern error leaves no usable rules or guidance, the configured
  `failureMode` applies (#2513).

### Fixed

- A failed memory save no longer stalls compaction or automatic resets.
  If the model cannot summarize a conversation, the original messages
  and summary stay intact for another attempt after the next turn.
  The `memory_write` hook also runs for writes to the default note (#2508, #2509).
- Models selected with `/agent model` or `/flavour set` survive
  configuration syncs and gateway restarts (#2506).
- [Local model settings](docs/content/guides/local-providers.md) take effect
  on reload. Disabled local backends report a setup error, named Ollama
  endpoints use their own address and llama.cpp reports its active context
  window (#2504).
- Credit notices from custom agents no longer identify them as Hy (#2507).

### Upgrading

- If you deploy the gateway and worker separately, update both to v0.49.2.
  The worker distinguishes a follow-up offer from an agreed check, and
  the gateway records that choice when it saves the task (#2503).

## [0.49.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.49.1) - 2026-12-16

### Added

- Hy can offer a [one-time check](docs/content/guides/proactive-goals.md#personal-follow-ups-in-hy)
  before a decision. Ask directly, accept an offer or give a standing
  instruction. Choose a report or ask Hy to alert you only if a condition
  is met. If you cancel or reschedule during the check, the scheduler
  discards the old result and keeps any new time (#2499).

### Fixed

- If a worker exits before reading a follow-up, the gateway keeps stopped
  or expired requests from restarting on a replacement worker (#2495).

## [0.49.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.49.0) - 2026-12-16

### Added

- Run `hybridclaw gateway read-only on` on the gateway host to pause new
  agent writes, plugin tools, scheduled jobs and proactive deliveries.
  Chat and supported reads continue. The setting survives restarts.
  Check it with `hybridclaw gateway read-only status` (#2488).
- The optional [Enterprise Transactions plugin](plugins/enterprise-transactions/README.md)
  lets operators review invoice drafts against business rules and spending
  limits. It sends exceptions and uncertain submissions to a named reviewer
  and blocks duplicate submissions. Protected changes require a person to
  finish the review in the business system (#2485, #2486, #2487, #2488).
- Invoice operators can verify cases offline, set retention periods and
  receive alerts in the gateway log. Autonomous proposals require a passing
  evaluation and signed evidence alongside operator approval (#2489).

### Changed

- New desktop chats open with the message box beneath the agent name.
  On phones, chat controls wrap and the dashboard leaves more room for
  the token chart (#2490).
- After an MCP disconnect, only a trusted tool explicitly marked read-only
  on both connections can retry once. If a write loses its response, check
  the destination before trying again (#2483).

### Fixed

- Hy keeps the original request in focus after a lookup, so it can finish
  creating a requested file instead of replying about scheduling (#2480).
- Agents that inherit settings appear in the chat selector and
  `/api/agents/list` again. Personal agents stay hidden (#2491).
- You can edit an earlier hosted image without uploading it again when
  the image tool accepts source URLs (#2482).

### Upgrading

- Deploy the matching v0.49.0 worker image with the gateway. Older workers
  lack the live read-only check. The switch cannot cancel work already in
  flight. Review pending approvals, jobs and deliveries before running
  `hybridclaw gateway read-only off` (#2488).
- Lexware invoice requests need a valid date, recipient, currency, tax
  type and at least one positively priced line. Include quantity, unit,
  tax rate and a matching net or gross price on each billable line (#2485).
- The `TOOL_ONLY__` prefix is reserved for encrypted plugin credentials.
  Rename generic secrets using this prefix and update their references.
  For private plugin credentials, follow the [plugin guide](docs/content/extensibility/plugins.md)
  and declare the key in the owning plugin's manifest (#2489).
- Install Enterprise Transactions from a trusted checkout. Writes start
  disabled. Configure individual MFA, adapter permissions, invoice rules,
  limits and [evidence storage](plugins/enterprise-transactions/OPERATIONS.md)
  before enabling them (#2485–#2489).

## [0.48.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.48.0) - 2026-12-11

### Added

- Remote MCP tools can display interactive charts, forms and boards in web
  chat. Open a view full screen or select an item and ask the agent about it.
  Views run in sandboxed frames and can refresh data through read-only tools
  on their own server (#2465, #2475).
- Use `/portfolio-analysis` to see the countries and sectors behind your ETFs,
  backtest an allocation against a benchmark, and estimate costs and downside
  in your reporting currency. You can model a hypothetical trade while keeping
  your holdings local (#2450, #2478).
- Chat discovers German, Austrian and EU data skills for the regions enabled
  on your linked account. Look up EU tenders and electricity generation,
  Austrian parliamentary records and bathing-water samples, or German prices
  and rail departures (#2462, #2463, #2464).
- The `ui-smells` skill helps build and review interfaces for unnecessary
  decoration, misleading status indicators and filler copy (#2460).
- In Germany, Hy can prepare a grocery list and open Uber Eats. Choose the
  items and confirm the price in Uber Eats (#2459).

### Changed

- Opening a sandbox's own web console from Hy requires a single-use launch
  grant bound to that gateway. Hy chat uses the sandbox API with a bearer
  token and does not require a console sign-in (#2423).

### Fixed

- A failed routine sends one plain-language notice to its chat. Open
  **Error details** for the technical message (#2457, #2458).
- Hy verifies Outlook and Gmail message IDs before citing them in proactive
  notices (#2477).
- Edits made with `hybridclaw agent config` survive a reload or restart when
  configuring an agent without `--activate`. Configuration seeds can disable
  plugin-provided skills, and an unknown skill produces a startup warning
  (#2466, #2456).
- The direct Anthropic provider shows reasoning summaries for supported
  Claude 5 models again (#2476). The gateway rejects inconsistent worker
  replies that report both success and a busy error (#2468).

### Upgrading

- **Known limitation for Hy's console link:** The current HybridAI launcher
  uses a GET redirect. Opening the sandbox console through that launcher
  returns HTTP 405 on a v0.48.0 gateway until the issuer update below is
  deployed. People who use Hy chat can continue without signing in to the
  sandbox console.
- **Hosted launch-token issuers:** Set `deployment.public_url` to the gateway's
  HTTPS URL. Before upgrading the gateway, update the issuer to submit a
  URL-encoded form to `POST /auth/callback` from the configured HTTPS HybridAI
  origin. Put the signed grant in the `token` field. Include `typ: launch`,
  the gateway origin as `aud`, the account `sub`, a unique `jti`, an `exp`
  at most five minutes ahead and the upstream session deadline in `session_exp`.
  Existing console sessions require a fresh sign-in the next time the user
  opens the sandbox console (#2423).

## [0.47.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.47.0) - 2026-12-08

### Added

- Choose routine and difficult models for each Hy flavour under **Models →
  Routing → Hy flavours**. Unpinned chats and scheduled tasks use the pair
  when no custom ladder is configured. The routine model classifies tasks by
  default, with Melious Clef Flash and Clef available on supported endpoints
  (#2448).
- Plugins can ship skills that load while the plugin is enabled. The
  `media-tools` plugin includes image and video generation, speech transcription
  and spoken-language detection (#2451).
- Request Gmail sending permission when connecting or reconnecting Google
  Workspace in the console (#2453). Clients that display thinking can also
  show streamed reasoning summaries from OpenAI models through HybridAI (#2446).

### Changed

- Ask Hy to send from its own mailbox even with a personal account connected.
  Each send requires one-time approval of the sender, recipients, subject,
  body and any attachments. Brevo reports which recipients its SMTP relay
  accepted (#2452).
- Hosted browser sessions expire after 30 minutes of inactivity or 24 hours
  from issuance. Signing out revokes the session and closes its live console
  streams (#2420).
- Boolean configuration and environment flags accept `yes/no`, `on/off`,
  `y/n` and `1/0` (#2441).

### Fixed

- Scoped console sessions enforce API route permissions, including when
  issuing tokens or approving devices. Sessions with limited permissions
  stay signed in even when they cannot read gateway status (#2430).
- Browser network checks reject unresolved and private destinations more
  consistently, and network policy matches equivalent host spellings (#2425).
- Hosted image edits use the original attachment when the tool supports image
  inputs (#2435). Mobile history recovers the completed reply and its recorded
  steps after a disconnect without showing an unfinished recovery entry (#2454).
- Agent payment-card lookup works again (#2430). WooCommerce approvals
  preserve the reviewed cart details when running the worker from source (#2449).

### Upgrading

- Install `media-tools` with `hybridclaw plugin install media-tools` to use
  its four skills. If a copy installed before v0.39.3 shadows the bundled
  plugin, run `hybridclaw plugin reinstall media-tools` (#2451). Refresh an
  older Brevo installation with `hybridclaw plugin reinstall brevo-email` so
  it supplies the sender for approval (#2452).
- API clients must move credentials from artifact, app-view and app-bridge
  URLs to the `Authorization` header. Same-origin app-view forms can submit
  their scoped view grant in the request body (#2414).
- Third-party launch-token issuers must include `"typ": "launch"` in the
  signed payload for `/auth/callback`. Review the route actions granted to
  scoped console sessions and grant the specific permissions they need (#2430).

## [0.46.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.46.1) - 2026-12-05

### Added

- Upload MP4 files and ask the agent to edit them with `ffmpeg` in the
  runtime images. Authenticated media uploads support files up to 1 GiB
  (#2410).
- Hosting services can issue short-lived, size-limited grants so browsers
  upload attachments directly to the gateway. Uploads stream to disk and can
  take up to an hour. The cache evicts the oldest files above 5 GiB (#2426).
- Check whether an HTTPS endpoint accepts hybrid post-quantum TLS with
  `node scripts/verify-hybrid-tls.mjs https://host` from the checkout (#2419).

### Changed

- Chat PDF previews open in a separate tab. The console's Content Security
  Policy blocks framing (#2415).

### Fixed

- Teams reports a successful send when a scheduled task, another agent, or
  the message API posts to a chat while a reply is finishing (#2424).
- Read-only OS identification commands such as `cat /etc/os-release` can run
  under the default workspace policy without an approval prompt (#2434).

### Upgrading

- Serve hosted browser login over HTTPS and sign in again to receive the new
  host-only session cookie (#2413).
- Use `/health` for liveness and `/ready` for readiness. Point monitors that
  need uptime, build, sandbox, or provider details at `/api/status` and supply
  an authorized credential (#2416).
- Before using local Hue control, independently verify the bridge certificate
  and set `HUE_BRIDGE_CERTIFICATE_SHA256` to its fingerprint. Other clients
  that used `allowSelfSignedTls` need a trusted CA or an independently
  verified certificate pin (#2421).

## [0.46.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.46.0) - 2026-12-04

### Added

- Attach original `.eml` files in web chat, including their embedded
  attachments (#2402).
- Set a model for a new scheduled task with `/schedule add --model <model>`
  (#2432).
- Review items, the total, and masked delivery details before approving a
  supported WooCommerce checkout. If the order changes, the browser asks for
  a fresh approval before submitting it (#2384).
- Send mail and create drafts from connected IMAP mailboxes whose HybridAI
  connector supports sending (#2406).
- Use Perplexity or SearXNG as the web-search backend for `/second-opinion`
  fact checks (#2411).

### Changed

- The web console loads pages on demand, reducing the JavaScript downloaded
  at startup (#2404).
- Web fetch reports publishers' article dates. For You editions use those
  dates when describing stories as new and use saved editions to avoid
  repeating topics (#2407, #2408).
- The OpenAI and Anthropic HybridAI model flavours select GPT-6.1 Sol and
  Claude Opus 5.5, respectively (#2431).

### Fixed

- Install ClawHub skills from publisher-qualified links even when multiple
  publishers share a skill name, and see whether the installed copy is
  enabled (#2409).
- Preserve newer config files and their revision history when an older
  client opens them. Use a client that supports the schema to edit them
  (#2403).
- Return the existing work ID when an agent repeats a background-work
  request. Guard against stale updates that could undo a skill rollback,
  mark a successful run as failed, or finish a replacement goal. Switching
  chats closes the voice panel (#2401, #2405).
- Use stable prompt-cache keys on applicable Codex requests, preserve images
  and tool history on auxiliary Ollama requests, and route auxiliary OpenAI
  calls to the Responses API (#2411).
- Prevent caching of conversation history and improve credential and
  confidential-data redaction in audit summaries and structured tool data
  (#2412, #2427, #2429).
- Strengthen sandbox mount validation, prevent new workspace-name collisions
  between agents, and protect signed gateway-to-worker messages from being
  used for the wrong purpose (#2428).

### Upgrade notes

- Host-mode workers filter inherited `*_KEY` variables and variables whose
  names match stored secrets. Configure non-secret tool environment values in
  the runtime env store with `/env set`. Configure credentials through the
  runtime secret store and pass them through the tool's approved credential
  route (#2427).
- Upgrade the gateway and agent image together. Deployments with a pinned or
  custom agent image need an image built from v0.46.0 for the updated signing
  protocol (#2428).
- Recovery for interrupted turns no longer accepts pre-v0.44 worker
  checkpoints. If you have unfinished turns on an older installation,
  recover them with v0.44 or v0.45 before upgrading.

## [0.45.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.45.3) - 2026-12-01

### Changed

- **API migration:** Clients must send the pending prompt's `approvalId`
  alongside `sessionId` in `POST /api/interactive-escalations/resume` and
  in `POST /api/interactive-escalations/sms-reply` when targeting a session
  explicitly. Read both IDs from `GET /api/interactive-escalations`. A missing
  `approvalId` returns HTTP 400. An answer for a different prompt returns
  HTTP 409 (#2399).
- Browser takeover reports whether the user handed control back, the
  handoff timed out, a newer takeover replaced it, or the gateway lost it.
  The `browser_take_over` result exposes the reason in `ended` (#2399).

### Fixed

- Interactive escalation answers apply only to the prompt they were sent
  for. A pending prompt stays in place if another request arrives (#2399).
- Stopping a managed Cloudflare tunnel cancels pending reconnects and cleans
  up `cloudflared` processes that were still starting (#2394).
- The console terminal reports when its connection closes and honors Stop
  during startup. You can cancel a pending Google or MCP sign-in, and an
  agent-to-agent delivery chip shows “Not confirmed” if polling ends before
  delivery is confirmed (#2395).
- Concurrent MCP clients share one token refresh per server. Signing out
  cancels an in-progress sign-in, and failed refreshes appear in MCP status
  (#2396).
- Channel restarts keep Slack connection status accurate, avoid duplicate
  Telegram polling, and keep Signal's pairing QR current. An email connection
  stops retrying after its first login attempt is rejected (#2397).
- If an idle agent worker exits before reading your next turn, the gateway
  retries the turn once on a fresh worker (#2398).

## [0.45.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.45.2) - 2026-11-30

### Added

- Use a website sign-in once from a compatible Hy iPhone app without saving
  the password. Unused sign-ins expire after ten minutes, and the website
  can keep the browser signed in through session cookies (#2383).

### Fixed

- Agents can list browser downloads again. Expired browser takeovers are
  reported as expired so the agent can check the page before continuing
  (#2390, #2391).
- Approval responses can be resent when shutdown or a connector error
  prevents handoff. Agent-to-agent inbox runs interrupted by a gateway
  restart are marked failed with a reason (#2390).
- Concurrent failures on the same MCP server share one reconnect, so a
  stale connection cannot remove tools from its replacement (#2390).
- Signal stops old listeners when its configuration changes, preventing
  duplicate replies. Closing console voice chat during the microphone
  prompt cancels the call (#2390).

## [0.45.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.45.1) - 2026-11-30

### Added

- Inbox cleanup can plan an archive by sender address, domain, message age,
  or a combination. The user approves the archive and can undo it for 30
  days. Starred mail stays in the inbox, and groups from people the user
  writes to or has replied to require explicit selection (#2386).

### Changed

- Realtime voice defaults to `gpt-realtime-2.1`. On upgrade, stored
  `gpt-realtime` and `gpt-realtime-mini` settings migrate to their 2.1
  equivalents. To keep using an older model until OpenAI retires it on
  January 20, 2027, set `speech.realtime.model` again after upgrading (#2387).

### Fixed

- HybridAI chats explain when credit runs out, show the free allowance reset
  in the user's time zone when available, and link to plans. Scheduled
  routine notices also link to plans (#2385).

## [0.45.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.45.0) - 2026-11-29

### Added

- Connect Microsoft Teams through a HybridAI relay. HybridAI owns the bot
  registration and relays activities, replies, and bot-only attachments. To
  use the relay on a HybridAI-connected gateway, enable Teams and leave
  `msteams.appId`, `msteams.tenantId`, and `MSTEAMS_APP_PASSWORD` unset
  (#2359).
- Non-alert Feed and Ideas tasks in Hy apps skip runs after a week without a
  results read. Opening the app resumes the normal schedule (#2380).

### Changed

- **Plugin installation migration.** Update install and reinstall commands
  that relied on bare npm names to use `npm:<package>`, for example
  `hybridclaw plugin install npm:my-plugin`. Registry and remote-source
  installs ask for confirmation. For unattended CLI installs, pass `--yes`
  after verifying the source (#2350).
- **Worker capacity migration.** When the pool is full, container-mode turns
  wait up to 15 seconds for a worker. Background runs can wait up to five
  minutes. The turn deadline can end either wait sooner. Update callers that
  expect an immediate busy response to allow for the wait. Both sandbox modes
  discard interrupted workers and pick up worker environment changes on the
  next turn. Host mode preserves agent-local `node_modules` and creates
  owner-only browser profiles (#2365, #2376).
- For WhatsApp requests to `/api/chat` with a peer ID as `sessionId`, the
  request's `agentId` selects the agent. Requests without it use the current
  default. Use a stable `agentId` to keep conversations with the same agent
  after the default changes. Each agent has its own conversation for a peer
  (#2349).
- Scheduled and heartbeat messages reach the agent's main web chat with a
  live notification. Teams can receive proactive messages after the bot
  receives a message in the conversation. Move any schedules targeting an
  A2A session to a supported delivery destination (#2355).

### Fixed

- Owner-bound proactive mail checks report each evidenced message once and
  stay quiet when they have no new evidence. Session search omits hidden Hy
  app data chats (#2345, #2381).
- Console live events authenticate with the API token. Admin edits to
  config-backed agents persist across restarts and reloads, and the admin
  console protects the default and channel-bound agents from deletion
  (#2353, #2354).
- The gateway closes cloud browser sessions on shutdown, plugin unload, and
  relevant browser configuration changes. Managed cloud leases follow their
  configured lifetime independently of the launch timeout (#2351).
- Nebius preserves reasoning across tool calls and worker replacement.
  GLM-5.3 uses its documented 1,048,576-token context window when discovery
  omits it. Container workers route MLX task models through the gateway relay,
  including when a worker is reused (#2342, #2347, #2374).
- Vision requests identify supported image formats from the file contents,
  avoiding provider errors caused by mismatched metadata (#2362).
- Unattended turns can continue with permitted work after an approval denial.
  Shell tasks handle bounded file searches and optional package diagnostics
  with fewer unnecessary prompts. Persistent shell commands preserve
  inherited file permissions, and URL format parameters no longer trigger
  disk-format checks (#2339, #2341, #2346, #2348, #2357).
- Existing audit logs from releases before v0.42.2 are adopted on first use
  when the gateway owns their legacy directory, preserving the visible audit
  chain on direct upgrades (#2378).

## [0.44.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.44.1) - 2026-11-24

### Changed

- Enable personal agents in Microsoft Teams channel settings. New personal
  agents start with the person's email and time zone when available. Other
  chats skip assigned personal agents in mentions, group broadcasts, agent
  lists, and agent switching (#2327).
- HybridAI chat and schedule settings offer the reasoning levels each model
  advertises, including `minimal` and `high`. Models that advertise adaptive
  thinking can use it by default (#2320).
- Server-managed OpenAI-compatible agent requests accept `reasoning_effort`,
  including for Nebius and OpenRouter. Clients that send this field with
  client-managed tools or decision completions must omit it on those paths
  to avoid HTTP 400. Usage includes reasoning tokens when the provider reports
  them (#2331, #2336, #2338).

### Fixed

- Scheduled web reports arrive directly in the configured chat without
  prompting for a terminal send (#2324).
- Hosted sandboxes launch full Chrome on a virtual display when a browser
  session requests headed mode (#2337).
- Teams records thumbs-up and thumbs-down reactions on bot replies as response
  ratings (#2330).
- Nebius agent requests honor the model's advertised output limit. When no
  limit is available, GLM-5 models reserve up to 131,072 output tokens for
  reasoning and the answer (#2329, #2334).
- HybridAI attributes background work such as session titles, routing, and
  compaction to the conversation that requested it (#2321).
- File tools, search results, and overwrite reviews agree on the target file
  across host and container workspace paths (#2325).
- Shell approval checks recognize more read-only HTML and text inspections,
  single-file searches, and temporary home directory setup. Agents use APT
  package metadata to check dependency availability (#2328, #2332, #2333,
  #2335).

## [0.44.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.44.0) - 2026-11-23

### Added

- Enter payment details in a web chat card when an agent needs to fill a
  checkout form. The browser fills the fields without exposing the card
  details to the model (#2312).
- Choose the sending account when more than one mailbox is available and your
  request leaves the sender unclear. Compatible Hy apps show account buttons
  (#2310).
- Choose German districts and pause or resume public warnings in compatible
  Hy app settings. Pausing keeps your saved districts (#2298).
- Audit events include structured tool error codes when available and count
  provider requests resent after a failure (#2302, #2309).

### Changed

- Shell approval details include the full command and show the agent's
  description separately (#2299, #2301).
- Gateway Codex calls forward PDF and file attachments, preserve reasoning
  between tool calls, and reuse the prompt cache for auxiliary tasks and
  OpenAI-compatible requests with a stable `user` value (#2305).
- Mobile turns use a smaller prompt and can go directly to lookup tools for
  routine retrieval (#2297).
- The pre-v0.43 migration for the old 100,000-token session cap has expired.
  If you are upgrading directly from v0.42 or earlier, remove
  `sessionCompaction.tokenBudget` or set it to `0` to follow the model's context
  window. Keep `100000` to retain the cap.
- Upgrade the gateway and agent workers together. Current worker replies
  require retry counters. Existing on-disk turn checkpoints remain readable.
- Remove ignore rules for the retired `bundle/` build directory. Delete any
  leftover `bundle/` output before packaging from a source checkout.

### Fixed

- OpenAI-compatible conversations that share a system prompt get separate agent
  execution sessions, including separate shell state and file locks (#2315).
- Host-mode shell commands resolve `/workspace/` paths like the file tools.
  File-write locks and their reviewers identify files by workspace-relative
  path (#2313, #2314, #2316).
- Routines send one out-of-credit notice per chat and retry on their normal
  schedule after the allowance resets (#2311).
- Local models get a bounded recovery attempt after output truncation. Scoped
  recall preserves task constraints and delivery receipts, and scheduled
  reminders handle time zone offsets on the target date (#2263).
- Web chat renders external Markdown images as clickable links, including in
  older messages. Saved website sign-in values stay out of browser tool results
  (#2312, #2317).
- Email results identify the sending address, email search respects its filters,
  and agents that skip onboarding send a one-time welcome email (#2293, #2308).
- Agents running as host processes can read Slack attachments (#2292).
- Gateway HybridAI streams report provider errors and apply the configured
  output-token limit (#2305).

## [0.43.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.43.2) - 2026-11-17

### Added

- Scroll up or select **Load older messages** to browse the full stored history
  in web chat (#2285).
- Add `dry-run` to an agent's OpenAI-compatible eval profile to ask a question
  using its workspace and read-only tools. The gateway discards the temporary
  session and records usage and audit events (#2073).
- Compatible mobile apps can show questions with tappable answers when the
  assistant needs more information (#2288).

### Changed

- Session compaction follows the model's context window by default. Upgrading
  clears the old 100,000-token default. To retain that limit, set
  `sessionCompaction.tokenBudget` to `100000` after upgrading (#2266).
- Chat shows delegated workers' progress and tool activity, including background
  jobs and history after reload. Agents delegate fewer routine tasks (#2286).

### Fixed

- Web chat displays each approval card once, keeps decisions across reloads,
  and marks red-tier requests in red. Receipts distinguish saved approvals
  from automatic policy decisions (#2284, #2295).
- Local models can complete tool calls that omit IDs. An unfinished response
  cannot execute a partial batch. Usage includes helper calls and retries at
  the rate for each model, including after interruption (#2242, #2245).
- Full daily memory notes report the space available and how to recover.
  Repeating the same failed write requires a change to the note or the
  proposed text (#2290).

## [0.43.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.43.1) - 2026-11-12

### Added

- Set an end-to-end time limit on a server-managed `/v1/chat/completions`
  request with `X-HybridClaw-Timeout-Ms`. Retries and delegated workers share
  the remaining time. Completed artifacts and recorded usage survive expiry (#2281).
- Audit `turn.end` events include the number of tool calls, how many failed or
  were blocked, and the distinct tool names in first-use order (#2287).

### Changed

- Agents can post and open threads in their current channel without a separate
  approval prompt. Other destinations and email replies still require approval (#2062).
- Mobile clients cannot enable `full`, `learning`, or `/fullauto` from chat.
  To enable one of these modes, use a local operator session or a non-mobile
  credential with `admin.policy.write` (#2273).
- Daily notes appear once per conversation history window and again when they
  change, leaving more room for conversation history (#2265).

### Fixed

- An incomplete run reports the limit it hit, including stalled turns,
  exhaustion of the Ralph continuation limit, or a remote model's output-token
  limit. Completed tool results and recorded usage remain available (#2280, #2277).
- After a write conflict, replacing a file by revision hash gets the same
  review for lost content as replacing it by matching its contents (#2274).
- Read-only shell searches, literal text substitutions, and bounded XML reads
  avoid unnecessary approval prompts. Sensitive paths and the origin of
  extracted data still receive their usual checks (#2278, #2275).
- Cloud sandboxes can read an attachment when the model looks for its media
  cache path under the workspace. Web fetches describe a next link without
  assuming it leads to another page of the same results (#2270, #2276).

## [0.43.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.43.0) - 2026-11-12

### Added

- Send a follow-up from web chat while HybridClaw is working. The running task
  receives the message when it can, or web chat queues it for the next turn (#2272).
- Enter website credentials in the web chat sign-in card. The card saves them
  directly to the encrypted secret store, outside the conversation (#2243).
- Connect Nebius Token Factory with `hybridclaw auth login nebius` and select
  models from its authenticated catalog (#2246).

### Changed

- Model selection names the provider's replacement when you pick a legacy
  model. `hybridclaw doctor --fix` can switch a legacy default to that
  replacement, including when HybridAI omits a retirement date (#2216, #2235).
- Each Bash call starts in the workspace root. To run a later command in a
  subdirectory, include `cd` in that call. Exported variables and activated
  virtual environments still carry over. Tool output displays the root as
  `.`, and file tools resolve nested relative paths consistently (#2237, #2238, #2264).
- Microsoft Teams uses the Microsoft 365 Agents SDK to authenticate incoming
  webhooks and verify the reply URL. Existing Teams credentials and stored
  conversation references continue to work (#2205).
- Generated PDFs default to 11-point body text and one-inch margins. Use
  `--font-size` to override the body size (#2282).

### Fixed

- Free-text and voice approvals authorize one pending action. Use an approval
  button or an explicit approval-ID command to grant broader trust. Checkout
  approvals check the target the browser will click, and unusual actions can
  raise the approval tier even with a varied history (#2283, #2267, #2244).
- Voice calls use the chat's model for context when no compression model is
  configured and fall back to recent messages if summarization fails. Clients
  receive the reason code when the provider refuses a call (#2232, #2233).
- Failed web requests report tool errors with status and recovery information.
  The fetch tool skips model summaries of HTTP error pages (#2248, #2279).
- Usage reports retain provider cache hits and count token usage and cost for
  client-tool and regular-model decision completions (#2249, #2253, #2254).
- Large tool results survive interruption when a model reuses a call ID.
  Local-model reasoning preserves completed answers, and vision helpers can use
  models whose modality metadata is missing (#2240, #2241, #2262).
- Checked writes can recover after a rejected replacement. Read-only diagnostics
  and file searches trigger fewer unnecessary approval prompts (#2250).

### Upgrade notes

- **WhatsApp plugin 0.1.x.** Install the official 0.2.0 archive before upgrading
  HybridClaw. Existing pairing credentials stay in place. Plugin authors using
  `WhatsAppTransportHost` should use `ChannelTransportHost` and implement the
  required transport hooks (#2255).

  ```sh
  hybridclaw plugin reinstall https://github.com/HybridAIOne/hybridclaw-whatsapp/releases/download/v0.2.0/hybridaione-hybridclaw-whatsapp-0.2.0.tgz
  ```

- **Legacy audit directories.** If your audit directory contains session
  directories with names that do not start with `~`, stop the gateway and back
  up the audit directory. Using v0.42.4, run `hybridclaw audit verify <sessionId>`
  for each affected session using its exact ID. Confirm the directory moved
  and the chain verified before upgrading. Recover mixed or malformed logs
  separately. In v0.43, per-session reads and writes use the hashed path only.

## [0.42.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.42.4) - 2026-11-08

### Changed

- **Model selection**: Show current and recommended models first, fold legacy
  models and large aggregator catalogs in the console picker, and retain full
  search. `/model list` and the TUI hide legacy models by default; use `all`
  to list them. Automatic selections prefer current models (#2214, #2215).
- **Docker coding tools**: Include `uv`, compiler/build tools and process
  utilities in gateway and agent images. Gateway user-level installs and CLI
  settings persist under `/workspace/.data/home` on the data volume (#2220).

### Fixed

- **Command output and search**: Preserve long command output through the
  existing result-file mechanism, including its ending and build/test summaries.
  Grep reports missing paths and identifies files skipped for size instead of
  presenting those cases as an empty search (#2226, #2229).
- **File preservation and lock recovery**: Browser exports respect existing
  files and writer locks. Memory and approval-state writes recover locks only
  when the operating system confirms the owner has died in the same boot and
  PID namespace; live or unidentifiable owners remain protected
  (#2219, #2224, #2230).
- **Python approval checks**: Ignore eval-related comments without relaxing
  execution checks, recognize supported downloaded-image resizing as data work,
  and retain provenance for derived files and importable downloaded modules
  across worker replacement (#2222, #2227, #2228).
- **Vision source integrity**: Keep inference retries tied to the selected
  image. Provider failures no longer trigger fallback downloads or another
  inference sequence; unreadable image sources can still recover (#2231).
- **Dialog focus**: Preserve a field selected while a console dialog opens
  (#2217).

### Upgrade Notes

- Docker gateway `HOME` is `/workspace/.data/home`. Before replacing an existing
  container, copy any needed user-installed tools or CLI settings from its
  `/root` into the new home on the data volume, or reinstall them there. Custom
  entrypoints must create the home directory before starting tools.
- Browser exports require a new destination path. For an intentional
  replacement, use checked `write`/`edit`. A failed save can follow page effects;
  inspect the page before retrying its evaluation.
- Locks without a verifiable owner, including older empty lock directories,
  require manual recovery only after confirming no writer is running.

## [0.42.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.42.3) - 2026-11-08

### Changed

- **Dependency maintenance**: Refresh runtime and development dependencies,
  retain verified PDF canvas binaries, and support Electron's first-use
  executable installation during desktop development (#2201).
- **PDF tool guidance**: Clarify that literal-text searches and reading or
  rendering selected PDF pages use separate calls (#2209).

### Fixed

- **Scheduled task recovery**: Prevent overlapping job runs, retain pauses
  after late failures, and report interrupted one-shot tasks as paused failures
  with guidance to review effects before rescheduling. Delivery retries retain
  prepared results without rerunning settled routine editions (#2167, #2168,
  #2170, #2173).
- **Session and worker coordination**: Serialize session aliases and creation
  through one turn queue, reject stale worker releases and lifecycle callbacks,
  and refresh persistent workers after runtime credential or web-search setting
  changes. Autonomous continuations retain work due during active runs and
  ignore callbacks from cancelled runs (#2172, #2174, #2189, #2191, #2197).
- **Reliable message delivery**: Serialize background queue flushes to prevent
  duplicate sends. Pulled proactive messages remain queued until acknowledged,
  allowing disconnected clients to recover them after the delivery lease
  expires (#2203, #2204).
- **Conversation and audit integrity**: Reject message writes to missing or
  deleted sessions, create scheduled sessions before saving their messages,
  and commit history, counters and semantic memory together. A torn audit-log
  tail cannot consume the next acknowledged record (#2171, #2193, #2195).
- **Checked file edits and preservation**: Reject malformed edit and memory
  payloads, replace only original text matches, preserve literal replacement
  text, and publish edits through the checked atomic writer. Automatic
  collision recovery reviews requested changes while preserving unrelated
  files; approvals and delegation retain the complete user request
  (#2175–#2179).
- **Shell approval boundaries**: Preserve destination and downloaded-code
  checks through shell wrappers, redirects, pip installs, tar operations and
  sed backups. Recognize supported Python data reads, harmless verification
  commands and Conda environment names without unnecessary execution blocks
  (#2181, #2183–#2188, #2200).
- **Worker results and accounting**: Reject malformed worker replies before
  gateway processing, validate transported file-preservation context, honor
  explicit output wait limits, and retain known usage and completed tool
  outcomes across worker interruption or replacement (#2190, #2196, #2202,
  #2206, #2207).
- **Model and tool recovery**: Report incomplete or failed HybridAI streams as
  errors, retry supported temporary helper-model failures, report policy-blocked
  delegation as blocked, allow fresh verification after file mutations, and
  order vision reads after related image changes (#2180, #2192, #2194, #2198,
  #2199).

### Upgrade Notes

- Update the gateway and TUI together. Custom proactive-pull clients must
  POST `{ channelId, claimToken, ids }` to `/api/proactive/pull` after handling
  each GET batch. Unacknowledged batches become available again after the
  60-second lease expires; clients should tolerate redelivery if an
  acknowledgement is lost. The schema migration preserves queued messages.
- Checked edits reject symlink inputs; use the real permitted file path.

## [0.42.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.42.2) - 2026-11-07

### Added

- **Agent-scoped API tokens**: Restrict tokens to chatting with and listing
  specific agents using `hybridclaw token create --label <label> --agents <a,b>`
  or the admin API's `agentIds` field (#2150).
- **Connected GitHub shell access**: Use ordinary `git` and `gh` with the
  GitHub account connected to HybridAI. Agent images include the GitHub CLI
  and its github.com credential helper; scoped chats require the GitHub
  connector, and an existing local `gh` login takes precedence (#2152).

### Changed

- **File-write recovery**: The extra script-approval fence from a rejected
  write lapses one hour after its last change, so an old conflict does not
  constrain unrelated later tasks. Checked replacements still require exact
  current contents (#2165).

### Fixed

- **Scheduled approvals and budgets**: Scheduled runs deliver actionable
  approval cards to the main chat, and card answers resume the original run
  with its own tools and limits. All agent runs, including isolated scheduled
  tasks, check the monthly budget before starting a worker (#2163, #2166).
- **Approval coordination**: Coordinate replies across channels and preserve
  concurrent sessions' pending approvals. Stale callbacks cannot clear newer
  prompts; interrupted handoffs require a fresh request, and persistence or
  lock failures stop approval processing before replay or trust is granted
  (#2154, #2155).
- **Interrupted turns**: Preserve recorded tool outcomes, reject invalid
  journal transitions and retain uncertain execution evidence without
  automatically repeating actions. Repeated finalization does not duplicate
  stored conversation messages (#2161, #2162).
- **Session and worker boundaries**: Isolate IPC and audit directories by
  exact session ID, reject replayed worker inputs, and enforce output limits
  while rejecting unsafe reply files. Downloaded-code approval history fails
  closed when it cannot be read or saved (#2158–#2160, #2164).
- **Tool workflow recovery**: Recover from calls to unavailable tools without
  immediately losing the turn, omit unavailable browser and messaging guidance,
  bound retries and unchanged polling, and clarify conflicting coordination
  constraints before acting (#2145, #2157).
- **Vision handoff**: Accept saved standalone image IDs without a page
  selection and retain visible observations when analysis reaches its output
  limit, while keeping the result marked incomplete (#2140, #2141).
- **Shell and file feedback**: Report every matching safety block, preserve
  terminal denial reasons in tool history, recognize home-relative interpreter
  and script paths, allow literal date display during file-write recovery,
  and explain missing final LF or CRLF bytes in checked replacements
  (#2142–#2144, #2146, #2148).
- **Provider and sign-in recovery**: Apply the streaming idle deadline to
  stalled JSON response bodies. Hosted console sign-in returns visitors to
  the requested page instead of the API keys page (#2149, #2153).

### Upgrade Notes

- Stop the gateway before upgrading, then start the updated version. Do not
  mix old and new gateway or CLI versions against one data directory.
  Unambiguous legacy audit directories migrate on access without changing
  their hash chains; mixed or malformed logs remain untouched and require
  operator recovery. Access and verify retained audits before upgrading to
  v0.43, when the legacy migration is scheduled for removal.
- Re-request actions awaiting approval before the upgrade. Old gateway
  approval snapshots without lifecycle and claim identity are not restored.
- Scheduled approval cards retain the worker's 120-second approval timeout;
  answer through the card, as a plain-text reply in the main chat does not
  resolve an isolated run's approval.

## [0.42.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.42.1) - 2026-11-04

### Added

- **Outlook message reading**: The bundled `outlook-msg` skill extracts message
  headers and bodies from `.msg` files and saves attachments, including those
  inside embedded forwarded messages. Teams recognizes `.msg` uploads as
  Outlook messages (#2077).

### Changed

- **Audit result privacy**: Tool-result audit events retain a redacted preview
  of up to `audit.toolResults.maxChars` characters (4,000 by default), rather
  than a full copy. Existing configurations migrate to `truncate` once; trace
  exports from new turns follow the same setting (#2131).

### Fixed

- **PDF reads and rendering**: Load bundled character maps to recover encoded
  text in PDF reads and searches. Isolate native page rendering so a drawing
  crash cannot terminate the reader or discard extracted text; unavailable
  images are reported. Oversized page selections suggest a retry for up to
  four requested pages, including requests with text-line limits (#2133,
  #2134, #2136).
- **Approval history and receipts**: Restore structured approval cards after
  reconnecting, retain answers and keep resolved requests out of pending
  reviews. Reply receipts show failed reads even without a named target and
  preserve distinct errors and approval outcomes (#2127, #2135).
- **Delegated workspace and file protection**: Delegated workers inherit their
  task workspace. Unresolved file-write conflicts remain enforced across
  parent, child and sibling workers; failing writes explain checked recovery
  before alternate mutations require approval (#2126, #2128, #2129).
- **Context and model discovery**: Budget the content actually dispatched to
  each model and compact older tool batches while retaining original evidence
  and the newest complete exchange. Apply discovered visual capabilities from
  the first turn and retry initial discovery after temporary failures (#2123,
  #2124, #2125).
- **Web retrieval**: Enforce HTTP timeouts through response-body reads, preserve
  short section headings beside inline controls, exclude commented-out HTML
  from extracted text and titles, and identify truncated sources in fetched
  pages and summaries, including saved tool results (#2118–#2120, #2122).
- **Shell and TLS safety**: Allow ordinary tools inside an `eval` directory
  while retaining the eval execution block. Restrict the null-device workspace
  fence exception to the exact `/dev/null` path. Recovery guidance preserves
  TLS verification when diagnosing certificate failures (#2121, #2130, #2138).
- **MCP tool discovery**: Describe deferred tools with responses up to 64,000
  characters so tools with long request-format descriptions remain usable
  (#2132).
- **Audio transcription**: The media-tools plugin can transcribe audio using
  existing HybridAI credentials without a separate speech-provider setup
  (#2058).

### Upgrade Notes

- To retain full tool results in the audit trail, set
  `"audit": { "toolResults": { "mode": "full" } }` in `config.json` after
  upgrading. The one-time migration resets the previous `full` setting to
  `truncate`; existing audit records are not rewritten.

## [0.42.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.42.0) - 2026-10-31

### Added

- **Learning approval mode**: Opt-in Learning runs actions while recording the
  approvals they would normally require, including protected approvals. Review
  flagged actions and outcomes in the admin audit view. This mode executes real
  actions; enabled safety blocks, explicit denials, authentication and sandbox
  restrictions still apply (#2113).
- **Admin security controls**: Configure the approval default for new
  conversations and change individual conversation modes under **Security →
  Approvals & firewall**. Inspect, disable or restore built-in safety blocks
  alongside network policy, with audited changes and stale-edit protection.
  Existing conversations retain their selected mode; Auto and all safety
  blocks remain the shipped defaults (#2114, #2117).

### Changed

- **Self-contained routines and task guidance**: Routine definitions retain
  agreed sources, output format and notification rules. Follow-up work carries
  task constraints, preserves source records and identifies incomplete findings;
  repository publication guidance calls for content and outgoing-history review
  (#2071, #2072, #2078, #2086, #2087).
- **WhatsApp compatibility**: Retain the adapter and SDK host type required
  by the published WhatsApp v0.1.1 plugin; removal is deferred to v0.43.
- **Observability cursor isolation**: Removed the expired fallback to bot/agent
  stream cursors. Export resumes only from the current node's persisted cursor.

### Fixed

- **File preservation**: New writes cannot silently replace existing files.
  Intentional replacement requires a complete prior read and matching expected
  contents; stale writes fail without changing the file. Unresolved conflicts
  identify affected files and block shell mutation workarounds while permitting
  read-only diagnostics. Saved malformed JSON produces an advisory syntax
  warning (#2080, #2090, #2091, #2108, #2115).
- **Interrupted turns and context recovery**: Durable checkpoints retain
  messages and completed tool outcomes, flag uncertain side effects and avoid
  automatically repeating actions. Large tool results remain searchable on
  disk; short conversations can recover from oversized results. Compaction
  honors summary budgets, reserves reasoning tokens separately and keeps
  maintenance separate from bounded recovery retries (#2081, #2082, #2084, #2102).
- **Useful approval recovery**: Unconditionally blocked shell commands do not
  request futile approvals. Assistants can continue permitted work after
  omitting blocked optional steps, and Teams retains answers to approval
  questions. Protected approvals explain their one-time requirement and
  summaries preserve case-sensitive arguments. API clients receive explicit
  approval-blocked results (#2085, #2089, #2107, #2112).
- **Reliable web retrieval**: Preserve URL case in cache keys, leading page
  context and usable absolute links. Reject binary or incomplete bodies from
  text retrieval. Oversized HTTP downloads release streams and report sizes
  for an explicit bounded retry; downloaded artifacts resolve correctly from
  separate worker directories (#2095–#2098, #2109, #2110, #2116).
- **Vision and helper models**: Text-only models can use permitted vision
  helpers and durable PDF/image snapshots. Confidentiality settings still
  control pixel delivery. Image-routing rejection falls back to text, disabled
  helper policies stay disabled, configured output budgets survive worker IPC
  and token-limited vision results report incompleteness (#2074, #2092, #2093,
  #2103, #2105).
- **Delegation and workspace ownership**: Resolve waiting delegation against
  the execution session, isolate each child's callback identity and model,
  retain scope through nested callbacks and resolve skills from their owning
  workspace. Stored tool replay preserves code callbacks (#2094, #2099–#2101,
  #2104).
- **Final output checks**: Agent guidance calls for parsing structured
  deliverables after the final edit and reporting validation limits. Browser
  script failures explain recovery when page elements are missing (#2106,
  #2111).

### Upgrade Notes

- Custom callers replacing an existing file with `write` must first read the
  complete file, then pass `overwrite: true` and `expected_content` containing
  those exact contents, including trailing newlines. After a stale-write error,
  read again and reconsider the replacement. Use `edit` for targeted changes.
- Learning is not a dry run: it bypasses approval prompts, including protected
  prompts, and records observations instead. Select it only for conversations
  where that execution behavior is intended.
- Installations that have not exported since node-keyed observability cursors
  were introduced may resend retained audit history once. Existing node-keyed
  cursors continue normally; local audit records are preserved.

## [0.41.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.41.5) - 2026-10-29

### Fixed

- **Readable Teams approvals**: Permission requests explain the planned step
  in ordinary language, with shell-action descriptions requested in the user's
  language. Requests show only available approval choices and the actual
  deadline; commands and technical diagnostics are available with `0` or
  `/approve view` (#2070).
- **Approval description isolation**: Model-authored descriptions stay separate
  from policy checks, trust fingerprints, saved executable calls and tool audit
  records. Viewing details preserves the pending request and its existing
  user/session access checks. Protected actions retain one-time approval (#2070).

## [0.41.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.41.4) - 2026-10-28

### Added

- **Tracked-work checks and repairs**: Prepared work can be checked against
  explicit file, text, JSON-field and confirmed-action conditions. Checks,
  dependencies and timestamped repair history stay with the tracked item.
  One initial check permits two repair attempts; further attempts need the
  user's decision. Passing checks requests review, and the user still
  confirms the outcome (#2068).

### Fixed

- **Stale verification results**: Changed files or objectives invalidate a
  previous pass, and incomplete dependencies block completion. Agents cannot
  weaken checks after verification starts or reset the repair limit (#2068).
- **Evidence-based goal completion**: Standing-goal evaluation uses recorded
  tool and artifact evidence instead of treating completion phrases or
  counting shortcuts as proof of success (#2068).

## [0.41.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.41.3) - 2026-10-28

### Fixed

- **Phone overview access**: Overview loads for the owner's phone and refreshes
  normally. Session and linked evidence access use the authenticated operator,
  while account IDs retain ownership of tracked items and work (#2069).
- **Shared review continuity**: Foreground turns and scheduled draft delivery
  retain the originating operator so linked evidence and reviews remain
  accessible. Other operators and forged identity fields remain denied (#2069).

## [0.41.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.41.2) - 2026-10-27

### Added

- **Draft approval answers**: Compatible email approval cards can keep a
  proposed email as a mailbox draft, including the user's edits, in the same
  turn. Choosing draft cancels the pending send; sending still requires its
  own approval, and unavailable draft support is reported.
- **Agent tool patterns**: Tool allowlists accept `*` patterns such as
  `hybridai__github_api__*` to allow one connector's tools. Caller restrictions
  and globally disabled tools continue to apply.

### Changed

- **Relevant chat ideas**: Suggestions draw on the agent's own skills, enabled
  MCP servers, and tools used in the requesting user's recent chats. Seeded
  persona files and onboarding state stay out of the profile.
- **Bundled gateway**: Source, npm, and desktop builds use the bundled gateway
  at `dist/cli.js`. Public plugin SDK imports remain unchanged. Rebuilds retain
  earlier chunks for running processes; release packaging cleans them first.
- **Plugin SDK helpers**: Plugin authors can reuse bounded CLI execution,
  environment filtering, path resolution, and text and transcript helpers.

### Fixed

- **Phone data on first contact**: App turns can access shared calendar,
  reminders, health, and contacts from the first message after connecting,
  without waiting for a second turn. User and scope restrictions still apply.
- **Large MCP servers**: Tools load in server listing order up to the schema
  budget; only the remaining tools are deferred to the catalog.
- **Media readiness and recovery**: Agents receive media-provider configuration
  readiness and guidance to try useful alternatives after tool failures,
  without bypassing approval decisions or access restrictions.
- **Bot-started approvals**: Discord bot and webhook turns deny steps that
  require human approval when no escalation target exists, instead of posting
  an unanswerable card. Configured escalation targets remain available.
- **Provider consistency**: Model filters include every provider, TUI and
  console labels identify the selected provider correctly, and the console
  supports MLX configuration.
- **Activity attribution**: Audit forwarding identifies the executing agent
  for app conversations instead of falling back to the default agent.
- **Memory plugin paths and retrieval**: qmd and gbrain expand `~` to the OS
  home directory. HybridAI knowledge retrieval selects the newest user
  message even when conversation history arrives out of order.

### Upgrade Notes

- If qmd or gbrain paths relied on `~` resolving under the HybridClaw data
  directory, replace them with explicit paths to that directory before
  upgrading. `~` resolves to the OS home directory.
- Custom scripts importing internal nested `dist/` modules must use supported
  public entrypoints or source modules from a development checkout. The CLI
  remains at `dist/cli.js`; plugin SDK imports are unchanged.

## [0.41.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.41.1) - 2026-10-25

### Added

- **HybridAI knowledge plugin**: An optional bundled plugin retrieves relevant
  sections from shared knowledge collections before each turn, with source
  references and configurable collection, score, and context limits. Optional
  nightly wiki maintenance permits at most twelve write attempts per run,
  including across worker replacement, while retaining existing approvals.
- **Shared company wikis**: The `llm-wiki` skill supports HybridAI knowledge
  collections for team knowledge, with section citations and conflict-checked
  writes. Local folder wikis remain available for personal notes.

### Changed

- **Patched Node runtime**: CLI, workers, plugins, installer, desktop packaging,
  and container images require Node.js `>=22.23.4 <23`. Version checks reject
  older Node 22 releases and unsupported majors.

### Fixed

- **Scheduled chat history**: Internal scheduled-task prompts are hidden from
  chat history while assistant reminders and genuine user messages remain
  visible. Persisted agent context and audit records are unchanged.
- **Event triggers**: Runtime credentials can create and manage triggers through
  the existing endpoint. Add and remove operations are classified as writes,
  so failed changes no longer appear as failed reads.

### Upgrade Notes

- Update host Node to `>=22.23.4 <23`, pull or rebuild gateway and agent images,
  and restart the affected processes before using this release. Updating npm
  packages alone does not update Node's bundled Brotli decoder.
- Enable `hybridai-knowledge` explicitly; nightly maintenance is separately
  opt-in. Retrieval and maintenance respect a disabled HybridAI MCP connection
  and missing credentials. All chat users share the configured API key's
  collection access; restrict `collections` to the intended shared knowledge.

## [0.41.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.41.0) - 2026-10-24

### Added

- **Daily briefs**: Compatible apps can opt into a brief at a chosen time and
  time zone, send a separate test, and inspect the last delivery or a failed
  or missed run. Saved editions let delivery retries reuse the generated brief.
- **Persistent follow-through**: Continuing work retains its state, evidence,
  check-ins, and draft reviews across devices and restarts. Draft edits,
  deferral, approval, and decline share one revision-checked record. Review
  decisions do not send mail; existing execution approvals still apply, and
  the user confirms completed outcomes. The overview UI follows in mobile apps.
- **Browser JavaScript**: `browser_evaluate` runs an expression in the open
  page, awaits promises, and returns JSON. Use `path` to save large results,
  including CSV, to the workspace. Private-host and typed-secret guards apply;
  checkout and cancellation pages require explicit approval.

### Changed

- **Expired compatibility paths**: Removed automatic imports of pre-plugin
  browser and Twilio settings, the `/voice/webhook` alias, the installed
  `harness-evolve` redirect, and the frozen `msteams_users` table. Current Teams
  mappings remain in `channel_users`.

- **WhatsApp compatibility**: The published 0.1.x plugin remains supported;
  its adapter removal is deferred to v0.42.

### Fixed

- **Telemetry without a chatbot**: Observability forwards audit events using
  the installation's node ID and HybridAI API key without requiring a chatbot.
- **Read-only follow-through**: Overview and next-check queries stay independent
  of task execution initialization.

### Upgrade Notes

- Back up the database and configuration before upgrading. Install and start
  v0.40.8 once before moving from pre-plugin browser/Twilio configuration or
  a Teams database older than schema 73. Unmigrated Teams databases are refused
  with an intermediate-upgrade instruction; schema 79 removes the old table,
  so rolling back to v0.39.x requires restoring the backup.
- Browser provider settings belong in the corresponding `plugins.list[]`
  entry. Without the intermediate upgrade, move those settings manually and
  explicitly enable the provider plugin. For Twilio, enable `twilio-voice`
  and change the number's webhook to
  `/api/plugin-webhooks/twilio-voice/webhook` before upgrading.
- Run harness evolution from a source checkout with
  `npm run eval -- harness-evolve`; the installed CLI has no such command.
- Remove `observability.botId` from custom configuration. Telemetry requires
  a HybridAI endpoint that accepts `node_id` without `bot_id`.
- Third-party browser providers must accept string expressions in
  `BrowserSession.evaluate` or explicitly reject them. `mac-cua` does not
  support `browser_evaluate`; gateway browser evaluation targets the main page.
- Daily briefs are opt-in. Daily-brief controls and the shared follow-through
  overview require compatible app versions; upgrading the runtime enables no
  routine automatically.

## [0.40.8](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.8) - 2026-10-22

### Changed

- **Optional HybridAI chatbots**: Model calls and cloud memory sync work
  without a chatbot ID. Requests without a configured chatbot go directly to
  the model; selecting a chatbot still applies its instructions and knowledge.

### Fixed

- **Session compaction**: A full daily memory note no longer blocks compaction
  or causes repeated flush attempts. Flushes use the timezone in `USER.md`
  when choosing today's note.
- **Nightly memory cleanup**: Consolidation allows room for the full answer
  and model reasoning. Truncated or unusable answers leave `MEMORY.md`
  unchanged for a later retry instead of adding duplicate daily-note content.
- **Prompt-cache reuse**: Channel agents keep conversation IDs in per-turn
  context instead of system prompts and tool descriptions. Claude conversations
  through HybridAI replay signed reasoning and native tool blocks so follow-up
  turns can reuse cached history.
- **Discord delegate approvals**: Approval requests from delegate follow-up
  turns show buttons in the same channel and remain answerable by typed reply.

### Upgrade Notes

- If no chatbot is configured, HybridAI calls no longer fall back to the
  account's bot. Set `hybridai.defaultChatbotId` or use `/bot set` to retain
  that bot's instructions and RAG knowledge. Saved chatbot selections continue
  to apply. Calls without a chatbot require a HybridAI API that supports them.
- Channel plugins should return static `messageToolHints` shared across
  conversations; the hook receives `channelId: null`. Current chat and guild
  IDs remain available in the per-turn context.

## [0.40.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.7) - 2026-10-22

### Changed

- **Discord delegate progress**: Each delegation job uses one live status
  message that updates in place and collapses to a compact summary when
  finished. Results still arrive as separate messages.
- **Voice call diagnostics**: Web and app voice calls record who ended the
  call, the close code and reason, whether it was answered, and its duration
  in the audit log.
- **Image TLS trust**: Gateway and agent images use Node 22.23.4 with an
  updated certificate root store that removes the emSign G3, C1, and C3 roots.

### Fixed

- **Split tables**: Long replies repeat table headers in continuation messages
  when the header and next row fit, keeping tables readable across chunks.
- **Telemetry attribution**: Forwarded events identify their actual agent,
  and telemetry streams use a stable installation ID. Upgrades resume from
  the previous stream cursor instead of resending history.
- **Web retrieval guidance**: Prompt instructions name only available HTTP
  and fetch tools and direct API calls to `bash` + `curl` when `http_request`
  is unavailable and `bash` is enabled.

### Upgrade Notes

- Remove `observability.agentId` from custom configuration; agent attribution
  comes from each event's session, with non-agent events assigned to the
  default agent. The installation requests an ingest token under its stable
  node ID after upgrading.
- TLS connections that rely solely on the removed emSign roots fail
  certificate verification in the updated images.

## [0.40.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.6) - 2026-10-20

### Fixed

- **Scheduled-job failures**: Runs that fail before delivery send a one-line
  failure notice to their configured channel, webhook, or web chat. Delivery
  failures do not trigger a second send attempt.
- **Personal-agent instructions**: Personal agents read their parent's current
  `AGENTS.md`, `SOUL.md`, `IDENTITY.md`, and `TOOLS.md` on each turn, so parent
  edits reach existing children while each child's `USER.md` and memory stay
  separate.
- **Personal-agent visibility**: Personal agents are excluded from the chat
  agent selector and remain available on the admin Agents page.
- **Teams attachment errors**: Oversized attachments are identified as exceeding
  the configured limit instead of prompting users to resend the same file.
  Failed downloads explain that another attempt may help.
- **Error tracking**: Stopped turns and provider HTTP 429 rate-limit or quota
  responses are excluded from Sentry error reports while retaining their
  existing logs, audit records, and responses.

### Upgrade Notes

- Existing personal agents ignore local copies of the four inherited persona
  files. Move any instructions that should apply to all children into the
  parent's corresponding files; keep person-specific context in `USER.md`.

## [0.40.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.5) - 2026-10-18

### Added

- **Official German warnings**: The bundled `public-warnings` plugin checks
  NINA warnings for towns and districts, including civil protection, weather,
  floods, and police notices. Watched places receive new warnings in the
  agent's main chat with official text and links, without a model turn.

### Changed

- **Plugin notifications**: Plugins can post messages to an agent's main chat
  and trigger reminder-style phone notifications through `api.postToMainChat`.
- **Realtime voice filtering**: Phone and web voice sessions use near-field and
  far-field noise reduction respectively before speech detection, reducing
  interruptions caused by background noise.

### Fixed

- **Voice interruption context**: Interrupted replies are truncated to the
  estimated audio the caller heard, so the assistant does not assume the rest
  was delivered. Interruption logs also recognize audio still playing after
  generation finishes; rejected truncation requests do not end the call.
- **Agent identity normalization**: Specially crafted identity values no longer
  trigger quadratic processing while removing suffixes and punctuation.

### Upgrade Notes

- Install the optional warning plugin with `hybridclaw plugin install public-warnings`.
  It polls watched places every 10 minutes while the gateway is running; yellow
  DWD weather warnings remain available on request without phone alerts.
  It does not replace official warning apps or Cell Broadcast.

## [0.40.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.4) - 2026-10-16

### Changed

- **Request-log retention**: Debug request logs are kept for 7 days. Older
  entries are deleted as new ones are written and during resource hygiene.
- **Reference configuration**: `config.example.json` is generated from runtime
  defaults and matches schema v41, including current keys and portable example
  paths.

### Fixed

- **Database disk usage**: Doctor and the gateway's 12-hour resource hygiene
  pass reclaim space from deleted rows when at least 25% of the database and
  16 MiB are free, provided the disk has room for the rewrite.
- **Tool-history transformations**: Credential redaction and confidential-value
  restoration preserve JSON structure when tool arguments contain quotes,
  backslashes, or control characters, keeping provider history copies aligned.
- **Docker plugin availability**: Gateway images include every packaged plugin,
  restoring bundled installation of LINE, Vonage voice, connector events, and
  the concierge router.
- **HybridAI session attribution**: Every tool call to the configured, trusted
  HybridAI broker carries the calling session and agent context, including
  tools that do not require approval.

### Upgrade Notes

- Export debug request logs you need to retain beyond 7 days before upgrading.
  Audit events are unaffected by request-log retention.
- Database compaction can briefly pause the gateway while SQLite rewrites the
  file; it is skipped when available disk space is insufficient or unknown.

## [0.40.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.3) - 2026-10-15

### Added

- **Discord sender allowlist**: `discord.allowFrom` limits agent access to
  listed Discord user IDs across messages, DMs, edits, slash commands, buttons,
  and reactions. Configure it in the admin console or runtime config. An empty
  list preserves existing access; bot messages retain their channel policy.

### Changed

- **Strict numeric settings**: Shared integer parsing rejects fractional,
  unsafe, and partially numeric values in settings and provider metadata instead
  of rounding or accepting their leading digits. Valid integer strings are
  accepted consistently.

### Fixed

- **Concurrent state-file writes**: Approval trust, pending approvals, session
  state, MLX setup, and other state files use unique temporary paths, preventing
  concurrent writers from overwriting each other's staged content or failing
  when another writer renames the shared temporary file.

### Upgrade Notes

- Replace fractional or partially numeric integer settings such as `1.5` or
  `12abc` with whole numbers. Invalid values fall back to defaults.
- Atomic replacement does not serialize read-modify-write operations: the last
  complete write still wins.

## [0.40.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.2) - 2026-10-14

### Changed

- **Mobile reactions**: Thumbs-up and thumbs-down remain ordinary emoji
  reactions instead of creating response ratings or improvement feedback.
- **Health and Contacts privacy**: Connecting either source excludes Hy from
  response-rating collection and skill improvement pipelines, including after
  disconnection. Other agents on the same runtime keep their existing behavior.

### Fixed

- **Natural approval replies**: Hy interprets voice and text confirmations
  across languages, handles refusals and revisions, and preserves session
  consent across worker restarts. Connector approvals remain one-shot.
- **Personal calendar entries**: Creating an event on the primary calendar
  without attendees or notifications avoids an extra runtime approval under
  normal policy. Ask mode and connector broker requirements still apply.
- **Email reassignment**: `hybridclaw channels email setup --agent <id>` moves
  an address from its previous agent instead of leaving duplicate accounts that
  stop the email channel.
- **Shared audit logging**: The gateway refreshes its cached audit chain head
  after another process appends, preventing stale sequence numbers and broken
  hash links when CLI commands share an audit session.

### Upgrade Notes

- Existing audit-chain breaks are not repaired. Simultaneous writes from
  separate processes can still race.
- Historical improvement records are not deleted. Health or Contacts sources
  disconnected before this protection recorded them cannot be reconstructed;
  review historical data before reusing it for improvement.

## [0.40.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.1) - 2026-10-14

### Fixed

- **Connector write approvals**: Hy shows connector approval cards in chat
  and resumes the requested change after a one-shot approval. Blocked MCP calls
  retain their approval metadata through tool dispatch.
- **Docker gateway startup**: The gateway image uses the bundled runtime for
  Docker startup, the shell CLI, the package bin, and the embedded terminal,
  preventing missing-module errors.

## [0.40.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.40.0) - 2026-10-13

### Added

- **Channel-to-agent bindings**: `hybridclaw agent bind <agent-id> <channel>...`
  assigns channels through `agents.channels`. Activating another agent keeps
  enabled channels on their previous agent, including token-configured Discord
  and linked WhatsApp. Existing per-user Teams mappings remain authoritative.
- **Per-agent mailboxes**: `hybridclaw channels email setup --agent <id>`
  configures an agent's own mailbox and stores its password in the runtime
  secret store.
- **Connector approval cards**: Changes gated by a configured connector
  approval broker can be reviewed in Hy's chat or the connector dashboard.
  Each change requires a one-shot decision; the exact pending call survives
  worker restarts, and full-auto cannot bypass the broker's approval gate.

### Changed

- **Agent adoption**: `agent adopt` transfers the source agent's channel
  bindings and takes the default-agent slot only when the source held it.
  Bound agents cannot be uninstalled until their channels are reassigned.
- **Runtime packaging**: The npm package and desktop app omit the agent's
  TypeScript sources and Dockerfile. Packaged installs use the published agent
  image, and the agent runtime bundles its internal shared modules.
- **Private security reporting**: Report vulnerabilities through GitHub's
  private vulnerability reporting or `security@hybridai.one`.

### Fixed

- **Packaged gateway diagnostics**: Installed packages skip Git lookups,
  while source-checkout Git metadata is cached for the process lifetime.
- **Observability tokens**: The gateway reuses its cached ingest token instead
  of rotating it every 20 minutes. A rejected token still triggers renewal
  and a retry.

### Upgrade Notes

- Activating an agent preserves running channels' previous assignments. To
  move a channel, run `hybridclaw agent bind <agent-id> <channel>...` explicitly.
  Existing chats retain their agent.
- Automation that activates an agent and then configures its mailbox must
  pass `--agent <id>` to `hybridclaw channels email setup`. Without that flag,
  setup configures the top-level mailbox, which keeps its channel binding.

## [0.39.13](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.13) - 2026-10-12

### Added

- **Mistral flavour**: `/flavour set mistral` selects Mistral Large through
  HybridAI for the agent's chats and scheduled tasks. Availability follows the
  model catalog, alongside the OpenAI, Anthropic and EU choices.

### Fixed

- **Scheduled-task ownership**: Tasks created with the `cron` tool retain the
  verified user who requested them, allowing their runs to record work and
  access that user's device data. Runs without a verified owner skip work-note
  instructions instead of reporting an internal tool error.
- **Tool controls**: `hybridclaw tool list|enable|disable` covers every built-in
  tool, including diagram tools, and registered plugin tools. The admin Tools
  page and agent tool summary use the shared built-in manifest, so plugin media
  tools are listed only when installed. Config seeds can disable plugin tools
  before registration without preventing gateway startup.

### Upgrade Notes

- Existing scheduled tasks are not assigned owners retroactively. Recreate a
  task in a verified user chat if it needs work records or user device data.
- Config-seed disabled tool names that are not built-in are preserved with a
  warning and take effect only if a plugin registers them. Check spelling when
  using `HYBRIDCLAW_CONFIG_SEED.disabledTools`.

## [0.39.12](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.12) - 2026-10-12

### Fixed

- **Scheduled tool history**: Provider tool arguments are compared by value,
  so equal JSON objects with different key order do not fail a completed turn.
  Signed metadata stays intact, and genuine argument mismatches are rejected.
- **Hy notifications**: Daily and Ideas replies stay in their hidden app chats
  without creating browser or phone reminders. Structured reminders show
  readable item titles. Hy keeps its notification name after importing another
  agent's workspace; the separate runtime default agent is called main.
- **Conversation memory**: Memory saves are verified against workspace files
  before compaction or automatic reset. Failed saves retain the conversation,
  and long instructions are preserved across batches instead of being clipped.

## [0.39.11](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.11) - 2026-10-11

### Changed

- **Plugin command guidance**: Unavailable slash and CLI commands name their
  plugin and explain how to install or enable it, or show its load error.
  Gateway commands entered at the top level point to
  `hybridclaw gateway <command>`.
- **Voice capacity defaults**: `voice.maxConcurrentCalls` defaults to 5,
  matching the default `container.maxConcurrent` limit.

### Fixed

- **Phone-call worker cleanup**: Twilio and Vonage release a call's agent
  worker after its queued turns finish, freeing capacity for subsequent calls
  without interrupting a reply. Vonage uses the current default agent for new
  calls and retains that agent for the call's turns and hangup cleanup.
- **Provider tool limits**: OpenAI, Codex and HybridAI requests automatically
  defer MCP tools behind `tool_catalog` when needed to fit the 128-tool limit.
  Requests still over the limit report the counts and remediation before
  reaching the provider. A 400 response containing a tool count is not mistaken
  for a server error.
- **Observability ingestion**: A saved default observability URL follows
  `HYBRIDAI_BASE_URL`, while distinct explicit overrides remain effective.
  Rejected ingest-token requests pause ingestion until a configuration change
  or restart instead of retrying every flush.
- **Source-checkout container rebuilds**: Agent image fingerprints include
  `container/shared/`, so changes to shared runtime code trigger a rebuild.

### Upgrade Notes

- If you raised `container.maxConcurrent`, explicitly set
  `voice.maxConcurrentCalls` to your intended call capacity. Existing explicit
  voice limits remain effective.

## [0.39.10](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.10) - 2026-10-11

### Added

- **Calls from Hy**: With calls enabled in a compatible Hy app, `call_user`
  rings the user's phone and opens a live voice call with the reason and notes.
  Calls can be requested immediately or scheduled. Unrequested calls respect
  active hours; three unanswered calls in an hour stop further calls.
- **Scheduled-task run history**: `/schedule runs <id>` shows due and start
  times, outcome, duration, cost and the posted message. `/schedule list --json`
  includes a summary per task. Failed or missed runs produce a short chat
  notice, at most once per routine a day; automatic pauses are reported at once.

### Changed

- **Approval mode responses**: `/approvals mode [ask|auto|full] --json` reports
  the effective mode directly, including an active full-auto loop.
- **App quick decisions**: Emoji reactions and other small app decisions use
  `auxiliaryModels.quick_decision`, separate from evaluation. Unconfigured
  decisions use the default model; failures return 503 `auxiliary_unavailable`.
  Older apps can continue using the `auxiliary/eval_judge` request alias.

### Fixed

- **Image generation approvals**: HybridAI image generation and provider
  listing run without an extra approval prompt, including in ask mode.
  Other outbound actions retain their approval requirements.
- **Cron timing**: Cron tasks firing exactly when due run on time. Due times
  missed while the runtime is down are recorded, with only the latest caught up.
- **Headless startup and Docker skills**: Headless gateways pull the published
  agent runtime image when needed. The gateway image includes community skills,
  allowing `skill import official/<name>` to work.
- **Bash exit status**: A successful first agent command using `set -e` keeps
  its exit status instead of failing because of the login shell's logout file.
- **Plugin recovery and diagnostics**: `/plugin enable` finds disabled plugins
  installed in the HybridClaw home directory. Doctor prints its findings without
  raw plugin log lines, keeping `doctor --json` valid. The console hides LINE's
  pairing hint when its plugin is missing or failed to load.
- **Teams ratings**: `/thumbs` forwards the member's email to HybridAI instead
  of their Entra ID.

### Upgrade Notes

- Incoming calls require a compatible phone app with calls enabled and call
  push registration. iOS uses a separate PushKit token; Android registers the
  `call` notification kind. The app answers with the push's `callId`.
- To use a custom model for app quick decisions, configure
  `auxiliaryModels.quick_decision`. An existing `auxiliaryModels.eval_judge`
  setting continues to serve evaluation tasks and does not select the app's
  quick-decision model.

## [0.39.9](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.9) - 2026-10-11

### Added

- **Web chat email drafts and approval reviews**: Edit recipients, subject and
  body before submitting an email draft. Review complete action arguments,
  attachments and trust scope, with pending reviews restored after a reload.
  Submitting a draft does not mark it as a confirmed send.
- **Model flavour**: `/flavour set openai|anthropic|eu` selects the agent's
  model family for its chats and scheduled tasks, clearing the current chat's
  model override. `/flavour show --json` reports the selection and available
  choices; models missing from the HybridAI catalog cannot be selected.

### Fixed

- **Agent imports**: Importing one agent's history into another keeps the
  gateway running, including in containers without a restart policy. Email
  routing follows the new default agent immediately. The email descriptor
  also avoids an import cycle through runtime configuration.
- **Phone and remote command permissions**: Setting the global default model,
  changing an agent's model with `/agent model`, and creating agents require
  local operator access and the matching admin capability. Reading model
  settings and changing a chat's own model remain available to phones.
- **Music generation approvals**: Subscription-covered HybridAI music
  generation runs without an extra sending approval in normal approval mode.
  Ask mode, destructive calls and explicitly pinned rules still ask.
- **Structured web replies**: Live replies, restored history and approval
  continuations retain structured payloads and resumed message IDs. Live tool
  traces retain browser and slide metadata.

### Upgrade Notes

- Use a local TUI or web session for `/model default <name>`,
  `/agent model <name>` and `/agent create <id>`. Remote channels can use
  `/model set <name>` to change only the current chat's model.
- Custom callers of the agent-adopt API should use its import status; the
  response no longer includes gateway-restart fields.

## [0.39.8](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.8) - 2026-10-10

### Fixed

- **Phone command discovery**: Paired and owner phones can load the chat command
  menu with their existing tokens, fixing todos, goals and other command-backed
  screens failing to load while Chat still works. Access is limited to command
  metadata; model-backed suggestions and unrelated routes remain restricted.

## [0.39.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.7) - 2026-10-09

### Added

- **Scoped side chats**: Group chats into scopes with their own memory, notes,
  transcripts and selected connectors. The main chat can search across scopes.
  Manage them with `/api/scopes` and choose a scope when starting a chat.
- **Dashboards**: Build figures, charts and tables from connected data, with the
  query behind each figure. Refresh with `/dashboard refresh` or schedule a
  daily or weekly refresh with `/dashboard schedule`.
- **Event triggers**: Set up tasks in chat with `trigger` or
  `/schedule add --on mail|slack|webhook`. New mail, Slack channel messages and
  calls to a trigger's secret webhook address queue a reply-only run. Manage
  triggers with the existing schedule commands.
- **Browser takeover**: Take control of the agent's browser from the Hy app to
  sign in, complete a security check or demonstrate a task, then save the
  demonstration as a routine. Requires host sandbox mode.
- **Inbox cleanup**: Preview bulk mail in sender groups, archive the groups
  approved on a card and undo for 30 days. Each archive requires approval;
  the tool never deletes mail. Requires a connected IMAP mailbox.
- **Personal data controls**: Inspect, edit and delete individual memories;
  list, archive and delete owned phone chats; export data as a ZIP archive.
  Shared cloud memory remains read-only.
- **Receipts and task costs**: Replies carry receipts derived from tool calls,
  including failures and evidence of confirmation. The `proof` tool records
  confirmation emails, pages or screenshots; unchecked actions remain
  unconfirmed. Replies also expose model cost and request counts, with
  `estimate_cost` available before larger tasks.
- **Always-allow controls**: `/approvals rules` lists persistent grants and
  `revoke` removes one, effective from the running worker's next tool call.
  Approval events name the rule that paused the action and what a persistent
  grant would cover.

### Changed

- **Approval and app notices**: `/api/chat` accepts structured approval answers
  and tagged app notices. These reach the agent without appearing in restored
  chat history; ordinary user messages remain visible.
- **Office skill libraries**: Shared document and spreadsheet libraries use
  the locked skill runtime instead of gateway dependencies. Docker images and
  the desktop app carry them; host installs can set them up with one command.

### Fixed

- **Voice calls**: Phones can call into their existing chats again. Chat access
  uses the authenticated operator identity; unavailable chat summaries no
  longer prevent the call from starting.
- **Email draft cards**: Drafts require a sender, recipient and subject.
  Scheduled drafts retain their card when delivered to the main chat.
- **New chat titles**: A new chat's title arrives with its first reply, without
  waiting for a history reload.
- **Skill execution**: Agent login shells preserve the worker's tool path;
  desktop and host agents resolve skill libraries and PDF dependencies from
  their runtime. Concurrent skill-library setup is refused with a clear hint.

### Upgrade Notes

- For npm installs using host sandbox mode, run `hybridclaw skill setup xlsx`
  once to install the shared DOCX, XLSX and PPTX libraries. Rerun after an
  upgrade changes the tool lockfile. Docker and desktop runtimes need no setup.
- Update companion apps to use the new scope, data-control, browser takeover,
  receipt, cost and structured approval fields. Custom callers of `draft_email`
  must supply `from`, `to`, `subject` and `body`.
- Scopes partition workspace memory and selected connector tools. Browser
  profiles and sign-ins remain shared, and messaging-channel reads are not
  partitioned. Host mode does not provide filesystem sandbox isolation.

## [0.39.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.6) - 2026-10-09

### Added

- **Chat stream reconnection**: `POST /api/chat/rejoin` reconnects to the
  caller's running turn and replays its stream. If the turn has ended or never
  started, it returns 404 without starting another turn or repeating tools.

### Changed

- **Browser provider plugins**: `managed-cloud`, `browser-use-cloud`,
  `camofox` and `mac-cua` ship as bundled plugins. The selected provider's
  legacy settings move into plugin config once on upgrade. An unavailable
  provider fails with an install hint instead of using the local browser.
- **Channel plugins**: WhatsApp and LINE share one transport contract, with
  consistent setup, pairing, status and send handling. Existing WhatsApp
  plugins retain compatibility; installed LINE 0.1.0 plugins need reinstalling.

### Fixed

- **For you brief edits**: Chat edits require an explicit request, preserve
  unrelated topics and edition timing, and confirm only after saving succeeds.
  Briefs use `feed-brief` and are limited to 1,000 characters. These rules live
  in the preferences tool instead of an instruction appended by companion apps.
- **Plugin guidance**: Install and reinstall messages explain how bundled
  plugins load through their config entries. Disabled commands point to
  `plugin enable`, which also re-enables disabled home-installed plugins.
- **Channel failure handling**: Stale LINE plugins show the reinstall command
  across the CLI, console, doctor and sends. Missing WhatsApp plugins report
  the install command for phone-number targets instead of routing elsewhere.
  LINE pairing prompts survive plugin reloads.
- **Browser upgrade behavior**: Unset legacy Browser Use size, timeout and
  pricing placeholders are discarded so plugin defaults apply. Stealth
  approval remains required after switching browser providers.

### Upgrade Notes

- For installed LINE 0.1.0 plugins, run `hybridclaw plugin reinstall line`, or
  use **Reinstall LINE plugin** on the console Channels page. Existing pairing
  and config are retained.
- Browser settings live under `plugins.list[].config`; use
  `hybridclaw plugin config <id> <key> <value>`. Only the previously selected
  provider's settings migrate; settings for unselected providers are dropped.
  Keep a config backup if you intend to switch providers. Store browser secrets
  as `BROWSER_USE_API_KEY` or `MANAGED_BROWSER_POOL_TOKEN` if you used custom
  secret names.
- For camofox, run `hybridclaw plugin install camofox`, then
  `npx camoufox-js fetch` in `~/.hybridclaw/plugins/camofox` before browsing.
- Replace `hybridclaw browser-pool doctor` with
  `hybridclaw gateway browser-pool doctor` or `/browser-pool doctor`.
  Replace `hybridclaw doctor cua-mac` with `/mac-cua doctor`.
  `/api/admin/browser-pool/health` and `/api/admin/browser-pool/start` are removed;
  use the managed-cloud plugin's commands instead.
- Update the Hy app to use chat-stream reconnection and omit the repeated
  brief instructions from user messages.

## [0.39.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.5) - 2026-10-09

### Added

- **Bank transfer cards**: In the Hy app, `draft_transfer` prepares a SEPA
  transfer with validated bank details for a card with copyable fields and a
  GiroCode. It creates a draft only; the user completes the payment in their
  banking app.

### Changed

- **Twilio voice plugin**: Phone calls run through the bundled `twilio-voice`
  plugin. Existing enabled voice configs activate it once on upgrade; settings
  and stored tokens carry over. Voice settings apply to the next call without
  a reload, and gateway status reports whether the plugin is loaded.
- **Harness evolution**: The evolution loop moves to the source-checkout eval
  harness. Its console page, admin API and token action are removed. CLI
  commands point to the replacement, and Adaptive Skills settings remain
  editable in the console.

### Fixed

- **Message and email approvals**: Messages to named recipients and message
  edits, deletions, pins and thread creation require approval in `auto` and
  `ask` modes; `full` mode still permits them. Email uses the user's connected
  account when available. Mobile sessions without one ask the user to connect
  mail. Permitted sends from the agent's mailbox include email review details
  and require a subject before approval.
- **Observability export recovery**: Repeated HTTP 500 responses shrink the
  failing batch until a single event is isolated and skipped with a warning,
  allowing later events to export. Transport failures and HTTP 502/503/504
  responses continue retrying without skipping events.
- **Harness evolution runs**: HybridAI-only setups can use the default model
  without an eval-judge override. First runs with `--commit`, relative paths,
  flag validation and reporting of runs that do not beat the prior best are
  more reliable.

### Upgrade Notes

- Update the Hy app to display transfer cards and email approval details.
- For Twilio, point the number's voice webhook at
  `https://<host>/api/plugin-webhooks/twilio-voice/webhook`. The default
  `/voice/webhook` URL retains a temporary compatibility route, marked for
  removal after v0.41. Custom `voice.webhookPath` values are removed and their
  old URLs stop answering; update those numbers immediately. New voice setups
  require `hybridclaw plugin install twilio-voice`. Plugin reloads end live
  calls, so schedule plugin changes outside call hours.
- Replace `hybridclaw harness-evolve` with
  `npm run eval -- harness-evolve <init|validate-seed|run|list|status|manifest|contract>`
  from a source checkout. Use `list`, `status` and `manifest` to inspect existing
  runs. `/api/admin/harness-evolution`, `/admin/harness-evolution` and
  `admin.harness_evolution.read` are removed;
  `HYBRIDCLAW_HARNESS_EVOLUTION_ROOTS` is ignored.

## [0.39.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.4) - 2026-10-09

### Added

- **Inline chat widgets**: In the Hy app, the assistant can show interactive
  calculators, quizzes, comparisons and other small views directly below a
  reply. Widgets stay with their reply and out of the Apps gallery.

### Fixed

- **Voice conversation context**: Web and app calls use the agent's display
  name and the user's name, and summarize the existing chat while the call
  rings. Greeting and microphone processing wait until the realtime service
  acknowledges the summary. Failed summaries or setup timeouts end the call.
- **Voice time answers**: Current time and date questions consult the agent
  with a fresh clock. Calls use the device timezone when supplied, otherwise
  the user's configured timezone.
- **Tool discovery recovery**: Chats can correct missing or invalid
  tool-discovery actions instead of ending with a technical error. The
  existing two-correction limit and rejected-batch checks still apply.
- **Phone calendar range**: Shared calendars can cover the past month through
  a year ahead. Large calendar reads show the nearest entries and guide the
  assistant to query by day or month for the rest.

### Upgrade Notes

- Continuing a chat with existing history by voice requires a working
  `auxiliaryModels.compression` model. Check that configuration before relying
  on voice continuation after upgrading.
- Update the Hy app to display inline widgets and share the extended calendar
  range. Device timezone support also requires the companion app update.

## [0.39.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.3) - 2026-10-08

### Added

- **Memory import**: `/import` stages ChatGPT or Claude exports, OpenClaw or
  Hermes memory, pasted text and documents about the user. `/import review <id>`
  lets the agent merge useful information into its memory through its normal
  tools and approval policy. Conversation digests retain the user's messages;
  agent settings, keys and skills are excluded.
- **Email draft cards**: `draft_email` gives companion apps a structured draft
  to review, edit, send or discard. Drafts stay with the reply and conversation
  history; preparing a draft sends nothing.
- **Slide design previews**: In companion apps, `show_slide_samples` presents
  two to four sample title slides and a PowerPoint or Google Slides choice
  before the agent builds a new deck.
- **Money-saving skill**: The bundled German workflow compares prices, finds
  subscriptions, prepares cancellations and supplier switches, and helps with
  travel refund claims. Final browser cancellation actions require explicit
  approval in every automation mode.

### Changed

- **Phone notifications**: Phones stay quiet while the owner uses web chat on a
  computer. Unread alerts ring when the last active page becomes hidden, idle
  or stops reporting. Approval and browser sign-in alerts explain what the
  assistant is waiting for.
- **Human distillation plugin**: The `distill` plugin owns `hybridclaw coworker`
  and the console Distill page. Bundled plugins without dependencies enable in
  place and upgrade with HybridClaw. Plugin CLI commands are dispatched from
  manifests; project plugins cannot provide or replace CLI commands.
- **Teams user storage**: Teams users, email addresses and agent assignments
  move to the shared `channel_users` table on first start. The previous table
  remains available for older 0.39.x binaries but is not kept in sync.
- **Bot command syntax**: `/bot <name>` shows usage; switching a chatbot
  requires `/bot set <name>`.

### Fixed

- **User turns under background load**: Scheduled tasks, heartbeats and goal
  continuations leave one agent process available when the process limit is
  greater than one. Concurrent starts count toward the limit before spawning;
  host background runs wait longer for capacity, and busy replies carry a
  structured error code for apps.
- **HybridAI goal completion**: The goal judge follows the session's model and
  chatbot, including on installs whose only provider is HybridAI.
- **Linux local providers**: Agent containers resolve `host.docker.internal`
  on native Linux Docker so bridge-accessible local model servers and gateway
  callbacks work in the default sandbox.
- **Gateway startup and terminal recovery**: A missing or broken `node-pty`
  addon affects only the admin terminal, which reports HTTP 503. Rebuilding
  the addon restores the terminal without restarting the gateway.
- **Runtime diagnostics**: Packaged installs are not reported as stale builds
  based on shipped source timestamps. Bot commands explain a missing HybridAI
  API key instead of reporting the service as unreachable.

### Upgrade Notes

- To keep using human distillation, run `hybridclaw plugin install distill`
  and restart the gateway, or use `/plugin install distill` from a console or
  local TUI session to load it without a restart. Existing subjects, consent,
  corpora, runs and scoped `admin.distill.*` tokens remain usable.
- Restart the gateway after upgrading Teams user storage. If rolling back to
  an older 0.39.x binary, re-check assignments changed since the upgrade because
  the old and new user tables are not synchronized.
- Replace chatbot-switching shorthand with `/bot set <name>`.
- Linux local model servers must listen on the Docker bridge address or all
  interfaces; a server bound only to host loopback remains unreachable from a
  bridge-networked container.
- Companion app updates are needed to display draft cards and slide choices.
  Phone alerts deferred while using a computer are held in memory and are lost
  if the gateway restarts before delivery.

## [0.39.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.2) - 2026-10-08

### Added

- **Boost approval questions**: Premium HybridAI tools ask before spending a
  boost, including in full-auto mode. A user answer repeats the same tool call
  with the choice; unanswered or expired offers spend nothing. Boost approvals
  never create durable trust.
- **App Library pages**: Hy is guided to write long reports, plans, comparisons
  and small interactive tools as self-contained HTML pages saved in the app's
  Library. Pages support HTTPS pictures returned by tools and layouts suited
  to phones; follow-up edits update the same file.

### Changed

- **Console consistency**: Channel names, file sizes, compact numbers and secret
  metadata use shared formatting across pages.
- **Admin API cleanup**: Channel and fleet-topology admin routes are read-only.
  Unused write handlers and their RBAC actions have been removed.
- **Runtime defaults**: Removed undocumented behavior-anomaly tuning,
  leak-scan event filtering and config-revision debugging environment variables.
  The built-in defaults apply.

### Fixed

- **App background task delivery**: Scheduled replies from hidden `feed-…` and
  `ideas-…` data chats stay in those chats so the apps can read their JSON results
  without posting them into the agent's main chat.
- **Console font loading**: Fonts, including KaTeX fonts, ship as files so the
  console's content security policy permits them to load.
- **Console log selection**: Clicking a log file keeps it selected while its
  contents load.

### Upgrade Notes

- Replace `PUT`/`DELETE /api/admin/channels` calls with channel configuration
  edits. Replace `POST`/`PUT`/`DELETE /api/admin/fleet-topology` calls with the A2A
  trust routes. Tokens listing `admin.channels.delete`, `admin.fleet.write` or
  `admin.fleet.delete` still parse, but those entries grant no permission.
- Remove `HYBRIDCLAW_BEHAVIOR_ANOMALY_MIN_TRAJECTORIES`,
  `HYBRIDCLAW_BEHAVIOR_ANOMALY_EPSILON`,
  `HYBRIDCLAW_BEHAVIOR_ANOMALY_CACHE_TTL_MS`, `HYBRIDCLAW_LEAK_SCAN_EVENT_TYPES`
  and `HYBRIDCLAW_DEBUG_CONFIG_REVISION_SYNC` from custom environments; they
  no longer affect runtime behavior.

## [0.39.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.1) - 2026-10-08

### Added

- **Agent history import**: `hybridclaw agent adopt` transfers another agent's
  conversations, memory, scheduled tasks, goals and todos into a dedicated
  agent, with optional thread renaming. The target keeps its persona, becomes
  the default agent and inherits mailbox bindings. The source workspace stays
  as a backup; both agents must be idle and admin confirmation is required.
- **Onboarding opt-out**: Agent configuration accepts `"onboarding": false` to
  skip first-run hatching and welcome emails, including after a workspace wipe
  or a reset from defaults carrying the flag.

### Changed

- **Main-chat scheduled replies**: Web tasks created in side chats deliver to
  their agent's current HybridAI app main chat and run with separate context.
  `/schedule results` works from both the creating chat and the receiving main
  chat. Tasks follow the current main chat on each run; agents without one and
  messaging-channel tasks retain delivery to their creating chat.
- **Cloud skill defaults**: Seeded cloud sandboxes also disable Hue, Shelly,
  Fronius and platform-invoice downloads on each gateway boot.

### Fixed

- **Agent names in the console**: Agents configured with only `displayName`
  show that name throughout the console instead of their internal ID.
- **Default-agent email routing**: Mailboxes without an explicit agent follow
  the configured default agent. A successful history import requests a gateway
  restart after responding so channels pick up the transferred bindings.

### Upgrade Notes

- History import copies workspace files but moves database history and task
  ownership. Same-named target files are replaced except Markdown memory,
  which is merged; renamed thread collisions are preserved under another ID.
  Importing from a second source requires a target reset.
- If import reports `gatewayRestart: unavailable`, restart the gateway manually.
  Container restarts require an on-failure restart policy.
- Side-chat tasks still belong to their creating chat; deleting that chat
  deletes its tasks even when replies are delivered to the main chat.
- Cloud deployments intentionally using the newly excluded skills must
  re-enable them after seeding.

## [0.39.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.39.0) - 2026-10-07

### Added

- **Persistent shared notebook**: Each agent has Markdown notes with stable page
  IDs, nested pages, ordering, archive/restore and revision-checked saves. The
  latest 50 previous distinct content versions can be read and restored. Owner
  mobile handoffs receive dedicated notes read/write capabilities.
- **Hy notebook maintenance**: The bundled `shared-notes` skill lets Hy discover,
  read and update notes, plans and checklists through the same notebook store,
  preserving completed items and linking to individual pages in the mobile apps.
- **Mobile scheduled task editing**: Edit instructions, title, schedule, time
  zone, model, supported reasoning effort and fresh-session behavior without
  recreating a task. Revision checks reject stale edits, and task ownership,
  delivery and prior results remain associated with the original chat.
- **Connector-triggered check-ins**: Authenticated Gmail arrival events can wake
  the configured owner's current proactive policies, including recreated tasks.
  Deduplication, debounce, cooldown and quiet hours still apply. The optional
  connector-events plugin requires host-supplied arrival events.

### Changed

- **Seeded plugin configuration**: `HYBRIDCLAW_CONFIG_SEED` accepts optional
  `pluginConfig` values for installed plugins before they load, preserving
  settings not supplied by the seed.
- **Trajectory history loading**: Behavior anomaly scoring reads only the
  selected agent's trajectory files, filters colliding filenames by agent ID
  and reparses only changed files.

### Fixed

- **Email reply threading**: Replies stay on the inbound conversation when a
  concurrent scheduled or outbound email to the same person finishes sending.
- **False behavior anomalies**: With trajectory capture enabled, familiar tool
  calls are no longer escalated solely because they run at a different hour.
  Novel tools, targets and sequences can still raise the approval tier.

### Upgrade Notes

- Deploy this runtime before enabling the companion apps' notebook and task
  editor features. Gmail-triggered check-ins require authenticated host events
  and a configured connector-events owner binding.
- Notebook history covers content, not earlier titles or hierarchy. A notebook
  lock left by a crash requires operator cleanup after confirming no writer is
  active; the runtime does not steal locks.

## [0.38.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.38.0) - 2026-10-06

### Added

- **Provisioned agent reset**: `hybridclaw agent defaults <json>` saves a
  canonical definition outside the agent workspace. `hybridclaw agent reset
  <agent-id>` restores it with current runtime templates after confirmation,
  deleting that agent's files, conversations, memory and scheduled tasks.
  `--keep-history` retains database history and tasks. Reset requires a running
  gateway and an idle agent, refuses main/shared/symlinked workspaces, and leaves
  other agents and instance credentials intact.
- **Voice language selection**: Web and app voice clients can send a language
  in the session start frame to keep greetings, replies and transcription in
  German, English, Spanish, French, Italian, Dutch, Polish or Portuguese. Region
  suffixes are accepted; missing or unsupported languages retain automatic
  detection.

### Changed

- **Cloud skill defaults**: Configuration-seeded cloud deployments disable
  skills requiring an operator desktop, local vault or home network. Cloud API
  skills and sandbox file, shell and browser tools remain available. Local
  deployment settings are preserved.
- **Scoped worker credentials**: Agent runtimes and skill helpers receive a
  derived gateway credential limited to agent callback routes and tool-less
  decision completions. Admin routes and other operator surfaces reject it;
  rotating the gateway credential also rotates the runtime credential.

### Fixed

- **Gateway credential protection**: Stored-secret injection rejects gateway
  API/web tokens, the auth secret and master key before reading the secret
  store, regardless of workspace policy. HTTP placeholders, bearer references,
  secret headers and browser fills cannot expose these credentials.
- **Concurrent agent updates**: Agent and team revision writes reserve SQLite
  write locks before reading state, avoiding read-to-write conflicts between
  CLI and gateway processes.
- **Reset route loading**: Ordinary agent requests avoid loading reset-specific
  dependencies; the reset handler loads only for reset requests.

### Upgrade Notes

- Skill helpers using `HYBRIDCLAW_GATEWAY_TOKEN` for admin or other operator
  routes must use an explicitly issued operator token. This includes
  `warehouse-sql schedule-refresh`, which calls `/api/admin/scheduler`.
- Outbound auth rules that inject `GATEWAY_API_TOKEN`, `WEB_API_TOKEN`,
  `HYBRIDCLAW_AUTH_SECRET` or `HYBRIDCLAW_MASTER_KEY` receive `403`; use dedicated
  service credentials instead. Container isolation remains the security
  boundary; host mode still runs tools as the gateway's user.
- Cloud seeds apply host-only skill exclusions on each boot. Deployments
  intentionally exposing those services must re-enable their skills after
  seeding.

## [0.37.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.37.0) - 2026-10-05

### Added

- **Saved goal results**: Hy attaches prepared research, drafts and plans as
  dated results on their goals, with a separate workspace copy that later source
  edits cannot change. Goal check-ins request saved results after preparing work,
  and `/track list --json` exposes them to clients.

### Changed

- **Durable completed goals**: Completing or reopening a goal preserves its
  milestones, updates and saved results. Completed histories remain until explicit
  deletion instead of expiring after 90 days. Deleting a goal removes its records;
  saved workspace files remain.
- **Faster gateway containers**: The gateway image starts from an esbuild bundle
  that reduces module-loading overhead, with about two seconds saved in measured
  gVisor runs. The npm package continues to use its compiled entrypoint.
- **Faster clean database startup**: Startup skips the full SQLite integrity scan
  after a clean shutdown. A leftover non-empty WAL still triggers the integrity
  check and existing recovery flow. Main-file corruption without a WAL is detected
  when a query reaches the damaged page.

### Fixed

- **Train connection planning**: The Bahn skill uses the HybridAI platform's
  transit search and provides a bahn.de link for current prices and booking,
  avoiding automated-browser blocks. If transit search is unavailable, it returns
  the booking link and explains the limitation.
- **Unavailable tool recovery**: Calls to unavailable catalog tools receive a
  bounded correction so the model can retry useful work. Rejected batches execute
  no tools, and valid sibling calls are identified as needing a retry.

## [0.36.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.36.2) - 2026-10-05

### Added

- **Client-controlled quick decisions**: Raw, non-streaming completions for
  `auxiliary/eval_judge` and `regular` use only submitted context and expose no
  tools. Updated mobile clients choose when to advance from on-device inference
  to auxiliary or regular models for portraits and idea categories.
- **Mobile-selected reactions**: Bound clients can persist Hy's optional emoji
  on a user message or remove it. Reactions on assistant messages remain user
  feedback; only that feedback can create response ratings.

### Changed

- **Independent emoji selection**: Updated mobile clients choose emoji through
  on-device inference followed by auxiliary inference, with no emoji as a valid
  result. Gateway-side early reaction selection and its configuration are removed.

### Fixed

- **Explicit auxiliary failures**: Quick decisions return configuration or
  inference errors instead of silently switching providers, allowing clients to
  control fallback.
- **Replies retain their text**: Chat execution starts without waiting for an
  early reaction decision. Emoji-only replies remain reply text instead of being
  converted into reactions or silent messages.

### Upgrade Notes

- Deploy the v0.36.2 gateway and rebuilt worker before the companion mobile
  update. Portraits and idea categories use on-device → auxiliary → regular;
  emoji selection ends after auxiliary. Cloud decisions require app AI consent.
- Remove `auxiliaryModels.chat_reaction` from custom configuration and configure
  `auxiliaryModels.eval_judge` for the mobile auxiliary step. The old early
  reaction stream event and result field are removed; clients should save and
  retrieve reactions through `/api/chat/reaction` and `/api/history`.
- Requests using `model: "auxiliary/eval_judge"` must have an auxiliary model
  configured and handle failures explicitly. Decision completions do not support
  streaming or tool execution.

## [0.36.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.36.1) - 2026-10-04

### Added

- **Phone Markdown editing**: Authorized clients can edit existing Markdown in
  the selected agent's home and restore shipped defaults for root bootstrap
  files. Revision checks reject stale saves and resets.
- **Complete mobile approval details**: Pending approvals can carry full email
  bodies, recipients, sharing facts, and attachment metadata for review before
  sending. Credential fields and attachment bytes are excluded; oversized review
  payloads are omitted rather than partially shown.
- **Mobile Activity traces**: Clients can retrieve stored thinking, progress,
  and tool calls for a completed reply through an owner-scoped, paginated API
  with credential redaction.
- **Android push alerts**: Android phones can register Firebase tokens for
  reminders, approvals, and finished replies through the existing platform relay.

### Changed

- **Agent-home file browsing**: Phone file access starts in the selected agent's
  workspace and hides sensitive and internal files. Listings and downloads
  enforce the same path exclusions and identify their agent-home scope.
- **Quieter Discord progress**: Acknowledgement reactions and the typing
  indicator show progress without changing status reactions at each phase.
  Failed replies retain an error reaction.

### Fixed

- **Deleted schedules stay deleted**: Legacy tasks migrate once, and SQLite
  schema 71 drops the old task table so a restart cannot resurrect deleted jobs.
- **Discord typing after replies**: Typing requests stop and drain before a
  reply is posted, preventing the indicator from reappearing afterward.
- **Bounded memory loading**: Large `MEMORY.md` files read at most 160,000 bytes
  from their beginning and end before applying the existing prompt limit.

### Upgrade Notes

- Deploy the v0.36.1 gateway and rebuilt worker before companion mobile updates
  that use full approval review or Activity details. Android alerts also require
  Firebase configuration in the platform relay and Android app.
- File API clients must use agent-home-relative paths and send `agentId` for a
  non-default agent. Runtime-home paths are no longer supported.
- Markdown writes require `system_files.write`. Existing owner phones can renew
  their handoff token; direct connections need the permission explicitly. Reset
  is available only for root files with a shipped template.
- Remove `discord.lifecycleReactions` from custom configuration; the setting is
  ignored if retained. Keep the runtime database so the schema 71 migration
  preserves current jobs and work evidence.

## [0.36.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.36.0) - 2026-10-04

### Added

- **Shared explicit preferences**: Hy retains authenticated users' preferences
  and feedback across chat, companion apps, Ideas, and scheduled generation.
  Each run reads the current record without replacing its schedule; reading,
  bookmarking, and opening a discussion do not count as liking.
- **Evidence for background suggestions**: Scheduled work saves its rationale,
  source references, artifacts, and action receipts for later explanation.
  Execution, chat storage, notification attempts, transport acceptance, and
  explicit viewing have separate durable records. Failed notifications do not
  turn completed work into failed execution.
- **People and group memory views**: The console's Memory page shows stored
  memories, confidence, summaries, continuity, and source IDs by person, group,
  or session, with agent and audience boundaries visible.
- **Dream journals**: Memory consolidation appends readable entries under each
  agent workspace's `dreams/` directory, linking source notes and showing durable
  memory additions and removals without an extra model call.
- **Proactive preferences**: `PROACTIVE_PREFERENCES.md` guides unsolicited
  messages by topic, timing, format, and tone. Missing files are seeded without
  overwriting custom edits; explicit chat corrections can update the guidance.
- **Owner system-file browsing**: Authorized clients can list runtime folders
  and read files through a confined, read-only endpoint with a separate
  `system_files.read` permission, directory pagination, and download limits.
- **Booking hotel mini-skill**: Searches Booking.com with requested dates,
  destination, category, stars, currency, and nightly budget, verifies rendered
  results, and reports access or date-reset blockers instead of generic prices.

### Changed

- **Faster seeded startup**: Disabling skills through `HYBRIDCLAW_CONFIG_SEED`
  scans the catalog once and validates the complete batch before writing.
- **Browser snapshots**: Include observed link URLs and retain up to 48,000
  characters so longer calendars and filter forms keep their controls.
- **Expired compatibility paths removed**: Slack command registration no longer
  removes pre-`/hc-*` names automatically. Goal tracking no longer adopts the
  v0.34 tracking-style check-in prompt as its own schedule.

### Fixed

- **Faithful trace exports**: Dynamic context preserves its exact whitespace
  and content hash, including trailing newlines in preference files.

### Upgrade Notes

- Update the gateway and rebuilt agent image together, before enabling the
  companion apps' preference sync, work-evidence views, or system-file browser.
  SQLite schema 70 adds work records; retain the runtime database. Earlier
  results keep missing provenance rather than receiving invented explanations.
- Existing phone tokens need an explicit `system_files.read` grant or
  replacement for system-file browsing. The grant can expose runtime settings
  and credential-bearing files; chat-only paired and viewer tokens do not get it.
- Proactive preferences are model guidance; existing active-hours, delivery,
  and approval controls still apply. Dream journals retain superseded memory:
  deleting a fact from `MEMORY.md` does not erase its journal history.
- For Slack apps still registered before `/hc-*`, run
  `hybridclaw channels slack register-commands` on v0.35.x before upgrading,
  or manually remove the old bare and `/hybridclaw-*` commands in Slack.
- For goals still using v0.34 tracking-style check-ins, update their status on
  v0.35.x before upgrading to migrate the schedule. After upgrading, remove the
  old task with `/schedule remove <task-id>` before editing the goal to recreate
  its check-in, avoiding duplicate reminders.

## [0.35.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.35.3) - 2026-10-04

### Added

- **Startup configuration seed**: Container deployments can pass JSON in
  `HYBRIDCLAW_CONFIG_SEED` to set runtime configuration, disable tools and skills,
  and reinstall named plugins before the config watcher and plugin loader start.
  Matching settings skip writes, existing disabled tools and skills are retained,
  and malformed seeds or unknown config keys or tools stop startup.
- **Early chat acknowledgements**: Reaction-capable clients can receive a
  streamed `reaction` event before the conversational model starts. Configure
  `auxiliaryModels.chat_reaction` to enable a separate, tool-free emoji model;
  roughly half of messages are sampled, with a 750 ms deadline, validated
  single-emoji output, confidential-input redaction, and routing-zone limits.

### Changed

- **Independent replies and reactions**: The conversational model always runs
  independently of the early acknowledgement. It greets briefly, answers
  questions and requests, and can use one emoji alone for a simple thanks or
  compliment. An empty `chat_reaction.model` disables early acknowledgements;
  unavailable providers, timeouts, and cancellation do not suppress the reply.

### Fixed

- **Questions receive answers**: Removed the agent's `react` tool and its
  reaction-only turn termination, which could leave a question answered with
  just an emoji. An early reaction also preserves the empty-response fallback.
- **Reaction persistence on errors**: Early acknowledgements remain attached to
  stored user messages on both successful and failed turns. User-authored
  reactions, message ownership checks, and thumbs-up/down ratings are preserved.

### Upgrade Notes

- Update the gateway and agent image together. The `react` agent tool has been
  removed; custom workflows must stop calling it. Chat clients should use the
  existing `reactions: true` capability and handle the new streamed `reaction`
  event for early acknowledgement; the result and history still carry reactions.
- Early acknowledgements are opt-in: set
  `auxiliaryModels.chat_reaction.provider` and `.model` to enable them. The
  auxiliary model cannot use tools or fall back to a broader routing destination.
- `HYBRIDCLAW_CONFIG_SEED` is read at each gateway start. Matching config entries
  skip writes, but listed plugins are reinstalled on each start. Supply only
  operator-controlled settings and plugin sources; invalid seeds prevent boot.

## [0.35.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.35.2) - 2026-10-04

### Added

- **Mini-skill cards**: Short workflows can publish their complete instructions
  inline or through skill discovery, avoiding a separate file read. Includes a
  compact Bahn journey-search card. Empty or oversized cards retain the ordinary
  skill-read path, and existing eligibility and tool permissions still apply.
- **Prepared goal check-ins**: Scheduled goals can prepare one useful draft,
  brief, research result, or plan before checking in. Each run uses the current
  goal status and next unfinished step; sending, publishing, spending, booking,
  and changes to connected services remain subject to user decisions and
  existing approvals.
- **Connector-triggered checks**: Changed Calendar, Reminders, and Health uploads
  can queue an earlier run of an existing proactive policy. The bundled optional
  `connector-events` plugin accepts authenticated cloud relay events with
  operator-configured user and task bindings. Pending work and duplicate
  suppression persist in SQLite, with debounce, rate limits, and quiet hours.

### Changed

- **Contextual reactions**: Hy is guided to acknowledge ordinary chat messages,
  including greetings, questions, and requests, with one contextual emoji
  alongside its substantive reply on clients supporting reactions.
- **Fresh phone data for scheduled work**: Schedules created by verified users
  retain their creator and can read that user's shared phone snapshots. Background
  reads withhold snapshots older than 24 hours or with invalid or future dates
  and ask the user to open Hy to refresh them.

### Fixed

- **Scheduled phone-data isolation**: Execution verifies the dispatched owner,
  stored task, originating session, and agent. Overlapping turns with different
  users fail closed; grants are released on success or failure, ownership
  survives edits, and disconnecting a source revokes access on the next read.
- **Early-check delivery and cancellation**: Connector-triggered replies retain
  their parent policy's app attention markers and notification preferences.
  Pausing, deleting, or editing the policy cancels queued work, and failed checks
  allow later events to queue again.

### Upgrade Notes

- Update the gateway and agent image together for mini-skill cards and revised
  reaction guidance.
- Older ownerless schedules cannot read phone data. Recreate them from a
  signed-in turn, or edit the associated goal from the signed-in app to bind its
  owner. Phone snapshots refresh through the app's existing uploads; continuous
  background collection is not provided.
- Cloud connector events require installing and enabling `connector-events`, a
  dedicated relay credential, configured bindings, and a trusted relay that
  validates provider notifications. Provider subscriptions are not created
  automatically; periodic checks remain the fallback.

## [0.35.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.35.1) - 2026-10-03

### Added

- **Saved mobile checklists**: Lists to tick off or keep are written as complete
  Markdown task files. `POST /api/artifact/checklist` saves each tick in the
  workspace file and rejects stale item selections rather than changing the
  wrong item.
- **Movement coaching**: Hy uses the app's on-device movement measurements and
  key-moment picture to offer repetition, range, tempo, and form cues, while
  explaining camera limits. The recorded video stays on the phone.

### Changed

- **YouTube reads**: `web_fetch` extracts video titles, channels, dates,
  durations, views, and full descriptions from watch pages. If the page cannot
  be read, the fallback identifies the title and channel and states what is
  missing. Video transcripts are not fetched.
- **Direct connector reads**: Small reviewed read-only MCP schemas can be
  exposed without a discovery round trip. Deferred tool names retain their
  discovery budget, and access and approval checks remain in place.
- **Source honesty**: Replies disclose unread sources before conclusions and
  distinguish website rendering needs from access challenges.

### Fixed

- **Complete compaction context**: In-loop compaction supplies every selected
  message and full tool evidence to the compression model, preserves originals
  in session archives, and accepts only complete summaries that reduce the
  framed context size. Truncated replies and archive failures leave history
  intact, with clearer recovery diagnostics.
- **Fresh connector catalogs**: At turn start, MCP servers whose tools were
  last listed at least a minute ago are refreshed. Failed refreshes keep the
  previous catalog and wait until the next interval before retrying.
- **Parallel activity traces**: Tool call ids pair results and durations with
  the correct call in live and saved web chat traces when the same tool runs
  concurrently.
- **Readable links and contact details**: Numeric URL ids are preserved rather
  than mistaken for card or phone numbers. Saved user-facing activity traces
  retain contact details while continuing to mask credentials; audit, logs,
  and exports retain their contact-detail redaction.
- **HybridAI default migration**: Configurations below schema v40 with the
  former `gpt-5.6-luna` default move once to `gpt-6-luna`. Other model defaults,
  agent-specific models, and per-chat model choices are preserved.

### Upgrade Notes

- Update the gateway and agent image together for compaction, connector
  discovery, and tool-call trace fixes.
- A deliberate `gpt-5.6-luna` global default in a pre-v40 configuration also
  moves once to `gpt-6-luna`. Re-select it after the configuration upgrade to
  keep using it; a per-chat `/model` choice remains unchanged.
- Compaction archives contain conversation and tool data in the session state
  directory and survive worker replacement. The compression model needs enough
  input capacity for the selected history, tool schemas, and output budget;
  overflow preserves history rather than applying a lossy fallback.

## [0.35.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.35.0) - 2026-10-03

### Added

- **Mid-turn steering**: Phone apps and other clients can send a note to a
  running turn with `POST /api/chat/steer`. The agent sees it at the next step,
  replans with the new information, and stores consumed notes in chat history.
- **Action receipts**: `/receipts` lists completed tool calls with outside
  effects, including scheduled runs, and shows who allowed each action and
  whether it succeeded. `--json` supports companion apps; results follow the
  requesting chat's access scope and omit mail bodies and full addresses.

### Changed

- **Faster connector lookups**: Deferred tools include complete small schemas,
  reducing discovery round trips. Reviewed dm product searches and detail
  reads can overlap, while operator overrides and approval barriers remain.
- **Complete tool evidence**: Answers and replay receive full individual tool
  results. Large results cross IPC through file references; whole-context
  compaction and context-window recovery still apply.
- **Smaller stable prompts**: Compact skill catalogs and fewer duplicated
  instructions reduce prompt overhead without changing tools mid-turn.

### Fixed

- **Phone alerts stay with their app**: Replies, reminders, and approvals ring
  phones registered for the app that opened the chat. Browser chats, scripts,
  and other apps on the account do not ring the Hy app's phones.
- **Audit access**: `/audit <sessionId>` only reveals sessions the requester
  may see. The local operator retains full access.
- **Channel delivery and resets**: Proactive delivery supports Signal targets,
  Teams resets use the correct channel classification, and unsupported
  destinations fail explicitly. Console statistics use the same channel
  classification as the gateway.
- **Auxiliary model requests**: Vision and text tools preserve routed provider,
  model, and thinking settings, including Claude CLI and local models.
- **Session-end hooks**: Memory plugins receive notifications when sessions
  reset, expire, switch, or are deleted, allowing buffered writes to finish
  and per-session state to be released.
- **Skill availability**: Threema chats load skills, iMessage supports
  per-channel skill disabling, and uninstalled skills stay removed when they
  were the last entry in an agent's allowlist.
- **Browser escalation**: JavaScript app shells request browser rendering
  instead of being mistaken for bot challenges solely because they load
  protection scripts. HTTP errors and visible challenge text remain checked.

### Upgrade Notes

- Update the gateway and agent image together for steering, tool discovery,
  and full-result IPC changes. Older agent images cannot accept steering notes.
- Remove `sessionCompaction.inLoopGuard.perResultShare` from custom
  configuration. Individual result limits have been removed; there is no
  replacement setting.
- Mobile clients should send their HybridAI app id in `/api/chat` as `appId`
  and register phones with `/push register <token> <sandbox|production>
  [kinds] [app]`. Chats with `client: "mobile"` default to `hy`; browser and script chats
  have no app unless explicitly supplied. Custom apps need HybridAI relay
  support for their app id.

## [0.34.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.34.6) - 2026-10-03

### Changed

- **Mobile reply style**: App replies favor short, conversational paragraphs
  and include relevant pictures and source links returned by tools.
- **Smaller mobile responses**: Streamed chat results omit tool arguments and
  outputs already sent during the turn, reducing downloads on slow networks.
- **Parallel web searches**: The auto-added HybridAI connector server allows
  independent web searches to overlap, while preserving operator overrides
  and existing approval rules.
- **Smaller MCP prompts**: Remote requests defer a server's tools through
  `tool_catalog` when their loaded schemas exceed 32,000 characters. Smaller
  servers stay loaded; deferred tools remain discoverable and callable.
- **Platform retrieval defaults**: New sessions inherit the agent's RAG
  setting or `hybridai.enableRag`, which defaults to off. Existing sessions
  retain their stored setting.

### Fixed

- **Reply image and preview safety**: Pictures and automatic link previews
  require an exact address already supplied by a user or tool in the session.
  Model-created addresses cannot gain trust through echoed tool arguments.
  Unverified pictures become descriptions, and unverified preview links stay
  available to tap. The same checks apply to streamed and stored replies.
- **Immediate chat acceptance**: Streamed chats flush their acceptance line
  before building reply context, including resends joining a running turn.
- **Current-time answers**: Time questions use the latest turn context and
  the user's time zone without unnecessary skill reads or shell calls.
- **Bearer redaction**: Ordinary prose after "bearer" stays readable instead
  of disrupting logs and conversation caching. Token-shaped values and
  Authorization header credentials remain masked.

### Upgrade Notes

- Update the gateway and agent image together for MCP schema deferral changes.
- To enable HybridAI platform retrieval for new sessions, set
  `hybridai.enableRag: true` or the agent's `enableRag`. Use `/rag on` to enable
  it for an individual session.

## [0.34.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.34.5) - 2026-10-02

### Added

- **Agent file defaults**: The agent Markdown editor can load a shipped
  template with **Reset to default**. Review the draft before saving; the
  previous content stays in revision history.

### Changed

- **Faster long chats**: Stored per-turn context lets providers reuse their
  prompt cache for conversation history. Photo questions keep the tool list
  stable rather than invalidating the cached system prompt.
- **Faster memory recall**: Semantic memory uses persistent text indexes
  instead of rebuilding them for each search, while preserving recall filters
  and candidate-local ranking.
- **Trusted MCP reads**: Operators can opt MCP servers into bounded
  concurrency for independent read-only tools. Approvals and mutation ordering
  still apply; concurrency is disabled by default.
- **Rarely used MCP tools load on demand**: A tool whose MCP server marks it
  `_meta` `"hybridai/deferLoading": true`, such as HybridAI's catalog tools
  (dm, trivago), is kept behind `tool_catalog` even in `full` mode. Deferred
  tools are listed in the prompt by name and parameters, so the model calls
  one directly instead of searching for it first.
- **Faster worker handoffs**: Directory notifications replace frequent IPC
  polling, with periodic disk reconciliation when notifications are missed.

### Fixed

- **Responsive shell execution**: Running commands keep activity heartbeats
  and interruption responsive. Timeouts, output overflow, and worker shutdown
  cancel command descendants, including inside task sandboxes.
- **Chat reactions**: A reply containing a single emoji becomes a reaction
  when the client supports reactions. Reaction-only answers remain visible to
  the agent's context, and agent identity symbols stay out of replies.
- **Skill scanning**: Diagnostic messages, documented insecure examples, and
  Unicode test data produce fewer false positives while operational threat
  checks remain enforced.
- **Outbound request security**: Scheduler webhooks require public HTTPS
  endpoints, refuse redirects, and sign each delivery with HMAC-SHA256. A2A
  requests to non-loopback peers reject private, link-local, and metadata
  addresses, including DNS rebinding. A2A webhook replay windows are capped at
  five minutes, and Twilio voice webhooks are refused without an auth token.

### Migration

- Update the gateway and agent image together for shell execution, MCP
  scheduling and deferred loading, and IPC wakeup changes.
- Scheduler webhook jobs require a public `https://` URL and a signing secret.
  Run `hybridclaw secret set SCHEDULER_WEBHOOK_SECRET <secret>` and update the
  receiver to verify `X-HybridClaw-Signature: t=<unix seconds>, v1=<hex HMAC>`.
  Compute HMAC-SHA256 over `<t>.<body>` with that secret and reject signatures
  older than five minutes. Jobs using `http://`, private endpoints, or no
  signing secret fail delivery.
- Non-loopback A2A peers must use public HTTPS endpoints. Local loopback peers
  remain supported.

## [0.34.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.34.4) - 2026-10-02

### Changed

- **Faster phone turns**: Agents reached by the mobile app keep a warm spare
  ready until the gateway restarts. Idle workers connect configured MCP
  servers before their first turn, connect them in parallel, and refresh
  OAuth tokens without reconnecting the server.
- **More responsive gateway**: Audit writes group-commit off the event loop
  while preserving ordered, durable records. Recent-chat summaries use indexed
  lookups, and dashboard streams reuse their overview status.

### Fixed

- **Chat on slow networks**: Streaming responses send an immediate acceptance
  line and keep-alive pings. Turns keep running after a disconnect; resending
  the same request while it runs joins the existing reply instead of answering
  twice.
- **Streaming retries**: Retryable HTTP errors preserve streaming rather than
  replaying without it. Remote streaming requests stop waiting
  after 90 seconds without response headers, replacing the 300-second wait.
- **Phone rating consent**: Mobile ratings reach HybridAI only when the account
  explicitly enables product-improvement feedback. An unavailable consent
  endpoint, error, or timeout prevents forwarding; local ratings still count.
- **Auth status coverage**: In-chat `/auth status` answers for every TUI menu
  target, including OpenAI, Gemini, and Slack. CLI help lists all auth targets,
  and status identifies stored secrets as the credential source when they take
  precedence over environment variables.

### Upgrade Notes

- Update the gateway and agent image together for MCP preconnection, token
  refresh, and streaming timeout changes.

## [0.34.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.34.3) - 2026-10-02

### Added

- **Your time zone**: `/timezone` shows, sets, or clears the time zone in
  `USER.md`. Schedules without an explicit zone, daily notes, and the agent's
  current-time context follow it. Companion apps can use `--json` to keep
  the phone's zone in sync.
- **Grocery handoff links**: `handoff-links` sends grocery lists to Knuspr or
  Gurkerl's Maia assistant, which fills the user's cart in the shop's app.

### Changed

- **Provider names**: Auth commands and provider help resolve names from one
  shared table. Model filters and second opinions also accept `claude`, `hf`,
  `or`, and `hybrid`. `google` refers to Google Workspace; Gemini uses
  `gemini` or `google-gemini`.
- **Legacy command removal**: Remove the deprecated top-level `hybridai` and
  `codex` auth commands, `local status` and `local configure`, and `agent pack`
  and `agent unpack`. Slack handles only `/hc-*` slash commands. See migration
  instructions below.
- **Plugin configuration warnings**: Loading a plugin logs configuration keys
  its schema ignores instead of silently dropping them.

### Fixed

- **Goal check-ins**: Goals always send a check-in with their status, next
  step, and a question. Tracked items keep quiet unless there is news.
- **Reminder time zones**: Goal check-ins and todo reminders accept explicit
  zones and follow the zone in `USER.md`, including when a note follows its
  name. Invalid zones are reported to the agent instead of silently using UTC.
- **Schedule ownership**: `cron` lists tasks from the gateway's current state
  and cannot change or remove goal check-ins or todo reminders. Their owning
  tools manage them, preventing duplicate or orphaned schedules.
- **QMD memory search**: Search output that is not a JSON array is reported as
  an error instead of being treated as an empty result.

### Migration

- Update the gateway and agent image together for time zones and schedule
  ownership changes.
- Scripts using removed commands must switch to the following replacements:

  | Removed | Replacement |
  | --- | --- |
  | `hybridclaw hybridai login [flags]` | `hybridclaw auth login hybridai [flags]` |
  | `hybridclaw hybridai status` / `logout` | `hybridclaw auth status hybridai` / `hybridclaw auth logout hybridai` |
  | `hybridclaw hybridai base-url <url>` | `hybridclaw auth login hybridai --base-url <url>` (also signs in again) |
  | `hybridclaw codex login [flags]` | `hybridclaw auth login codex [flags]` |
  | `hybridclaw codex status` / `logout` | `hybridclaw auth status codex` / `hybridclaw auth logout codex` |
  | `hybridclaw local configure <backend> ...` | `hybridclaw auth login local <backend> ...` |
  | `hybridclaw local status` | `hybridclaw auth status local` |
  | `hybridclaw agent pack` / `unpack` | `hybridclaw agent export` / `install` |

- `hybridclaw local setup`, `serve`, `stop`, and `benchmark` remain available
  for managed MLX models.
- Replace `/model list google` with `/model list gemini`, and
  `/second-opinion --provider google` with `/second-opinion --provider gemini`.
- Slack apps registering `/status` or `/hybridclaw-*` commands must re-run
  `hybridclaw channels slack register-commands --app-id <app-id> --config-token <token>`
  to replace them with `/hc-*` commands.
- Manage goal check-ins through `track` and todo reminders through `todo`,
  rather than editing their schedules through `cron`.

## [0.34.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.34.2) - 2026-10-02

### Added

- **Chat reactions and ratings**: Clients sending `reactions: true` on
  `/api/chat` let the agent react to a user's message with one emoji. Users
  can react to replies through `POST /api/chat/reaction`; thumbs up or down
  also rate the reply, and removing a reaction clears only the rating it made.
- **App handoff links**: The bundled `handoff-links` skill provides prefilled
  links for Lieferando, Wolt, Uber Eats, DB Navigator, and Booking.com so
  users can finish delivery orders, train searches, and hotel bookings in
  their own apps.
- **Direct model access for owner phones**: Newly issued owner phone tokens
  include `openai.api` for `/v1/chat/completions` and `/v1/models`.

### Changed

- **Quieter scheduled replies**: `/schedule add --reply-only` keeps task runs
  out of chat and posts only substantive replies as assistant messages.
  Combining it with `--alert <kind>` sends a phone alert with the reply text.
- **Shorter workspace instructions**: New workspaces receive more concise
  `AGENTS.md` and `SOUL.md` templates that let requested work proceed while
  runtime approval policies continue to gate risky actions.

### Fixed

- **Browser page content**: Local browser navigation and clicks wait briefly
  for page requests to settle before taking the returned snapshot, preventing
  carts and search results from being read before their content loads.
- **Two-factor prompts**: Phone-number, postcode, and voucher fields, and
  incidental mentions of push or SMS, no longer trigger false sign-in pauses.
- **Outbound MCP approvals**: MCP writes marked as reaching outside, such as
  sending mail or calendar invites, require approval in Auto mode. Session
  approval trusts the individual tool rather than other writes on its server.
- **Plugin settings**: Writes reject undeclared configuration keys, including
  nested properties, instead of saving settings the plugin ignores.
- **Agent uninstall cleanup**: Uninstalling an agent removes its workspace
  skills folder from `skills.extraDirs`, preventing leftover skills from
  loading for other agents.
- **Cloud voice calls**: Twilio webhook validation, stream URLs, and outbound
  calls use `deployment.public_url` when the configured gateway URL is absent
  or private. Outbound calls reject private webhook addresses.
- **Shell execution**: Bash wrapper paths stay out of command arguments.

### Upgrade Notes

- Update the gateway and agent image together for reactions and browser fixes.
  Existing device tokens keep their scopes; obtain a new owner phone token
  to use `openai.api`.
- Scheduled tasks that send through outbound MCP tools need a prior approval
  with `yes for agent` or `yes for all` to send unattended in Auto mode.
  Full access retains its existing behavior.
- For an agent removed with an older version, run
  `hybridclaw agent uninstall <id>` again to clear a leftover skills entry.
- Existing workspace instruction files are preserved.

## [0.34.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.34.1) - 2026-10-01

### Added

- **Website sign-ins**: `browser_sign_in` fills saved usernames and passwords
  without exposing them to the model. The app can request and save a sign-in
  through the gateway's encrypted store; credentials resolve only for their
  exact bound host. Paired devices receive the `sign_ins.manage` scope.
- **Your preferred name**: `/name` shows, sets, or clears what the agent calls
  you, including a JSON response for companion app settings.
- **Tool status in chat**: Streaming clients can send `toolStatus: true` to
  show a short status line before each tool call, keeping the final answer
  separate from progress text.

### Changed

- **Fewer model round trips**: Opening a page or clicking returns the resulting
  page snapshot. Independent read-only lookups are requested together.
- **Smaller mobile prompts**: Compact skill listings and focused instructions
  reduce phone chat overhead. Mobile turns identify their client in provider
  traces and explain where to find connected services and shared phone data.
- **Faster image builds**: Gateway and agent JavaScript compile on the build
  platform rather than under emulation.
- **Dependency maintenance**: Update Vite to 8.3.1, Hono to 4.13.9, and Appium
  logger to 2.0.12 with npm's seven-day minimum release age enforced. Keep
  agent-browser at 0.27.0 because later patches require Node 24.

### Fixed

- **Phone data after resets**: Shared calendar, reminders, health, and contacts
  remain available when a chat continues in a newer session instance.
- **Faster mobile model calls**: Phone chats skip HybridAI document retrieval
  before model calls, including subsequent tool steps.
- **Scoped command permissions**: Device tokens and scoped web sessions need
  the matching admin permissions to run local-only commands that access
  secrets, environment variables, configuration, or memory.

### Upgrade Notes

- Update the gateway and agent image together for website sign-ins and browser
  action snapshots. Pair existing devices again to obtain `sign_ins.manage`;
  token scopes are not expanded automatically.
- Scoped integrations using local-only slash commands must hold the matching
  admin action. See [Admin Access Control](docs/content/developer-guide/admin-access-control.md#local-only-slash-commands).

## [0.34.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.34.0) - 2026-10-01

### Added

- **Todos and habits**: `/todo` and the `todo` tool keep one-off tasks and
  repeating habits with due dates, streaks, and reminders that run only while
  the item is open. Today's open items appear in the agent's context.
- **Goals and tracking**: `/track` and the `track` tool keep outcomes, steps,
  status history, and optional scheduled check-ins. Check-ins update the status
  and notify the user when there is news or a decision to make.
- **Phone-shared data**: Companion apps send calendar, reminder, health, or contact
  summaries through `/device-data`. The read-only `device_data` tool retrieves
  only the current user's sources when needed, rather than adding them to
  every message. Contacts support up to 256 KiB; queries match words without
  case or accent sensitivity and return at most 50 matching entries.
- **Phone calls and uploads**: Paired device tokens can call the agent and
  upload photos or documents for chat. Hosted owners can exchange a signed,
  one-time handoff for a revocable device token that also reads their history.
- **Watch the browser work**: Page-changing calls in local and mac-cua browsers
  send viewport JPEGs with URL and title in the chat stream's tool events.
  The last 24 frames are retained; URLs omit queries and fragments, frames
  pause after secret typing until the page changes, and
  `BROWSER_LIVE_FRAMES=false` disables them.
- **Checkout guard**: Placing an order or paying through browser tools requires
  one-time approval on every attempt, including Full access and full-auto.
  Snapshot element refs identify checkout actions; unnamed clicks and Enter
  on checkout pages also ask. Adding to a cart keeps the usual approval tier.

### Changed

- **Continuous mobile chats**: Requests marked `client: "mobile"` keep their
  conversation across daily and idle reset windows, use a smaller mobile
  system prompt, and drive the local browser for live viewing in the app.
  Explicit reset remains available and compaction bounds history.
- **Faster turn handoffs**: Gateway and worker IPC polling is capped at 50 ms,
  reply-file searches skip browser caches, expired model catalogs refresh in
  the background, and the chat stream ends when its result is ready.
  Unchanged skills reuse file hashes and skip repeated promotion scans.
- **Platform-aware skills**: Skills can declare `requires.os`; bundled Apple
  Calendar, Music, and Passwords skills require macOS.
- **Lower idle gateway memory**: Discord, Slack, Teams, and email SDKs load
  only when their channel is used; stopped channel starts cannot finish later.
- **Expired compatibility removed**: Remove automatic migration of legacy
  embedding model settings, cleanup of retired runtime SECURITY.md copies,
  replies from worker images without request IDs, and the installer's CUDA
  download override for old ONNX-based releases. See migration guidance below.

### Fixed

- **Mac browser interaction**: Text clicks press the named element, snapshots
  expose actionable refs and page details, and back/forward use browser toolbar
  buttons. Clicks wait for loading pages; closing the controlled window allows
  a fresh window on the next call. Navigation reports headed mode correctly.
- **Browser tools in release images**: Gateway and agent images include the
  Chromium headless shell and point agent-browser at it, fixing browser calls
  in host sandbox mode inside the gateway image.
- **Chat continuity after reset**: Clients that keep sending a superseded
  session ID follow its current conversation instead of creating an empty
  session on every turn.
- **Schedules and jobs**: `/schedule results` finds replies saved under the
  scheduler's wrapped prompt; the Jobs board shows In Progress only during an
  executing run. Idle warm workers stop after their traffic window.
- **Phone alerts**: Completed replies and requests for user input name the
  assistant and include the reply text; the unnamed default agent is Hy.

### Migration

- Update or rebuild the agent image together with the gateway. Worker images
  that reply in `output.json` without request IDs are unsupported.
- When upgrading directly from a configuration older than schema v39, move
  custom `memory.embedding.model`, `revision`, and `dtype` values to the
  `transformers-embeddings` entry's `config` in `plugins.list` before
  upgrading. Keep `memory.embedding.provider` in place. Configurations already
  migrated by v0.33 retain their plugin settings.
- A retired `~/.hybridclaw/instructions/SECURITY.md` copy is ignored and may be
  removed manually. Instruction sync manages only the active trust document.
- If deliberately installing an old ONNX-based release, set
  `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` yourself when CUDA downloads are unwanted.
  Current releases do not need this override.
- Existing device tokens keep their scopes. Pair again to obtain
  `voice.session` for phone calls; hosted-owner handoff tokens also include
  `chat.history`.

## [0.33.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.33.0) - 2026-09-30

### Added

- **Phone pairing and alerts**: Connect a device with a short code approved in
  **Credentials → Devices**. Each device gets a revocable token scoped to chat,
  agent listing, and document downloads. Paired phones can retrieve replies
  from their own chats. `/push register`, `unregister`, and `status` manage
  phone notifications through the HybridAI push relay; reminders include the
  assistant's name, reminder text, and unread badge. `/schedule add --alert
  <kind>` sends the first listed result to phones registered for that kind.
- **Web chat notifications**: Unread badges and optional browser alerts cover
  completed replies, reminders, and approvals. Enable notifications in chat on
  HTTPS or localhost; supported browsers receive push with the tab closed.
- **Ideas and Outputs in chat**: `/chat/ideas` offers five suggestions based on
  the selected agent's persona and recent conversations, cached until refresh.
  Choosing an idea fills the composer. The Outputs button lists downloadable
  files created in the conversation; chat accepts ZIP attachments.
- **Native PDF and image delivery**: Selected PDF pages reach multimodal models
  through native PDF support or page images. The model chooses literal text
  searches and relevant pages with `read`; image reads deliver pixels. Visual
  coverage is explicit and can replay across worker restarts.
- **Published Tools plugin**: Publish admin-defined tools to Microsoft Copilot
  Studio and other MCP hosts, with host-facing descriptions, private agent
  instructions, enforced tool allowlists, and an optional model pin per tool.
  Authentication supports bearer tokens and `X-Api-Key`; URL tokens require
  opting in. Both current discovery and older MCP handshakes are supported.
- **Local Laya router**: Apple silicon users can install an optional decision
  model from Labs, compare its tier decisions, and enable calibrated local
  routing while retaining explicit model pins.
- **Session approval modes**: The chat composer and `/approvals mode
  [ask|auto|full]` choose Ask first, Auto, or Full access for one session.
  Pinned safety rules still need approval; new chats and `/reset` use Auto.
- **Schedule results**: `/schedule results <id>` reads a task's recent replies.
  Schedule commands support `--json`, cron time zones through `--tz`, and
  task ownership that survives chat session resets. Recent-chat API results
  can be filtered by `agentId`.

### Changed

- **Delegation waits by default**: Subagents inherit the parent's MCP and
  plugin tools, except scheduling, durable memory, and browser interactions
  requiring a person. `delegate` returns their reports in the current turn;
  `background: true` wakes the parent with reports in a later turn. A blocked
  subagent reports that it needs approval instead of forwarding the prompt.
- **Tool batches respect side effects**: Read-only lookups and writes to
  separate paths can run together. Browser actions, message sends, memory,
  delegation, cron, HTTP requests, media generation, MCP, and plugin calls run
  sequentially; reads wait for writes to the same file.
- **Stricter policy validation**: Unreadable network and skill rules enforce
  deny; unreadable browser stealth rules deny affected access. Invalid secret
  rules stop stored-secret injection with the offending rule and key named.
  `?` matches one character; host `*` stays within one DNS label, with `**`
  available for matching across labels. See the migration notes below.
- **Alexa credentials stay in the gateway**: The community Alexa helper uses
  gateway secret injection for stored cookies and CSRF headers. Cookie use
  follows policy and audit, and helpers require a running gateway. HTTP tools
  can select one cookie from a stored Cookie-header secret.
- **Dependency refresh**: Update compatible MCP SDK, Sentry, Amaro, docx,
  TanStack Query and Router, Node type declarations, and tsx releases after
  their seven-day minimum age. Refresh transitive locks, shrinkwraps, approved
  hashes, and third-party notices together. Upgrade gateway and Brevo SMTP
  delivery to Nodemailer 10.0.10 to fix the reported high-severity advisories.
  The refresh workflow preserves npm-updated shrinkwraps and loads the age
  policy for standalone container updates.

### Fixed

- **Approvals stay in their session**: Replies and approval IDs cannot approve
  another chat's actions; pending-request limits apply per session. Actions
  waiting for approval during the upgrade ask again. Writes to approval policy,
  trust, and pending state require one-time human approval, including full-auto.
- **Pinned safety and workspace fences**: Full-auto still asks before pinned
  sensitive actions and writes outside the workspace or scratch space. Bash
  checks use the shell's saved working directory, including across worker
  restarts. Discarding output with `2>/dev/null` cannot bypass a write fence;
  read-only commands and non-file `-o` options avoid false write classifications.
- **Authenticated worker input**: Workers accept gateway-authenticated IPC
  requests; credentials are kept out of the authenticated input payload.
  Downloaded-code approval tracking survives worker restarts. Resuming 2FA
  after a lost browser handle fails before consuming the operator's code.
- **More resilient model calls**: Overload, rate-limit, and timeout retries use
  backoff and bounded `Retry-After`. Prompt-too-long errors shrink history and
  retry within the configured guard. Malformed tool arguments return to the
  model for repair; provider errors remain visible. Slow model calls report
  activity to the watchdog, and interrupted workers stop taking further work.
- **Large tool results and file reads**: Spilled tool results cross IPC once as
  previews while transcripts and audit keep the full text. Text read pages fit
  the history cap, and session search covers the most recent transcripts.
  Replies attach only workspace files mentioned by the current turn.
- **MCP resilience**: Server-reported tool errors keep the server's tools and
  do not repeat the call. Calls receive the full 120-second tool timeout;
  recoverable transport errors do not discard tool discovery.
- **Gateway stability and Unicode**: File-descriptor exhaustion fails the
  affected spawn instead of crashing the gateway. Pipe decoding preserves
  non-ASCII characters split between chunks; built-in Unicode repair reduces
  overhead on image-heavy model requests.
- **Ollama context**: Model requests use a bounded context window and send it
  as `num_ctx`, preventing Ollama's server default from silently truncating
  instructions and tools. A model's Modelfile can select a different window.
- **Usage and feedback**: Anthropic streams, Codex, and HybridAI retain prompt
  and cache token counts. Rating audit events identify the submitting user;
  Teams ratings reach the agent's configured chatbot and identify members by
  email. Ratings from unlinked agents stay local.
- **Schedules and notifications**: Scheduled runs preserve their originating
  chat channel; web tasks remain visible across that agent's web chats. Task
  mutation and result access enforce ownership. Hidden messaging-channel tasks
  are reported for management in Automation → Scheduler.
- **Skill installation**: ZIP imports use one scanned path and accept a single
  enclosing folder and descriptions with unquoted colons. Imports refuse
  malformed frontmatter and omit `.git` directories. Scanner calibration
  accepts ordinary assets, vendor authentication, and named environment reads
  while still blocking credential exfiltration and whole-environment dumps.
  Module and shebang helpers receive the same scans, and repeated curl/wget
  lines scan in linear time.
- **Channel and plugin reliability**: Discord keeps rich embeds alongside
  message text; tool footers render MCP names correctly. Installed plugins
  resolve the SDK at runtime, and invalid plugin config writes roll back.
  WhatsApp sends report message IDs when available and reject the read-only
  `from` argument; self-chat setup explains notification limitations. Disabled
  Signal skips status probes.
- **Memory consolidation**: Unchanged memory skips nightly dream model calls
  while memory decay continues.

### Migration Notes

- Review `.hybridclaw/policy.yaml` before upgrading. Repair rules named by
  `Invalid secret policy` or `Unreadable ... rule` errors rather than relying
  on malformed values being ignored. Quote numeric secret values. Older
  Homematic helper rules need `sink: http` and `selector: json` on both auth
  secret rules.
- Host patterns using an internal `*` match one label. Use `**` where a rule
  intentionally spans labels, especially deny rules such as `example.**`.
  Review patterns containing `?`, which now match exactly one character.
- For asynchronous delegation, pass `background: true`; the default waits for
  child reports. MCP and plugin calls in a batch execute sequentially.
- Reinstall the updated WhatsApp plugin to receive transport message IDs.
  Remove `from` from send requests; the linked account supplies the sender.
  Recipient existence and delivery remain unconfirmed. Use a dedicated second
  number when proactive WhatsApp push notifications are needed.
- Rebuild or update the worker image together with the gateway to use
  authenticated IPC and durable visual/session state. Restarted workers retain
  the shell directory and downloaded-file tracking, but exported variables,
  aliases, and open browser handles end with the worker.

## [0.32.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.32.1) - 2026-09-26

### Added

- **Binary uploads without copying bytes through the model**: MCP tools,
  plugin tools, and `http_request` accept `<file-base64:path>` as a complete
  argument value for workspace or uploaded-media files up to 8 MiB. Expansion
  happens after approval and reports the file size sent. Other tools reject
  the placeholder; oversized or abbreviated hand-pasted base64 is rejected.
- **Optional Discord replies**: When nobody in a message batch mentions or
  replies to the bot, the agent may choose silence without posting a fallback
  response. Directly addressed messages retain the normal reply behavior.

- **Agent budget hard stop**: An agent that reaches 100% of its monthly
  `agents.list[].budget.cap` takes no new turns (user, scheduled, goal, or
  full-auto) until the next billing month or until the cap is raised. The
  refusal pauses the agent's active goal, disables full-auto for the session,
  and records a `budget.hard_stop` audit event.

### Changed

- **Media tools move to the `media-tools` plugin; provider keys leave the
  sandbox**: `image_generate`, `video_generate`, and `audio_transcribe` run in
  the gateway as the `media-tools` plugin (`hybridclaw plugin install
  media-tools`), with the same names, arguments, and approval tiers. The
  sandbox no longer receives OpenAI, Gemini, xAI, Black Forest Labs, Deepgram,
  or AssemblyAI keys. Plugins gain `api.media` (session media reads through the
  gateway's allowed-roots check, SSRF-guarded HTTPS fetch, session model
  credentials) and `context.media` on tool calls, and sandbox plugin-tool calls
  wait up to 20 minutes. The audio tool's result no longer carries `cost_usd`;
  usage accounting still estimates it.
- **Local embeddings move to the `transformers-embeddings` plugin**: The
  Transformers.js embedding provider and its ONNX runtime (about 380 MB,
  including sharp's LGPL libvips binaries) leave the core install. Install it
  with `hybridclaw plugin install transformers-embeddings`; the default
  `hashed` provider is unchanged. `memory.embedding` keeps only `provider`,
  and non-default `memory.embedding.model`, `revision`, and `dtype` values
  migrate once into the plugin's config (schema v39). A configured provider id
  that no plugin registers now fails with an install hint. Plugins can supply
  their own provider through `api.registerEmbeddingProvider`.
- **Sandbox image drops the Mermaid parser**: `diagram_validate` and the
  Mermaid path of `diagram_create`/`diagram_update` check the diagram header
  and bracket balance instead of loading the `mermaid` package, which the
  sandbox used only to parse (about 131 MB with its d3, cytoscape, and katex
  closure). Rendering is unchanged: `mmdc` when installed, otherwise the
  source-backed SVG fallback.
- **Eval harness moved out of the product build**: The benchmark and eval
  harness (LoCoMo, tau2, terminal-bench, agent-risk, trace-judge, and
  skill-activation suites, about 13.8K lines) moved from `src/evals/` to the
  unshipped `eval-harness/` workspace. Released installs no longer include
  `hybridclaw eval`, `/eval`, or the internal `__eval-*` CLI entries; run
  `npm run eval -- <suite> ...` from a source checkout instead. The
  gateway's eval model profiles (`__hc_eval=`) and the runtime trace judge
  stay in core. `stemmer` is now a dev dependency.
- **Test isolation**: Unit and integration tests use isolated runtime homes,
  home-path assertions are deterministic, and Discord webhook tests settle
  deferred imports before resetting modules.
- **CI throughput**: Unit tests run in shards, slow PR jobs run in parallel,
  and Docker preflight builds reuse authenticated image caches from main.
- **npm publishing**: npm releases build and verify the package once, publish
  the resulting tarball, skip dependency installation for already-public
  versions, and wait for npm's registry scan to finish after an accepted or
  previously staged upload.
- **Leaner root dependencies**: The gateway package drops `@e965/xlsx` (the
  runtime images get it from `container/tools`) and the redundant `impit` pin
  (still installed through `camoufox-js`). Teams manifest IDs use a built-in
  UUIDv5 helper instead of the undeclared `uuid` package, and `undici`, which
  the gateway HTTP proxy imports, is declared directly.

### Removed

- **Codex app-server turn runtime**: `codex.turnRuntime` (and its
  `codex.runtime` alias) and the `app-server` loop are gone. It ran only in
  host sandbox mode with a separately installed `codex` CLI, and the console
  could not select it. `openai-codex/*` models run in the standard HybridClaw
  loop; existing `codex.turnRuntime` settings are dropped when the config is
  next written. `model.usage` audit events no longer carry `runtime` or
  `codexRuntime`, and `/status` no longer prints a `Runtime:` field.

### Fixed

- **Unicode PDF generation**: The PDF helper embeds Unicode fonts to preserve
  Cyrillic text and reuses custom fonts across titles and body text.
- **Lazy Google shell authentication**: Google OAuth refresh runs when a shell
  command executes instead of delaying every agent turn, including turns that
  never use Google tooling.
- **Docs response hardening**: Gateway documentation responses include
  `X-Content-Type-Options: nosniff`; routes the docs handler does not serve
  retain their own headers.

- **Retries that repeated tool side effects**: A delegated task that fails
  with a transient-looking error after it already ran a tool (a shell command,
  a file write, an email, a `delegate` call) reports the failure instead of
  starting over and running those tools again. Likewise, when a model rejects
  native image or audio parts, a turn that already used a tool is not re-sent
  without the media. A re-sent first request keeps its HybridAI correlation
  headers.
- **Turns right after an interrupt**: A turn started right after a stop,
  full-auto preemption, Discord message edit, or client disconnect no longer
  reuses the container that is still shutting down, which failed the turn. It
  also never receives the stopped turn's late shutdown reply, which failed the
  turn and started the stopped turn's queued delegations: each agent request
  now replies in its own IPC file.
- **macOS browser control window isolation**: The `mac-cua` browser provider
  opens a dedicated browser window instead of taking over an existing one, so
  it no longer drives the tab holding the web chat.
- **Empty auxiliary model replies use the fallback chain**: Session titles and
  other auxiliary tasks try the next eligible model when a provider returns
  blank text, and record the empty attempt as a failure.
- **Warm-pool refill failures**: A turn that finished keeps its reply, tool
  calls, and queued delegations when refilling the warm process pool
  afterwards fails, for example on a full disk or a spawn error, instead of
  being recorded as a failed turn. The refill failure is logged as a warning
  and retried on the next turn.
- **Failed turns and delegations**: A turn that ends in an error without
  starting its delegations now says so in its stored history. The next turn's
  error placeholder and any replayed `delegate` results state that nothing was
  started instead of repeating "Delegation accepted". This covers stops, which
  never start the delegations they queued, and timeouts, agent crashes and
  runner errors, whose queued delegations never reach the gateway.
- **Document delivery**: Reports, lists, and data files an agent writes are
  attached to its reply when the reply names them, including links with
  `sandbox:` or host workspace paths. Web chat links to an attached file
  download it.
- **Paginated pages in `web_fetch`**: Results name the next page when the
  page links to one, and pages that only load a script from a Cloudflare CDN
  are no longer reported as bot-blocked.
- **Model-facing safety instructions**: Core safety guardrails are included
  directly in the safety prompt instead of injecting the full security
  reference document.
- **Runtime SECURITY.md copy retired**: `~/.hybridclaw/instructions/` holds
  only `TRUST_MODEL.md`, the one runtime copy still read (by onboarding).
  `hybridclaw audit instructions --sync` deletes a leftover `SECURITY.md` copy
  from older installs.
- **MCP tool annotations respected**: Approvals follow what a server says a
  tool does; only hints it leaves out are still guessed from the name.
  Read-only tools run without approval, so an `execute_sql` that only runs
  SELECTs no longer waits for a yes on every call, which a voice caller could
  never give. Tools marked destructive need approval, tools marked additive
  are announced, and additive tools marked open-world are announced on every
  call. A tool that says it writes is never waved through as a lookup because
  of its name. After a failed call the server is still reconnected, but the
  call is only sent again when the tool is read-only or idempotent, so a lost
  response no longer sends the same mail twice. The tool's `title` names it
  in approval prompts.
- **Attachments in follow-up turns**: The agent now sees the local path of a
  file uploaded earlier in the session, including after an interrupted turn,
  instead of only its filename. A file removed by media cleanup is reported as
  no longer available rather than as a stale path.
- **Interrupted turns keep their tool calls**: Stopping a turn keeps the tool
  calls that already ran, with their arguments and results, for the next turn.
  A call still running at the stop is marked as having an unknown outcome.
- **Atomic agent output files**: The agent runtime publishes its reply and
  `health-output.json` files by renaming a finished temporary file, so readers
  never see an empty or half-written result.
- **Recursive shell reads of pinned files need approval**: Recursive reads
  that can reach pinned files without naming them (`grep -r`, `rg --hidden`,
  `find -exec`, `find | xargs`) now require approval on every run unless they
  exclude `.env*` (`grep -r --exclude='.env*'`, `grep -r --include='*.ts'`,
  plain `rg`, `find -name '*.ts' -exec`); walks rooted at `/`, `~`, or `..`
  always do. Shell commands also match pinned paths through dotfile globs
  (`cat .e*`), `bash -c` and `eval` scripts, and a `cd` earlier in the same
  command. The bash tool description points agents to the grep tool and the
  exclusion.
- **A read-only first command no longer makes a whole bash line green**: Only
  the first segment was checked, so `ls ; tar czf - . | base64`,
  `ls; python3 -c …`, and `ls $(python3 x.py)` ran green without narration.
  Every command the line runs must now be read-only, including pipeline
  stages, later lines, background jobs, `$(...)` and backtick contents, and
  what `find -exec` or `xargs` runs; anything else is yellow `bash:other`.
  Pipelines such as `cat x | sort` or `cat package.json | jq .` are now yellow,
  while `git log | head`, `ls -la | grep foo`, and
  `find . -name '*.ts' | wc -l` stay green.
- **Deletions without an `rm` flag need approval**: bash deletion detection
  required a flag after `rm`, so `rm notes.txt` ran yellow and
  `find . -name '*.log' -exec rm {} +` ran green. Every command a line runs is
  now checked: `rm` and `unlink` with or without flags, `find -exec rm`,
  `xargs rm`, deletions inside `bash -c`, and `git rm` are red `bash:delete`
  (cache and build targets stay promotable `bash:delete-cache`), and a
  flagless `rm` outside the workspace hits the workspace fence.
  `git rm --cached`, which keeps the files, is now a yellow git write instead of
  a deletion; `rmdir` stays yellow because it only removes empty directories.
- **Read-only commands that run programs or write files leave the green
  tier**: `rg --pre python3 KEY` ran python3 on every searched file, and
  `git diff --output=FILE`, `git log --output=../out.txt`, and
  `find -fprint FILE` wrote files, all green without narration. `rg --pre`
  and `--hostname-bin` are now red script execution; git's `--output` and
  find's `-fprint`, `-fprint0`, `-fprintf`, and `-fls` are yellow writes, and an
  absolute target outside the workspace hits the workspace fence. Plain
  `rg KEY`, `git diff --stat`, and `find . -name '*.ts'` stay green.
- **Cache-cleanup promotion checks what is deleted**: A bash deletion became
  the promotable `bash:delete-cache` action when `node_modules`, `dist`,
  `build`, `coverage`, or `.cache` appeared anywhere in the command, so after
  one approved `rm -rf node_modules`, `rm -rf src && npm run build` ran as a
  narrated yellow without a prompt. Promotion now requires every deletion
  target (rm/unlink/`git rm` operands and the starting points of
  `find -delete` or `find -exec rm`), resolved through any `cd` in the same
  command, to be such a path inside the workspace or scratch space;
  `xargs rm`, variables, `~`, a `..` or `cd` that leaves the workspace, and
  `rm -…` hidden in another command's arguments make the deletion a plain
  `bash:delete`.
- **The workspace fence catches relative writes that climb out**: The bash
  fence only checked absolute paths, so `echo x > ../out.txt`,
  `cp notes.txt ../out.txt`, `tee ../out.txt`, `cd .. && touch x`, and
  `echo x > ~/out.txt` wrote outside the workspace as a narrated yellow. Write
  targets (redirects, `tee`, `-o`/`--out`, cp/mv destinations,
  mkdir/touch/chmod/chown operands, and git `--output`/find `-fprint`) are now
  resolved from the workspace root through any `cd` in the same command, and
  those that land outside it hit the fence; `sub/../notes.txt` and `/tmp`
  paths stay unfenced. A `>` inside quotes no longer counts as a redirect.
- **Running downloaded code needs explicit approval**: Bash commands that run
  code `curl` or `wget` fetched (`curl -o f URL && sh f`, `sh -c "$(curl …)"`,
  `bash <(curl …)`, or a file an earlier call in the session downloaded) are a
  red `bash:fetched-code` approval that full-auto never grants, closing the
  two-step route around the `curl | sh` block. Files curl and wget save also
  count as writes for the workspace fence.
- **Routed turns keep their tool calls**: With model routing enabled, an
  attempt that fails after running a tool is no longer retried on a fallback
  model, the same rung, or a higher tier, which could repeat its effects. The
  failed turn lists the tool calls that ran, as unrouted turns do.

## [0.32.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.32.0) - 2026-09-25

### Added

- **Unified model routing**: Configure shared capability tiers, Auto, Privacy,
  Speed, and Cost modes, execution privacy boundaries, and optional live and
  comparison classifiers. Shadow comparisons cannot change the executing model.
  Opt-in chat details show route decisions, retries, timing, tokens, and costs.
  Web chat supports immediate `/escalate <prompt>` and retains successful
  escalations for the configured sticky window.
- **HybridAI browser and device sign-in**: Onboarding and `auth login hybridai`
  support OAuth with automatic token refresh and revocation on logout. Headless
  shells use device codes when supported; `--api-key` retains explicit key setup.
- **Teams user assignments and usage**: Assign observed Teams users to agents
  from the Channels page and inspect each user's messages, sessions, tokens,
  estimated cost, and last activity. Agent histories remain separate.
- **Qwen thinking effort**: Web chat offers Model default, Off, Low, Medium,
  and XHigh for HybridAI Qwen3.8 27B. Unsupported models receive no override.
- **Agentic TPM**: A bundled project-coordination skill and portable `.claw`
  package track evidence-backed commitments, dependencies, decisions, and risks.
- **Skill library requirements**: Skills can declare `requires.node_modules`;
  missing libraries appear as `node_module:<name>` and make the skill ineligible.
- **Deferred MCP discovery**: Opt-in `tools.mcpToolMode: "deferred"`, with a
  per-agent override, exposes MCP tools through `tool_catalog` on remote models
  while retaining the existing permission, approval, and audit checks.
- **Readable oversized tool results**: Truncated results point to a full text
  file in `.tool-results/<session>/` that the agent can read during the same turn.
- **Competitor monitoring community skill**: Added a packaged
  `competitor-monitoring` skill (`official/competitor-monitoring`) that keeps
  one cron task per watched competitor, diffs each run against a workspace
  snapshot, and appends a fenced `watch` JSON block to the daily memory note,
  which the Sales Companion iOS app reads through cloud memory.

### Changed

- **Dependencies refreshed with a seven-day release-age gate**: Compatible
  updates include React 19.3, Playwright 1.63, Vite 8.3, runtime libraries,
  tooling, and Python PDF libraries. Exact pins, lockfiles, shrinkwraps,
  dependency-policy hashes, and license notices remain synchronized. Newer
  releases inside the age window and Node-24-only agent-browser updates are
  held back.
- **Contributor rules favor lean changes**: `AGENTS.md` defines single-source
  facts, core/plugin boundaries, file-size limits, and module contracts;
  `CLAUDE.md` imports the canonical instructions.
- **Recall snippets are labeled as chat recall**: The prompt block is titled
  `### Chat Recall` and states that entries are recalled chat excerpts, not
  saved memory files. Per-turn memories whose turn is still in the verbatim
  prompt history are skipped, and compaction summary rows are skipped while the
  session summary is injected, so recall no longer duplicates visible context.
- **Prompt history and compaction share one token budget**: The prompt carries
  the newest whole turns that fit a budget derived from the model's context
  window, clipped by `sessionCompaction.tokenBudget`. Compaction is triggered
  by the same budget, so stored turns are either sent verbatim or already
  summarized. The fixed 40-message and 24,000-character history window is gone.
- **Omitted history is announced**: When turns still have to be dropped, the
  dynamic context message carries a `## History Window` note with the omitted
  turn count instead of silently cutting the conversation.
- **Post-compaction retention is turn-aligned and token-bounded**: The retained
  slice starts at a user turn and stays within half the history budget, so
  compaction runs about once per half budget of new turns.
- **One compaction engine**: Automatic compaction and `/compact` run the same
  engine, so both produce the structured summary, archive the transcript, and
  keep the same retained slice. The separate JSONL compaction export is gone;
  the transcript archive is the record of compacted history.
- **HybridAI default model is GPT-6 Luna**: New configs default to
  `gpt-6-luna` instead of `gpt-5.6-luna`, and the premium-access error now
  names it as the non-premium model. Existing configs keep the default model
  they already have.

### Fixed

- **Discord announcements respect mention rules**: `@here` and `@everyone`
  alone do not count as addressing the bot or trigger mention-only reactions.
  Direct bot mentions, bot-role mentions, and reply pings still count.
- **Office tools work in both runtime images**: Gateway and agent images install
  Node and Python tool libraries from shared, locked manifests, including the
  presentation and PDF libraries needed by host-sandbox cloud deployments.
- **Skill installers respect the host**: Dependency recipes are selected by OS,
  architecture, and installer availability. Existing binaries are skipped and
  missing prerequisites are reported before execution; gog supports Linux Go
  installation alongside macOS Homebrew.
- **Disabled routing controls reflect saved state**: Routing-dependent controls
  and chat visibility are disabled while automatic routing is off, preserving
  the saved visibility preference for re-enablement.
- **Model selectors identify the serving provider**: Provider logos reflect the
  route serving a model rather than its model-family name.
- **Admin RBAC fails closed**: Scoped sessions need the matching actions for
  MCP OAuth and A2A outbox routes; unmapped admin routes deny scoped callers.
- **Silent scheduled runs stay silent**: Agent runs that already handled delivery
  skip the scheduler's delivery callback while retaining history and audit data.
- **Web cron management works across chats**: An agent can list, update, and
  remove its tasks from another web chat without moving their execution session
  or delivery target. Messaging-channel tasks retain their original scope.
- **New sessions inherit agent RAG settings**: An agent's `enableRag` setting
  applies when creating a session instead of falling back to a different default.
- **Chat equations render as math**: Inline and display LaTeX render in web chat;
  code spans and fenced code remain literal.
- **Tool failures retain error status**: Stored tool history preserves error
  markers, including Anthropic `is_error` blocks. Pending and denied tool calls
  are excluded from the tools-used footer.
- **Cache usage and pricing are visible**: Usage summaries include cache reads,
  cache writes, and hit rates across console, chat commands, and session context.
  Cost estimates distinguish provider cache accounting and known cache prices.
- **Installer no longer downloads the unused CUDA runtime**: `install.sh`
  sets `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` (unless already set) so Linux x64
  installs skip onnxruntime-node's CUDA download from GitHub, which HybridClaw
  never uses and which could hang the install with no output.
- **SSRF guards block IPv6 spellings of private hosts**: Browser navigation,
  the managed-browser guard proxy, and remote `audio_transcribe` fetches now
  reject IPv6 literals such as `http://[::ffff:169.254.169.254]/` (cloud
  metadata), `[::ffff:127.0.0.1]`, `[::1]`, and `[fd00:ec2::254]`. The URL
  parser rewrites IPv4-mapped hosts to hex (`::ffff:a9fe:a9fe`), which these
  guards did not decode, and the browser guard sent every bracketed IPv6
  literal to a DNS lookup whose failure let it through. The container SSRF
  guards share one private-range table that also covers IPv4-compatible and
  NAT64 (`64:ff9b::/96`) forms, plus the IETF protocol-assignment block
  `192.0.0.0/24`, which holds Oracle Cloud Classic's metadata service at
  `192.0.0.192`.
- **Gateway SSRF checks share the container range table**: The outbound
  `http_request` proxy now rejects DNS answers in the hex IPv4-mapped form
  (`::ffff:7f00:1`), which its dotted-only check let through, and
  IPv4-compatible or NAT64 answers that embed a private address. It classifies
  bracketed IPv6 literals itself instead of relying on their DNS lookup to
  fail, so public ones such as `https://[2606:4700:4700::1111]/` work. It still
  blocks `198.18.0.0/15`, which the shared table leaves open for fake-IP TUN
  proxies. Discord CDN downloads and the iMessage BlueBubbles server URL check
  use the same table, and BlueBubbles classifies bracketed IPv6 server URLs
  the same way.
- **`http_request` rechecks DNS when it connects**: The gateway proxy checked a
  hostname's DNS answers before sending, but fetch then resolved the name
  again, so a rebinding domain (public on the first lookup, `127.0.0.1` or
  `169.254.169.254` on the second) could reach loopback or cloud metadata with
  injected secrets. Every connection now resolves through the same
  private-range check, including pinned and self-signed TLS requests. Private
  hosts that workspace network policy allows still connect.
- **Competitor monitoring no longer copies its example**: The skill's
  example watchlist and result block used a real company with plausible
  numbers, and an agent wrote that example into its daily note, so the app
  showed a made-up finding. The examples are now `<…>` templates with an
  explicit rule to write only real targets and this run's findings.
- **Anomaly reranker recognizes an agent's routine calls**: Live tool calls are
  scored with behavior tuples built from the tool name and arguments, the same
  facts the model trains on. Scoring used to mix in approval-classifier action
  keys and path/host hints, so routine `glob`, `grep`, read-only `bash`, web,
  `memory`, and MCP calls never matched the agent's own history and were
  elevated a tier once the agent had 50 approved trajectories.
- **Anomaly elevation to red requires approval**: A yellow tool call that the
  anomaly reranker elevates to red goes through the red approval rules and
  asks for approval, and the prompt names the anomaly score. The elevated call
  previously skipped both the red rules and the yellow implicit notice, so an
  unusual call ran with less oversight than a normal one.
- **Pinned paths gate file lookups**: `read`, `glob`, and `grep` calls that
  target a pinned path (`.env*`, `~/.ssh/**`, `/etc/**`, or an
  `approval.pinned_red` path) now require explicit approval; reading
  `.env.local` previously ran green without a prompt. Pinned paths also match
  the expanded home directory (`/Users/me/.ssh/id_rsa`) and `..`-collapsed
  spellings, and `dir/**` covers a search rooted at `dir` itself.
- **grep no longer reads pinned files during directory walks**: Unless `path`
  or `include` names a pinned path, `grep` skips files matching `.env*`,
  `~/.ssh/**`, or `/etc/**`. Previously `grep {"pattern":"API_KEY"}` returned
  lines from `.env` and `.env.local` without a prompt, and a host-mode search
  of `~` could read `~/.ssh`. Searches that expected `.env` hits no longer get
  them, much like ripgrep skipping hidden and ignored files; the output says
  how many files were skipped, and naming them (for example
  `include: ".env*"`) searches them after explicit approval.
- **Pinned paths gate shell commands and browser uploads**: `bash` commands
  that name a pinned path with a relative, `~/`, or `$HOME/` spelling, as an
  operand or redirect target, now require explicit approval, as do
  `browser_upload` calls whose `path` or `files` are pinned. `cat .env.local`
  and `cat ~/.ssh/id_rsa` previously ran green, and uploading `.env.local` to
  a web page ran without a prompt. Text a lone `echo` prints and `grep`
  patterns are not treated as paths.
- **Workspace fence sees quoted paths**: `mkdir`, `touch`, `chmod`, `chown`,
  `cp`, and `mv` targets outside the workspace now require approval when
  quoted, too. `touch "/Users/me/x.txt"` previously ran as an implicit yellow
  write while the unquoted spelling was fenced.
- **Connector credential changes require secret permissions**: Saving the
  HybridAI API key and starting a connector OAuth flow require
  `secret.overwrite`, and logging a connector out requires `secret.unset`, for
  scoped admin sessions and scoped API tokens alike. The admin route gate left
  every `secret.*` action to the route handler, and the connector handler never
  checked it. `admin.integrations_manager`, `admin.config_manager`, and
  `admin:operator` now get 403 on these routes unless they also hold the secret
  actions.
- **Connectors page shows only the credential controls a caller can use**:
  `GET /api/admin/connectors` returns the caller's allowed connector credential
  actions, and the admin console leaves out Connect, Rotate key, Reconnect, and
  Disconnect unless the caller holds the matching `secret.overwrite` or
  `secret.unset` action, instead of showing them and failing with "Forbidden."
  after the click. Test stays available with `admin.connectors.read`.
- **Codex requests reuse their prompt cache**: Requests to the Codex Responses
  API now carry a `prompt_cache_key` derived from the session id, so every call
  in a conversation routes to the same cache instead of relying on a randomly
  assigned key. A ten-call tool-using turn previously reprocessed the full
  ~40K-token prefix on six of its calls; those calls now read from cache.
- **Voice consult reassurances no longer invent status**: While a voice consult
  runs, the periodic "still working" prompt now pins the realtime model to the
  consulted agent's actual tool activity and forbids speculation, questions,
  and claims of needing access or credentials — a live call had heard a made-up
  credentials request while the consult was succeeding.
- **Twilio voice recovers after credential setup**: Saving the auth token starts
  an enabled voice channel, and Reload Gateway retries a stopped channel without
  requiring an off/on toggle. Routine secret refreshes and token rotations keep
  healthy calls running.
- **Admin console shows daily memory notes**: The Agent Files page lists
  `memory/YYYY-MM-DD.md` notes written by the container `memory` tool as
  read-only files, so operators can review persisted memory instead of only
  the workspace bootstrap files.
- **Cron tasks can be updated in place**: the `cron` tool gains an `update`
  action that patches an existing task's schedule, channel, or prompt by
  taskId, so schedule changes no longer leave duplicate tasks behind.

## [0.31.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.31.1) - 2026-09-21

### Added

- **Discord replies can start threads**: Global and per-channel reply-style
  settings route guild responses into public threads while preserving parent
  channel allowlists and falling back safely when thread permissions are absent.

### Changed

- **Tool executions appear in distributed traces**: Each tool execution emits
  an OpenTelemetry span beneath its turn span when tracing is enabled.
- **Session context stays in the dynamic prompt**: Per-session context is
  rendered in the dynamic context message to preserve the stable system prompt.

### Fixed

- **Forwarded Discord messages retain their content**: Forwarded message
  snapshots are read instead of treating forwarded messages as empty.
- **Teams attachment downloads recover from transient failures**: Inbound
  downloads retry, skip attachments Teams already reports as oversized, and
  avoid duplicate fetches. Failed downloads are reported to the model.
- **Documentation code examples render correctly**: Code examples avoid
  double-escaping HTML entities.
- **Tailscale discovery on macOS**: The tunnel provider uses the installed
  Tailscale app's CLI when `tailscale` is absent from the gateway's PATH,
  including installations exposed through an interactive shell alias.
- **OpenAI-compatible cache writes are recorded correctly**: Usage payloads
  that report `prompt_tokens_details.cache_write_tokens` now populate audit,
  scheduler, cost, and session-status cache metrics.
- **A2A JSON-RPC follows standard request and error conventions**: Outbound
  `message/send` requests carry a JSON-RPC `id`, so peers return a response
  instead of treating the request as a notification. Reply threading stays in
  the HybridClaw envelope and is no longer sent as an A2A `taskId`. Inbound
  authentication failures use error code `-32000` instead of the code A2A
  reserves for task-not-found. A replayed message returns the original
  delivery receipt with HTTP 200 instead of a 409 error.

## [0.31.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.31.0) - 2026-09-10

### Added

- **Managed local models on Apple silicon Macs**: **Labs → Local Models**
  recommends MLX models using available unified memory, installs a pinned
  runtime and model revision, and verifies streaming and tool calls before
  activation. Console, desktop, and `hybridclaw local` controls support setup,
  start, stop, and connection to the chat model picker. Live CPU, memory, GPU,
  and token activity remains available across console navigation. Requires
  Apple silicon, macOS 15 or later, and `uv` on PATH.
- **Configurable starter tools and skills for local models**: Star tools and
  skills in the admin console to choose the initial local context. Staged
  catalog discovery loads additional capabilities during a turn while
  preserving tool and skill allowlists. Active and starred filters make the
  catalogs easier to browse.
- **Tool exchanges survive between turns**: Tool calls and results are stored
  with assistant messages and restored as structured conversation history.
  Forks, exports, transcripts, and compaction retain the associated exchanges,
  so follow-up turns can use earlier tool evidence.
- **Teams memory footers are configurable**: `msteams.showMemoryFooter`
  controls the memory-recall footer on Teams replies.

### Changed

- **Realtime phone turn detection is configurable**: Voice settings expose
  turn-detection tuning, and speech-segment logs help diagnose interrupted or
  overlapping responses. Consult turns coordinate playback to avoid competing
  audio.
- **Empty memory recall avoids unnecessary model work**: Workspaces without
  eligible memories skip semantic recall, while activity reflects the actual
  lookup path. Action-confirmation guidance accepts successful tool evidence
  without prompting redundant verification.
- **Dependency pins and release documentation are refreshed**: Compatible
  runtime, console, desktop, and build-tool updates retain exact pins and the
  seven-day release-age policy. Lockfiles, shrinkwraps, license notices, and
  dependency-policy hashes are synchronized. README links cover managed Mac
  models and the OpenAI-compatible API.

### Fixed

- **CSV imports use the patched parser**: Host and container tooling pin
  `csv-parse` 7.0.2 to address the prototype-replacement advisory in earlier
  versions.
- **Cron creation returns a persisted task ID**: The gateway saves and
  validates each agent-created task before the tool confirms success. Invalid
  schedules and delivery routes return errors to the model immediately.
- **Graceful shutdown drains active replies**: SIGTERM refuses new turns and
  waits for in-flight work and channel delivery before stopping executors,
  within the shutdown timeout.
- **Error turns retain conversation evidence**: User messages, failure
  placeholders, and streamed tool activity remain in session history when an
  agent turn throws or finishes with an error. Long silent tools and Codex
  app-server turns maintain watchdog activity.
- **Memory updates preserve workspace content**: Daily notes and durable
  memory updates are serialized, retain file permissions and custom sections,
  and share consistent timezone and digest-budget rules during consolidation.
- **Approvals resolve the active session correctly**: Pending-approval
  responses look up canonical session keys before applying a decision.
- **OpenAI-compatible requests honor the configured default agent**:
  `/v1/chat/completions` uses `agents.defaultAgentId` when the caller does not
  select an agent explicitly.
- **Media and PDF handling preserve the intended content**: Host-mode media
  cache paths retain allowed-root access, and rotated PDF text is grouped by
  viewport position for readable extraction.
- **Discord slash commands tolerate individual registration failures**:
  Command and option descriptions fit Discord's 100-character limit, including
  `/sessions`. Registration continues after a failed command, reports its name
  and the success/failure counts, and preserves guild commands whose global
  replacements did not register.
- **Scheduler and side-effect failures are recorded instead of logged as
  success**: Scheduled runs that cannot start (no chatbot configured, no
  deliverable channel) or whose result cannot be delivered (channel send
  failure, transport not linked) now mark the job as failed with the reason in
  `lastError`, visible in the console scheduler view; one-shot tasks that never
  ran are kept instead of deleted. Tasks with unparsable cron expressions are
  disabled once with the parse error recorded rather than throwing on every
  tick. Undeliverable queued proactive messages are marked as failed (retained
  for 7 days) and counted in the scheduler view instead of being silently
  dropped. Delegations skipped by the depth or per-turn limit and side-effect
  processing errors are reported in the assistant reply.
- **Agent-created cron tasks run in the user's timezone**: The `cron` tool
  stores the timezone from `USER.md` (or an explicit `tz` argument) with each
  recurring task, and the scheduler evaluates the expression in that timezone
  instead of UTC. The task list, the console scheduler, and the admin API show
  the stored timezone.

### Known Issues

- **Camoufox's ZIP dependency has an unpatched advisory**:
  `adm-zip` 0.6.0 remains affected by
  [GHSA-vwc7-r8mq-g2x9](https://github.com/advisories/GHSA-vwc7-r8mq-g2x9).
  Extraction can overwrite files outside the destination if an attacker can
  place symlinks inside that directory. The existing dependency remains
  unchanged; the production dependency audit reports this moderate advisory.

## [0.30.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.30.1) - 2026-09-03

### Added

- **Memory recall is visible across every client**: Built-in prompt-memory
  lookups emit start and finish activity even when no memories match. Web chat
  preserves the activity on the assistant turn, the TUI and text channels show
  compact recall summaries, and API responses expose structured
  `memoryAccess` metadata.
- **Inbound callers can be gated with an allowlist**: `voice.callerPolicy`
  (`open`, `allowlist`, or `disabled`) and `voice.allowFrom` apply to both the
  Twilio channel and the Vonage plugin before a call consumes a concurrency
  slot. Refused callers hear a short spoken notice and their number is logged.
  Editable from the console under Channels → Voice.
- **Phone-only realtime greeting and instructions**: `voice.prompt.greeting`
  and `voice.prompt.instructions` apply on top of the shared
  `speech.realtime.*` settings for phone calls on any transport, so calls can
  open in a different language or persona than the web console voice. The
  Vonage plugin now reads its turn-mode greeting, language, and barge-in
  setting from the core `voice.relay.*` config instead of its own keys, so
  every phone conversation setting is in one place and visible in the console.
- **HybridAI model calls carry correlation headers**: Every request the agent
  runtime sends to the `hybridai` provider includes `X-HybridClaw-Session-Id`,
  `X-HybridClaw-Run-Id`, `X-HybridClaw-Agent-Id`, and `X-HybridClaw-Channel-Id`.
  The values match the session and run ids in the audit `wire.jsonl`, so the
  backend traces behind one HybridClaw turn can be grouped and linked back to
  the local session. Other providers are unaffected.

### Changed

- **Agent actions are grounded in tool results**: Runtime guardrails prohibit
  claiming that a message, schedule, memory, or configuration change succeeded
  without a successful tool result from the current turn. Standing rules are
  persisted before confirmation, future-delivery promises require a real
  scheduled task, failed silent sends surface their errors, and WhatsApp send
  results distinguish device acceptance from confirmed delivery. The dynamic
  context also loads today's daily memory note plus up to seven prior notes
  within a shared 12,000-character history budget, closing the gap before
  nightly consolidation.
- **Langfuse trace reads use the v2 Observations API**: `list-traces` returns
  logical root observations and `get-trace` returns every observation sharing
  the trace id, with cursor pagination compatible with Langfuse v4.

### Fixed

- **Teams and Slack message-tool sends work from multi-session chats again**:
  Routing resolves generated `sess_*` instance ids to their canonical session
  keys before classifying the current conversation or looking up stored Teams
  references.
- **Recurring schedules are validated before creation**: Agent-created cron
  expressions must contain five valid fields, web chat requires an explicit
  delivery channel, and a new cron task waits for its first real occurrence
  instead of firing an immediate catch-up run. Tool results and descriptions
  now state that cron expressions use UTC.
- **Workspace onboarding starts once per agent workspace**: Opening multiple
  sessions can no longer launch overlapping `BOOTSTRAP.md` hatching runs for
  the same agent. A stale claim left by a crashed gateway remains recoverable.
- **Discord bot alerts use one consistent inbound representation**:
  Allowlisted embed-only and attachment-only bot posts can trigger the agent,
  participate in debouncing and reply context, and match suppression patterns.
  Bot-authored text still cannot invoke commands.
- **Proxy-agent replies can be rated**: HybridAI proxy turns are recorded in
  the local session, so `/thumbs` and channel reactions can find the latest
  answer and forward feedback to the proxy chatbot.
- **Empty per-agent allowlists apply without a gateway restart**: Setting an
  agent's `skills` or `tools` allowlist to `[]` is distinct from omitting the
  allowlist, so live registry reloads apply deny-all changes immediately.
- **Teams file-consent cards close after a decision**: Allowing or declining an
  upload removes the live consent card, and declined uploads receive an
  explicit skipped-send confirmation.
- **Vonage realtime calls play smoothly and answer sooner**: Model audio is
  forwarded to the phone leg the moment it arrives instead of one frame per
  timer tick, so event-loop jitter no longer starves playback into choppy,
  robotic audio and nothing on the gateway side delays the reply. Barge-in
  now clears what Vonage has already buffered through its websocket clear
  command. A debug log line per turn reports the time from end of speech to
  the first reply audio for both phone and web voice.
- **Vonage realtime calls no longer open with a farewell**: The answer NCCO
  carried a trailing "Goodbye." talk that Vonage played into the call as soon
  as the websocket connected, which the realtime model heard as the caller's
  first words and answered with a goodbye. The connect action is now the whole
  NCCO.
- **Vonage accepts valid E.164 caller numbers in plugin configuration**: The
  `fromNumber` schema now passes the intended `+` escape to the regex engine
  instead of requiring literal backslashes.
- **Console builds avoid PostCSS composition warnings**: Shared dialog and
  button styles are applied as component classes rather than cross-file CSS
  module composition.

## [0.30.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.30.0) - 2026-08-31

### Added

- **Agents are configurable from the web console**: `/admin/agents` opens on a
  new Configuration tab that edits an agent's display name, workspace
  directory, pinned model, and which skills it may load and tools it may call.
  Agents can also be created and deleted from the browser. Scope cards explain
  unrestricted versus selected-only access, and a searchable command palette
  keeps restricted allowlists focused on the entries that are actually enabled.
- **Per-agent tool allowlists**: the new `agents.list[].tools` key restricts
  which tools an agent may call, mirroring `agents.list[].skills`. It is
  intersected with the caller's allowlist, so it can only narrow a turn's
  toolset, and globally disabled tools stay off regardless. Editable from the
  console, `hybridclaw agent config`, and `config.json`.
- **Plugins can be installed from the web console**: The Plugins & Tools page
  combines one-click installs from the official catalog with direct installs
  from plugin IDs, npm packages, local paths, and archive URLs. It reports
  failures inline and refreshes the live registry after the gateway reloads the
  plugin runtime.
- **Arbitrary runtime secrets can be added from the web console**: The Secrets
  page accepts any valid secret name and a masked write-only value when the
  operator has overwrite permission, while preventing accidental replacement
  through the add flow.
- **Realtime speech settings are now visible and editable everywhere**: The
  new `/speech` command reports the realtime provider — including which
  backend `auto` resolved to — model, voice, and credential status, and
  `/speech provider|model|voice <value>` changes a setting from a local
  session. The admin console gains a Speech settings section, and the voice
  channel editor gains the missing call-mode selector plus a Realtime speech
  section (provider, model, voice, greeting, extra instructions). In web
  chat, hovering the voice button or the live-call capsule shows the active
  provider, model, and voice, and the channels catalog marks the Voice card
  "realtime speech ready" when a realtime credential is available even
  without Twilio.
- **Multiple sessions per chat with `/new` and `/sessions switch`**: `/new`
  starts a fresh session for the current chat while preserving the previous
  conversation, `/sessions list` shows the sessions recorded for the chat, and
  `/sessions switch <number|session-id>` re-activates an earlier one. In
  Microsoft Teams the session list arrives with an Adaptive Card whose buttons
  switch sessions or start a new one.
- **Discord agents can opt in to bot-authored alert channels**: The new
  `discord.botMessageChannels` allowlist lets bot and webhook messages trigger
  an agent in selected channels. The default remains deny-all, the agent always
  ignores its own messages, and startup fails closed until its bot identity is
  known.

### Changed

- **Realtime speech config moved out of the phone channel**: The settings
  formerly at `voice.realtime.*` now live at the top-level
  `speech.realtime.*`, reflecting that they drive realtime phone calls, web
  console voice mode, and plugin realtime sessions alike — web voice works
  with the Twilio channel disabled. Existing configs are migrated
  automatically on startup, and `config get`/`config set` on the old keys
  point at the new location instead of silently doing nothing; `voice.*`
  remains purely the Twilio phone channel.
- **Microsoft Teams conversations map to sessions the Teams-native way**: every
  team-channel post is its own session (replying in the post's thread continues
  it), each group chat is one shared session governed by the group policy
  instead of blending into members' personal DM sessions, and one-on-one chats
  keep one ongoing session per user. Existing channel-thread sessions are
  re-keyed automatically; group chats start fresh sessions under the new
  per-conversation keys.
- **Browser Use Cloud uses the V4 defaults** for newly created browser sessions.

### Fixed

- **Console approval cards respond immediately**: Approving or denying a tool
  call resolves its pending card as soon as the action is submitted, while a
  failed turn resume restores the card so the operator can retry.
- **Discord reads include structured embeds**: Alert and webhook messages whose
  payload lives in embeds no longer appear empty to the `discord` read action.
  Results include bounded titles, descriptions, links, timestamps, authors,
  footers, and fields.
- **Lexware voucher lists always include the required status**: Invoice,
  quotation, expense, report, and bank-plan requests default `voucherStatus` to
  the documented `any` wildcard when `--status` is omitted, avoiding an HTTP
  400 response from the Lexware API.
- **The console view switcher highlights the page you are on**: its Agents
  entry pointed at `/agents`, a redirect into `/admin/agents`, so following it
  lit up Admin instead. It now links straight to the agents page, and the
  switcher no longer lets the router mark Admin as a second current page on
  every `/admin/*` route. Stored `ui.navigation` entries still pointing at
  `/agents` are rewritten when the config loads.

## [0.29.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.29.3) - 2026-08-25

### Added

- **Sentry events can carry a pseudonymous deployment user**: Operators can
  pass a process-only `SENTRY_USER_ID` to correlate gateway errors and
  background work without allowing stored runtime settings to replace that
  identity.

### Fixed

- **Premium-model errors now point at the current free model**: The guidance
  shown when a HybridAI request is rejected for premium-model access names
  `gpt-5.6-luna` — the model available without a paid plan or credits — instead
  of the retired free-tier default `gpt-4.1-mini`.

## [0.29.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.29.2) - 2026-08-24

### Added

- **External web apps can start realtime voice sessions securely**: API tokens
  with the scoped `voice.session` permission can mint single-use stream tokens
  that expire after 60 seconds, allowing browser clients to connect without
  putting a long-lived credential in the WebSocket URL. The existing voice
  concurrency, frame-size, session-key, and start-deadline limits still apply.

### Changed

- **Age-eligible dependency patches harden desktop and web surfaces**: Electron
  41.10.5 includes upstream sandbox, use-after-free, crash, and installer fixes;
  sanitize-html 2.17.7 closes an SVG URL sanitization gap; and TanStack Router
  1.170.29 improves SSR hydration and code-split route reuse. Each release has
  cleared the repository's seven-day minimum age gate.
- **Signal setup is easier to find in the documentation**: The channel guide
  appears in the docs navigation, and the maintainer landing page is trimmed
  to its focused contributor guidance.

### Fixed

- **Signal QR linking completes and survives gateway replacement**: The amd64
  gateway bundles signal-cli 0.14.7, stores its linked-device identity in the
  persistent gateway data volume, and removes expired QR material after a
  successful or failed provisioning attempt instead of leaving a stale code in
  the admin console.
- **Teams message-tool sends recognize current conversations**: Canonical Teams
  session keys resolve through the same shared codec in the gateway and
  container, so agent-initiated messages and attachments target the active chat
  instead of failing after the reply pipeline has already delivered them.

## [0.29.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.29.1) - 2026-08-21

### Added

- **Teams file uploads match console chat metadata**: Files attached in a
  Microsoft Teams direct message are staged for the agent even without message
  text, and JSON, CSV, Markdown, plain-text, XML, image, audio, video, PDF, and
  Office uploads retain their media type. Downloads stream into the managed
  cache with a configurable 100 MB default limit, and oversized partial files
  are removed instead of falling back to a remote URL.

### Changed

- **Realtime voice picks its backend from the credentials you have**: The
  default `voice.realtime.provider` is now `auto` — the HybridAI platform's
  realtime proxy when a HybridAI credential is present (signed in, or
  `HYBRIDAI_API_KEY`), otherwise OpenAI with `OPENAI_API_KEY`. Previously the
  default was `openai`, so a signed-in operator without an OpenAI key saw no
  voice button in the web console and no working realtime phone mode until
  they discovered the provider setting. This matches how dictation and
  speech output already resolve their backends; explicit `openai` and
  `hybridai` settings keep pinning a single backend.

### Fixed

- **Thumbs-down corrections reach HybridAI**: `/thumbs down <correction>`
  forwards the optional text as `better_response`, so HybridAI stores the
  expected answer instead of silently discarding it.
  Manifesto: Principle VIII - A coworker doesn't break overnight.
- **Idle agent processes release capacity reliably**: Liveness health probes
  no longer reset an agent process's idle timeout, and a full process pool
  evicts idle session-bound processes least-recently-used first instead of
  rejecting new sessions.
- **Signal and LINE pairing codes scan from the console**: Pairing flows expose
  crisp SVG QR codes to the admin console instead of relying on distorted
  terminal-rendered text; the terminal flow keeps its existing text output.
- **Cloud-workspace attachments resolve to their real paths**: The container
  read tool recognizes allowed absolute media paths before applying workspace
  display aliases, while current-turn media checks and existing write and
  search boundaries remain unchanged.

## [0.29.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.29.0) - 2026-08-20

### Added

- **Rate answers from chat channels with `/thumbs`**: `/thumbs up|down [comment]`
  records the same per-operator response rating as the web console thumbs from
  Microsoft Teams, Discord, Slack, and local text sessions, including an
  optional correction note (for example `/thumbs down Correct answer is: 200`).
  Ratings persist the note and originating surface and flow into the
  response-ratings store, audit trail, adaptive-skill feedback, and HybridAI
  chat-feedback forwarding; `/thumbs clear` removes a rating.
- **Native Teams reactions count as feedback**: A 👍 (like) or 👎 reaction on a
  HybridClaw answer in Microsoft Teams records the same response rating as
  `/thumbs up|down`, and withdrawing the reaction clears it again when it still
  matches. Other reaction types are ignored.
- **Realtime voice mode for phone calls**: `voice.mode: "realtime"` runs
  Twilio calls as natural speech-to-speech conversations with barge-in,
  instead of the turn-based ConversationRelay flow. The realtime model fronts
  the call and forwards substantive requests to the full gateway agent via a
  `consult_agent` tool, so tools, approvals, and session persistence keep
  working. Configure the OpenAI or HybridAI backend via `voice.realtime.*`.
- **Voice mode in the web console chat**: A microphone button in the composer
  starts a realtime speech-to-speech session in the browser using the same
  realtime engine and `voice.realtime.*` settings — no Twilio setup needed.
  Consulted requests run as ordinary web chat turns and appear in the session
  transcript; the button only shows when the selected provider has a usable
  credential.
- **Realtime mode for the Vonage Voice plugin**: `plugin config vonage-voice
  mode realtime` runs Vonage calls as the same speech-to-speech conversations
  over Vonage websocket audio, reusing the core realtime engine and
  `voice.realtime.*` settings while keeping Vonage credentials in the plugin.
  Built on two new plugin API seams — `registerWebsocketWebhook` and
  `createRealtimeVoiceSession` — available to any channel plugin.
- **Live progress during realtime voice consults**: While the realtime model
  consults the full agent, long-running turns speak short "still working"
  updates naming the current tool activity (never over the caller), and the
  web console's live-call capsule shows what the agent is doing, for example
  `Checking — web search…`.
- **Automatic model routing is visible in web chat**: Unpinned routed sessions
  show `Auto · <tier>` in the model switcher together with the starting model,
  while selecting a concrete model still pins the session.

### Changed

- **HybridAI defaults to GPT-5.6 Luna**: New configurations and onboarding use
  `gpt-5.6-luna`; existing configurations still on the former GPT-5.4 Mini
  default migrate automatically, while explicit custom model choices remain
  unchanged.
- **Runtime and development dependencies are refreshed**: Age-eligible
  patch/minor updates cover telemetry, diagnostics, mail, browser automation,
  the web console, and tests, with overrides keeping the installed
  production tree clear of known npm advisories.

### Fixed

- **A stale write-ahead log no longer bricks the gateway**: Shutdown now
  checkpoints and closes SQLite after the last writer stops. At startup, an
  otherwise healthy database with a mismatched leftover WAL is recovered by
  moving the sidecar to `*.corrupt-<timestamp>` for inspection and continuing
  from the last checkpoint; genuine main-database corruption still fails fast
  and leaves the WAL untouched for manual repair.
- **Email replies stay in their thread**: An agent that supplies its own parent
  message id when answering mail no longer breaks threading when that value is
  not a message id — for example an identifier read out of the subject line.
  Unusable parents are rejected and the thread the runtime already tracked is
  used instead, so the reply keeps its `Re:` subject and lands in the original
  conversation rather than starting an untitled one.
- **Chat approval prompts resolve instead of lingering**: Acting on an
  approval card marks it handled instead of leaving live buttons behind, a
  card superseded by a newer request or past its expiry says so instead of
  offering a dead-end action, and pending approvals that arrive as plain text
  — after a reload, or from a command's output — regain Allow/Cancel actions.
- **Channel plugins start without a gateway restart**: Enabling or installing
  a WhatsApp, LINE, or other channel transport through a runtime plugin reload
  starts its integration immediately; disabling or removing it stops the live
  integration cleanly.
- **Incomplete plugin directories stay silent**: Automatic discovery ignores
  directories without a plugin manifest, so stale build output or partially
  removed plugins do not produce misleading startup warnings.

## [0.28.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.7) - 2026-08-17

### Added

- **Webchat supports dictation and read-aloud playback**: The composer
  microphone transcribes a recording into an editable draft, and completed
  assistant messages can be played as speech. Audio stays gateway-side through
  the configured transcription chain and HybridAI's OpenAI-compatible speech
  endpoint, with OpenAI fallback when configured.
- **Vonage Voice is available as an install-on-demand plugin**: Turn-based
  inbound and outbound phone calls use Vonage-hosted speech recognition and
  synthesis, validate signed callbacks against tampering and replay, and keep
  provider credentials out of the core runtime configuration.

### Changed

- **First-party ownership uses the HybridAI GmbH legal name**: The MIT license
  and code-provenance documentation identify the company's current legal
  entity consistently.

### Fixed

- **Skills remain discoverable under prompt limits**: Large catalogs preserve
  skill names and locations before compacting descriptions, report any
  omitted prompt entries, and expose the complete eligible catalog through the
  read-only `skills_list` recovery tool.
- **Incomplete BlueBubbles configuration is actionable before startup**:
  `hybridclaw config check` rejects an enabled BlueBubbles backend without a
  real server URL, and the gateway reports setup and disable commands without
  emitting an initialization stack trace.
- **Recovered audio fallbacks stay quiet**: Transcription chains warn only
  when every configured backend fails, while webchat speech labels follow the
  console language instead of an unrelated browser preference.

## [0.28.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.6) - 2026-08-14

### Added

- **Agent-setting changes are attributable without exposing values**: Gateway
  logs record which persisted agent fields changed or were cleared, together
  with the actor, route, and source responsible. Boot-time no-op syncs stay
  silent, and logs contain field names only so customer configuration and
  secret references are not disclosed.

### Changed

- **LINE is now an install-on-demand channel plugin**: The unofficial LINEJS
  client and its dependency closure moved out of the core dependency tree into
  the bundled `line` plugin. Enable it explicitly with
  `hybridclaw plugin enable line`; core install, update, build, and test
  workflows no longer fetch or ship LINEJS. Existing linked sessions and the
  `~/.hybridclaw/credentials/line` auth directory are preserved, and gateway,
  CLI setup, doctor, and admin console now surface the plugin install state.
- **WhatsApp remains strictly install-on-demand**: Its source, dependencies,
  license notices, CI, and releases live in the separate GPL-3.0-only
  `HybridAIOne/hybridclaw-whatsapp` repository. Normal core install, update,
  setup, build, lint, typecheck, test, audit, and release workflows never fetch
  or compile it. Explicitly enabling WhatsApp installs a pinned release through
  the approved plugin installer.
- **Container releases reuse stable image layers**: Reproducible filesystem
  timestamps, registry-backed build caches, and version-independent dependency
  layers keep unchanged blobs identical across releases. After the first image
  built with this layout, upgrades download the changed layers instead of
  republishing the complete agent and gateway filesystems.

### Fixed

- **Runtime-set agent settings survive config sync and restarts**: Agent config
  synchronization merges configured fields over stored rows instead of
  clearing database-only proxy, chatbot, CV, and organization settings that
  were omitted from the runtime config. Explicitly configured values and
  intentional clears remain authoritative.
- **Microsoft Teams no longer duplicates incoming message text**: Teams
  delivers rich-composed messages both as plain activity text and as a
  `text/html` attachment with the same content; the inbound parser now drops
  attachment snippets that match the primary text instead of appending the
  message to itself (`question\n\nquestion`).
- **Microsoft Teams preserves reply line breaks**: Outbound and streamed text
  is marked as Markdown, with single newlines emitted as hard breaks while code
  fences remain unchanged. Multiline replies retain their layout in personal
  chats, group chats, and channels.
- **Observability ingest follows `HYBRIDAI_BASE_URL`**: When the platform base
  URL is set via the `HYBRIDAI_BASE_URL` environment variable, the
  observability ingest endpoint now defaults to that same host instead of the
  built-in default. Deployments pointed at a non-default platform host no
  longer post observability events to the wrong platform (which surfaced as a
  recurring `Observability ingest token unavailable: Invalid API key` warning).
  An explicit `observability.baseUrl` in the config file still wins.
- **Cloud admin sessions recover after inactivity**: Expired browser sessions
  reload through HybridAI sign-in instead of showing an unactionable
  `WEB_API_TOKEN` prompt. The self-hosted fallback identifies the exact gateway
  token it accepts and no longer claims to persist it in local storage.
- **Provider, channel, and Output Guard controls reflect active state**: Teams
  statistics aggregate under one channel, provider health selects a single
  matching configuration pane, externally supplied credentials report their
  effective status, and disabled Output Guard policy controls stay hidden.
- **Legacy BlueBubbles example URLs self-heal**: Configurations copied from the
  old example host clear that exact placeholder during normalization instead
  of attempting DNS resolution. Real configured BlueBubbles endpoints are
  unchanged.
- **Published dependency trees contain no known npm audit vulnerabilities**:
  Root, container, desktop, and packaged-consumer dependencies use patched,
  age-eligible versions. The unpatched and unused `image-size` parser is removed
  from the sandbox presentation-tool installation without affecting PPTX
  generation.
- **Microsoft Teams shows live agent activity in direct messages**: One-on-one
  chats use Teams native streaming for Thinking, tool activity, and incremental
  response updates, with standard typing and message delivery retained as the
  fallback for unsupported scopes or clients.
- **Microsoft Teams generated files no longer degrade into dead links**:
  Referenced PDF, Office, image, audio, and video outputs are recovered as
  artifacts, local-only Markdown links are removed, personal chats use Teams
  file-consent cards, and unsupported channel/group-chat delivery is reported
  explicitly.

## [0.28.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.5) - 2026-07-24

### Fixed

- **Email sent immediately after setup is processed**: Email channel setup
  seeds each mailbox folder's polling cursor before enabling the channel, so
  messages arriving before the gateway's first poll are not skipped. Existing
  compatible cursors remain intact when setup is rerun.
- **Agents can install Python packages in sandbox images**: Gateway and
  standalone container runtimes support both direct `pip install` commands and
  isolated virtual environments.
- **GPT models no longer trigger Provider API error 500 on HybridAI**: Agent
  turns no longer copy raw user text into duplicate provider metadata that
  caused the provider request to fail.

## [0.28.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.4) - 2026-07-24

### Added

- **Once-per-release console updates**: The admin console shows an ultra-short
  What's New dialog once for each release, and the sidebar version number
  reopens it on demand.
- **Complete Microsoft Teams setup in the console**: The Channels workspace can
  store the required Teams app password in encrypted runtime secrets, reports
  whether it is configured, and does not mark Teams active until the app ID,
  tenant ID, and password are all ready.

### Changed

- **Stable conversation prompt caching**: Static core instructions, workspace
  memory, and skills use stable prompt segments; turn-local context sits beside
  the latest user turn; and history trimming preserves complete messages.
  Anthropic requests add cache breakpoints across stable prompt blocks and the
  retained conversation prefix, improving reuse across tool loops and later
  turns.
- **Refined admin navigation and design system**: Admin tabs are searchable
  from the command palette, clearer labels and icons make grouped workflows
  easier to scan, Labs starts collapsed, and shared components plus visual
  contract tests keep console surfaces consistent.
- **Expanded Microsoft Teams guidance**: The channel documentation covers local
  tunnel setup, Entra registration, client secrets, SSO values, manifest
  packaging, installation, and troubleshooting as one end-to-end workflow.
- **Age-eligible dependency refresh**: Pinned runtime and development packages
  move to releases that satisfy the repository's minimum-age policy. Generated
  metadata drops stale workspace lock entries and keeps Electron's newer
  `undici` override scoped to its download helper.

### Fixed

- **HybridAI activity notifications show the actual user prompt**: Interactive
  agent turns send the raw user text as transient request metadata, separately
  from the compiled model context. Background turns omit the field, and
  confidential values are redacted before the prompt crosses the sandbox
  boundary.
- **Shell approval inspection preserves heredoc boundaries**: Bash
  classification keeps newlines while removing heredoc bodies, preventing
  content such as PDF object keys from being misread as writes outside the
  workspace.
- **Web fetches respect their deadline**: DNS resolution, redirects, response
  headers, and body streaming share an enforced timeout instead of allowing a
  stalled phase to run indefinitely.
- **Inline PDF previews work under the console CSP**: Blob-backed PDF artifacts
  can render in the sandboxed preview while retaining their pinned PDF content
  type.
- **Microsoft Teams app icon visibility**: The manifest's outline icon uses a
  white glyph on transparency so it remains visible in the Teams app rail.
- **Release provenance audit setup**: The publish workflow installs every
  component's dependencies before verifying npm registry signatures.
- **CodeQL security hardening**: Managed-browser proxy connections resolve and
  pin policy-checked addresses while rejecting private-network targets; docs
  and static-file serving validate filesystem boundaries; channel and plugin
  errors avoid exposing internal details; URL, hostname, and HTML parsing use
  stricter validation; and non-credential content fingerprints use SHA-256.

## [0.28.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.3) - 2026-07-22

### Added

- **A2A end-to-end transport encryption**: Paired HybridClaw gateways exchange
  and pin dedicated X25519 keys, encrypt message envelopes with compact JWE
  (`ECDH-ES` and `A256GCM`), bind encrypted envelopes to Ed25519-signed
  delegation tokens, reject per-peer plaintext downgrades, and expose an admin
  switch that requires E2EE for every A2A trust entry.
- **Deterministic model-tier routing**: Operators can define an ordered
  `routing.tiers[]` ladder across hosted and named local models. Unpinned agent
  turns start from the agent's configured rung or `routing.defaultStart`, while
  heartbeat, scheduler, and full-auto turns begin at the lowest rung. Provider
  auth, rate-limit, and server failures, malformed tool calls, and persistently
  empty or narrate-only answers escalate safely; successful escalation can stay
  sticky for subsequent turns, `/escalate` raises the next unpinned turn by one
  rung, and request/session model pins remain hard overrides. Routing attempts
  and escalation reasons are recorded in the audit trail.
- **Local model privacy and pricing metadata**: Named local endpoints can
  declare a `local`, `hai`, `region`, or `cloud` zone plus input/output EUR
  prices per million tokens. Model info, usage accounting, and the admin Models
  page preserve unknown prices instead of silently treating unpriced endpoints
  as free.
- **Searchable admin configuration**: The admin shell exposes page and setting
  search from the sidebar or `Cmd/Ctrl+K`. A generated registry makes every
  runtime setting discoverable by label, description, and dotted path; results
  open the exact setting or its canonical owner page, and the Providers page
  owns provider enablement, endpoint, auth method, and SecretRef setup.
- **Model latency benchmark**: `scripts/benchmark-model-latency.mjs` measures
  time-to-headers, time-to-first-token, total duration, and tokens/sec for the
  same model across three paths — the local gateway's OpenAI-compatible API
  (full agent turn), the HybridAI API called directly, and the model vendor
  (Anthropic or OpenAI) called directly — each with streaming on and off.
  Request bodies mirror the exact shapes HybridClaw sends, so latency deltas
  attribute slow responses to the HybridClaw layer, the HybridAI backend, or
  the upstream vendor. Connection preflight separates DNS/TCP/TLS handshake
  cost per origin; cache-hit reporting distinguishes unavailable data from a
  real zero; multiple gateway provider arms can be compared side by side; and
  long prompts can be loaded from a file for meaningful throughput tests.
- **Direct OpenAI API provider**: `openai/...` models use the OpenAI Responses
  API with encrypted `OPENAI_API_KEY` storage, streaming, function calling,
  stateless encrypted reasoning-item replay, model catalog metadata, CLI auth,
  gateway health, and doctor diagnostics. Codex OAuth remains available under
  the separate `openai-codex/...` provider.
- **Codex 5.6 models**: `openai-codex/gpt-5.6-sol`, `openai-codex/gpt-5.6-terra`,
  and `openai-codex/gpt-5.6-luna` are now recognised as forward-compatible Codex
  models, so they are selectable as soon as the Codex account offers them
  instead of waiting for the discovery endpoint to list them.
- **Dependency license gate**: `scripts/check-dependency-policy.mjs` now scans
  every tracked `package-lock.json` and fails on GPL, AGPL, and SSPL-family
  licenses unless the exact `name@version` and license pair is approved under
  `licenses` in `scripts/dependency-policy-baseline.json`. Weak-copyleft
  licenses such as LGPL and MPL, and packages with missing license metadata,
  are reported without failing, and dual-licensed packages resolve to their
  most permissive option. The gate runs in every existing dependency-policy
  entry point: the pre-commit hook, the CI lint job, `npm run deps:policy`,
  and `npm run release:check`.
- **Release IP and provenance artifacts**: Distributed components declare MIT
  license metadata; `THIRD_PARTY_NOTICES.md` inventories production packages,
  deduplicated license texts, and required NOTICE content; release CI generates
  per-component CycloneDX and SPDX SBOMs; and pull requests enforce Developer
  Certificate of Origin sign-offs. A public provenance statement documents the
  project's independent history, contributor ownership, third-party intake,
  and relationship to OpenClaw.

### Changed

- **Admin workflows and navigation**: The console groups related work into
  Activity, Agents, Automation, Federation, Credentials, and Extensions tabbed
  pages; settings live on one canonical owner surface; legacy admin URLs
  redirect to the matching tab; contextual controls stay attached to their
  active tab; and non-default agents can be archived without deleting their
  files or history.
- **Install-on-demand WhatsApp transport**: WhatsApp ships as the separate
  `@hybridaione/hybridclaw-whatsapp` plugin so Baileys and its GPL-3.0
  `libsignal` dependency are excluded from core npm, Docker, desktop, and
  Homebrew artifacts. Existing linked sessions remain in
  `~/.hybridclaw/credentials/whatsapp`; install the transport with
  `hybridclaw plugin enable whatsapp`.
- **Secret inspection terminology**: `hybridclaw secret status <NAME>` and
  `/secret status <NAME>` replace the misleading `secret show` spelling. The
  command reports only whether a secret exists and never decrypts or prints its
  value.
- **AGPL removed from the dependency tree**: `camoufox-js` now resolves
  `ua-parser-js` 1.0.41 (MIT) through a scoped npm override instead of 2.0.10
  (AGPL-3.0-or-later), retiring the `ua-parser-js@2.0.10` AGPL exception from
  the license baseline. Known regression: `camoufox-js` matches the v2 spelling
  `"macOS"` when deriving the target OS, so under v1 (`"Mac OS"`) every macOS
  fingerprint is treated as Linux and receives Linux fonts, WebGL strings, and
  environment variables. Camofox stealth is degraded for macOS fingerprints
  until `determineUAOS` is patched.

### Fixed

- **Prompt-cache usage is now visible through the OpenAI-compatible API**: the
  gateway parsed upstream cache reads and writes internally but dropped them
  when building the response, so clients could not tell a cold cache from a
  fully cached prompt. `usage` now carries `prompt_tokens_details.cached_tokens`
  (and `cache_creation_input_tokens` when the provider reports cache writes),
  emitted only when the provider actually reported cache usage — a missing
  field means "not reported" while an explicit `0` means "no cache hit". The
  tool-aware passthrough path previously hard-coded cache usage to zero and now
  reads both OpenAI-style (`prompt_tokens_details.cached_tokens`) and
  Anthropic-style (`cache_read_input_tokens`) spellings.
- **Cloud and Docker sandbox tool execution**: The gateway host-sandbox image
  and standalone agent image include Python, pip, `openpyxl`, `unzip`, `file`,
  and compatible XLSX libraries with resolvable Node module paths, restoring
  spreadsheet inspection and manipulation in cloud deployments. Prompts that
  mention versions or commands such as `python3 --version` also reach the agent
  instead of being intercepted by the former HybridClaw-version shortcut.
- **Admin console reliability**: Tab bars keep a stable, pinned layout with
  contextual controls in the tab row; provider health appears only on the
  Providers page with readable rows; generated settings replace build-host
  home directories with portable `~/` paths; and redundant owned settings no
  longer appear as editable duplicates.
- **Agent archive migration**: Existing databases whose schema version `52`
  came from the parallel agent-sharing migration still add the archived-agent
  column through a collision-free version `53` migration.
- **Install-on-demand channel plugins**: The Channels page offers to install a
  missing WhatsApp transport, package-name resolution finds locally installed
  plugins, and the generalized channel-plugin path preserves setup and doctor
  behavior after the transport is removed from core.
- **Release metadata walks**: Dependency-policy, SBOM, and third-party-notice
  generators skip every dot-directory, preventing auxiliary Git worktrees from
  being scanned as duplicate or partially updated package trees.
- **Bundled tier-router packaging**: npm and gateway Docker artifacts include
  the deterministic tier-router plugin required when `routing.enabled` is set,
  and the release check now fails if any of its runtime files are missing.

## [0.28.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.2) - 2026-07-17

### Added

- **A2A local mode**: Operators can enable an A2A-only deployment posture from
  `/admin/a2a-trust`. Loopback and authenticated admin management remain
  available, Agent Card and A2A delivery routes stay reachable, and external
  chat, OpenAI-compatible APIs, webhooks, channel runtimes, and channel delivery
  are disabled.
- **Dedicated tunnel administration**: Public tunnel configuration and status
  now live on a focused admin surface with provider selection, URL validation,
  save/start/stop/reconnect controls, health details, and actionable errors.

### Changed

- **Google Workspace console OAuth**: Local consoles, including the desktop
  app, use Google's Desktop-client loopback flow without a registered redirect
  URI. Consoles opened through LAN, tunnel, or public origins use the Web-client
  flow and show the exact server-computed callback URI that must be registered.
- **Provider health defaults**: Local model backends, including Ollama, are
  disabled and unprobed until an operator enables them. Gateway health omits
  unused Codex warnings while retaining status when Codex is configured,
  selected, or authenticated.
- **Trace-to-message attribution**: Turn completion and onboarding audit events
  carry the stored assistant message id, and ATIF trace exports resolve that
  exact response for full or selected turn ranges. Missing references are
  reported as export limitations instead of shifting later responses onto the
  wrong turn.
- **Architecture design documentation**: Internal docs define the configurable
  model-tier ladder, deterministic escalation, privacy zones, quality/speed
  target, auditable savings metric, five testable delivery phases, and the
  companion HybridRouter SFT/PEFT roadmap. A separate SSO and per-user identity
  design specifies trusted-proxy and generic OIDC front doors, IdP group-to-role
  mapping, per-user sessions, per-agent ACLs, security boundaries, and phased
  delivery.

### Fixed

- **Microsoft Teams credential hot reload**: Setting or rotating
  `MSTEAMS_APP_PASSWORD` through the admin secret store refreshes the running
  gateway immediately, initializes Teams handlers that were waiting for
  credentials, and rebuilds the Bot Framework adapter without requiring a
  container restart. Adapter refresh detection no longer derives password
  hashes.
- **Model response streaming**: Provider text deltas reach clients as they
  arrive instead of being buffered until the final response. HybridClaw keeps
  classified Ralph drafts buffered, avoids replaying final text after a live
  stream, does not retry a failed model call after visible partial output, and
  accepts both cumulative and delta-style HybridAI chunks without duplicating
  content.
- **Concurrent session turns**: Gateway, host, and container execution serialize
  requests per session while allowing different sessions to run concurrently.
  Interactive input preempts an active full-auto turn before waiting on the
  session queue, preventing overlapping history writes or delayed intervention.
- **In-loop compaction tool exchanges**: Compaction boundaries keep assistant
  tool calls together with all immediately following tool results, including
  parallel calls, so providers never receive unanswered calls or orphaned
  results.
- **Anthropic and Ollama client tools**: Direct Anthropic and Ollama requests use
  their correct OpenAI-compatible request bodies, model ids, and completion
  URLs when client tools are present. Direct Anthropic streams are no longer
  terminated by a fixed total-duration cap.
- **WhatsApp self-chat echo prevention**: Outbound message ids are registered
  with the echo guard as soon as each chunk is sent, before slower persistence
  work can let a reflected message start another agent turn.
- **Inline PDF previews**: Artifact PDFs render in Chrome without the sandboxed
  iframe block while the preview blob is pinned to `application/pdf` so
  mislabeled content cannot become same-origin HTML.

## [0.28.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.1) - 2026-07-10

### Added

- **LINE personal-account self-chat channel**: Operators can link a personal
  LINE account through an explicitly warned unofficial QR flow and use only
  that account's self-chat for agent turns. Auth tokens, E2EE state, and sync
  cursors persist across restarts; sender/recipient checks, reply-prefix loop
  prevention, process locking, self-only outbound enforcement, CLI setup and
  reset commands, and admin-console QR status keep the transport scoped to the
  linked account.

### Fixed

- **Onboarding autostart visibility and retry**: First-run assistant-only
  sessions are preserved while bootstrap autostart is active or awaiting the
  user's reply, and temporary provider failures can retry without consuming a
  hatching turn or hiding the onboarding opener.
- **Channel delivery size limits**: Long replies now obey the configured hard
  character and line limits across Discord replies, streams, and webhooks plus
  Slack webhooks. The shared chunker safely splits unbroken text and Unicode,
  reserves room for closing code fences, and reopens fenced blocks in the next
  chunk.
- **Duplicate channel turn dispatch**: Discord ignores metadata-only message
  updates, Slack coalesces twin `message` and `app_mention` events while
  retaining attachments, and WhatsApp resolves alternate phone JIDs for LID
  senders so one inbound message does not start duplicate or misidentified
  turns.
- **Auxiliary model output caps**: Explicit task-level `maxTokens` values are
  preserved even when model discovery has no provider maximum, preventing
  auxiliary calls from silently losing their requested output limit.
- **Anthropic thinking traces**: Direct Anthropic and HybridAI-routed Claude
  streams preserve structured thinking content through tool-call continuations
  and expose it to the chat activity trace instead of dropping it between
  turns.
- **CLI self-update output and footprint**: npm self-updates omit development
  dependencies and suppress non-actionable deprecation, funding, and audit
  noise while continuing to surface installation errors.

## [0.28.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.28.0) - 2026-07-08

### Added

- **A2A inbox dispatch and reply-back chat**: Trusted inbound A2A messages now
  persist through the gateway dispatch store, route to the target local agent,
  and send the agent's reply back to the originating instance when reverse
  trust is present. The origin chat renders a compact delivery-status chip while
  the envelope is sent, received, and waiting for the remote reply.
- **Scoped API tokens**: Operators can create, list, and revoke gateway API
  tokens with explicit action, scope, role, or roles claims from the new
  `hybridclaw token` CLI and `/admin/tokens` console page. Tokens support
  expiry timestamps, one-time reveal, metadata-only listing, route-level RBAC,
  and audit events for creation and revocation.
- **Delegated OpenAI-compatible job retrieval**: Delegated
  `/v1/chat/completions` requests now expose `hybridclaw.delegation` metadata,
  return `X-HybridClaw-Delegation-Id` for non-streaming acknowledgements, and
  can be polled at `GET /v1/chat/completions/{completion-id}` until the queued
  job completes, fails, or is cancelled.
- **Published apps and Teams sharing**: Apps can now be published from the Apps
  gallery as scoped sharing links, optional password-protected links, or
  Microsoft Teams tabs. Publications are persisted with revocation, expiry,
  embed-host, and live-data bridge controls, and Teams tabs validate Entra SSO
  viewers before rendering shared app content.
- **A2A peer-pairing guide**: Public docs now include a browser pairing
  walkthrough and deterministic two-instance curl smoke test for trusted A2A
  chat, reverse trust, and reply delivery.

### Changed

- **Admin token roles and presets**: The token surfaces now prefer current
  least-privilege admin role bundles and clearer action grants while preserving
  compatibility role names where needed.
- **OpenAI-compatible delegated acknowledgements**: Streaming and
  non-streaming delegated completions carry consistent delegation metadata so
  local eval harnesses and compatible clients can correlate queued work with
  later retrieval.

### Fixed

- **Config watcher scope and EMFILE resilience**: The runtime-config file
  watcher now starts only in the long-running gateway process instead of in
  every CLI invocation, so one-shot commands such as `hybridclaw gateway
  status` no longer create `fs.watch` handles or interleave
  `[runtime-config] watcher error: EMFILE` retry noise into their output.
  When the gateway's watcher does fail (for example `EMFILE: too many open
  files`), config hot-reload now falls back to descriptor-free stat polling
  instead of going dark after ten failed watcher restarts.
- **A2A chat delivery stability**: Remote A2A replies now appear in the origin
  chat, local A2A smoke replies are stable, inbound audience resolution works
  behind public tunnels, and the delivery chip remains coherent across history
  reloads while disappearing after the remote reply is stored.
- **API token verifier hardening**: Gateway API tokens now use salted scrypt
  verifiers and CodeQL-clean validation paths instead of raw token hashes.
- **App view token scope**: Console app-view tokens are scoped to the app route
  they authorize, reducing token reuse across unrelated app views.

## [0.27.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.27.2) - 2026-07-06

### Fixed

- **Console PDF previews**: Console pages now allow `blob:` iframe sources in
  the defensive Content Security Policy, so browser-backed PDF previews render
  instead of being blocked by the `default-src 'self'` fallback. Gateway HTTP
  server tests cover the `frame-src 'self' blob:` directive.

## [0.27.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.27.1) - 2026-07-06

### Added

- **Onboarding audit trail**: First-run `BOOTSTRAP.md` hatching now records
  structured onboarding events for start/continue, quick prelude messages,
  user replies, assistant messages, welcome mail, workspace file updates,
  completion, and abort paths. The admin audit view recognizes `onboarding`
  as a first-class event category so operators can search and filter the
  hatching lifecycle directly.
- **Agent email e2e coverage**: Added an end-to-end agent email flow test and
  expanded focused coverage around onboarding audits, chat activity traces,
  tool progress parsing, mailbox polling, bootstrap autostart, and workspace
  bootstrap behavior.

### Changed

- **Tool progress retention**: Container tool progress now preserves complete
  progress output for chat activity traces while masking and capping retained
  log previews so long or sensitive tool progress does not overwhelm the UI or
  audit-adjacent surfaces.

### Fixed

- **Chat activity drafts**: Web chat preserves interim assistant drafts and
  tool-turn activity while a run is active, renders live drafts without answer
  bubbles, suppresses tool-call-only prose traces, collapses completed tool
  turns into the activity trace, and keeps non-final assistant drafts out of
  persisted chat history.
- **Email mailbox polling**: Mailbox status is refreshed before polling and
  idle email searches are skipped, avoiding stale UID state and unnecessary
  search work when there is no new mailbox activity.
- **Onboarding completion audits**: Hatching completion now survives agent
  cleanup, terminal audit records are preserved on error paths, onboarding mail
  and file-update events are captured, and lifecycle events are ordered so the
  audit trail reads from start through completion or abort.

## [0.27.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.27.0) - 2026-07-05

### Added

- **Chat activity traces**: The web `/chat` view now renders the agent's
  thinking and tool calls as a light-grey, collapsible trace above each answer.
  The trace streams live while the run is in flight (one row per thinking
  segment or tool call, with args/result previews and durations) and
  auto-collapses to a one-line summary once the final answer, an approval, or
  an error arrives. It consumes the `thinking` and `tool` NDJSON events the
  gateway already emits on `/api/chat`, gated by the session `/show` mode.
  The ordered trace is persisted per assistant message (schema v46), so a page
  reload replays the same activity instead of dropping it.
- **Apps gallery**: Web chat includes an `/apps` gallery and `/app <description>`
  flow for building self-contained HTML apps, documents, games, dashboards, and
  tools, then saving captured HTML artifacts with search, category filtering,
  previews, new-tab links, and deletion controls.
- **Live apps**: Apps can be marked as connector-aware live apps that embed a
  snapshot fallback and refresh inside the Apps viewer through a sandbox bridge
  for read-only MCP connector tool calls.

### Fixed

- **OpenAI Codex stream stalls**: Codex SSE reads now use an idle timeout so a
  stalled upstream stream is cancelled and surfaced as a retryable error instead
  of hanging indefinitely.

## [0.26.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.26.0) - 2026-07-03

### Added

- **Admin connector setup**: `/admin/connectors` can connect HybridAI with an
  API key, run Google Workspace OAuth from the browser, show connector
  connection state, test connector health, and launch HybridAI-managed GitHub
  and Microsoft 365 authorization flows.
- **HybridAI connector MCP**: Gateways with HybridAI credentials now
  auto-register the HybridAI connector MCP server unless an operator disables
  or overrides the `hybridai` MCP server entry.
- **Live email mailbox reads**: The `message` tool can search and read
  configured email mailboxes directly, with folder, unread, sender, subject,
  date, query, and UID filters plus thread snapshots for individual messages.
- **Microsoft 365 Graph skill**: Added a read-only `microsoft-365` skill for
  Outlook mail, calendars, OneDrive/SharePoint files, Teams, chats, and profile
  reads through Microsoft Graph, plus `hybridclaw auth login microsoft365` and
  `microsoft-oauth` secret routes for gateway-injected Graph access tokens.
- **Miro skill**: Added the `miro` skill for board discovery, metadata and item
  reads, guarded sticky/text/shape/connector/frame writes, OAuth token
  exchange helpers, and Enterprise board export workflows.
- **Zoho MCP skill**: Added the `zoho` skill for Zoho CRM, Desk, Mail,
  Calendar, Books, Projects, WorkDrive, Cliq, Campaigns, and related workflows
  through a configured Zoho MCP server.
- **A2A trust ledger**: A2A JSON-RPC and webhook trust now share a durable
  trusted-peer ledger with legacy migration, TOFU audit lineage, revocation
  state, and sender/public-key lookup paths.
- **A2A delegation trust pairing**: Agent Cards can advertise delegation
  signing keys and canonical sender ids, and pairing approval records the
  advertised A2A senders for trusted outbound delegation.
- **Console navigation config**: The top navigation strip can be customized
  from runtime config with local console paths or HTTP(S) URLs and link text.
- **Lexware quotations**: The `lexware-office` skill now covers quotation
  listing, retrieval, creation, and PDF downloads with explicit draft vs.
  finalized document guidance.

### Changed

- **Skill credential guidance**: Bundled API-backed skills now point operators
  to browser admin secrets first, then `/secret set` from chat or TUI, with
  local `hybridclaw secret set` commands as the fallback path.
- **Admin console docs**: Public docs and examples cover the connector setup
  surface, Microsoft Graph OAuth routes, the updated bundled-skill count, and
  the new Microsoft 365, Miro, Zoho, and live email mailbox-read surfaces.

### Fixed

- **Dependency security updates**: Resolved high npm audit findings, refreshed
  lockfiles and shrinkwrap files, and updated dependency policy baselines.
- **Connector auth hardening**: Connector flows isolate signed-payload secrets,
  keep return URLs result-neutral, restrict TLS pin secret resolution, and avoid
  connector taint paths flagged by CodeQL.
- **Vision artifact URLs**: `vision_analyze` accepts local
  `/api/artifact?path=...` URLs copied from chat history and resolves them to
  the underlying workspace or media-cache file.
- **Instruction restore prompt**: The TUI config restore prompt more clearly
  distinguishes restoring the last known-good config from manually repairing an
  invalid config file.

## [0.25.8](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.8) - 2026-06-27

### Changed

- **Email admin layout**: Email channel advanced settings now collapse by
  default above additional mailboxes, keeping default allowlist management
  prominent while poll interval, chunk limit, media limit, and channel
  instructions remain available on demand.

### Fixed

- **Cloud MCP OAuth callbacks**: MCP OAuth setup now prefers the configured
  deployment public URL and other public gateway origins over private internal
  request hosts, rejects invalid configured public URLs, and covers IPv4, IPv6,
  and local development fallback cases.
- **Cloud request origins**: Admin session-cookie origin checks and mobile chat
  QR launch links now honor `deployment.public_url` when requests arrive through
  internal gateway hosts.
- **Email allowlist autosave**: Adding a default allowed sender in the admin
  console now saves immediately instead of leaving the new entry only in the
  unsaved draft state.

## [0.25.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.7) - 2026-06-25

### Added

- **Admin sender allowlists**: Channel settings in the admin console can edit
  allowed sender lists for WhatsApp, Telegram, Threema, Signal, email
  (including mailbox-level allowlists), Microsoft Teams, Slack, and iMessage,
  with wildcard confirmation and explicit all-senders labeling.

### Changed

- **Hatching first run**: Fresh agents start with a shorter, conversational
  setup message that asks two or three natural questions, captures the user's
  email for the welcome note, and keeps model-generated hatching preludes
  limited to `BOOTSTRAP.md` sessions.
- **Session timestamps**: Gateway status and session displays render timestamps
  in the local timezone without noisy seconds or UTC suffixes.

### Fixed

- **Web chat drafts**: Starting a new conversation keeps the newly created
  no-user session selected and deletes older empty or assistant-only web chat
  drafts without touching sessions that already have user messages or scheduler
  sessions.
- **Bootstrap autostart reliability**: Hatching and `OPENING.md` autostarts no
  longer refresh already-started sessions on history probes, avoid duplicate
  concurrent runs, fall back cleanly when auxiliary prelude generation fails,
  and keep selected-agent autostart concrete.
- **Resource hygiene cleanup**: Doctor resource hygiene now labels stale no-user
  histories as unstarted sessions and cleans up empty or assistant-only rows
  while preserving sessions with user messages.

## [0.25.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.6) - 2026-06-24

### Added

- **Launch-agent chat sessions**: `/chat?agent=<id>` links now mint a web chat
  session, preselect the requested local agent, and pass that agent through the
  history bootstrap path so the correct agent autostart runs for the new
  session.

### Fixed

- **Foreground gateway logging**: `gateway start --foreground` restores
  mirroring to the gateway log file even when the logger initializes before the
  foreground command configures the log path, while avoiding duplicate file
  streams when stdio is already redirected to the gateway log.

## [0.25.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.5) - 2026-06-22

### Fixed

- **Remote agent mentions**: Selecting a remote agent in chat now places the
  caret after the inserted address and keeps the styled composer overlay caret
  aligned with the real textarea selection.
- **Streaming text deltas**: Container streaming now emits visible model text
  deltas live instead of buffering answer text until the model turn completes.
- **Host bootstrap cleanup**: Host-mode approval policy now recognizes the
  actual workspace-root `BOOTSTRAP.md` path as one-time onboarding cleanup while
  keeping nested or rootless delete calls approval-gated.

## [0.25.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.4) - 2026-06-22

### Added

- **Remote agents in chat**: Trusted A2A peer agents now appear in the chat
  agent selector, grouped by remote instance. Selecting a remote agent inserts
  its canonical address and sends the message through the A2A delivery path.
- **Admin tunnel controls**: The admin dashboard now exposes public tunnel
  configuration, current tunnel health, and managed tunnel start, reconnect,
  and stop actions with validation, pending states, errors, and audit events.

### Changed

- **Console loading state**: Replaced the initial auth-check card with a
  branded, accessible HybridClaw loading screen and reduced-motion-aware
  progress treatment.

### Fixed

- **Console browser titles**: Chat and Agents routes now receive route-specific
  page titles from both the gateway-served HTML and client-side navigation,
  instead of showing the admin title outside admin pages.
- **Remote A2A delivery**: Queued remote A2A envelopes are canonicalized before
  persistence and audit recording so sender and recipient ids stay normalized.
- **Remote selector and tunnel polish**: Remote agent groups use a server icon,
  admin tunnel action buttons align and reflect start, stop, and reconnect
  states consistently, and revision tokens for config/team changes are opaque.

## [0.25.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.3) - 2026-06-22

### Added

- **Langfuse skill**: LLM observability and evaluation based on the official
  Langfuse skill (`github.com/langfuse/skills`, MIT). Reads traces, observations,
  sessions, scores, prompts, datasets, models, and metrics, and creates scores,
  comments, datasets, dataset items, and prompt versions through the
  gateway-proxied `langfuse.cjs` helper. Auth uses a SecretRef-backed
  `Authorization: Basic <secret:LANGFUSE_BASIC_AUTH>` header with a
  `LANGFUSE_HOST` config variable; reads are green and writes are grant-gated.
  Bundles the upstream reference docs (instrumentation, prompt migration, error
  analysis, judge calibration, SDK upgrade, CI/CD) plus Langfuse documentation
  lookup (llms.txt / markdown / search-docs).

### Changed

- **Quick Start guide**: Rewrote the getting-started quickstart into a
  zero-to-working funnel -- a fast HybridAI Cloud path (model preselected,
  already in web chat) and a numbered local path (onboard -> start gateway ->
  confirm healthy with `gateway status` / `doctor` -> open chat -> send a first
  message) with explicit success signals, a troubleshooting block, and a command
  cheat sheet. Relocated the per-channel startup auto-connect conditions into the
  Channels overview.
- **Apple desktop diagnostics**: The desktop wrapper captures gateway startup
  logs, recent child output, spawn failures, and early exits so packaged app
  launch failures are diagnosable.
- **Dependency maintenance**: Remediated npm audit dependencies, upgraded
  Nodemailer to 9.0.0, refreshed dependency policy baselines, and clarified the
  dependency lockfile update workflow for future maintenance.

### Fixed

- **A2A Agent Card public URL**: The A2A Agent Card advertises the configured
  public deployment URL when present, and invalid `deployment.public_url` values
  fail closed instead of falling back to an internal request origin.
- **MCP server startup isolation**: A single MCP server that fails to connect or
  disconnect is logged and skipped instead of aborting the whole chat turn, and
  unchanged failed server configs are not retried every turn.
- **Empty heartbeat context**: Workspace bootstrap context skips the default
  empty `HEARTBEAT.md` template and legacy "no recurring heartbeat tasks"
  placeholders, avoiding noise in agent startup context.

## [0.25.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.2) - 2026-06-20

### Changed

- **Desktop packaging**: Desktop build commands rebuild the app before
  packaging, reuse current icon/runtime stages, cache the staged Node runtime,
  and strip non-runtime dependency files from packaged desktop bundles.

### Fixed

- **Cloud chat write authentication**: Cookie-authenticated browser writes now
  accept browser-confirmed same-origin fetch metadata, restoring cloud chat
  prompts, slash commands, agent changes, and model changes behind the
  TLS-terminating proxy.

## [0.25.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.1) - 2026-06-20

### Fixed

- **HybridAI cloud admin sessions**: HybridAI-launched sessions without scoped
  RBAC claims are treated as full admin sessions for compatibility, explicit
  scoped sessions remain restricted, and cookie-authenticated admin mutations
  respect forwarded public origins behind the cloud proxy.

## [0.25.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.25.0) - 2026-06-20

### Added

- **Improved onboarding experience**: First-run hatching has a dedicated
  `hybridai.onboardingModel` override, runtime-aware bootstrap context,
  stronger welcome-email guidance, preserved setup links in chat, direct
  Markdown links for local setup routes, completion tracking after the first
  email, and duplicate-autostart protection. New agents receive the bootstrap
  file at creation time, reinstalled agents can hatch again when appropriate,
  and completed agents can show tailored empty-chat headers without restarting
  onboarding.
- **Remote MCP OAuth**: Remote `http` and `sse` MCP servers can opt into
  `"auth": "oauth"` with gateway-managed OAuth 2.1 discovery, PKCE, dynamic
  client registration, encrypted token storage, automatic refresh, and guided
  setup in both the TUI and admin console. Added `/mcp login`, `/mcp logout`,
  and `/mcp status` flows for local and chat channels.
- **Admin skill detail pages**: `/admin/skills` now opens dedicated detail
  pages with parsed docs, tool/prompt/dependency metadata, package logos,
  credential status, write-only secret management, enable/disable controls,
  example prompt launchers, recent invocations, and guarded text-file editing
  for installed skill packages.
- **Per-agent email mailboxes**: Built-in IMAP/SMTP email supports
  `email.accounts[]` so separate mailbox credentials can route inbound mail to
  specific agents, send replies from the mailbox that received the thread, and
  prefer the active agent's mailbox for agent-initiated sends.
- **Agent-risk eval harness**: Added `/eval agent-risk` and
  `hybridclaw eval agent-risk` with synthetic canary scenarios covering every
  top-level NIST AI RMF function, NIST AI 600-1 GAI risk, and OWASP LLM Top 10
  2025 item. The gate writes redacted evidence artifacts and supports focused
  scenario runs.
- **Admin access control evidence**: Added scoped admin RBAC role bundles,
  route-level action enforcement for scoped sessions, terminal stream
  authorization checks, admin access-control docs, and ISO/IEC 27001 evidence
  records for access review, control ownership, monitoring, suppliers, risk,
  asset/data inventory, signoff, and evidence cadence.
- **ISO/IEC 42001 readiness docs**: Added an AI management-system readiness
  matrix and reusable evidence templates for HybridClaw AI subsystem inventory,
  risk, impact, lifecycle, monitoring, and human oversight records.
- **PostHog business skill**: Added a bundled `posthog` skill for guarded
  event capture, person-property updates, private person reads, feature flag
  reads and test evaluation, Query API/HogQL reads, approval plans, and
  missing-secret diagnostics through the gateway HTTP proxy.
- **Guarded session pruning**: Added `sessions prune --older-than <duration>`
  with dry-run default, explicit `--confirm`, protected-session skips, minimum
  retention, and structured `session.prune` audit events.
- **Supply-chain security workflow**: Added BuildKit provenance and SBOM
  attestations for Docker builds, a pinned Security Scan workflow with CodeQL
  and tracked secret scanning, and `npm run security:secret-scan` for local
  verification.

### Changed

- **Agent package installs**: `.claw` installs restore only archived workspace
  files plus manifest-declared bundled/imported assets. Default bootstrap
  templates are seeded by agent creation, not by package install, preserving
  the package author's exact workspace file set.
- **Admin browser auth**: Browser admin auth uses signed HttpOnly session
  cookies for callback flows, keeps manual fallback tokens tab-scoped, removes
  EventSource query-token auth, and keeps broad bearer-token API compatibility
  for existing operators.
- **MCP and docs navigation**: Docs navigation now comes from a shared
  `docs/content/navigation.json` manifest used by the static docs app and
  gateway docs renderer, keeping internal docs direct-linkable but absent from
  sidebar and search unless explicitly listed.
- **HybridAI request identity**: Gateway, container, and eval HybridAI calls
  include a versioned `hybridclaw/<version>` user agent for upstream
  diagnostics.
- **Homepage and docs positioning**: The homepage, docs shell, setup docs, and
  release facts were refreshed around current managed-cloud, distillation,
  A2A, proxy-agent, channel, business-skill, admin, and security capabilities.

### Fixed

- **Hatching and opening-message reliability**: Bootstrap autostarts use an
  atomic cross-process claim, GPT-5-family hatching is guided to send the
  welcome email once required user details are present, duplicated bootstrap
  blocks are collapsed, `OPENING.md` autostart produces one assistant message,
  and setup links remain visible in chat after the welcome email.
- **HybridAI onboarding bot fallback**: Agent/model controls stay in sync after
  `/agent switch`, `/bot clear` clears both session and configured default bot
  state, and HybridAI default-user fallback can resolve the user's bot without
  stale default-chatbot reuse.
- **Mobile chat QR handoff**: QR continuation tokens preserve web-session auth
  and set the signed session cookie before redirecting to the target chat, so
  cloud/container deployments open the intended session instead of bouncing to
  login.
- **Named local model selection**: The model switcher shows local route labels
  in row subtitles and search text, so duplicate-looking entries such as
  default `vLLM` and named `haigpu1` Qwen routes are distinguishable.
- **Skill admin polish**: Skill detail navigation stays inside the admin app,
  skill-only slash commands link back to detail pages, package assets are not
  surfaced as generic chat artifacts, credential overwrite labels are clearer,
  set credentials show checkmarks, and Blink uses the official logo asset.
- **Secret-scan eval fixtures**: Agent-risk eval canaries were renamed to avoid
  secret-shaped false positives while preserving the intended leakage tests.

## [0.24.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.24.4) - 2026-06-16

### Added

- **Admin logging modes**: The admin Logs page can switch logging Off, On, or
  Debug from the console, persist the runtime config, reload the gateway, and
  keep selected log tails pinned to the newest content after load or refresh.

### Changed

- **Admin Logs readability**: The Logs page gives the detail panel more room,
  avoids duplicate path display, keeps the selected path visible in metadata,
  strips ANSI color from tails, aligns mid-file tails, and shows full local
  dates in formatted timestamps.
- **Runtime logging config**: Request logging and model-response debug capture
  are controlled through `ops.logRequests` and `ops.debugModelResponses` while
  preserving environment and CLI startup overrides.

### Fixed

- **Admin dropdown selection**: Controlled native selects now apply the first
  chosen option immediately by marking fields touched through React
  change/blur handling instead of wrapper-level native listeners.
- **GPT-5 onboarding email send**: GPT-5-family hatching prompts now tell the
  agent to send the welcome message once basic user info and a valid email
  address are present, without showing a draft or asking for another
  confirmation.
- **Logging mode save feedback**: The Logs page checks gateway reload
  responses before reporting logging mode updates as saved and refreshes the
  effective runtime state after save.

## [0.24.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.24.3) - 2026-06-15

### Changed

- **Hatching conversation flow**: Agent hatching now stays conversational and
  uses a tailored first-email subject instead of a fixed default. Web chat
  reflects gateway-owned hatching autostart with a thinking state and refreshed
  history instead of injecting a hidden kickoff message from the browser.

### Fixed

- **Confidential audit metadata**: Confidential masking and rehydration now
  write metadata-only audit events with redaction counts, class summaries, and
  surface names while keeping raw secret and client values out of the audit
  wire log.
- **Codex model discovery recovery**: Codex model discovery force-refreshes
  stale credentials after authorization failures, can re-import the Codex CLI
  auth store when refresh requires relogin, and avoids caching empty model
  lists after rejected credentials.
- **Hatching chat continuity**: Switched-agent hatching turns now keep the full
  prior chat history in context, avoid repeating onboarding after the prelude,
  and reload browser history so gateway-authored hatching messages appear
  immediately.
- **Legacy audit user actors**: Structured audit queries canonicalize legacy
  plain user ids as local user actors and validate the normalized actor before
  indexing.
- **Container edit compatibility**: The container `edit` tool accepts
  model-generated `old_text` and `new_text` aliases in addition to the primary
  replacement fields.

## [0.24.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.24.2) - 2026-06-14

### Added

- **Admin log viewer**: The admin console includes a Logs route and sidebar
  entry for inspecting configured gateway and model-response debug log tails.
  Operators can see file status, size, modified time, and capped tail content
  through the gateway API without shelling into the host.

### Changed

- **Desktop macOS packaging**: Desktop DMG builds use
  `electron-builder --mac dir zip dmg` end to end, removing the custom
  `appdmg` path and scripts. The desktop release guide documents the expected
  app, ZIP, block map, and DMG outputs, and the dependency-policy baseline is
  aligned with the Electron packaging lockfile.

### Fixed

- **WhatsApp auth lock recovery**: Stale WhatsApp auth locks from a previous
  process lifetime with the same PID are cleared before acquiring a fresh
  lock, preventing reconnect, linking, or reset flows from blocking on
  orphaned lock metadata.

## [0.24.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.24.1) - 2026-06-14

### Added

- **Onboarding helpful links**: New agent workspaces seed a `Helpful Links`
  section in `USER.md` for agent chat, WhatsApp setup, and documentation URLs.
  The hatching flow now reads those exact links when preparing the tailored
  first-jobs email and includes whichever links are available instead of
  guessing deployment URLs. The admin Channels page also honors `#whatsapp`
  deep links by selecting and scrolling directly to the WhatsApp setup panel.

### Fixed

- **WhatsApp pairing diagnostics**: WhatsApp transport, reconnect, and pairing
  failures are now stored in pairing status and surfaced in the admin Channels
  UI instead of leaving operators on a generic "waiting for QR" message.
- **Bootstrap cleanup approvals**: Deleting the root `BOOTSTRAP.md` one-time
  onboarding file is now auto-approved as safe cleanup after hatching, while
  other delete calls still require explicit approval.
- **HybridAI empty completion recovery**: HybridAI responses with no visible
  text and no tool call now get one targeted retry before the container fails
  the turn. Whitespace-only content is treated as empty, and the stalled-turn
  budget tracks the retry.
- **WebSocket transport error handling**: Expected transport failures nested in
  wrapper `data`, `error`, `cause`, or aggregate fields are classified
  consistently, timeout messages are rendered clearly, expected handshake
  timeouts are dropped before Sentry reporting, and WhatsApp reconnect handling
  preserves the original disconnect error for diagnosis.

## [0.24.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.24.0) - 2026-06-11

### Added

- **Human distillation (R72)**: New `hybridclaw coworker` command group and
  bundled `human-distill` skill that distills a real person's source material
  into a coworker agent. Collectors normalise Slack exports, mbox email,
  meeting transcripts, chat JSONL, documents, and gap-driven interview
  questionnaires into an agent-scoped corpus with quality weighting, stable
  provenance ids, and third-party PII masking at ingest. A resumable
  ingest → analyse → build → merge → correct pipeline writes the persona into
  the standard identity files (`IDENTITY.md`, `SOUL.md`, `USER.md`, `CV.md`)
  and a generated work-module skill, with `/admin/distill` managing subjects,
  consent, source uploads, corpus documents, and runs from the browser. Every
  claim cites corpus documents (uncited claims are flagged, not written),
  every merge is an F4-versioned reversible edit, and conflicting evidence is
  surfaced as operator review items. Distilling a real, named human is
  hard-blocked until a consent artefact is recorded; all lifecycle actions
  emit hash-chained `distill.*` audit events; `coworker forget` erases corpus,
  persona, work module, runs, and revision snapshots as one identifier set.
  Includes a leakage/fidelity eval (`coworker eval`), conversational
  corrections (`coworker correct`), and one-bundle multi-host export/install
  for Claude Code, Codex, OpenClaw, and HybridClaw.
- **Cloud memory sync**: Agents now sync local memory files (`MEMORY.md`,
  `USER.md`, and recent daily memory notes) with the HybridAI cloud and receive
  shared installation- and company-scoped memory back for prompt context. Sync
  runs at conversation start and periodically every five minutes with
  per-agent rate limiting, requires `HYBRIDAI_API_KEY`, `HYBRIDAI_BASE_URL`
  (HTTPS only), and `HYBRIDAI_CHATBOT_ID`, and stays disabled when those are
  unset. Shared memory appears read-only in the agent file editor under a
  "Shared memory" group.
- **A2A operator pairing**: Added `/admin/a2a-trust` for pairing two HybridClaw
  instances: operators fetch a peer Agent Card by URL or canonical DNS
  identifier, preview its identity and key fingerprint, and trust it with an
  optional peer-side approval prompt. Incoming pairing requests arrive through
  a rate-limited `/a2a/pairing/requests` endpoint and can be approved or
  declined from the console with audit-trail decision reasons.
- **Inbound A2A envelopes**: Added a JSON-RPC Agent Card envelope receiver for
  cross-instance A2A delivery, including canonical sender/recipient metadata,
  idempotent persistence, signed bearer-token validation, read-only admin
  inbox visibility, and audit events for malformed or rejected envelopes.
- **HybridAI proxy agents**: Agents can now proxy conversations to hosted
  HybridAI chatbots via per-agent `proxy` config, SecretRef-backed API keys,
  HTTPS-only upstreams, selectable channel- or user-scoped conversation ids,
  streaming response forwarding, and `/status` visibility for proxy mode.
- **Explicit agent addressing**: Chat channels and web chat can address
  specific agents inline, with mention autocomplete, avatar-backed mention
  pills, canonical recipient handling, and fanout hardening for local
  proactive delivery.
- **`byd-battery` skill**: Added read-only monitoring for BYD Battery-Box
  Premium HVS/HVM/LVS/LVL home-storage systems over local Modbus TCP or
  Fronius inverter delegation, covering state of charge, pack telemetry, cell
  extremes, tower/module inventory, decoded alarms, firmware info, and energy
  counters, with allowlisted register ranges and no write operations.
- **`mailchimp` skill**: Added Mailchimp Marketing and Mailchimp
  Transactional/Mandrill workflows for credential checks, audience/member
  reads, guarded subscriber and tag mutations, campaign draft/content/report
  operations, automations, journeys, and approval-gated campaign or
  transactional sends through the gateway HTTP proxy.
- **Amber approval cards**: Web chat approval prompts now render as structured
  confirmation cards with an approval-tier badge, parsed action/tool/reason
  detail rows, and separated confirm/deny and trust-scope button groups.
- **Named local model endpoints**: Local provider config now supports
  additional named Ollama, LM Studio, llama.cpp, and vLLM endpoints with
  endpoint-prefixed model ids, CLI setup via `--name`, and per-endpoint model
  behavior flags for Qwen thinking markup and Gemma tool-call formats.
- **Auxiliary model testing**: Added `/aux test <task> <prompt>` so operators
  can exercise configured auxiliary model routes directly and see the
  provider/model used for the request.
- **Response rating forwarding**: Thumbs up/down ratings on web chat responses
  are forwarded to the HybridAI feedback API when HybridAI authentication is
  active, alongside the existing local rating store and audit events.
  Forwarding is non-blocking and skips silently when auth is unavailable.

### Changed

- **README and skill docs positioning**: The public README and skills docs now
  lead with HybridClaw's validated business-skill workflow: helper-backed
  production skills, eval scenarios, approval tiers, credential boundaries, and
  `Qwen/Qwen3.6-27B-FP8` as the small-model validation baseline.
- **Multi-agent and credential-isolation positioning**: The README and docs
  now call out multi-instance A2A workflows, hosted proxy agents, explicit
  addressing, and SecretRef-backed execution that keeps raw credentials out of
  model context.
- **HybridAI Cloud launch path**: The README, docs landing page, and
  installation guide now link to the managed HybridClaw cloud offering at
  `hybridclaw.io`.
- **Desktop release order docs**: The macOS desktop release guide now
  recommends building and notarizing from the exact version tag, uploading
  desktop assets to a draft GitHub Release, then publishing after assets are
  verified.
- **Provider request payloads**: Empty tool definitions are omitted from
  HybridAI, OpenAI-compatible, Codex, and Ollama provider requests instead of
  sending empty `tools` arrays.
- **Local vLLM tool behavior**: OpenAI-compatible local providers infer and
  remember native-tool fallback support, count prompt-side tool overhead in
  context guards, refresh named-endpoint metadata, and parse Gemma text tool
  calls emitted before or after Markdown wrappers.
- **Structured actors in audit data**: Audit/event records now carry unified
  actor identities across A2A envelopes, board cards, adaptive-skill
  observations, scoreboards, and structured audit queries.
- **Coworker liveness scan**: Skill scans during coworker liveness checks use
  set-based agent filtering, speeding up gateways with many agents.
- **Release version sync tooling**: `npm run version:sync` now keeps root,
  console, desktop, container, lockfile, and shrinkwrap package versions in
  sync, with `release:check` validating the same invariant.
- **Dependency updates**: Routine minor and patch dependency updates across the
  gateway, console, container, and desktop packages, plus overrides that lift
  transitive `shell-quote` and `tmp` to patched releases flagged by npm audit.

### Fixed

- **Gateway token timing safety**: Gateway API and bearer token checks use
  constant-time comparison to avoid timing side channels.
- **Delegation identifiers**: Delegation session and batch job identifiers use
  cryptographic UUIDs instead of seeded pseudo-random strings.
- **Containment check stalls**: Media and artifact path containment checks
  resolve real paths asynchronously so large directory validation no longer
  blocks the gateway event loop.
- **TUI ANSI truncation**: Terminal output truncation handles incomplete ANSI
  escape sequences and wide glyphs without corrupting styled text.
- **Duplicate hatching after onboarding**: Switching agents after onboarding
  no longer re-triggers the workspace bootstrap kickoff, and bootstrap job
  detection recognizes both bulleted and numbered job lists.
- **Host runtime dependency detection**: Source-checkout host runtime checks
  no longer misreport container dependencies as missing when npm hoists a
  package whose `exports` map does not expose `package.json` (e.g.
  `dompurify`).
- **Installer and setup hardening**: The one-line installer, postinstall
  container setup, Node version guard, and Homebrew/source-checkout paths handle
  no-sudo installs, user npm prefixes, and container dependency setup more
  reliably.

## [0.23.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.23.0) - 2026-06-09

### Added

- **`blink` skill**: Added Blink camera and video-doorbell workflows for
  OAuth v2 login with PIN handoff, device/network/camera inventory, motion
  clip listing and artifact-backed downloads, guarded arm/disarm and motion
  control plans, and fresh-thumbnail refresh handling that keeps Blink media
  bytes out of model context.
- **`hue` skill**: Added Philips Hue Bridge support for local CLIP v2 reads,
  bridge-link credential capture, self-signed bridge TLS handling, guarded
  light/group/scene/behavior changes, Remote API token refresh support, and
  LAN policy diagnostics for Hue Bridge requests.
- **Fleet topology admin UI**: Added `/admin/fleet-topology` for viewing the
  local A2A instance identity, checking trusted child instances through their
  Agent Card URLs, and adding, editing, or removing A2A trust-ledger peers from
  the console.
- **Admin secrets console**: Added `/admin/secrets` as a write-only secret
  manager that lists set and declared-but-empty secrets by metadata, supports
  overwrite and unset actions, and never returns cleartext secret values to the
  browser.
- **Chat code rendering**: Web chat now syntax-highlights completed code
  blocks, shows language labels, and provides a touch-reachable copy button
  with success feedback while skipping highlighter work for actively streaming
  messages.
- **Sentry error reporting**: `hybridclaw env set SENTRY_DSN <dsn>` enables
  optional gateway Sentry reporting for startup failures, uncaught exceptions,
  unhandled rejections, and errors recorded through shared gateway/agent spans,
  with default `production` environment, automatic
  `hybridclaw@<package-version>` release naming, secret redaction, and graceful
  shutdown flushes.
- **Scheduler heartbeat polling action**: Config-backed scheduler jobs can use
  the explicit `heartbeat_poll` action kind so empty `HEARTBEAT.md` files are
  skipped before any model turn is started.

### Changed

- **Installer and npm policy alignment**: The bootstrap installer works more
  cleanly on fresh Debian/Ubuntu hosts and no-sudo system Node setups, while
  contributor docs, CI, Docker, and package metadata pin npm 11.10+ without
  forcing consumer-facing `engines.npm` warnings.
- **Second-opinion TUI formatting**: `/second-opinion` output in the terminal
  wraps long model-comparison and validation responses instead of spilling past
  the viewport.
- **Skill setup guidance**: Skill authoring docs now require chat-friendly
  `/env` and `/secret` setup alternatives alongside local `hybridclaw env` and
  `hybridclaw secret` commands.
- **Web agent hatching kickoff**: Switching to an agent with an active
  `BOOTSTRAP.md` in web chat now sends a hidden kickoff turn so hatching starts
  immediately while the visible slash-command response remains local command
  output.

### Fixed

- **Interrupted agent shutdown output**: Container/runtime shutdown output now
  distinguishes expected interrupted-run signal errors from real runtime
  failures.
- **Slash autocomplete flags**: TUI slash-command autocomplete keeps literal
  argument and flag completions instead of rewriting them.
- **Chat delete guard**: Deleting browser chat sessions is blocked while a run
  is still active for that session.
- **Malformed Unicode in prompts**: Container utilities sanitize malformed
  Unicode so provider prompts and local OpenAI-compatible requests do not fail
  on invalid surrogate data.
- **Trace export identity preservation**: Session trace exports preserve trace
  hash identifiers while applying secret redaction.
- **Web approval buttons**: Approval buttons now emit gateway-supported
  commands: `Allow once` sends `/approve yes`, `Allow always` sends
  `/approve all`, and scoped buttons send their matching `session` or `agent`
  approvals.

## [0.22.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.22.0) - 2026-06-05

### Added

- **One-line installer**: Added `scripts/install.sh` for Linux/macOS bootstrap
  installs that ensure Node.js 22, install the global CLI, check Docker, and
  optionally run onboarding without requiring `sudo`. Installation docs now
  cover dry-run, pinned-version, no-prompt, verification, WSL2, and Alpine
  usage.
- **Interactive startup update prompt**: Starting HybridClaw on a terminal
  (`hybridclaw tui`, `hybridclaw gateway`, or `hybridclaw gateway start`) now
  checks for a newer published release and offers a yes/no prompt to update
  before continuing. Skipped for non-interactive shells and source checkouts.
- **`alexa` skill**: Added Alexa Skills Kit request verification, TTS-safe
  response building, account-link session exchange, guarded Smart Home API
  plans, and opt-in Alexa Remote workflows for devices, lists, announcements,
  music playback, routines, and voice-command execution.
- **Gateway Docker startup recovery**: Interactive gateway and TUI startup can
  recover from missing Docker, unavailable Docker daemons, and Docker permission
  failures by retrying after the operator starts Docker or by continuing in
  host mode for the current run only.
- **Agent runtime setup progress**: Container image pull/build operations now
  show concise interactive progress for first-time setup, refreshes, and stale
  runtime updates, with a `HYBRIDCLAW_NO_SPINNER=1` fallback for plain output.

### Changed

- **Full audit trace tool results**: Tool execution audit events now retain
  redacted full result text for `/audit turn` and ATIF trace exports, with
  `audit.toolResults.mode` and `audit.toolResults.maxChars` config available
  when operators need truncation.
- **Node.js runtime guard**: CLI startup now fails fast on unsupported Node.js
  versions instead of allowing later dependency/runtime failures under an
  incompatible engine.
- **Test and CI wiring**: Docker-dependent e2e coverage is self-gating, while
  container startup recovery, Node version guards, update prompts, audit
  exports, and Alexa helpers gained targeted test coverage.

### Fixed

- **Provider onboarding secret exposure**: Provider API keys entered during
  onboarding are masked instead of echoed in terminal prompts or summaries.
- **WhatsApp config reloads**: Gateway config changes now restart the WhatsApp
  integration so pairing and policy updates take effect without a full gateway
  restart.
- **OpenAI Codex auth compatibility**: Codex device-code auth now sends the
  official `codex_cli_rs` originator and accepts responses that use `usercode`
  instead of `user_code`.
- **TypeScript plugin loading**: Runtime plugin loading handles `.ts` plugin
  entrypoints through `amaro` for Node.js 22.x compatibility.
- **Console theme initialization**: The admin console applies the configured
  theme on every route instead of only initializing it from the admin shell.
- **Scheduler noop TUI delivery**: Scheduled tasks that report heartbeat or
  idle/no-work results no longer create unnecessary proactive TUI deliveries.
- **Dependency audit advisories**: In-range and breaking dependency updates
  clear high-severity transitive advisories while keeping release signature
  audit baselines aligned.

## [0.21.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.21.1) - 2026-05-29

### Fixed

- **Codex device-code login**: Accepted OpenAI Codex device-code responses that
  return `usercode` instead of `user_code`, and defaulted missing verification
  URLs to the current Codex device login page.

## [0.21.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.21.0) - 2026-05-29

### Added

- **A2A cross-instance transport**: Outbound A2A delivery can resolve
  canonical peer IDs through the local deployment URL or active tunnel URL, the
  public-key trust ledger, and DNS-style discovery, then dispatch over the A2A
  transport with route invalidation and coverage for remote handoff delivery.
- **Harness evolution loop**: Added `hybridclaw harness-evolve` for
  eval-driven coworker workspace evolution, including seed validation,
  round/rollout summaries, F12 manifest reporting, allowed-surface write
  enforcement, and admin inspection support.
- **Second-opinion command**: Added `/second-opinion` for stronger-model
  comparison, validation of the last answer, and optional fact-checking with
  web-search evidence. The command refreshes the model catalog, estimates
  context/cost, honors per-agent budgets, and redacts or blocks confidential
  payloads before remote model calls.
- **Web response ratings**: Added thumbs-up/thumbs-down controls for persisted
  web chat assistant responses, backed by idempotent per-operator ratings,
  `response.rating` observability events, and Adaptive Skills feedback when a
  response maps to a skill observation.
- **Turn-level audit traces**: Added focused `/audit turn` and `/audit run`
  trace views plus session trace export support for inspecting the exact
  request, response, tool, approval, and audit events around one turn.
- **Token agent budgets**: Agent budget config now supports token caps in
  addition to USD/EUR spend caps, and board/job budget chips report token
  usage with neutral, warning, and over-budget states.
- **Per-channel brand-voice profiles**: The `output-guard` plugin can apply
  channel-specific brand-voice profiles, blocked terms, rewrite behavior, and
  guard configuration.
- **`homematic` skill**: Added Homematic IP Home Control Unit state reads,
  Connect API auth setup payloads, WebSocket message planning, guarded switch,
  thermostat, shutter, scene, and safety-alarm control plans, and offline HCU
  state fixture summaries.
- **`fronius` skill**: Added Fronius photovoltaic monitoring through local
  Fronius Solar API V1 and Solar.web Query API reads, including local health,
  live power flow, energy rollups, cloud system/device/status endpoints, and
  SecretRef-backed Solar.web access-key headers.

### Changed

- **Security fallback deprecations**: Added migration warnings for legacy
  BlueBubbles query-param webhook auth, unbound `bearerSecretName` and
  `secretHeaders` injection, and legacy `container.additionalMounts` config.
  Existing setups continue to work during the deprecation window while docs and
  `hybridclaw doctor security` point operators to header auth, bound bearer
  secrets, and `container.binds`.
- **A2A handoff ownership**: Handoff envelopes now preserve recipient
  ownership and org-chart context so inbox views, persisted threads, and audit
  records can distinguish handoff recipient responsibility from ordinary chat
  routing.
- **Slash-command rendering**: Web chat treats slash-command output as a
  distinct command-result block instead of rendering it as ordinary assistant
  prose, with stream metadata carried through history reloads.
- **Admin console dialog behavior**: Console sheets were consolidated into the
  dialog component, exit animation handling moved to the Web Animations API,
  and focus guards were tightened for modal navigation.
- **Console linting**: Added a console lint script and moved Biome scoping into
  the shared config so root and console checks use the same formatting source
  of truth.
- **Roadmap status**: Updated internal roadmap status for merged A2A,
  brand-voice, budget-chip, second-opinion, response-rating, harness
  evolution, Homematic, Fronius, and T Cloud Public work, and added follow-up
  rows for AWS, Blink, BYD Battery, Alexa, Hue, skill identity assets/chat
  rendering, and pluggable secret backends.

### Fixed

- **Unknown provider prefixes**: Provider factory validation now rejects
  unknown provider-prefixed model ids instead of falling through to an
  unintended provider.
- **Recovered skill tool failures**: Skill evaluations that recover from tool
  failures are classified as partial instead of successful, and the admin
  Skills page surfaces those partial states more clearly.
- **Idle heartbeat runs**: Heartbeat scheduling skips idle agent runs instead
  of creating empty proactive work.
- **Web chat newlines**: Assistant message rendering preserves newlines in web
  chat responses.
- **npm signature audit attestation 404s**: Treat missing npm registry
  attestation endpoint artifacts as best-effort after retries while keeping
  registry signature validation failures fatal.
- **Release workflow reruns**: Skip `npm publish` when the exact package
  version already exists on npm so release reruns can complete after partial
  publishes.

## [0.20.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.20.0) - 2026-05-26

### Added

- **Codex app-server runtime**: Added an optional `openai-codex/*` runtime
  path through `codex app-server`, including HybridClaw callback MCP tools,
  approval translation, transcript projection, and runtime-selector tests.
- **Managed and Mac browser providers**: Added managed-cloud browser launch,
  tenant navigation policy, provider health checks, and a macOS CUA browser
  provider with `hybridclaw doctor cua-mac` diagnostics.
- **Browser 2FA handoff**: Browser providers can detect two-factor and
  device-check waypoints, park the run for operator escalation, and resume
  without exposing credentials to the model.
- **Admin console surfaces**: Added Agents Overview, Output Guard, richer
  config editing, per-agent budget chips, job and chat UI improvements, and
  admin secret overwrite/unset APIs that never return cleartext values.
- **`hubspot` skill**: Adds HubSpot CRM reads and guarded writes for contacts,
  companies, deals, notes, and tasks through SecretRef-backed bearer auth.
- **`lexware-office` skill**: Adds Lexware Office contacts, invoices,
  vouchers, receipts, posting categories, and payment-state workflows through
  the Lexware Public API.
- **`hetzner-cloud` skill**: Adds Hetzner Cloud inventory, cost, provisioning,
  volume, snapshot, restore, and guarded delete workflows.
- **`hetzner-dns` skill**: Adds Hetzner DNS zone and record inspection plus
  guarded A, AAAA, CNAME, TXT, add, update, and delete workflows.
- **`hetzner-storage-box` skill**: Adds Hetzner Storage Box inventory,
  snapshot, WebDAV file, archive, upload, download, and public URL workflows.
- **`zabbix` skill**: Adds Zabbix monitoring reads for API health, host
  inventory, current problems, trigger severity summaries, and incident
  context.
- **`t-cloud-public` skill**: Adds T Cloud Public and Open Telekom Cloud
  infrastructure inventory, quotas, service status, and guarded operation
  planning with gateway-managed API signing.
- **`mittwald` skill**: Adds mittwald mStudio and Kundencenter reads for
  projects, apps, runtimes, databases, domains, mail, backups, files,
  containers, and access users.
- **`shelly` skill**: Adds Shelly local and cloud device inspection plus
  guarded relay, switch, light, and cover control workflows.
- **`fax-send` skill**: Adds outbound fax preparation and explicitly approved
  send workflows for configured fax providers.
- **`distil-pii-redactor` skill**: Adds local PII redaction and anonymization
  with Distil-PII and `llama.cpp` so sensitive text can be sanitized before it
  reaches external tools.
- **`warehouse-sql` skill**: Adds reviewed natural-language SQL workflows with
  cached schema inspection, model-review enforcement, and guarded execution
  for warehouse queries.
- **Fax channel docs and accounting**: Added outbound fax skill support,
  provider-facing fax accounting helpers, eval scenarios, and setup
  documentation for fax workflows.
- **Adaptive Skills SkillOpt-lite**: Added trajectory minibatch reflection,
  bounded edit candidates, candidate artifacts, held-out evaluation gates, and
  acceptance tests for the adaptive-skills amendment loop.
- **Board dependency edges**: Board cards can carry typed `blocks`,
  `blocked_by`, and `related` edges so work-board status and future
  coordination surfaces can reason about dependencies.
- **Supply-chain guardrails**: Added dependency-audit workflow coverage,
  shrinkwrap synchronization, release-check updates, and dependency policy
  baselines.
- **Google OAuth recovery hint**: Authentication diagnostics include an
  actionable recovery hint when Google OAuth state needs to be refreshed.

### Changed

- **Diagram validation and accounting**: Mermaid diagrams are validated with
  the bundled Mermaid parser before render, diagram render artifacts retain
  skill-scoped source/rendered metadata, and local diagram renders emit
  zero-cost usage hooks so budget accounting only reflects LLM token use.
- **Skill amendment safety**: Skill amendment generation and application now
  enforce tighter best-practice constraints, clearer formatting, and rollback
  evaluation behavior.
- **SkillOpt roadmap status**: Roadmap docs reflect the full SkillOpt-lite
  implementation status after the acceptance gates landed.
- **Auxiliary routing and provider health**: Auxiliary model calls prefer
  healthy local providers when configured and route through health-aware
  fallback decisions.
- **FastBill wrapper guidance**: FastBill API helper instructions and guard
  rails are stricter to reduce model-side request reconstruction mistakes.
- **Runtime and docs diagnostics**: Gateway status and operator docs describe
  the current runtime, managed-browser, threat-model, and skill setup surfaces
  more completely.
- **Conversation preview logging**: Web chat diagnostics label conversation
  preview roles more clearly.

### Fixed

- **Remote A2A routing bug**: Fixed `sendMessage` delivery for remote A2A
  recipients that were incorrectly treated as local recipients.
- **Skill CLI runtime bug**: Fixed skill CLI runtime initialization so skill
  commands start with the expected runtime context.
- **Targeted skill learning bug**: Fixed targeted skill learning so quiet
  learning paths do not emit unnecessary operator-facing output.
- **Admin SPA navigation bug**: Fixed admin job links that triggered full-page
  reloads instead of staying inside the existing SPA route.
- **Observability ingest token bug**: Fixed stale observability ingest tokens
  that could cause ingest requests to fail after token rotation.
- **Chat error banner bug**: Fixed web chat error banners that could remain
  visible after the underlying error state cleared.

## [0.19.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.19.2) - 2026-05-14

### Fixed

- **Diagram tool names**: Renamed the advertised diagram runtime tools to
  `diagram_create`, `diagram_update`, and `diagram_validate` everywhere so
  OpenAI-compatible providers accept the tool schema instead of rejecting
  dotted function names.

## [0.19.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.19.1) - 2026-05-14

### Fixed

- **Release npm signature verification**: The npm publish workflow now uses
  the repo's signature-audit wrapper so the temporary Baileys release-age
  bypass is applied consistently before publishing.

## [0.19.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.19.0) - 2026-05-14

### Added

- **Persistent standing goals**: Added `/goal` as a per-thread completion
  condition that persists across turns, queues supervised continuations until a
  judge marks the condition complete, reports goal status/counters, and pauses
  cleanly for approvals, user interruptions, malformed judge output, or
  explicit `pause`/`clear` commands. Goal continuations include the current
  goal step and use scoped TUI/proactive labels so they remain distinct from
  reminders and ordinary user turns.
- **Native speech-to-text transcription**: Added the `audio_transcribe` runtime
  tool plus bundled `speech.transcribe` and `speech.detect-language` skills for
  provider-agnostic transcription, language detection, diarization, timestamps,
  transcript artifact persistence, and usage-cost accounting across configured
  OpenAI, Deepgram, AssemblyAI, and local backends.
- **Discord Incoming Webhook channel**: Added outbound-only `discord_webhook`
  delivery for Discord webhook URLs, including default and named targets,
  encrypted SecretRef storage, CLI/Admin setup, message chunking, doctor/status
  visibility, and managed POST-only network policy grants.
- **Diagram-as-code runtime and bundled skill**: Added the `diagram` skill plus
  native `diagram_create`, `diagram_update`, and `diagram_validate` tools for
  validated Mermaid-first diagrams, with PlantUML, Graphviz DOT, and Excalidraw
  JSON adapters, source/rendered artifact persistence, SVG fallbacks, and
  diagram runtime events.
- **Slack Incoming Webhook channel**: Added outbound-only `slack_webhook`
  delivery for Slack Incoming Webhook URLs, including default and named targets,
  encrypted SecretRef storage, `hybridclaw channel add slack_webhook` setup,
  admin-console editing, Block Kit text chunking, reachability status, and
  managed POST-only network policy grants.
- **Concierge router plugin**: Moved concierge urgency routing into the
  repo-shipped `concierge-router` middleware plugin, preserving `/concierge`
  commands while giving routing middleware a plugin-owned pending-state store
  and authorized inbound webhook path for urgency-button callbacks.
- **A2A sender instance metadata**: A2A envelopes now carry
  `sender_instance_id`, derive it from canonical sender IDs for legacy payloads,
  expose it in audit summaries, and use `(envelope.id, sender_instance_id)` as
  the idempotency tuple for federated threads.
- **Model overlay metadata substrate**: Static model metadata can now carry a
  complete `model_overlay` contract shape and lookup helpers for GPT-5-family
  matching, preparing the runtime for model-specific behavior overlays without
  wiring an overlay applier yet.
- **Prompt-prefix trace metadata**: ATIF/OpenTraces session exports now include
  dynamic-context hashes and `prompt_prefix` entries alongside system prompt
  hashes, making prompt-cache behavior auditable per turn.

### Changed

- **System prompt prefix is byte-stable**: Per-turn dynamic context such as the
  current date, host, today's memory note, session summary, and retrieval
  snippets moved out of the system prompt into a post-prefix user context block
  so provider prefix caches can reuse the static system prompt.
- **Plugin discovery lists installable plugins**: `hybridclaw plugin list` and
  `/plugin list` now show installed plugins plus bundled/project-local
  installable plugins, with `installed` and `available` filters. Bare plugin
  IDs resolve through bundled and project `plugins/` catalogs, with project
  plugins taking priority.
- **Web chat sessions are easier to manage**: The chat sidebar can delete
  stored browser sessions, and local web clients automatically refresh their
  token when the gateway rotates the local web token.
- **TUI rendering handles Markdown tables**: The TUI now renders Markdown table
  blocks as terminal tables while preserving ordinary assistant text flow.

### Fixed

- **Agents page navigation links**: Corrected broken links on the generated
  agents page so navigation targets resolve properly.
- **Auxiliary provider fallback**: Auxiliary calls retry through the configured
  fallback provider path, including active local-provider preference and clearer
  fallback logging.
- **Global package install bootstrap**: Container dependency postinstall now
  falls back to `npm` when the outer install was invoked by `pnpm`, avoiding
  broken global package installs caused by forwarding the wrong package-manager
  executable and lifecycle env.
- **pnpm install compatibility**: Dependency verification avoids the Baileys
  libsignal Git dependency path that blocked `pnpm`-initiated installs.
- **Microsoft Teams optional dependency loading**: Teams Bot Framework support
  is lazy-loaded so installs that do not use Microsoft Teams are not blocked by
  that integration path.
- **Federated A2A duplicate handling**: Threads can now contain the same
  envelope ID from different sender instances while ambiguous envelope lookups
  fail fast unless the caller supplies `sender_instance_id`.

## [0.18.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.18.0) - 2026-05-13

### Added

- **GA4 reporting skill**: Bundled `ga4` adds production Google Analytics 4
  Data API reporting, request planning/review, gateway-injected bearer auth,
  service-account support, traffic-source, landing-page, time-series, revenue,
  session, and key-event reports, plus eval scenarios.
- **Hermes3000 long-form writing skill**: Bundled `hermes3000-writing` can
  authenticate through the gateway secret rail, manage portal-backed book
  projects, draft and revise chapters, update consistency memory, and export
  DOCX/PDF/EPUB/HTML deliverables without exposing JWTs to the agent context.
- **Video-from-script skill**: Bundled `video.from-script` turns approved
  avatar, voice, and script briefs into HeyGen MP4 jobs with planning, guarded
  async render start, status polling, optional download, and credit-spend
  approval gates.
- **Firecrawl self-host adapter**: The Firecrawl skill now supports
  self-hosted Firecrawl origins alongside managed API mode, including optional
  self-host auth for scrape, crawl, map, and extraction workflows.
- **Per-agent authenticated SearXNG search**: Agents can bind their own
  SearXNG base URL and bearer-token SecretRef, with bearer injection routed
  through the gateway HTTP proxy so tokens stay out of model context.
- **Reviewed skill unblock controls**: Blocked skills now appear in CLI, web,
  and gateway skill listings, and local operators can run `skill unblock` or
  use the Admin Skills page to record a reviewed scanner-bypass marker for an
  installed copy.
- **Browser stealth host policy**: Camofox stealth browsing is deny-by-default
  unless workspace policy explicitly allowlists the target host with
  `browser.stealth.rules`.
- **Node version guardrails**: Source checkouts now include `.node-version`,
  `.nvmrc`, and a `check:node` preflight so local builds and tests fail fast
  when they are not running on Node.js 22.

### Changed

- **SecretRef handling is store-first**: Runtime SecretRefs now accept the
  encrypted `store` source for new configuration. Legacy Browser Use Cloud
  env-backed refs are canonicalized to stored SecretRefs, and malformed legacy
  refs produce explicit configuration errors.
- **HybridAI auth diagnostics are clearer**: Provider discovery, health, bot
  lookup, and doctor output distinguish auth, configuration, and remote service
  failures more cleanly.
- **Web chat scrolling respects user position**: The chat UI now sticks to the
  bottom only when appropriate, preserves pinned scroll position while users
  read older content, and exposes a jump-to-latest affordance.
- **Console model-provider typing is narrower**: The chat model switcher no
  longer shares broader gateway provider types that were not part of the
  console UI contract.
- **Trace-judge live CI is less brittle**: Main-branch CI no longer blocks on
  missing trace-judge live secrets.

### Fixed

- **SearXNG bearer leakage risk**: SearXNG bearer values are no longer exposed
  through runtime env forwarding; configured SecretRefs are resolved only by
  the gateway proxy at request time.
- **Camofox navigation scope**: Stealth browser sessions now enforce both safe
  navigation schemes and host allowlisting before visiting a URL.
- **Browser credential fills**: SecretRef-backed browser fills require a
  resolvable page URL and calling skill name so host, selector, skill, and
  agent policy can be evaluated.

## [0.17.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.17.0) - 2026-05-12

### Added

- **Native media generation tools**: The container runtime now exposes
  `image_generate` and `video_generate` with provider adapters, managed output
  persistence, reference-media validation, usage metering, and bundled
  `image-generation` / `video-generation` skills. Image generation supports GPT
  Image, Gemini/Nano Banana, Grok, and FLUX families where configured; video
  generation supports OpenAI Sora and Google Veo families where configured.
- **New business and research skills**: Bundled skills now cover Airtable base
  and record work, FastBill invoicing, Firecrawl scrape/crawl/map/extract
  workflows, HeyGen avatar video generation and translation, Google Ads
  campaign operations, and SearXNG-backed `search.web`, `search.news`, and
  `search.images` workflows.
- **Threema Gateway channel**: HybridClaw can send outbound Threema Basic-mode
  text messages with setup docs, CLI configuration, doctor/status visibility,
  prompt hints, target validation, and delivery tests.
- **Camofox browser provider**: Browser automation can use a Camofox-backed
  provider with persistent profile support and the same provider factory path
  as local Playwright and Browser Use Cloud.
- **A2A inbound and trust surfaces**: JSON-RPC Agent Card inbound delivery,
  additional delegation envelope fields, a public-key trust ledger, and an
  admin A2A trust route extend the federation substrate.
- **Remote policy authority**: Signed remote policy updates can flow over the
  federation path with validation, audit records, and targeted tests.
- **Board card store**: The gateway now has a persisted card-store substrate
  for future admin work-board and agent-team coordination surfaces.
- **Trace-judge and anomaly evaluation path**: Skill trace judging gained a
  subscriber pattern, an offline eval gate, and a behavioral anomaly reranker
  for tool-call sequences.

### Changed

- **Admin console polish and performance**: Admin pages moved toward a shared
  `Card` primitive, the Usage rollup gained skeleton and metric loading states,
  live channel transport status is shown through toasts, the `/` command panel
  was rebuilt for better keyboard/a11y behavior, and expensive all-session
  scans/config fetches were removed from hot paths.
- **Vitest configuration is project-based**: Unit, integration, e2e, and live
  test configuration now share one project-aware Vitest setup instead of
  separate config files.
- **Browser credential handling is narrower**: Browser form fills now route
  through SecretRef injection gates rather than exposing credential material to
  the model or broad browser action context.
- **A2A delegation bearer auth**: Outbound A2A uses signed delegation JWTs as
  the HTTP bearer credential. `bearerTokenRef` remains a required explicit
  opt-in gate for non-loopback peer URLs, but its secret value is not sent on
  the wire.
- **NPM supply-chain controls are stricter**: Workspace install and release
  flows now enforce newer npm behavior, harden CI setup, and keep package-lock
  metadata aligned with the release pipeline.

### Fixed

- **A2A delegation revocation cleanup**: Expired delegation-token revocation
  records are pruned when new revocations are written, preventing stale
  short-lived token revocations from accumulating indefinitely.
- **Skill blocking is visible**: Blocked skills are surfaced instead of being
  hidden behind silent resolution failures.
- **Media path display-prefix handling**: Host paths that merely share a
  display prefix are no longer remapped as if they were inside the sandboxed
  media root.
- **Context ring source accuracy**: The web chat context ring reads usage from
  the correct source after session and UI routing changes.
- **Auxiliary model token limits**: Auxiliary provider calls honor configured
  max-token limits.
- **Console IME composition safety**: Chat composer key handling ignores IME
  composition events so slash/submit shortcuts do not interrupt text entry.
- **Release publish compatibility**: Release workflows invoke npm 11 on Node
  22 so npm package promotion uses the expected toolchain.

## [0.16.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.16.0) - 2026-05-07

### Added

- **macOS desktop wrapper**: Source builds can run `npm run desktop` for a
  native Electron shell around the existing `/chat` experience, with menu
  access to `/admin`, automatic local-gateway startup, packaged runtime
  preparation, and DMG build scripts.
- **Browser provider substrate**: Browser automation can run through a local
  persistent Playwright profile or Browser Use Cloud CDP sessions. Browser Use
  Cloud reads `BROWSER_USE_API_KEY` from the encrypted secret store, records
  usage/audit events, rejects unsafe local profile hints, and reports setup
  problems through `hybridclaw doctor browser-use`.
- **Cloudflare Tunnel provider**: Local gateways can use
  `deployment.tunnel.provider=cloudflare` with `CLOUDFLARE_TUNNEL_TOKEN` or
  certificate credentials from encrypted runtime secrets, plus a dedicated
  setup guide and admin tunnel status.
- **A2A outbound delivery**: Agent-to-agent envelopes can be delivered through
  JSON-RPC Agent Card peers or signed webhook peers with an outbox processor,
  retry/backoff, audit events, secret-backed bearer tokens, and operator
  escalation when delivery cannot continue safely.
- **A2A webhook inbound endpoint**: Gateways accept signed envelopes from
  trusted non-A2A peers at `POST /a2a/webhook/:peerId` with HMAC-SHA256
  verification, replay-window enforcement, per-peer SecretRef-backed shared
  secrets, sender/recipient validation against local agents, configurable
  per-peer rate limiting (default 60/min → 429), and structured audit events
  for every inbound POST.
- **Monthly invoice harvester skill**: The bundled
  `download-platform-invoices` skill collects official SaaS invoice PDFs and
  normalized records across Stripe, Google Ads, AWS, Azure, GCP, browser-driven
  SaaS portals, and DATEV Unternehmen Online handoff flows.
- **Warehouse SQL skill**: The bundled `warehouse-sql` skill reviews and runs
  read-only natural-language SQL against cached warehouse schemas, with a
  deterministic SQLite eval fixture and optional connector-backed execution for
  production warehouses.
- **Google OAuth secret routes**: `hybridclaw secret route ...` and
  `/secret route ...` can map URL prefixes to stored secrets or short-lived
  Google OAuth access tokens for direct `http_request` calls such as Google Ads
  API access.
- **Interactive escalation handoff**: Runtime middleware can pause for
  operator-facing escalation, collect resumable interaction context, and expose
  browser controls for continuing or resolving pending approvals.
- **AI-generated session titles**: `auxiliaryModels.session_title` can use an
  auxiliary model to title recent sessions from the first user message while
  preserving the local preview fallback when disabled.
- **Canonical identity discovery**: User and agent identities now have shared
  parsers, local instance-id allocation, and DNS-style TXT discovery records
  that map canonical identities to peer URLs and public keys for federation.
- **Per-agent liveness surface**: Gateway status now includes agent liveness
  metadata for admin and health surfaces.
- **Workflow definition schema**: YAML workflow definitions can declare
  agent-owned steps, transitions, and `stakes_threshold` escalation hints with
  validation coverage.
- **Classifier middleware contract**: Agent middleware can classify, warn,
  transform, block, or escalate pre-send and post-receive content, giving
  plugins such as `brand-voice` and confidential leak checks a shared runtime
  surface.
- **Console skill ZIP overwrite control**: The admin Skills page can upload a
  skill ZIP with an explicit `--force` overwrite option while preserving the
  existing skill if the replacement copy fails.

### Changed

- **Approval policy rule pipeline**: Container approval evaluation now runs
  through a hook-fed, policy-orderable rule pipeline, preserving the existing
  trust-store layout while giving plugins pre/post tool-use visibility.
- **Provider fallback chains**: `HYBRIDAI_FALLBACK_CHAIN` can route model calls
  to alternate providers on auth and rate-limit failures, with primary-provider
  cooldowns and streaming-safe retry gates.
- **A2A retry classification is shared**: Outbound A2A delivery and transport
  error handling use common retry classifications so transient failures,
  permanent failures, and escalation paths stay consistent.
- **Web chat sessions are easier to resume**: Recent-session history has clearer
  titles/snippets, agent switching is more stable, and active-session routing is
  less prone to stale agent state after UI changes.
- **Browser tooling is stricter and more capable**: Browser tools share
  navigation/profile guards, support reusable browser login state across host
  and container runtimes, and handle download-heavy invoice flows more
  predictably.
- **TUI activity rendering is calmer**: Tool activity rows stack and de-dupe
  more cleanly, repeated activity lines are suppressed, and `Esc` stops the
  active run instead of leaving the session running in the background.
- **Secret-bearing tool calls are narrower**: Gateway-side secret injection
  resolves non-LLM credentials and Google OAuth tokens at request time instead
  of exposing long-lived credentials to agent context.
- **Provider discovery errors are clearer**: Shared discovery-error helpers and
  normalized OpenRouter fallback hints keep model selection output less noisy.
- **IMAP polling failures stay local**: Email transport timeouts are contained
  to the IMAP connection path instead of leaking into broader gateway state.
- **Release automation is stricter**: Release workflows validate promoted image
  tags, pin newer checkout/setup actions, tolerate build-cache export failures,
  and enforce the Node engine during npm installs.

### Fixed

- **Gateway transport timeout resilience**: Host/container transport timeouts no
  longer bring down the gateway; affected runs fail locally while the gateway
  stays available for subsequent work.
- **Google Ads invoice harvesting**: Google Ads invoice discovery and PDF
  downloads use the correct InvoiceService and GoogleAdsService paths,
  including accessible-customer, manager-client, and billing-setup discovery.
- **TUI stop behavior**: Pressing `Esc` reliably stops the in-flight TUI
  session run.
- **TUI tool activity duplication**: Repeated and stacked tool rows no longer
  produce noisy duplicate output.
- **OpenRouter fallback hints**: HybridAI-prefixed model hints are stripped
  before OpenRouter fallback resolution.

## [0.15.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.15.0) - 2026-04-29

### Added

- **Backup and restore CLI**: `hybridclaw backup` creates WAL-safe runtime-home
  archives and `hybridclaw backup restore` validates manifests before
  rehydrating `~/.hybridclaw` on a fresh or recovered host.
- **Brand-voice output guard**: A repo-shipped `brand-voice` plugin can flag,
  rewrite, or block off-brand final responses using configured voice rules,
  banned phrases or patterns, required phrases, and optional classifier/rewriter
  models. The bundled `brand-voice` skill helps agents draft within those rules
  before the output guard fires.
- **Production Salesforce skill**: The bundled Salesforce skill now ships a
  fuller read-only helper, metadata/query references, eval scenarios, and
  server-side secret placeholder handling for inspecting org schema and SOQL
  records without writing credentials to disk.
- **Tailscale Funnel tunnel provider and admin status**: Local deployments can
  use `deployment.tunnel.provider=tailscale`, with `TS_AUTHKEY` resolved from
  encrypted runtime secrets when needed and kept out of process arguments. The
  admin console surfaces public URL and tunnel status alongside the existing
  gateway controls.
- **Web chat model switcher**: The chat composer can switch models from the
  browser using discovered provider catalogs, provider icons, model capability
  metadata, and the same active-session routing used by local slash commands.
- **Agent org chart, team revisions, and chronological CVs**: Agent metadata
  can model role, reporting, delegation, and peer relationships; admin agent
  pages keep restorable team-structure revisions; observed skill history can
  refresh per-agent CV output.
- **Warm process pool**: Host and container runners can keep a bounded adaptive
  pool of idle runtime processes for recently active agents, reducing cold-start
  latency while respecting max-idle, startup-claim, config-change, and
  memory-pressure limits.
- **Trace judge and trace preparation**: Local eval workflows can prepare
  redacted traces and dispatch them through an auxiliary judge model for skill,
  leak, and output-quality evaluation foundations.
- **Config value inspection**: `hybridclaw config get <key>` and `/config get
  <key>` return one resolved runtime config value without dumping the full
  config file.
- **GPT-5.5 model support**: Static and Codex-discovered model catalogs include
  `gpt-5.5`, `gpt-5.5-pro`, and `openai-codex/gpt-5.5`.

### Changed

- **Gateway health is less fragile**: Gateway status and health endpoints rely
  on cached provider checks instead of blocking on live model-provider probes,
  so transient provider failures no longer make the local gateway look down.
- **Token usage recording is buffered**: Usage events are normalized,
  size-capped, and batch-flushed asynchronously to reduce hot-path overhead
  while preserving audit records.
- **Runtime secrets are scrubbed more consistently**: Host/container agent
  runtimes share sensitive environment filtering and web-search credential
  injection so Brave, Perplexity, and Tavily keys are passed only through the
  intended secret channels.
- **Trajectory capture is stricter**: Stored skill trajectories run through
  PII, secret, and confidential-info redaction, and retention can be capped
  globally or per tenant.
- **Docs are consolidated under `docs/content`**: The duplicate legacy
  `docs/development` tree was removed after the content moved into the current
  docs hierarchy.

### Fixed

- **Loopback API auth is no longer bypassed**: Local OpenAI-compatible API
  requests require `WEB_API_TOKEN` or `GATEWAY_API_TOKEN`; loopback address
  alone is not treated as authentication.
- **Local TUI and gateway token handling is safer**: Generated gateway tokens
  are persisted once with serialized creation, shared with local TUI/eval
  clients, and no longer rewritten during later config reloads.
- **Ngrok tunnel reconnects are quieter**: Reconnect errors are deduplicated by
  normalized cause, audit run ids are correlated, and tunnel health checks stay
  enabled by default.
- **HybridAI-prefixed model names resolve cleanly**: Provider prefix handling
  recognizes `hybridai/...` model ids without noisy warnings.
- **Context ring popovers render correctly**: The web chat context usage ring
  once again shows its detail popover.

## [0.14.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.14.0) - 2026-04-28

### Added

- **Signal channel**: HybridClaw can connect to Signal through a
  `signal-cli` compatible daemon, with private-by-default DM and group
  policies, outbound chunk pacing, reconnect handling, admin QR linking, and a
  full setup guide.
- **Confidential-info filter and audit leak scanner**: Operators can define
  NDA-class client, project, person, keyword, and regex rules in
  `.confidential.yml`; prompts are redacted before model calls, responses are
  rehydrated for the user, and `hybridclaw audit scan-leaks` can inspect
  historic audit logs with severity and type filters.
- **Admin statistics and agent scoreboard**: The admin console adds
  `/admin/statistics` for session, message, token, cost, and channel trends,
  plus `/admin/agent-scoreboard` for per-agent skill scores, best skills,
  reliability, timing, and CV links.
- **Live context usage controls**: Web chat shows a live context-usage ring,
  local sessions support `/context`, and compaction headroom is visible before
  long-running chats hit the model window.
- **Packaged skill lifecycle**: Production skills can declare manifests with
  package id, version, capabilities, required credentials, and supported
  channels. Operators can install, upgrade, uninstall, list revisions, and roll
  back managed skills with audited snapshots.
- **Skill autonomy and stakes policy foundations**: `skills.autonomy` records
  per-agent skill autonomy levels, the container approval policy can classify
  high-stakes actions, and conditional skill availability can be routed through
  the generalized policy engine.
- **Deployment config and ngrok tunnel provider**: Runtime config now declares
  local or cloud deployment mode, public URLs, tunnel provider intent, and a
  built-in ngrok tunnel provider backed by the encrypted `NGROK_AUTHTOKEN`
  secret.
- **Nix and Homebrew packaging groundwork**: The repo ships a multi-arch Nix
  flake, NixOS service module, contributor dev shell, packaging notes, and a
  preview Homebrew formula for future tap publication.
- **Model metadata, pricing, and monthly usage rollups**: `/model info`,
  `/usage`, and the admin Models page surface discovered context windows,
  output limits, capabilities, pricing, and monthly per-model spend when
  providers expose that metadata.
- **Headful browser control**: Browser tools can run a visible Chrome session
  when a user explicitly asks for headed/headful control, while shared browser
  login profiles stay reusable for automation.
- **Agent-to-agent and trajectory persistence foundations**: The runtime can
  persist A2A envelopes and opt-in redacted skill-run trajectories, creating
  the data trail needed for multi-agent handoffs, skill evaluation, and future
  workflow tuning.

### Changed

- **Browser chat is more operational**: Chat navigation is session-id driven,
  recent sessions keep richer snippets, the composer can switch agents, slash
  result streams render correctly, and context-ring data is shared with the
  `/context` command.
- **Agent terminology and profile data are consistent**: The UI and internal
  persistence moved from coworker compatibility naming to agent naming, while
  agent configs gained owner, role, and CV fields.
- **Model and provider status is discovery-led**: Provider catalogs cache
  runtime discovery, merge pinned entries with discovered models, remove stale
  static pricing assumptions, and keep status/model-info output focused on the
  active model.
- **Approval and policy evaluation is more explicit**: Approval tiers can be
  influenced by autonomy level and stakes classification, invalid policy
  regexes and thresholds warn early, and unsafe realpath inspection during
  approval classification is avoided.
- **Local diagnostics are more precise**: Gateway debug startup flags can
  capture raw model responses and last prompts for local troubleshooting, and
  `doctor` resource hygiene can reclaim stale gateway artifacts more safely.
- **TUI and status reporting are quieter and more useful**: Proactive polling
  runs less often, streamed TUI responses preserve visible text, transient tool
  lines truncate cleanly, and status output includes tokens-per-second and
  time-to-first-token aware metrics.

### Fixed

- **Web fetch is guarded against SSRF**: Plain HTTP retrieval now enforces
  private-network protections more consistently before escalating to browser
  tools.
- **Headful browser launches require system Chrome**: Visible browser control
  refuses unstable headed macOS fallback launches and reports the required
  Chrome executable setup instead.
- **Voice turns survive relay reconnects**: Twilio voice relay reconnects no
  longer lose the active turn state while the gateway is handling a call.
- **Chat history and streaming edge cases are closed**: Result-only slash
  streams render, tool-call sentinels are stripped before storage, regenerated
  replies include tools used, context rings stay visible, and `/chat.html`
  redirects preserve query strings.
- **Skill lifecycle and manifest handling are stricter**: Managed skill
  installs require installed status records, validate snapshot entries, cap
  restored file modes, preserve unknown deployment tunnel providers, and reject
  upgrades for uninstalled packages.
- **Channel runtimes shut down more predictably**: WhatsApp and voice shutdown
  paths cancel stale work, Signal delivery validates daemon/account state, and
  channel send tools remain scoped to active transports.

## [0.13.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.13.1) - 2026-04-24

### Added

- **Delegation runtime reporting**: Delegated agent runs now persist their own
  request logs, audit tool events, model usage, token counts, and artifacts.
  `/status` rolls first-level delegate usage into the session summary when a
  dedicated delegate model is configured.
- **Dedicated proactive delegate model**: Added
  `proactive.delegation.model`, allowing operators to run delegated tasks on a
  different model from the parent orchestration turn.
- **Live delegate progress in the TUI**: Delegate batches now stream status
  blocks, child tool progress, token totals, and synthesized final-answer
  deltas into local TUI sessions without interrupting the active prompt.
- **Shared gateway command parsing helpers**: Added common parsing utilities
  for command ids, lower-case subcommands, and integer arguments across
  policy, concierge, skill, session, usage, export, audit, and schedule
  commands.

### Changed

- **Delegation prompts and approvals are clearer**: Delegation metadata moves
  into the child user prompt, subagents get more explicit tool-use guidance,
  duplicate delegate task titles are tracked independently, and `delegate` is
  classified as green because child tool calls are approved separately.
- **TUI activity rendering is more stable**: Running tools pulse in place,
  completed tools switch to a green checkmark, streamed text row counts are
  tracked incrementally, and delegate tool calls suppress partial parent text
  until delegate output is ready.
- **Console chat navigation is easier to reach**: The chat sidebar collapses
  to an icon rail on desktop, exposes a mobile topbar trigger, and respects
  reduced-motion preferences.
- **Encrypted web-search credentials feed runtimes consistently**: Brave,
  Perplexity, and Tavily API keys are resolved through the runtime secret store
  and injected into host/container agent runtimes from the active encrypted
  credentials, with environment variables used as fallback.
- **Liquid/LFM local model tool prompts are more compatible**: Local
  OpenAI-compatible Liquid/LFM requests include a compact tool list in the
  system prompt while preserving normal tool-choice request fields.

### Fixed

- **WhatsApp shutdown no longer waits on stale inbound batches**: Runtime
  shutdown cancels debounced WhatsApp batches, aborts in-flight handlers,
  stops typing indicators, and avoids starting new typing state after shutdown
  begins.
- **Console audit inspection stays visible while browsing events**: The audit
  detail panel remains sticky as the event list scrolls.
- **Whitespace-padded command arguments normalize consistently**: Gateway
  command handlers now trim ids and lower-case subcommands through shared
  helpers before dispatching.

## [0.13.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.13.0) - 2026-04-22

### Added

- **Direct Anthropic provider**: Added first-class `anthropic/...` model
  routing with `hybridclaw auth login anthropic`, direct Messages API support,
  optional official `claude -p` transport in host sandbox mode, runtime model
  discovery, doctor/onboarding coverage, and container-side Anthropic provider
  execution.
- **JSON agent configuration command**: Added `hybridclaw agent config` for
  platform-generated agent JSON payloads. The command can upsert agent
  metadata, write bootstrap markdown files, optionally activate the agent, and
  import `imageAsset` URLs or local files into the agent workspace.
- **Bundled `gog` Google Workspace skill**: Added API-backed Gmail, Google
  Calendar, Drive, Contacts, Sheets, and Docs workflows through the `gog` CLI,
  including the Homebrew install helper and Google OAuth setup via
  `hybridclaw auth login google`. HybridClaw stores the OAuth client secret
  and refresh token in encrypted runtime secrets, mints short-lived access
  tokens on the host, and injects only `GOG_ACCESS_TOKEN` plus `GOG_ACCOUNT`
  into the agent runtime.
- **Bundled `gws` Google Workspace skill**: Added a Google Workspace CLI skill
  with progressive disclosure, auth preflight, and focused reference material
  for Calendar, Gmail, Drive, Docs, Sheets, and common workflows.
- **Bundled `gh-issues` skill**: Added a HybridClaw-native GitHub issue queue
  workflow that can fetch live issue lists, filter batches, confirm selected
  issues, deduplicate issue-fix branches, delegate focused PRs, watch queues,
  and revisit review feedback on open issue-fix PRs.
- **Bundled `excalidraw` skill**: Added editable `.excalidraw` diagram
  creation and revision guidance with reference material for colors, dark
  mode, examples, and an upload helper.
- **Small-business workflow tutorials**: Added a top-level Tutorials section
  covering practical owner, GTM, marketing, sales, DevRel, content, webinar,
  invoicing, and release-launch workflows.
- **Roman personality option**: Added a bundled Roman personality profile.
- **Console view switch and chat route refresh**: Added a shared view switch,
  larger admin brand treatment, collapsible desktop navigation, and a refreshed
  top-level `/chat` SPA route.
- **Release image promotion action**: Added a dedicated GitHub Action for
  release image promotion and tightened release-image workflow caching.

### Changed

- **Anthropic provider handling is production-routed**: Anthropic auth status,
  provider probing, model discovery, task routing, stream parsing, timeout
  behavior, Claude CLI credential lookup, and credential environment handling
  now use provider-specific code paths instead of OpenAI-compatible fallbacks.
- **Google Workspace skill routing prefers `gog` for API access**: The
  browser-oriented `google-workspace` skill now defers to the bundled `gog`
  skill when API-backed Gmail, Calendar, Drive, Contacts, Sheets, or Docs
  access is available.
- **Browser chat is the primary local web surface**: The gateway root routes to
  chat, `/chat` is mounted as a top-level console SPA route, the standalone
  chat view owns its viewport, and server-rendered pages use document
  navigation where appropriate.
- **Chat composer and message actions were refined**: Assistant message actions
  are always visible, regenerate precedes copy, the composer uses a two-row
  layout and the full main-column width, active sessions use accent text, and
  the new-conversation/send controls use lighter chrome.
- **Channel runtime lifecycle code is shared**: Built-in channel transports now
  use a shared runtime factory for common lifecycle handling, with explicit
  opt-outs where a transport needs custom behavior.
- **Provider discovery is more consistent**: Discovery caches and lookup
  aliases are shared across providers, HybridAI model alias lookup is indexed,
  provider integer parsing is centralized, and discovery refresh failures are
  logged consistently.
- **Prompt and tool summaries are cleaner**: Message-tool advertising is scoped
  to active channels, and prompt hook output avoids redundant comment noise.

### Fixed

- **Gateway restarts no longer hang during shutdown**: The gateway shutdown
  path now drains pending credential-save work in order, avoiding a restart
  hang during WhatsApp shutdown.
- **Honcho memory prefetch races are closed**: Prompt-context assembly waits
  for in-flight Honcho prefetch work before reading memory context.
- **Inactive channel send tools no longer leak into prompts**: The runtime only
  advertises message-send tools for channels that are active in the current
  configuration.
- **OpenRouter free-model lookups normalize correctly**: OpenRouter discovery
  handles free model lookup aliases consistently.
- **Slack runtime sends are guarded more tightly**: Slack send handling now
  validates runtime state before attempting delivery.
- **Agent avatars load behind web auth**: Chat agent avatars are fetched with
  authenticated requests and eagerly loaded when chat state initializes.
- **Chat replay restores request context from history**: Regenerating from a
  historic assistant message hydrates the stored replay request before
  resubmitting.
- **Collapsed sidebars keep the expected width**: The collapsed console rail
  shrinks to icon width and exposes nav tooltips instead of leaving excess
  sidebar space.
- **Google Workspace replies preserve user-visible addresses**: Assistant
  replies and streamed chat text no longer redact ordinary email addresses
  before they reach the user. Redaction still applies to audit, logging,
  approval/control previews, and observability paths.
- **HybridAI streaming avoids duplicate assistant text**: The HybridAI stream
  adapter now handles chunks that include both cumulative `message.content` and
  incremental `delta.content` without emitting the same text twice.

## [0.12.11](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.11)

### Added

- **Ephemeral `/btw` side-question command**: Added `/btw <question>` across
  local and Discord slash-command surfaces. It answers side questions from
  recent conversation context with a tool-less model call, without persisting
  the side exchange to session history.
- **Concurrent `/btw` threads in browser chat**: The built-in `/chat` surface
  accepts `/btw ...` while a primary run is active and renders those replies in
  a distinct side-thread presentation.
- **Bash tool state can persist between calls**: Added persistent bash state
  support so bash tool calls can preserve
  working directory, exported environment variables, and aliases for the active
  session by default, plus `container.persistBashState` and a matching
  `/admin/config` toggle (`Persistent bash state`) to disable this behavior
  when stateless shell calls are preferred.

### Fixed

- **Expected transport outages stay local and less noisy**: Discord, Email
  IMAP, and WhatsApp transport handlers now classify expected transient
  transport failures, keep reconnect loops local, and rate-limit repetitive
  outage logs.
- **Cloud artifact path remapping remains stable across workspace roots**:
  Artifact remapping now preserves host-resolved workspace paths when runtime
  and display roots differ, keeping generated files downloadable and attachable
  in cloud-backed sessions.
- **Remote skill import guardrails close unsafe/over-budget paths**: GitHub
  and skill-hub imports now enforce shared file-count/byte budgets during
  streaming downloads and consistently reject unsafe relative paths.

## [0.12.10](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.10)

### Added

- **Web chat conversation search**: The built-in `/chat` sidebar can now search
  recent sessions by title and show contextual match snippets, making it much
  easier to jump back into older browser conversations without paging through
  the default recent list.

### Changed

- **Bundled PDF creation handles longer documents cleanly**:
  `skills/pdf/scripts/create_pdf.mjs` now wraps long lines, respects explicit
  `\n` line breaks, and adds pages automatically when content exceeds the
  first page. The bundled PDF skill guidance and office-skills docs now call
  out the improved layout behavior.

### Fixed

- **Browser chat stays keyboard-ready between turns**: Both the built-in web
  chat and the console chat now restore focus to the composer after streamed
  replies finish, so back-to-back prompts no longer require clicking back into
  the input field.
- **Artifact downloads survive custom workspace display roots**: Container
  output artifacts are remapped against the active workspace path even when the
  runtime exposes a different display root such as `/app`, keeping generated
  files downloadable and attachable from chat surfaces.

## [0.12.9](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.9)

### Added

- **HybridAI skills eval suite**: Added `hybridclaw eval hybridai-skills
  [setup|list|run|results]` plus local `/eval hybridai-skills ...` flows that
  harvest the "Try it yourself" prompts from the bundled skills guides into a
  fixture set and grade which documented skill actually fired from the model's
  tool trace. It also includes `--explicit` for
  forced `/<skill> ...` invocation, richer result traces with observed skill,
  artifact presence, and counted tool-call totals, and fresh-agent cleanup so
  temporary eval workspaces, sessions, and audit trails do not accumulate after
  grading.

### Changed

- **`/admin/gateway` now reloads config instead of restarting the runtime**:
  The browser action now uses `Reload Gateway`, which refreshes runtime config
  and secrets through the admin API without tearing down the enclosing
  workspace container. Local/manual `hybridclaw gateway restart` stays
  available when a full restart is still required.

### Fixed

- **Unattended eval runs no longer stop on tool approvals**: Eval-profiled
  loopback requests now auto-approve tools end to end, expose execution-session
  and artifact-count response headers for correlation, and let detached local
  eval runs finish without manual approval interruptions.
- **Agent image builds are quieter in CI**: The container Dockerfile now sets
  `DEBIAN_FRONTEND=noninteractive` for the apt-based image layers and
  Playwright's `install-deps chromium` step, eliminating repeated `debconf`
  frontend fallback warnings during release and snapshot builds without
  changing the installed package set or runtime behavior.

## [0.12.8](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.8)

### Changed

- **`hybridclaw update` can restart the gateway automatically**: After a
  successful global npm upgrade, HybridClaw now attempts to restart a running
  local gateway with its recorded launch command and flags. If no running
  gateway is found, or the recorded process cannot be replayed or signalled,
  the CLI falls back to manual `hybridclaw gateway restart` instructions.
- **Container status is more informative**: `hybridclaw gateway status` and
  `!claw status` now include the configured container image name plus the
  resolved image version and short image id when sandbox mode is `container`.
- **Release-built agent images carry version metadata**: `npm run
  build:container` now passes the container package version into the image's
  OCI labels so runtime status output can report the actual image version when
  available.
- **Bundled deliverable guidance now prefers workspace-relative outputs**:
  Built-in prompt hooks and the PDF skill now reserve `/tmp` for scratch files
  and direct final PDFs, reports, and similar user-visible outputs into the
  workspace so they persist and can be attached.

### Fixed

- **Source-checkout Docker workspaces bootstrap `node_modules` correctly**:
  Container launches now pre-stage or repair the workspace `node_modules`
  symlink to `/app/node_modules`, so bundled JS skills can import repo-managed
  dependencies reliably inside Docker even when a stale host symlink already
  exists.
- **Default agent image release and pull flow no longer depends on GHCR**:
  The packaged runtime now pulls the default `hybridclaw-agent` image from
  Docker Hub only, and the release workflow stops publishing the private GHCR
  agent image or advertising a dead fallback path.
- **Ordered-list rendering is restored across chat and docs surfaces**: Web
  chat, docs pages, and console markdown rendering now preserve ordered-list
  numbering across intervening bullets, support nested list indentation, and
  handle LLM-emitted `**1. Heading**` list items correctly.

## [0.12.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.7)

### Added

- **Nine new external API providers**: Google Gemini (`gemini/`), DeepSeek
  (`deepseek/`), xAI / Grok (`xai/`), Z.AI / GLM (`zai/`), Kimi / Moonshot
  (`kimi/`), MiniMax (`minimax/`), DashScope / Qwen (`dashscope/`), Xiaomi
  MiMo (`xiaomi/`), and Kilo Code (`kilo/`). Each provider supports
  `auth login`, `auth status`, and `auth logout` with `--api-key`,
  `--base-url`, `--model`, and `--no-default` flags, plus full runtime config
  enablement and model-prefix routing.
- **Runtime model discovery for OpenAI-compat remote providers**: The nine
  providers above now auto-discover their current model lineups at runtime
  via `GET <baseUrl>/models` and surface them through `/model list <provider>`
  alongside any user-pinned entries in `<provider>.models`. Discovered models
  are cached for one hour, deduplicated with pinned entries, and silently
  fall back to the configured list if the provider's `/v1/models` endpoint is
  unreachable, absent (404), or otherwise errors.
- **ByteRover memory plugin**: New bundled `byterover-memory` external memory
  provider that injects prompt-time recall through `brv query`, exposes
  `brv_query` / `brv_curate` / `brv_status` model tools, and curates
  completed turns, native memory writes, and pre-compaction summaries into
  ByteRover's Context Tree. Works offline by default with optional cloud sync.
- **Mem0 memory plugin**: New bundled `mem0-memory` external memory provider
  that layers Mem0 profile and search recall on top of built-in memory,
  exposes `mem0_profile` / `mem0_search` / `mem0_conclude` tools and a local
  `/mem0 ...` command surface, mirrors completed turns and explicit native
  memory writes into Mem0, prefetches profile context on `session_start`, and
  curates compaction snapshots before older turns are archived.
- **Skill availability controls**: Added `hybridclaw skill enable <name>
  [--channel <kind>]`, `hybridclaw skill disable <name> [--channel <kind>]`,
  interactive TUI `/skill config` toggles, and matching gateway slash-command
  support for enabling or disabling skills globally or per channel.
- **OpenTelemetry distributed tracing**: The gateway can now emit spans for
  message handling, agent runs, host/container execution, and skill loading to
  OTLP collectors when `OTEL_ENABLED=true` or
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set, with `traceId` / `spanId` correlation
  injected into structured logs.
- **Memory plugin and skills docs expansion**: Added a memory-plugin
  comparison guide, per-category bundled-skills guides, and richer browser
  docs prompt blocks with copy buttons and styled callouts.

### Changed

- **Model and provider surfaces now share one registry**: `/model list`,
  `/model info`, provider status output, and `/admin/models` now use the same
  data-driven provider catalog, show model counts consistently, and sort
  enabled or reachable providers first in the admin console.
- **Fresh installs default HybridAI to `gpt-5.4-mini`**: New runtime homes now
  seed `hybridai.defaultModel` from the shared `DEFAULT_HYBRIDAI_MODEL`
  constant so onboarding, migration, and fresh-install defaults stay aligned.
- **Kilo Code base URL migrated to `https://api.kilo.ai/api/gateway`**: The
  retired `api.kilocode.ai` host now serves a marketing site, so the default
  Kilo Code base URL has been updated across `config.ts`, the runtime config
  defaults, the `auth login kilo` normalizer (suffix `/api/gateway`), and
  `config.example.json`. Persisted runtime configs still pointing at
  `https://api.kilocode.ai/v1` are silently migrated to the new URL on load
  so existing installations self-heal.
- **Codex model catalog handling is more resilient**: HybridClaw now pins the
  `client_version` needed for the full upstream Codex catalog and ships static
  supplemental entries for UI-known Codex variants when the upstream list is
  temporarily incomplete.
- **Renamed `HybridAIRequestError` → `ProviderRequestError`**: The error class
  wraps failures from every OpenAI-compat provider (HybridAI, OpenRouter,
  Mistral, Kilo Code, local Ollama, etc.), so the HybridAI-specific name was
  misleading. The error-message prefix now reads `Provider API error <status>`
  instead of `HybridAI API error <status>`. `HybridAIRequestError` is kept as
  a deprecated alias for backward compatibility; new code should import
  `ProviderRequestError` directly.
- **Simpler `formatModelForDisplay` rule**: Models that already carry a
  provider prefix (`kilo/...`, `gemini/...`, etc.) no longer incorrectly pick
  up a leading `hybridai/`. The function now treats any slash-containing
  non-`hybridai/` model as already-namespaced, removing the fragile
  `NON_HYBRID_PROVIDER_PREFIXES` whitelist dependency for this path.
- **TUI reply metadata is clearer**: The usage footer now shows the active
  skill name alongside tools and plugins when a response was driven by a
  skill.
- **Plugin dependency checks are quieter**: `plugin install` and
  `plugin check` now treat global binaries as satisfying declared
  dependencies, skipping unnecessary npm or pip installs and approval prompts
  when the required executable is already on `PATH`.
- **Memory plugin docs standardized**: All six memory-plugin doc pages now follow
  the same structure: Prerequisites, HybridClaw Setup, Config, Commands,
  Example Prompts & Use Cases, Tips & Tricks, and Troubleshooting. Added
  external links, local vs cloud options, and researched tips for each.
- **Browser docs prompt UX expanded**: The docs shell now groups tips and
  multi-step prompts into styled callouts, adds copy buttons for try-it
  blocks, and publishes bundled-skill pages grouped by category.

### Fixed

- **Bundled ESM skill scripts resolve repo-managed dependencies in the
  sandbox**: Source-checkout container runs now symlink the workspace
  `node_modules` directory into the agent workspace so bundled skill scripts
  can import repo dependencies consistently inside Docker.
- **`/auth status` suggestions list every supported provider**: Slash-command
  provider completion and status suggestions now include the full provider set
  instead of omitting newer backends.
- **Mem0 sync no longer sends unsupported `app_id` fields**: Stored-turn
  mirroring and later recall now work against Mem0's accepted write shape.
- **Dream consolidation works for cloud sessions**: `/dream` memory
  consolidation now runs correctly when the session is backed by cloud state.
- **Fresh-install model migration tracks the shared default constant**:
  Migration logic now respects `DEFAULT_HYBRIDAI_MODEL` instead of relying on
  a stale sentinel when deciding whether a runtime home is still on the
  original default model.
- **Browser docs renderer edge cases**: Separate callout blocks no longer
  merge together, copy actions strip leading numbering more reliably, and the
  docs copy icon renders and positions consistently across browsers.

## [0.12.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.6)

### Added

- **Twilio voice channel**: Added a built-in Twilio ConversationRelay phone
  channel with inbound webhook handling, outbound `hybridclaw gateway voice
  call <number>` support, admin-console setup, and a dedicated setup and
  troubleshooting guide.
- **Salesforce skill**: New bundled skill for enterprise CRM integration with
  OAuth token binding, a dedicated `secret` CLI surface for credential
  management, and hardened field-level configuration.
- **Local skill import**: `skill import` now accepts local filesystem
  directories and `.zip` archives as sources, with persistent import-source
  markers so locally-imported skills retain personal trust across restarts.
- **Admin approvals policy console**: New `/admin/approvals` interface for
  viewing and managing approval policies from the browser.
- **Console chat UI**: Migrated the legacy standalone chat UI into the console
  React app with unified channels selection and improved upstream error
  handling.
- **Doctor resource hygiene**: `hybridclaw doctor` now includes a resource
  hygiene maintenance pass that detects and cleans stale gateway artifacts,
  with cached DB snapshots and disk-state diffing for efficient checks.
- **Fetch Email-Config button**: The admin email channel editor includes a
  one-click button to fetch and validate HybridAI mailbox credentials.
- **XLSX skill creation script**: Bundled creation script prevents silent
  generation failures when the xlsx skill produces spreadsheet output.
- **ToggleGroup component**: New `ToggleGroup` / `ToggleGroupItem` UI
  primitive used across the admin console for binary-toggle controls.
- **Provider health panel**: Inline login action and inactive-provider
  collapse in the admin console for quicker provider triage.

### Changed

- **Per-channel instructions in `/admin/channels`**: The admin console now
  lets operators edit transport-specific prompt guidance, and runtime config
  exposes the same values under `channelInstructions.*` so channels such as
  voice can enforce spoken-output rules without editing prompt files directly.
- **OAuth token domain binding**: Bearer tokens are now bound to their OAuth
  issuer domain to prevent cross-domain exfiltration, and the gateway proxy
  auto-captures tokens using config constants instead of raw environment
  variables.
- **Secret CLI simplification**: Removed the `[--raw]` option from
  `secret status` and `secret set`, streamlining the operator-facing surface.
- **CI pipeline split**: Unit tests now run as parallel lint and test jobs
  with a shared `setup-node-workspace` composite action and PR-level
  concurrency groups that cancel stale runs.
- **Security scanner hints**: Block messages now include actionable override
  hints so operators understand how to respond to policy violations.
- **DRY provider utilities**: Refactored model-matching and `agentId`
  normalization into shared provider utilities with prefix-aware matching.

### Fixed

- **Voice approval and relay handling**: Spoken approval replies normalize more
  reliably, voice turns skip the usual yellow implicit wait, and the Twilio
  relay path handles disconnect, interrupt, and runtime-unavailable cases more
  cleanly instead of dropping into noisier failure states.
- **Memory-flush pool slot leak**: Host processes spawned during memory-flush
  no longer leak worker pool slots, and empty sessions are cleaned up
  automatically.
- **Stream terminated retry**: Terminated stream errors are now retried
  correctly, preserving PDF creation workflows across transport retries.
- **Skill scanning and promotion**: Runtime-created skills in agent workspace
  directories now appear in `/skill list` and are promoted to the managed
  directory on save.
- **Teams webhook resilience**: Missing Teams credentials on incoming webhook
  requests are handled gracefully instead of crashing the handler.
- **AuthProvider callback stability**: Stabilized React `AuthProvider`
  callbacks with memoized context values to prevent unnecessary re-renders.
- **Upstream error mapping**: Nested HybridAI error payloads are unwrapped
  and mapped to `502` responses to avoid gateway auth confusion, with
  `no-store` cache headers on error responses.
- **Skip-skill-scan persistence**: The `--skip-skill-scan` CLI decision is
  now persisted so the runtime guard honors it across restarts.

## [0.12.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.5)

### Added

- **Admin agent file editor**: The admin console now includes `/admin/agents`
  for editing each registered agent's allowlisted workspace bootstrap markdown
  files, with saved revision history and restore controls.

### Changed

- **Local TUI approval workflow**: Pending approvals in `hybridclaw tui` open a
  keyboard-driven picker with `Up`/`Down` navigation, `Enter` confirmation,
  number-key quick select, `Esc` to skip, and a text fallback for
  non-interactive terminals.
- **Admin destructive-action confirmations**: Browser-based operator flows now
  use explicit confirmation dialogs for destructive actions so restarts,
  deletes, and similar changes require a deliberate confirm step.

### Fixed

- **TUI approval replay handling**: Replayed or restated approval prompts reuse
  cached approval details more reliably, and web `/approve` flows preserve
  pending-approval metadata so follow-up approvals reopen the same picker
  instead of dropping back to raw text.
- **TUI exit summaries**: Exit output either shows the remote usage/tool/file
  totals for the session or an explicit unavailable summary, and gateway
  history breakdowns resolve canonical TUI session ids consistently for
  tool/file counts.
- **Invalid runtime-config recovery**: Interactive onboarding can restore the
  last known-good saved config snapshot, or roll back to the newest saved
  revision, when `config.json` becomes invalid JSON instead of leaving setup
  stuck on in-memory defaults.
- **Transport retry backoff**: Retry-aware channel transports honor
  service-provided `Retry-After` delays and reject invalid retry values early
  instead of silently retrying with bad timing.
- **Email first-sync cursor handling**: The built-in email transport seeds a
  missing mailbox cursor from the current mailbox head so old inbox mail is not
  replayed as new traffic on first startup, while later restarts still deliver
  mail that arrived while the gateway was offline.
- **WhatsApp startup reliability**: The built-in WhatsApp transport disables
  Baileys init queries that can trigger intermittent `400`/`bad-request`
  failures during startup and pairing.

## [0.12.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.4)

### Added

- **Slack channel transport**: Added a built-in Slack Socket Mode transport
  with `hybridclaw auth login slack`, DM and channel policy controls,
  thread-aware session routing, file/media handling, approval buttons, and a
  dedicated setup guide for operator rollout.
- **Immediate one-shot scheduler jobs**: Added config-backed `one_shot` jobs
  that run immediately, retry up to `maxRetries`, preserve review state, and
  surface richer delivery output across the gateway and admin scheduler UI.

### Changed

- **Admin console dialog and toast UX**: Replaced inline banners with
  accessible dialog/toast primitives, tightened scheduler and jobs feedback
  flows, and refined the mobile topbar/sidebar interaction.
- **Per-agent skill filtering**: Agent `skills` settings narrow the
  globally enabled skill set, while omitting `skills` keeps the existing
  global scope for backward compatibility.
- **Approval presentation across channels**: Gateway approval copy and channel
  actions render more consistently across Discord, Slack, and
  gateway-managed approval surfaces.

## [0.12.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.3)

### Added

- **Telegram Bot API transport**: Added a built-in Telegram channel with
  BotFather token setup, DM/group policy controls, admin Channels support,
  managed `TELEGRAM_BOT_TOKEN` storage, inbound media handling, and canonical
  outbound `telegram:<chatId>` send targets.
- **Built-in memory inspection command**: Added local `/memory inspect
  [sessionId]`, `/memory query <query>`, and `hybridclaw gateway memory inspect
  [sessionId]` diagnostics to show `MEMORY.md`, today's daily note, recent raw
  history, `session_summary`, recent semantic-memory rows, canonical
  cross-session recall state, and the exact prompt-memory block the current
  session would attach for a query.
- **Admin email mailbox surfaces**: Added admin-console and gateway support for
  browsing the configured built-in email mailbox, listing folders and message
  metadata, and composing or replying from the operator UI without leaving the
  HybridClaw runtime.
- **Native LOCOMO eval workflow**: Added managed `hybridclaw eval locomo ...`
  and local `/eval locomo ...` flows with official dataset setup, QA and
  retrieval modes, detached run logs, and retrieval sweeps across backend,
  rerank, tokenizer, and embedding settings.
- **Bundled GBrain plugin**: Added the bundled `gbrain` plugin so HybridClaw
  can query an external GBrain knowledge brain for prompt-time recall, expose
  discovered `gbrain_*` tools, and provide `/gbrain ...` passthrough operations
  from local sessions.
- **Bundled manim-video skill**: Added a repo-shipped `manim-video` skill with
  setup helpers, reference packs, and render guidance for scripted explainer
  videos and animation workflows.

### Changed

- **Model catalog and provider routing**: `/model list` plus selector surfaces
  now use provider-scoped model catalogs for Codex, OpenRouter, Mistral, and
  Hugging Face, Codex models use explicit `openai-codex/...` ids, and status
  output carries discovered model metadata more consistently.
- **Admin console navigation and channel UX**: The embedded console now uses a
  structured sidebar taxonomy, a clearer channel catalog, richer channel/email
  surfaces, and refreshed icons/layout so operators can reach models, channels,
  plugins, tools, and gateway state from one navigation frame.
- **Shared inbound media cache**: Email, Telegram, WhatsApp, and Microsoft
  Teams now stage locally downloaded inbound media under the shared
  `uploaded-media-cache` runtime directory instead of per-channel temp
  folders, aligning cleanup and runtime-safe media paths across those
  transports.
- **Telegram config reload behavior**: Running gateways now restart the
  Telegram integration automatically when `telegram.*` config changes land, so
  most setup edits apply within a few seconds without a full gateway restart.

### Fixed

- **HybridAI auxiliary model prefixes**: Auxiliary-model routing now strips the
  leading provider prefix correctly so HybridAI requests do not fail when the
  configured model name already carries a provider namespace.
- **GBrain tool discovery robustness**: The bundled GBrain plugin now times out
  cleanly when `gbrain --tools-json` hangs and reports parse failures with
  stdout/stderr previews during discovery.

## [0.12.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.2)

### Added

- **Honcho memory plugin**: Added a bundled `honcho-memory` plugin so local
  HybridClaw installs can mirror conversations into Honcho, inject prompt-time
  recall and direct Honcho tools into later turns, and promote native user
  profile saves into Honcho conclusions without disabling built-in memory.
- **MemPalace memory plugin**: Added the bundled `mempalace-memory` plugin so
  local HybridClaw installs can layer MemPalace recall on top of native memory,
  expose `/mempalace ...` for manual CLI access, and auto-save turns back into
  MemPalace through hook-driven transcript mining and native-memory mirroring.
- **Plugin dependency install and health checks**: Plugin manifests can now
  declare pip, npm, and external runtime dependencies, `plugin install` /
  `plugin reinstall` can provision declared dependencies with explicit
  approval, and `plugin check` reports package, binary, env, and config health
  for local plugins.

### Changed

- **Admin console tools and gateway UX**: The `/admin/tools` catalog now only
  shows live built-in and enabled plugin tools, all admin tables support
  click-to-sort headers, the Tools view now labels usage as `Invocations`,
  and the Gateway page adds a managed restart action with clearer restart
  state handling.
- **Plugin install ergonomics**: Local plugin installs now accept bare plugin
  ids from the repo `plugins/` directory, prefer plugin-local executables after
  dependency setup, and reuse the normal local approval flow when dependency
  installers need permission to modify the plugin environment.
- **Discord concierge approvals**: Discord concierge prompts now render
  native urgency buttons, resume the pending request from button clicks,
  disable the prompt buttons after selection, and keep normal progress
  reactions visible while the resumed run executes.
- **MemPalace recall routing**: The bundled MemPalace plugin keeps HybridClaw's
  built-in memory active, falls back to CLI `wake-up` / `search` recall when no
  MemPalace MCP server is enabled, and automatically switches prompt-time
  recall over to a configured `mempalace` MCP server when one is available.

### Fixed

- **Timed reminder prompt timestamps**: Absolute `cron` reminder guidance now
  tells the model to emit offset-bearing one-shot timestamps that mirror the
  user's timezone instead of defaulting to UTC-style `Z` timestamps in the
  prompt examples.
- **Built-in email config reloads**: Gateway config changes to built-in email
  transport settings now restart the email integration automatically so SMTP /
  IMAP updates apply without a full gateway restart.
- **Provider `maxTokens` policy**: Provider-facing model requests now omit
  `maxTokens` for non-Anthropic models and always send a discovered Anthropic
  limit, falling back to `32000` when discovery metadata is unavailable.
- **Plugin dependency safety**: Manifest-provided external dependency checks no
  longer execute through a shell, and already-installed plugins now recompute
  their dependency plan from the installed directory before reinstalling
  runtime packages.

## [0.12.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.1)

### Added

- **Admin console channel operations**: Added an `/admin` Channels workspace
  with a transport catalog, browser-based editors for Discord, WhatsApp, email,
  Microsoft Teams, and iMessage, managed secret fields for channel
  credentials, and live WhatsApp pairing QR display.
- **Remote-access runbook**: Added maintainer docs for reaching `/chat`,
  `/agents`, `/admin`, and remote CLI/TUI clients through SSH tunnels or
  host-managed Tailscale while keeping the gateway bound to loopback.

### Changed

- **Explicit email thread headers**: The `message` tool/API and the
  repo-shipped `brevo-email` plugin now accept explicit `inReplyTo` and
  `references` Message-ID headers so outbound replies can attach to an existing
  external thread when needed.
- **Secret-backed email transport config**: Email setup and runtime config now
  support `email.password` as a SecretRef-backed field, and
  `hybridclaw channels email setup` keeps stored `EMAIL_PASSWORD` secrets
  referenced from config instead of falling back to plaintext.
- **Local slash-command help**: TUI and embedded web `/help` output now comes
  from the shared command registry, keeping command listings surface-aware,
  alphabetized, and aligned with slash-menu suggestions.

### Fixed

- **TUI sandbox preflight**: `hybridclaw tui` now follows the sandbox mode
  reported by a reachable gateway, avoiding unnecessary container rebuild
  checks when the running gateway is already in host mode and vice versa.
- **Secret-handling UX**: Hidden secret prompts now restore terminal state
  correctly after earlier readline prompts, and `auth status` surfaces report
  sensitive credentials as `configured` instead of printing partial tokens or
  keys.

## [0.12.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.12.0)

### Added

- **Managed local eval benchmark workflows**: Added top-level `hybridclaw eval` plus
  local `/eval` support, loopback OpenAI-compatible eval environment helpers,
  detached benchmark command launching, managed `tau2` lifecycle flows, and a
  native `terminal-bench-2.0` runner with progress updates and run logs.
- **Dream memory consolidation controls**: Added local `dream on|off|now`
  commands with nightly scheduling, startup catch-up after downtime, and
  on-demand workspace memory consolidation summaries.
- **Admin skill authoring surfaces**: Added admin-console and HTTP support for
  creating local skills from a form or uploading ZIP archives, with scanner
  checks and staged publish flow before writing into project `skills/`.
- **Brevo email plugin channel**: Added the repo-shipped `brevo-email` plugin
  for per-agent email addresses, inbound webhook parsing, outbound SMTP relay,
  address management commands, and configurable `fromName` /
  `fromAddress` overrides.
- **Knowledge-management skills**: Added bundled `llm-wiki` and
  `zettelkasten` skills for persistent wiki maintenance, linked-note capture,
  and long-lived research workflows.
- **OpenAI compatible API**: Added an OpenAI compatible API to the gateway.

### Changed

- **Skill catalog and operator UX**: Added normalized category metadata across
  bundled and community skills, grouped `skill list` output, richer TUI/admin
  skills views, and refreshed bundled-skill guidance around knowledge and
  install-helper workflows.
- **Scheduler and console review flow**: Improved the admin scheduler board so
  one-shot jobs surface full outputs and review state more reliably, while the
  embedded console handles compact mobile navigation more cleanly.

## [0.11.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.11.0)

### Added

- **OpenAI-compatible gateway API**: Added loopback-scoped `/v1/models` and
  `/v1/chat/completions` endpoints so local tools can talk to HybridClaw
  through an OpenAI-compatible surface with streaming responses and usage
  reporting.
- **Workspace approval allowlist controls**: Added a workspace-scoped approval
  allowlist plus `/approve always` handling so operators can persist trusted
  approvals more deliberately across chat, TUI, and gateway flows.
- **Dark-mode console and richer web controls**: Added console dark mode, a
  reusable dropdown component, extracted icon set, and slash-command
  suggestions in the web chat UI for faster local operator workflows.
- **Channel setup how-to documentation**: Added step-by-step channel setup
  guides for Discord, email, WhatsApp, iMessage, and Microsoft Teams in the
  maintainer docs.
- **Release publishing automation**: Added npm publish-on-release automation
  and switched trusted publishing over to npm OIDC for release workflows.

### Changed

- **Gateway lifecycle behavior**: Improved gateway start, restart, and
  container replacement flow so runtime refreshes are cleaner, container swap
  logging is less noisy, and packaged installs prefer public runtime image
  pulls.
- **Approval and web chat UX**: Tightened approval wording, aliases, and
  replay handling while improving mobile chat layout, approval interactions,
  ordered-list rendering, and keyboard accessibility in the web surfaces.
- **ClawHub and operator docs surfaces**: Added `CLAWHUB_API_BASE_URL`
  overrides for skill imports, refreshed docs and setup guidance, and aligned
  console dark-theme styling with the public documentation shell.

### Fixed

- **Gateway startup and update guidance**: Fixed startup diagnostics, provider
  auth/model guidance, and post-update restart reminders so operators get more
  accurate local recovery steps.
- **Browser and host runtime cleanup**: Fixed browser daemon shutdown handling
  and host-browser runtime availability so cleanup failures are treated as
  best-effort instead of breaking the session.
- **Runtime config and health edge cases**: Fixed config revision
  synchronization, gateway health payload regressions, favicon fallbacks, and
  skill import retries under HTTP 429/503 responses.

## [0.10.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.10.0)

### Added

- **OpenClaw and Hermes Agent migration commands**: Added
  `hybridclaw migrate openclaw` and `hybridclaw migrate hermes` to import
  compatible workspace files, agent/home config, model settings, and optional
  secrets into a target HybridClaw agent with `--dry-run`, `--overwrite`,
  `--agent`, and per-run migration reports under `~/.hybridclaw/migration/`.
- **Encrypted runtime secret store**: Runtime credentials in
  `~/.hybridclaw/credentials.json` now use per-secret AES-256-GCM encryption
  with owner-only permissions, separate master-key sourcing via
  `HYBRIDCLAW_MASTER_KEY`, `/run/secrets/hybridclaw_master_key`, or a local
  owner-only `credentials.master.key`, and automatic migration from legacy
  plaintext secret files.
- **SecretRefs and named secrets**: Selected runtime config fields can now
  resolve secret-bearing values from `env` or encrypted `store` references,
  local TUI and web sessions expose `/secret list|set|status|unset|route ...`,
  and generic named secrets can be stored without adding new top-level env
  variables.
- **Secret-backed HTTP requests**: Added the `http_request` tool plus
  gateway-side auth injection for direct API calls. Requests can use
  `bearerSecretName`, `secretHeaders`, strict `<secret:NAME>` placeholders, or
  URL-based auth rules so models can call authenticated APIs without seeing the
  plaintext credential.
- **`llama.cpp` local backend**: Added `llamacpp` as a first-class local
  provider across `auth login local`, provider discovery, reachability checks,
  model selection surfaces, doctor output, and container/runtime routing.

### Changed

- **Local-provider onboarding flow**: `hybridclaw auth login local` now accepts
  an optional model id so operators can enable LM Studio, llama.cpp, Ollama,
  or vLLM first and choose a model later, and interactive onboarding can skip
  remote-provider auth entirely when the planned setup is local-only.
- **Secret access model**: Runtime secret reads now prefer explicit environment
  overrides and otherwise resolve secrets from the encrypted store on demand
  instead of broadly mirroring decrypted values into ambient `process.env` at
  startup.
- **Secret persistence boundaries**: Reserved non-secret runtime config names
  such as `CONTAINER_IMAGE`, `CONTAINER_MEMORY`, `DISCORD_PREFIX`, `DB_PATH`,
  and related operational settings are now excluded from encrypted secret
  migration and rejected by the local `/secret` command surface.
- **Security documentation and comparison copy**: Updated the README, public
  docs, comparison tables, and runtime/internal docs to reflect encrypted
  secret storage, master-key separation, SecretRef-backed API auth injection,
  trust-first onboarding, and current runtime security principles.

### Fixed

- **Startup onboarding loops**: Gateway and TUI startup no longer keep
  re-triggering onboarding once trust acceptance, local-provider setup, or
  existing credentials already satisfy the runtime prerequisites.
- **TUI model guidance for local backends**: Model-selection prompts now give
  clearer next steps when a local backend is enabled without a selected model,
  reducing dead-end startup guidance around local-only setups.

## [0.9.8](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.8)

### Added

- **Concierge routing controls**: Added a configurable concierge router that can
  ask users about urgency before long-running work, plus `concierge info|on|off`,
  `concierge model [name]`, and `concierge profile <asap|balanced|no_hurry> [model]`
  across gateway, TUI, and slash-command surfaces.
- **Tracked runtime config revisions**: Added automatic revision snapshots for
  `~/.hybridclaw/config.json`, persisted in `~/.hybridclaw/data/config-revisions.db`,
  with `hybridclaw config revisions [list|rollback|delete|clear]` so operators can
  audit and restore configuration changes.
- **Expanded agent install flows**: Added `agent install` support inside running
  gateway/TUI sessions, direct `.claw` URL installs, `--skip-import-errors`,
  and tighter handling for official and GitHub package sources.
- **Plugin inbound webhooks**: Added plugin-owned inbound webhook routes plus
  `registerInboundWebhook(...)`, `dispatchInboundMessage(...)`, and HTTP helper
  utilities in the plugin SDK so plugins can receive external events and route
  them through the normal assistant turn pipeline.
- **Sokosumi bundled skill**: Added the first-party `sokosumi` skill for
  API-key-authenticated agent hires, coworker task creation, job monitoring,
  and result retrieval.

### Changed

- **HybridAI default-model baseline**: Updated the shipped `hybridai`
  provider default from `gpt-5-nano` to `gpt-4.1-mini`, reordered the
  built-in HybridAI model list so onboarding and fresh configs pick that model
  first, and added static capability metadata for `gpt-4.1-mini` without
  changing other provider defaults or concierge profile mappings.
- **CI, smoke tests, and release checks**: Expanded integration and e2e
  coverage for gateway docs, database/session flows, config reloads, skill
  resolution, chat APIs, npm installs, Docker runtime checks, and agent
  container flows, while tightening release-check and Docker preflight
  coverage in CI.
- **Plugin service boundaries**: Extracted gateway plugin service plumbing into
  clearer modules, tightened plugin service boundaries, and improved mock/test
  coverage around plugin reload and webhook dispatch behavior.
- **Public docs and branding surfaces**: Refreshed the public docs shell with
  the HybridClaw logo asset, updated favicon and fallback assets, simplified
  navigation chrome, trimmed hidden internal docs, and refreshed release-facing
  docs so the landing page, README, and manual reflect the shipped feature set.
- **Package and manifest handling**: Enabled exact npm saves for repo manifests
  and pinned package manifests to their locked versions so release artifacts
  stay aligned with the checked-in lockfiles.

### Fixed

- **Gateway image docs coverage**: Fixed packaged gateway images so the repo
  docs ship into runtime images instead of being dropped by `.dockerignore`.
- **Docs deep-link fallback**: Fixed static docs hosting so deep links under the
  docs shell route through the fallback page instead of breaking on refresh.
- **Container setup reliability**: Fixed packaged installs so pull-only
  container setup stays on the published runtime image path, and hardened agent
  image apt cache locking during builds.
- **Agent install and plugin webhook edge cases**: Fixed agent install stream
  typing, import cleanup, partial-failure reporting, and gateway resolution
  errors, and tightened plugin webhook validation, error handling, and
  dispatch.
- **Config revision robustness**: Fixed inferred revision route sanitization,
  duplicate config reads during revision sync, summary loading behavior, and
  watcher timer cleanup for tracked runtime config changes.

## [0.9.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.7)

### Added

- **Mistral provider support**: Added
  `hybridclaw auth login|status|logout mistral`, support for
  `mistral/...` model ids in selection commands, runtime credential handling
  for Mistral requests, discovered model catalog entries with canonical-name,
  context-window, and vision metadata, and recommended-model coverage in
  selectors and status output.
- **ATIF-compatible trace export**: Added `export trace [sessionId|all|--all]`
  across gateway, TUI, and chat command surfaces so operators can export
  structured debug trace JSONL with tool calls, token usage, git context,
  attribution metadata, and compatibility fields for downstream trace tooling.
- **HybridClaw docs and help retrieval**: Added a searchable `/docs` browser
  docs shell, raw-markdown `/docs/agents.md`, the bundled
  `hybridclaw-help` skill, and prompt-hook routing that fetches public docs
  before answering HybridClaw product questions.
- **Obsidian bundled skill**: Added a first-party `obsidian` skill plus agent
  metadata for vault-aware note search, creation, moves, and link-preserving
  edits.

### Changed

- **Web chat streaming and replay UX**: Simplified stream frame state and
  replay reuse, added NDJSON fallback handling plus decoder-tail flushing,
  batched DOM updates, and preserved scroll position during streaming so the
  built-in web chat behaves more smoothly under live output.
- **Session previews and export UX**: Shared conversation-preview helpers
  across sessions and agent cards, added clearer timestamp/snippet output in
  `/sessions`, and exposed the new `export session` and `export trace`
  subcommands consistently in help text and slash menus.
- **Docker images and publish pipeline**: Reworked the gateway and agent
  Dockerfiles into clearer multi-stage builds, added the agent `runtime-lite`
  target plus `HYBRIDCLAW_CONTAINER_TARGET`, and added CI Docker preflight
  builds plus explicit runtime targets in publish workflows.
- **Public docs routing and landing pages**: Moved the browsable docs shell to
  `/docs`, kept the legacy `/development` entry as a redirect, refreshed the
  static docs assets, and added a HybridClaw Cloud callout across the public
  landing page.

### Fixed

- **Local iMessage self-chat fallback**: Skipped attributed-body-only
  self-chat rows that look like replayed history or control commands so local
  iMessage polling no longer injects stale self-chat content.
- **Trace export and secret redaction hardening**: Expanded redaction coverage
  for GitHub/npm tokens, emails, IPs, phone numbers, SSNs, credit cards, and
  high-entropy strings, anonymized runner-home paths in trace exports, and
  restored paused TTY state after hidden secret prompts.
- **Mistral discovery and container build polish**: Tightened canonical and
  deprecated Mistral model handling plus availability checks, and fixed
  container/gateway Docker builds around native addons, dependency pruning,
  runtime targets, and npm prune failure modes.

## [0.9.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.6)

### Changed

- **Release and docs alignment**: Refreshed the public README install section
  with direct changelog and docs links, updated the static docs landing page so
  its release highlights match the current shipped feature set, and aligned the
  maintainer release guide with the changelog's `Coming up` workflow and the
  docs surfaces that should be refreshed before a release.

## [0.9.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.5)

### Added

- **Dual-backend iMessage channel**: Added `hybridclaw channels imessage setup`
  plus gateway runtime support for local macOS delivery through `imsg` +
  Messages `chat.db` and remote relay delivery through BlueBubbles webhooks
  and REST sends.
- **Admin terminal page**: Added a browser-based `Terminal` page inside the
  embedded admin console so operators can open a live PTY session from
  `/admin/terminal` alongside the existing gateway and session views.
- **Local runtime config commands**: Added `hybridclaw config`,
  `hybridclaw config check`, `hybridclaw config reload`, and
  `hybridclaw config set <key> <value>`, plus matching local `/config`
  slash commands for TUI and web sessions. The config view now shows the
  active config file path, `set` validates immediately after saving, and
  `reload` performs an in-process hot reload from disk.
- **HybridAI observability ingest**: Added runtime `observability.*` config
  plus background forwarding of structured audit events such as `bot.set` to
  the HybridAI observability ingest API with cached ingest tokens and restart
  handling.

### Changed

- **Built-in browser tool warnings**: Grouped the `browser_*` subtools into
  one browser toolset in doctor/config diagnostics so unused-tool suggestions
  are clearer before operators disable them.
- **Packaged install bootstrap and XLSX tooling**: Published installs now
  bootstrap the packaged container runtime dependencies automatically, and the
  bundled XLSX workflow now uses `xlsx-populate` instead of `exceljs` to avoid
  a large deprecated transitive dependency chain.
- **Host-mode filesystem allowlist**: Host-mode agent access now uses an
  explicit allowlist rooted at the user home directory, the gateway working
  directory, `/tmp`, and configured bind or additional-mount host paths,
  rather than an implicit project-root escape hatch.
- **Default HybridAI output budget**: Restored the default
  `hybridai.maxTokens` value to `4096` while keeping it configurable through
  the runtime config file and the new `config set` command surface.
- **Browser login profile handling**: Tightened the headed Chromium login flow
  around the dedicated automation profile, including clearer automation-only
  password-store intent and deferred Playwright cache directory creation.

### Fixed

- **Admin terminal and iMessage hardening**: Tightened admin terminal session
  transport and authentication, cleaned up stale browser sessions around
  terminal/browser flows, stabilized iMessage self-chat handling, and restored
  the local iMessage attributed-body fallback path.
- **Fresh-install runtime startup failures**: Fixed packaged fresh installs so
  host/container workers no longer miss nested runtime dependencies, surfaced
  worker startup crashes immediately in TUI instead of hanging on the spinner,
  and added clearer runtime error text when the worker exits before producing
  output.
- **Docker doctor guidance for sandboxed installs**: `hybridclaw doctor` now
  treats Docker as a required dependency whenever the resolved sandbox mode is
  not `host`, with explicit guidance to switch to host mode when Docker is not
  available.
- **HybridAI recovery and auth-status handling**: Improved empty-completion and
  retry-path diagnostics, cached parsed provider error bodies, simplified
  debug serialization, removed unused parsed fields, and tightened
  `auth status hybridai` output so it reports local auth/config state without
  exposing the credentials file path.
- **Local slash-command consistency**: Added `/config` to the startup slash list, and aligned
  `config check` so it validates only the runtime config file instead of
  surfacing broader doctor hygiene warnings.
- **Plugin recovery workflows**: Tightened plugin enable/disable, config, and
  reload rollback flows so disabling a broken or missing plugin no longer
  requires discovery, no-op CLI output no longer claims the config changed,
  and secondary plugin reload failures are surfaced more clearly.

## [0.9.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.4)

### Added

- **Packaged agent GitHub install sources and activation**:
  `hybridclaw agent install` now accepts
  `official:<agent-dir>` and `github:owner/repo[/<ref>]/<agent-dir>` sources,
  and `hybridclaw agent activate <agent-id>` can set the default agent for new
  requests.
- **Agent presentation profiles with image assets**: Agent configs and `.claw`
  manifests can now declare `displayName` and workspace-relative `imageAsset`
  metadata so web chat can show the active agent name and profile image.
- **Startup opening automation for fresh sessions**: Gateway/web startup can
  proactively run `BOOTSTRAP.md` for one-time onboarding and `OPENING.md` for a
  fresh-session opening message before the user types the first turn.

### Changed

- **Bootstrap templates and workspace completion detection**: Refreshed the
  shipped onboarding template around a lighter first-hatch flow, added the
  optional `OPENING.md` template, and tightened workspace completion checks so
  onboarding stays active until there is real post-bootstrap evidence.
- **Web chat default-agent routing and history context**: New web sessions now
  follow the configured default agent, preserve agent presentation across
  history reloads, and keep bootstrap placeholder state visible while startup
  autostart is still running.

### Fixed

- **HybridAI chatbot fallback resolution**: Gateway chat, scheduler runs, and
  bootstrap autostart can fall back to `HybridAI /api/v1/bot-management/me`
  when a session needs a chatbot id but none was configured explicitly.
- **Packaged agent source validation**: Official/package GitHub installs now
  require exact directory matches, reject `.claw` shorthand guesses, and keep
  external install skipping explicit.
- **Web chat composer focus styling**: Restored an accessible focus ring while
  removing the extra focus border regression in the built-in chat surface.

## [0.9.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.3)

### Added

- **Hugging Face provider support**: Added `hybridclaw auth login|status|logout`
  support for Hugging Face Inference providers, provider probing in `doctor`,
  model-catalog discovery, and recommended-model handling for
  `huggingface/...` model ids.
- **Admin jobs board and scheduler follow-ups**: Added a dedicated `Jobs`
  page in the embedded admin console with richer scheduler metadata, kanban
  views, and job movement/edit flows for proactive agent work.
- **Built-in tool toggles**: Added `hybridclaw tool list|enable|disable` so
  operators can trim unused built-in prompt surfaces directly from runtime
  config when `doctor` flags them.

### Changed

- **Container bootstrap and publish verification**: Installed packages now
  prefer published runtime images while source checkouts build locally, and
  the publish workflow verifies pushed GHCR tags before the job completes.
- **Skill metadata parsing cleanup**: Consolidated frontmatter traversal and
  metadata grouping in the skill loader so HybridClaw prefers native
  HybridClaw metadata while still handling OpenClaw-compatible skill manifests
  more predictably.

### Fixed

- **Scheduled delivery and backlog retry reliability**: Tightened scheduler
  follow-up handling, admin/API job state updates, backlog retries, and
  channel/email delivery flows so queued jobs recover more predictably after
  failures.
- **Router-provider credential normalization**: Shared API-key lookup and base
  URL normalization across OpenRouter and Hugging Face so auth setup, runtime
  credential resolution, and provider diagnostics behave more consistently.
- **Skill install/sync path stability**: Stabilized installed and synced skill
  paths, prevented path collisions during sync, and deduplicated install specs
  independent of key order so repeated skill installs are safer and more
  consistent.
- **Malformed `requires` handling for skills**: HybridClaw now warns when a
  skill declares malformed `requires` metadata instead of silently accepting
  broken dependency declarations.

## [0.9.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.2)

### Added

- **Skill sync and packaged Datalion workflow**: Added `skill sync`, updated
  TUI help/commands, shared import-argument parsing, and the repo-shipped
  Datalion community skill with bundled setup/capabilities docs.
- **Meme generation community skill**: Added a packaged meme-generation skill
  with reusable scripts, template data, and cached output reuse for community
  image workflows.
- **Workspace search hardening**: Added stricter workspace `glob` and `grep`
  handling in the container runtime for safer repository searches.

### Changed

- **Web chat branching and history flow**: Improved web chat controls,
  branch-aware history routing, paging persistence, and related stdin/history
  handling so browser sessions behave more predictably.
- **Shared type and search-tool internals**: Split the old shared type barrel
  into focused modules and moved container search logic into a dedicated
  `search-tools` module.
- **Skill import UX cleanup**: Centralized import warning text, shared the
  skill-import argument parser, removed sync/skip-scan quick entries from
  menus, and simplified optional import-result guard fields.

### Fixed

- **WhatsApp restart and ack recovery**: Reduced restart replay failures,
  captured and cleared ack reactions more reliably, dropped timestampless
  append-history writes, and hardened reconnect handling.
- **TUI history-arrow behavior**: Restored arrow-key prompt history when the
  slash menu has no matches while keeping those keys reserved for history
  navigation.
- **Agent skill overwrite protection**: `agent install` now requires
  `--force` before overwriting imported skills instead of silently replacing
  existing content.
- **Static docs publishing and QMD paging stability**: Synced the static docs
  shell with the gateway renderer, added `.nojekyll` for GitHub Pages, and
  persisted branch paging state while quieting QMD timeout noise.
- **Meme skill runtime hardening**: Tightened meme fetch error handling,
  file-path validation, and cache reuse so the packaged skill is safer and
  cheaper to run repeatedly.

## [0.9.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.1)

### Added

- **Inline prompt context references**: Added `@file:`, `@folder:`, `@diff`,
  `@staged`, `@git:<count>`, and `@url:` so prompts can pull repository or web
  context directly.
- **Current-turn web chat and TUI attachments**: Added upload/paste support
  for files and clipboard media in the built-in chat UI and TUI, including
  uploaded-media summaries for supported content.
- **Community skill imports and docs browser**: Added `hybridclaw skill import`
  and `skill learn`, packaged and hub-backed skill sources, manifest-declared
  skill imports during `.claw` install, and the built-in `/development` docs
  browser with raw-markdown views.

### Changed

- **Gateway/provider health probing**: Status endpoints now use TTL-cached
  on-demand probes for HybridAI and local backends instead of background
  polling loops, with async status flow and better probe-site error handling.
- **CLI command structure**: Split the large CLI handlers into focused command
  modules with shared lazy-loader and flag-parsing helpers.
- **Skill import source coverage**: Community imports expanded from packaged
  sources into hub-backed and GitHub-backed skill sources, with web docs
  navigation updated to expose the new workflows.

### Fixed

- **HybridAI base-url reachability reporting**: `/api/status` and operator
  hints now honor `HYBRIDAI_BASE_URL` consistently and probe actual backend
  reachability instead of assuming credentials imply connectivity.
- **Uploaded media hardening**: Tightened cache-dir resolution, path
  validation, MIME filtering, per-auth upload quotas, and filename handling
  for web chat and TUI attachments.
- **Context-reference safety and command preservation**: Blocked symlink
  escapes, URL redirects, and unbounded URL fetches for attached prompt
  context while preserving skill invocations with injected context.
- **CLI install output for imported skills**: `agent install` now tolerates
  missing imported skills in the CLI summary instead of failing the output
  path.

## [0.9.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.9.0)

### Added

- **Portable `.claw` agent packages**: Added `hybridclaw agent pack`,
  `inspect`, and `unpack` so operators can export an agent workspace, bundle
  selected workspace skills and home plugins, validate manifests, and restore
  agents on another machine from one archive.
- **Persistent browser profiles for authenticated automation**: Added
  `hybridclaw browser login|status|reset` so operators can sign into sites in a
  headed Chromium profile that HybridClaw reuses for later browser automation
  without pasting credentials into chat.
- **HybridAI discovery and non-interactive bootstrap controls**: Added
  `hybridclaw auth login hybridai --base-url <url>`, live HybridAI model
  discovery from `/models` with `/v1/models` fallback, `HYBRIDCLAW_DATA_DIR`
  for relocating runtime state, and `HYBRIDCLAW_ACCEPT_TRUST=true` for
  headless trust acceptance during onboarding or CI startup.

### Changed

- **TUI exit and streamed formatting flow**: The TUI now requires a second
  `Ctrl-C` or `Ctrl-D` within five seconds to exit, and it preserves streamed
  trailing blank lines more cleanly around usage footers and prompt refreshes.
- **Container publishing workflow**: Maintainers can republish release images
  through `publish-container.yml` via `workflow_dispatch`, with explicit
  tag/package validation before GHCR and optional Docker Hub pushes.

### Fixed

- **Web auth callback token handoff**: `/auth/callback` now accepts a safe
  relative `next` path, stores `WEB_API_TOKEN` in browser `localStorage` before
  redirecting, and rejects absolute, protocol-relative, and control-character
  redirect targets to prevent open-redirect and CRLF injection issues.
- **Published runtime image completeness**: The published Docker image now
  includes the built `/chat` and `/agents` SPA assets, and the root npm
  workspace includes `container` so dependency installs stay aligned with the
  shipped runtime.
- **HybridAI and runtime edge-case hardening**: Tightened HybridAI bot/model
  fetch timeouts and error reporting, added `HEALTH_HOST` override support for
  sandbox health checks, and improved container/runtime path handling around
  browser profiles and startup checks.

## [0.8.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.8.4)

### Added

- **Local plugin runtime and admin plugin visibility**: Added local plugins
  with typed manifests, plugin tools, memory layers, prompt hooks, lifecycle
  hooks, CLI/TUI `plugin` management commands, and a dedicated `Plugins` page
  in the embedded admin console.
- **Installable QMD memory plugin**: Added the repo-shipped
  `plugins/qmd-memory` source plus maintainer docs for markdown-backed
  retrieval and optional session-transcript export into QMD collections.
- **In-loop context compaction guard**: Added token-budget-aware context
  compaction with reusable guard config so long sessions can flush durable
  memory and trim prompt context before requests exceed model budgets.
- **Recalled memory citations**: Added citation metadata for recalled memory
  snippets so injected context can be traced back to its originating memory.

### Fixed

- **Docker runtime packaging and login redirect gating**: Fixed the published
  container image startup path by shipping `container/shared/` in the runtime
  stage, and restricted browser login redirects to Docker deployments instead
  of forcing them on localhost web sessions.
- **Cloudflare-tolerant web fetch retries**: `web_fetch` can retry with a
  bot-style user agent when the first attempt lands on a Cloudflare challenge
  page.
- **Model catalog sync and LM Studio metadata handling**: Synced HybridAI bot
  models and display labels more consistently, and restored LM Studio v1
  context-window metadata detection.

## [0.8.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.8.3)

### Added

- **Landing-page release highlights**: Added the 0.8.1 and 0.8.2 user-facing
  updates to the docs landing page so the latest shipped changes are visible
  from the project site.

### Fixed

- **Browser click fallbacks for JS-only cards**: `browser_click` can fall back
  to visible text or CSS selectors when snapshot refs are missing, resolves a
  likely clickable ancestor before dispatching the click, keeps provider-safe
  tool schema metadata, and preserves backward-compatible mixed-target
  priority of `text`, then `selector`, then `ref`.

## [0.8.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.8.2)

### Added

- **Refined TUI startup banner**: Added a richer terminal startup banner with
  active model, default model, sandbox mode, gateway URL, provider context,
  chatbot id, slash-command overview, and a more distinctive visual layout.

### Fixed

- **Discord invalid-token startup handling**: Gateway startup now disables the
  Discord integration when the configured token is invalid instead of failing
  the wider runtime startup path.

## [0.8.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.8.1)

### Added

- **Opt-in gateway request logging**: Added `--log-requests` to
  `hybridclaw gateway start|restart` so operators can persist best-effort
  redacted prompts, responses, and tool payloads in SQLite `request_log` for
  debugging. Typed text sent through `browser_type` is always redacted.

### Fixed

- **Gateway request logging safeguards**: Tightened opt-in request-log
  parsing and redaction so unsupported env values are ignored, secret-like
  query parameters are scrubbed, and failed turns only record when a
  sanitized request payload exists.
- **Browser snapshot clickability on custom UIs**: `browser_snapshot` now
  enables cursor-aware clickable refs in every mode, so pointer-driven cards
  and other custom controls without ARIA roles are more reliably discoverable
  and clickable.
- **Vitest stability and release-bump resilience**: Pinned Vitest back to
  `4.0.18` to restore test isolation stability after the `4.1.0` behavior
  change, and removed hardcoded release-version assertions from the WhatsApp
  connection tests.

## [0.8.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.8.0)

### Added

- **Adaptive skills loop**: Added `adaptiveSkills` configuration plus
  `hybridclaw skill inspect|runs|amend|history`, guarded amendment staging,
  and admin `Skills` health/amendment review so HybridClaw can observe skill
  runs and improve `SKILL.md` instructions over time.
- **Doctor diagnostics command**: Added `hybridclaw doctor [--fix|--json|<component>]`
  with parallel runtime, gateway, config, credentials, database, providers,
  local-backends, Docker, channels, skills, security, and disk checks plus
  safe auto-remediation where supported.
- **Microsoft Teams channel**: Added Teams channel support with
  `hybridclaw auth login msteams`, inbound webhook handling, streaming and
  attachment-aware replies, allowlist-based DM/channel policies, and gateway
  visibility so one assistant can work across Discord, Teams, WhatsApp,
  email, web, and TUI surfaces.
- **Per-channel skill controls and TUI skill config**: Added global and
  per-channel skill disable lists for Discord, Teams, WhatsApp, and email,
  CLI `skill enable|disable|toggle` controls, and a TUI `/skill config`
  checklist for editing them interactively.
- **TUI session resume flow**: Added `hybridclaw tui --resume <sessionId>`
  and `hybridclaw --resume <sessionId>` plus exit summaries that show
  input/output token breakdowns, file/tool counts, and a ready-to-run resume
  command for the current canonical TUI session.
- **Extensible session routing**: Added marker-based canonical session keys,
  `main_session_key` continuity scopes, explicit malformed-key detection, and
  configurable DM routing so operators can keep direct messages isolated by
  channel/peer or intentionally collapse verified aliases onto one linked
  identity.
- **Bundled workflow and app skills**: Added bundled skills for planning,
  review, publishing, and operations workflows plus integrations for Notion,
  Trello, GitHub PRs, Google Workspace, Discord, Himalaya email, 1Password,
  Stripe, WordPress, and Apple Calendar/Passwords/Music.
- **TUI slash menu and history recall**: Added inline slash-command discovery,
  help aliases, prompt history recall, and improved numbered approvals in the
  terminal client.

### Changed

- **Automatic session reset policy**: Upgrading to the session-reset policy
  feature enables automatic resets by default (`mode: "both"`, `atHour: 4`,
  `idleMinutes: 1440`). Operators who need the previous retention behavior
  should set `sessionReset.defaultPolicy.mode` to `none`; automatic resets now
  log the `sessionId`, incremented `resetCount`, and expiry `reason` at INFO
  level. The daily `atHour` boundary is evaluated in the gateway host's local
  timezone, not UTC.
- **Tool execution throughput**: Safe read-only tool calls can batch in
  parallel while loop-guarded tools remain sequential and deferred approvals
  still fall back safely.
- **Operator defaults and provider signals**: OpenRouter requests send
  app-attribution headers, bot-set actions emit observability/audit events,
  and the email channel default poll interval is 30 seconds.
- **Web and local session defaults**: Anonymous web chats now get unique
  canonical session ids instead of sharing a default DM session, built-in
  `/chat`, `/agents`, and `/admin` surfaces honor `WEB_API_TOKEN` when
  configured, API command/history calls fail closed without an explicit
  `sessionId`, and TUI, Teams, email, WhatsApp, heartbeat, and scheduler
  flows now emit canonical transport keys directly at ingress.

### Fixed

- **Operator diagnostics and hot-reload stability**: Tightened `doctor`
  diagnostics, foreground gateway PID handling, and runtime-config watcher
  recovery after transient `EMFILE` failures so local repair and hot-reload
  flows stay actionable.
- **Microsoft Teams runtime hardening**: Tightened Teams send permissions,
  media handling, and streaming behavior across DM and channel replies.
- **Approval and media UX**: Preserved Discord approval artifacts and rendered
  fallbacks, kept TUI approvals in the numbered flow, and hardened managed
  media cleanup plus Discord CDN idle/close handling.
- **Scheduler and reset edge cases**: Normalized scheduler cron timezone
  handling, guarded reset timestamp parsing, inferred reset channel kinds more
  reliably, and cleared semantic memories during session reset.

## [0.7.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.7.1)

### Added

- **Admin console and agent dashboards**: Added the embedded `/admin` console
  and `/agents` workspace/session dashboards so operators can inspect gateway
  state, sessions, channels, config, models, scheduler tasks, MCP servers,
  audit events, skills, and tools from the browser.
- **Full-auto session mode**: Added supervised `fullauto` execution with queued
  proactive delivery, persisted startup resume, watchdog recovery, and explicit
  interruption when a human takes over the session.
- **First-class agents**: Agents now own workspaces independently of the active
  model provider, with `agent` commands exposed through the gateway, TUI, and
  Discord for creating, listing, switching, and inspecting agent bindings.
- **WhatsApp, email, and cross-channel messaging**: Added WhatsApp channel
  integration, a native email channel, replay/message-store support, auth reset
  tooling, and shared `message` routing so HybridClaw can send and normalize
  delivery across Discord, WhatsApp, email, and local channels.
- **Shared audio transcription and OpenRouter auth**: Added inbound audio
  transcription fallbacks across local CLIs and provider backends plus
  `hybridclaw auth login|status|logout openrouter` for provider-aware
  authentication and model selection.

### Changed

- **Stable workspace identity across model/provider changes**: Session
  workspaces are keyed by agent identity instead of provider-derived agent IDs,
  so switching models or providers keeps the same workspace and memory unless
  the session is explicitly rebound.
- **Session visibility and status controls**: Added
  `show all|thinking|tools|none` across gateway, TUI, Discord, and web chat,
  while shared status output now includes the current session agent and
  effective model.
- **Media and prompt routing**: Current-turn attachments and media now flow
  through shared routing for Discord, WhatsApp, email, and local clients,
  including native vision/audio injection paths and stronger preference for
  current-turn local files over history rediscovery.
- **Auxiliary task/provider routing**: Added auxiliary routing and
  tighter provider fallback handling so deferred or background tasks pick the
  right model more predictably.
- **Discord activation config cleanup**: Removed the obsolete
  `discord.respondToAllMessages` config path. Guild activation now follows
  `channel mode`, guild policy, and explicit free-response channel settings.

### Fixed

- **Approval/runtime guard hardening**: Tightened approval confirmation flows,
  tool runtime guards, and gateway/runtime follow-up handling so blocked or
  long-running turns fail more predictably.
- **Agent, TUI, and heartbeat stability**: Improved TUI streaming and silent
  reply handling, stabilized agent dashboards and heartbeat activity tracking,
  and preserved visibility on long-running turns.
- **WhatsApp and email delivery reliability**: Fixed WhatsApp auth-lock races,
  timeout handling, follow-up delivery edge cases, local message-store
  persistence, and email runtime/delivery hardening.
- **Audio/media path handling**: Hardened audio transcription media-path
  resolution, PDF truncation, and current-turn media handling across gateway
  and container paths.
- **Discord media cache hardening**: Added SSRF-guarded Discord CDN fetches,
  per-type cache limits, Unicode-aware filename sanitization, explicit
  permissions, and lazy TTL-based cleanup with empty-directory pruning for
  cached inbound media.

## [0.6.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.6.0)

### Added

- **Local LLM provider support**: Added Ollama, LM Studio, and vLLM as local
  backends with `hybridclaw local configure|status`, auto-discovery of running
  instances, health monitoring, model catalog management, thinking extraction,
  and tool-call normalization for small local models.
- **Session reset flow**: Added `reset [yes|no]` across gateway/TUI and Discord
  slash commands so a session can clear history, restore per-session
  model/chatbot/RAG defaults, and remove the active agent workspace after
  confirmation.
- **Activity-based agent timeout**: The IPC read timeout now resets on agent
  activity (text deltas, tool progress) instead of using a fixed wall clock,
  so slow local models making steady progress are not killed prematurely.

### Fixed

- **Host sandbox `/workspace` references**: System prompt skill locations and
  tool guidance now use real filesystem paths when `sandbox=host` instead of
  the container-only `/workspace` mount path that does not exist on the host.
- **Local provider session stability**: Pooled workers now restart when backend
  targets or auth signatures change, recreated workspaces clear stale session
  transcript state, and missing workspace approval policies are bootstrapped
  reliably.
- **Session compaction budget accuracy**: Auto-compaction now counts system
  prompt tokens instead of only message and summary tokens, so compaction
  triggers at the configured threshold.
- **Misleading timeout error message**: Changed "Timeout waiting for container
  output" to "Timeout waiting for agent output" since the same IPC mechanism
  is used by both host and container runners.

## [0.5.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.5.0)

### Added

- **Model Context Protocol support**: Added runtime `mcpServers` config plus container MCP client loading so HybridClaw can expose configured MCP servers as namespaced tools, with TUI `/mcp list|add|toggle|remove|reconnect` management commands.
- **Discord slash command control plane**: Added global Discord slash commands for status, approvals, compaction, channel policy, model/bot selection, RAG, Ralph loop, MCP management, usage, export, sessions, audit, and scheduling, with private approval responses.
- **Bundled office document skills**: Added `docx`, `xlsx`, `pptx`, and `office-workflows` bundled skills plus shared office helper scripts for OOXML pack/unpack, tracked-change cleanup, spreadsheet import/recalc, and presentation thumbnail QA.
- **Authenticated artifact downloads**: Added gateway `/api/artifact` serving for generated agent artifacts and cached Discord media so the web chat can render previews and download generated office outputs safely.

### Changed

- **Runtime capability guidance**: Prompt/tool summaries now group MCP tools cleanly and add office-file guardrails so models avoid fake binary placeholders and follow document QA workflows.
- **Discord delivery workflow**: The Discord `message` tool now supports native local-file uploads via `filePath`, and runtime delivery/register flows better handle workspace files, `/discord-media-cache`, and DM-visible global slash commands.
- **Documentation and examples**: README, runtime docs, and built-in web/chat surfaces now document MCP setup, bundled office skills, and artifact handling for the new workflows.

## [0.4.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.4.3)

### Added

- **Manual session compaction command**: Added built-in `/compact` support across gateway, TUI, and Discord to archive older transcript history, summarize it into high-confidence session memory, and preserve a recent conversation tail for active context.
- **Bundled PDF workflow support**: Added a built-in `pdf` skill plus Node-based PDF tooling for text extraction, page rendering, fillable form inspection/filling, and non-fillable overlay workflows, with current-turn PDF context injection for explicit file paths and Discord attachments.
- **Skill installer commands**: Added `hybridclaw skill list` and `hybridclaw skill install <skill> [install-id]` so bundled skills can advertise optional dependency installers.
- **Container bind path config**: Added `container.binds` support alongside validated host/container path aliasing so configured external directories can be used safely from sandboxed tools and PDF workflows.
- **Published coverage badge**: CI now generates and publishes a coverage badge JSON artifact for the README badge and release-health visibility.

### Changed

- **Attachment and media routing**: Gateway/media prompt assembly now distinguishes image attachments from document attachments, prefers current-turn local files for PDFs, and limits native vision injection to actual image inputs.
- **Contributor documentation structure**: Promoted `AGENTS.md` to the canonical repo-level agent guide, slimmed `CONTRIBUTING.md` into a contributor quickstart, and moved deeper maintainer/runtime references into `docs/development/`.
- **Host runtime workspace setup**: Host-mode agent workspaces now link package `node_modules`, while runtime path handling and workspace globbing understand configured extra mounts and local scratch paths more reliably.
- **Release metadata and docs alignment**: The published package now declares `Node 22.x`, README badges point at maintained badge sources, and the docs landing page tracks the current tagged release/version requirements.
- **Regression coverage**: Added focused unit coverage for memory chunking, gateway startup/health flows, Discord delivery chunking, PDF context handling, and compaction paths.

### Fixed

- **Compaction archive path exposure**: `/compact` responses now show a safe archive reference instead of leaking absolute host filesystem paths in user-facing output.
- **Workspace bootstrap lifecycle**: `BOOTSTRAP.md` is now removed once onboarding is effectively complete and is not recreated on subsequent starts.
- **Codex device-code activation flow**: Device-code login now falls back to the default activation URL and tolerates nested pending/authorization error payloads from the auth service.
- **Runtime-home migration false positive**: Launching HybridClaw from `~/.hybridclaw` no longer treats the runtime `data/` directory as a legacy current-working-directory migration target.
- **Heartbeat proactive queue cleanup**: Local proactive delivery now drops orphaned heartbeat queue rows instead of trying to route them as real outbound messages.
- **Coverage badge publishing permissions**: CI now has the repository permissions needed to update the published coverage badge without failing the main workflow.

## [0.4.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.4.2)

### Added

- **Gateway debug tracing**: Added `hybridclaw gateway start|restart --debug` to force debug logging and emit request-stage traces across Discord intake, gateway chat handling, container model calls, and Codex streaming transport.

### Changed

- **Unified configured model catalog**: Discord slash commands, gateway model commands, and TUI model selection now all consume the same deduplicated configured model list derived from runtime config.
- **Startup path reliability**: TUI now attaches to a reachable gateway without redundant local runtime preflight, and the CLI resolves symlinked installs correctly so globally linked `hybridclaw` commands no longer exit silently.

### Fixed

- **Discord DM trigger suppression**: Greeting-only direct messages are no longer dropped by the guild-oriented auto-suppress filter before they reach the model pipeline.
- **Container refresh fallback**: Gateway restart now keeps using an existing local image if a stale-image rebuild attempt fails, instead of aborting despite a usable runtime image.

## [0.4.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.4.1)

### Added

- **HybridAI auth commands**: Added `hybridclaw hybridai login`, `status`, and `logout` commands with browser-assisted, headless/manual, and env-import flows backed by the existing `~/.hybridclaw/credentials.json` secrets store.

## [0.4.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.4.0)

### Added

- **OpenAI Codex OAuth support**: Added `hybridclaw codex login`, `status`, and `logout` commands with browser PKCE, device-code, and Codex CLI import flows backed by a dedicated `~/.hybridclaw/codex-auth.json` store.
- **Provider-aware model selection**: Runtime config and onboarding now support `openai-codex/...` models alongside HybridAI models, including an expanded default Codex model catalog and provider-specific credential routing.

### Changed

- **Human-readable tool summary in prompts**: System prompts now include a compact grouped tool inventory, and delegated subagents see the same summary filtered to their actual allowed toolset so plain-language tool selection guidance reinforces the API schemas.
- **Gateway/runtime provider plumbing**: Gateway status output now surfaces Codex auth state, model resolution routes provider-prefixed models through dedicated adapters, and the container runtime uses provider-specific model clients.

### Fixed

- **Web-vs-browser tool routing**: Prompt guidance now pushes read-only retrieval toward `web_fetch`, while gateway media routing avoids `browser_vision` for Discord-uploaded images unless the task is explicitly about the active browser tab.

## [0.3.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.3.1)

### Changed

- **Home-only runtime state**: Runtime config, credentials, and data now stay under `~/.hybridclaw` exclusively; onboarding writes `credentials.json`, existing `./.env` secrets are imported into that file for compatibility, and the CLI stops probing legacy `./config.json` / `./data` runtime files.
- **Container image state handling**: Container image fingerprint/state recording is now centralized, missing files are tolerated during fingerprint collection, and build/pull status lines use the invoking command name for clearer operator output.

### Fixed

- **Gateway lifecycle flag parsing**: `hybridclaw gateway start --sandbox=host` and `hybridclaw gateway restart --sandbox=host` no longer trip the top-level unsupported-flag guard, while non-lifecycle gateway subcommands still reject misplaced `--sandbox` / `--foreground` flags.

## [0.3.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.3.0)

### Added

- **Configurable sandbox modes**: Gateway start/restart now accept `--sandbox=container|host`, runtime config adds `container.sandboxMode`, and gateway/TUI status surfaces show the active sandbox mode so operators can avoid Docker-in-Docker when HybridClaw itself already runs inside a container.

### Changed

- **Container runtime hardening**: Container execution now drops Linux capabilities, disables privilege escalation, enforces a PID limit, uses a sized `/tmp` tmpfs, and adds `container.memorySwap` / `container.network` tuning alongside GHCR-first image pulls before the optional Docker Hub mirror.
- **Packaged host runtime**: Root builds now compile and ship `container/dist/` so host sandbox mode can launch the bundled agent runtime from installed npm packages.
- **Instruction sync workflow**: `hybridclaw audit instructions` now compares runtime copies in `~/.hybridclaw/instructions/` to installed package sources and uses `--sync` to restore shipped defaults instead of maintaining a local approval-hash baseline.

### Fixed

- **Release container publishing resilience**: Release-tag container publishing now always publishes GHCR even when Docker Hub credentials are absent, instead of failing before any registry push occurs.
- **Install-root asset resolution**: Runtime docs/templates/instructions now resolve from the actual install root, so onboarding, prompt guardrails, workspace bootstrap files, and the built-in site no longer depend on `process.cwd()`.

## [0.2.12](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.12)

### Added

- **Automatic container publishing**: Added release-tag GitHub Actions publishing to Docker Hub (`hybridaione/hybridclaw-agent`) plus GHCR mirror (`ghcr.io/<org>/hybridclaw-agent`) with versioned tags (`vX.Y.Z`) and stable `latest` updates.
- **Container build context guardrails**: Added `container/.dockerignore` and included it in npm package files so local secrets/artifacts are excluded from image build context.

### Changed

- **Runtime data default location**: Runtime config and data now default to `~/.hybridclaw` (`config.json`, `data/hybridclaw.db`, audit/session artifacts) to match home-directory workspace best practices.
- **Container bootstrap pull order**: Container readiness now pulls prebuilt images from Docker Hub first (`v<app-version>`, then `latest`) with GHCR fallback before local build.
- **README scope cleanup**: Reduced README to user-facing install/runtime guidance and moved maintainer/developer internals to `CONTRIBUTING.md`.
- **Container build script behavior**: `npm run build:container` now runs `docker build` directly without requiring host TypeScript tooling.

### Fixed

- **First-run migration completeness**: Startup now migrates legacy `./config.json` and `./data` into `~/.hybridclaw`, archives legacy files, and stores migration backups under `~/.hybridclaw/migration-backups/` on conflicts.
- **Install-root write issues**: Container image fingerprint state now persists under `~/.hybridclaw/container-image-state` (with legacy state fallback) instead of package install directories.
- **Duplicate Discord `/status` slash entries**: Slash command registration now keeps `status`/`approve` global-only and removes stale guild-scoped duplicates to avoid duplicate command entries in guild channels.

## [0.2.11](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.11)

### Added

- **Model default controls across TUI/Discord**: Added `model default [name]` command support in gateway/TUI plus a Discord `/model` slash command (`info`, `default`) with configured model choices.
- **Local proactive reminder delivery path**: Added queued proactive pull API (`GET /api/proactive/pull`) and TUI polling so scheduler/heartbeat reminders reliably surface in `tui` channels.
- **Scheduler timestamp regression test**: Added coverage for legacy SQLite second-precision timestamps and interval due-time regression handling.

### Changed

- **Cron tool reminder contract**: Cron `add` now accepts prompt aliases (`prompt`/`message`/`text`), supports relative one-shot scheduling via `at_seconds`, and documents prompt-as-instruction semantics for future model runs.
- **Scheduler prompt framing**: Scheduled model turns now explicitly instruct execution of the provided instruction without follow-up questions.

### Fixed

- **SQLite timestamp interpretation drift**: Scheduler now normalizes legacy `YYYY-MM-DD HH:MM:SS` task timestamps as UTC, preventing immediate re-fire bugs on interval tasks after timezone conversion.
- **Silent reply normalization edge case**: API/stream silent-token replacement now emits `Message sent.` only for real `message` send actions and otherwise falls back to the latest successful tool result.

## [0.2.10](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.10)

### Added

- **Model retry policy helpers + tests**: Added shared model stream-fallback/retry predicates with dedicated unit coverage for retryable/non-retryable HybridAI error classes.
- **Message tool schema regression test**: Added explicit schema test coverage to enforce valid `components` parameter structure for the `message` tool definition.

### Changed

- **Stream failure fallback behavior**: Container model-call flow now applies stream-to-non-stream fallback policy through centralized retry helpers for consistent error classification.

### Fixed

- **HybridAI function schema rejection**: Fixed `message` tool `components` schema by defining `items` for the array variant, resolving `invalid_function_parameters` 400 failures.
- **HybridAI 500 handling robustness**: Streamed 5xx API failures now trigger the non-stream fallback path before hard-failing the turn.

## [0.2.9](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.9)

### Added

- **Release bundle guard scripts**: Added root and container `release:check` scripts that validate `npm pack --dry-run` contents and fail on forbidden files (tests, source, CI/config artifacts).
- **Dry-run publish helpers**: Added `publish:dry` scripts for root and container package smoke checks before publish.

### Changed

- **NPM package allowlists**: Added explicit `files` allowlists for root and container packages so publish output is limited to runtime assets and docs/templates/skills that HybridClaw loads at runtime.
- **Prepack gating**: Root and container packages now run clean build + release bundle validation during `prepack`.
- **CI packaging checks**: CI now runs root/container release bundle checks to catch publish-regression changes on PRs and pushes.
- **Silent reply token handling**: Centralized `__MESSAGE_SEND_HANDLED__` parsing/cleanup, added streaming prefix buffering for Discord/API output paths, and aligned prompt token constants with shared silent-reply utilities.
- **CLI build output mode**: Root `build` script now enforces executable mode on `dist/cli.js` after TypeScript compilation.

### Fixed

- **Silent token leakage in streams/history**: Streaming token fragments are now suppressed until divergence/confirmation, trailing silent tokens are stripped from mixed replies, and silent assistant placeholders are filtered from conversation history before model calls.

## [0.2.8](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.8)

### Added

- **Discord send policy controls**: Added runtime config for `discord.sendPolicy` (`open|allowlist|disabled`) with global/channel/guild/user/role allowlist checks for outbound sends.
- **Channel-aware prompt adapters**: Added channel-specific message-tool hint adapters (including Discord action/component guidance) injected into system prompts.
- **Expanded Discord message actions**: Added `react`, `quote-reply`, `edit`, `delete`, `pin`, `unpin`, `thread-create`, and `thread-reply` actions to the `message` tool path.
- **Message-tool regression coverage**: Added focused unit coverage for action aliases, target normalization, member/channel lookup behavior, send-policy checks, and channel hint injection.

### Changed

- **Message-tool intent guidance**: System prompt guidance now includes explicit send/post/DM/notify triggers, send parameter guidance (`to` + message), and reply suppression token handling for tool-only sends.
- **Action alias + target normalization**: Message action normalization now supports natural aliases (`dm`, `post`, `reply`, `respond`, `history`, `fetch`, `lookup`, `whois`) and normalizes Discord prefixes/mentions.
- **Tool description enrichment**: `message` tool descriptions now emphasize natural-language intent phrases and enumerate current/other configured Discord channels with supported actions.
- **Single-call DM targeting**: `send` now resolves user targets inline (IDs, mentions, usernames/display names with guild context), including fallback via `user`/`username` when no explicit channel target is passed.
- **Discord action API flexibility**: `/api/discord/action` now accepts normalized aliases and extended send payload fields (`components`, `contextChannelId`, threading/message mutation fields).

### Fixed

- **Structured target-resolution errors**: Member/user lookup failures now return structured JSON errors with disambiguation candidates and actionable hints.
- **Ambiguous target handling**: Added `resolveAmbiguous` support (`error|best`) to allow safe candidate return or best-match auto-resolution for member/user lookups.
- **Duplicate send-reply leakage**: Gateway chat responses now strip the message-send silent reply token and normalize final user-visible success text.

## [0.2.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.7)

### Added

- **Private approval slash command**: Added `/approve` with private (ephemeral) responses for `view`, `yes`, `session`, `agent`, and `no`, including optional `approval_id`.
- **Static model context-window catalog**: Added curated context-window mappings (Claude/Gemini/GPT-5 families) plus family-aware model-id fallback matching for session status metrics without runtime model-list fetches.
- **Discord command access + output controls**: Added runtime config support for `discord.commandMode`, `discord.commandAllowedUserIds`, `discord.textChunkLimit`, and `discord.maxLinesPerMessage`.
- **HybridAI completion budget control**: Added `hybridai.maxTokens` runtime setting and request wiring (`max_tokens`) for container model calls.

### Changed

- **Approval prompt visibility in Discord**: Channel responses now post a minimal “approval required” notice and move full approval details/decisions into private slash-command responses (`/approve`), matching the visibility pattern of `/status`.
- **Discord command handler context**: Command execution now receives invoking `userId` and `username` so approval actions can be scoped to the requesting user.
- **Discord slash command discoverability**: `/status` and `/approve` are now upserted globally for DM visibility while guild-only authorization checks remain enforced in servers.
- **Discord free-mode message relevance gating**: Free-mode replies now skip low-signal acknowledgements/URL-only chatter and avoid jumping in when other users are explicitly mentioned.
- **Status context usage reporting**: Session status now derives context usage from usage telemetry and static model context-window resolution instead of char-budget estimation only.
- **Approval parsing and trust scoping**: Approval response parsing now handles mention-prefixed/batched messages, and network trust scopes now normalize hosts to broader domain scopes.
- **Prompt dump diagnostics**: `data/last_prompt.jsonl` now includes media context plus allowed/blocked tool lists for richer debugging context.

### Fixed

- **Google Images/Lens upload compatibility**: `browser_upload` now supports CSS-selector targets and automatically falls back from wrapper refs to detected `input[type="file"]` selectors when upload fails with non-input elements.
- **Install-root container bootstrap**: CLI container readiness checks now resolve the package install root, preventing false build failures when invoked from non-package working directories.
- **DM slash command registration regression**: Restored reliable discovery/usage of HybridClaw slash commands in Discord DMs.

## [0.2.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.6)

### Added

- **Memory consolidation runtime controls**: Added `memory.decayRate` and `memory.consolidationIntervalHours` config support, plus gateway-managed periodic consolidation scheduling.
- **Scheduler job runtime metadata**: Added optional `scheduler.jobs[].name` / `description`, persisted `nextRunAt`, and scheduler status surfaces for runtime visibility.
- **Scheduler status API typing**: Added gateway status typing for scheduler jobs (`id`, `name`, `description`, `enabled`, `lastRun`, `lastStatus`, `nextRunAt`, `disabled`, `consecutiveErrors`).
- **CLI version flag**: Added top-level `hybridclaw --version` / `-v`.
- **Memory substrate architecture**: Added full SQLite-backed memory layers for structured KV (`kv_store`), semantic memory (`semantic_memories` with optional embeddings), knowledge graph (`entities` + `relations`), canonical cross-channel sessions, and usage events.
- **Knowledge graph model + APIs**: Added typed entity/relation enums (with custom value support), relation traversal query APIs, and normalized serialization/parsing for graph properties.
- **Canonical cross-channel sessions**: Added `canonical_sessions` persistence keyed by `(agent_id, user_id)` with rolling window retention, compaction summaries, and current-session exclusion support at recall time.
- **Usage aggregation layer**: Added `usage_events` persistence plus aggregation queries (daily/monthly totals, by-agent, by-model, and daily breakdown) and gateway `usage` command surface.
- **JSONL session export tools**: Added manual `export session [sessionId]` command and automatic compaction exports to `.session-exports/` for debugging and human review.
- **Memory service abstraction**: Added `MemoryService` + pluggable backend interface for session/memory access, semantic recall, knowledge graph APIs, canonical recall, and compaction helpers.
- **Memory consolidation engine**: Added consolidation engine + report model for periodic semantic decay operations.
- **Discord command namespace expansion**: Added `usage` and `export` command parsing support.
- **Coverage expansion**: Added comprehensive memory/DB unit tests (`tests/memory-service.test.ts`) and Discord parsing coverage for `usage`.

### Changed

- **Session compaction controls**: Added token-budget compaction knobs (`sessionCompaction.tokenBudget`, `sessionCompaction.budgetRatio`) and exposed them in config normalization + example config.
- **Gateway runtime scheduling**: Gateway now starts/restarts memory consolidation when runtime config changes and stops it cleanly on shutdown.
- **Heartbeat memory path**: Heartbeat turns now use `MemoryService` for session retrieval, prompt-memory context, and turn persistence.
- **Scheduler observability depth**: Scheduler now tracks and persists `nextRunAt`, includes job labels in logs, and keeps runtime state synchronized for status consumers.
- **Approval UX wording**: Red-tier approval prompt now instructs users to deny with `no` (alias `4`) instead of `skip`.
- **Prompt wording clarity**: Session summary hook text now explicitly frames memory as compressed/recalled durable context.
- **Runtime hygiene sweep**: Applied project-wide lint/import-order/format cleanup across gateway/runtime modules (audit, Discord channels, container runtime, onboarding, observability, skills/security, and Vitest configs) without behavior changes.
- **Schema migrations**: Replaced ad-hoc bootstrapping with versioned `user_version` migrations (including forward-version guard) and migration records.
- **Memory context injection**: Gateway prompt assembly now includes canonical cross-channel recall (summary + recent messages) while excluding the current session to avoid duplicate context.
- **SQLite migration baseline**: Introduced schema version `4` with explicit `user_version` migrations for canonical and usage tables.
- **SQLite concurrency defaults**: Database initialization now enforces `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=5000` for better concurrent read behavior.
- **Gateway memory integration**: Gateway flows now route session/history/memory operations through `MemoryService`, append canonical turns after successful responses, and record usage events from model telemetry.
- **Compaction instrumentation**: Session maintenance now exports compacted snapshots to JSONL and records richer compaction diagnostics.
- **Scheduled usage accounting**: Isolated scheduled task runs now record usage events for aggregation parity with interactive turns.

## [0.2.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.5)

### Added

- **Trusted-coworker approval flow**: Added green/yellow/red approval runtime with contextual red prompts and support for `yes`, `yes for session`, `yes for agent`, and `skip` (including `1/2/3/4` shorthand replies).
- **TUI approval selector**: Added an interactive TUI approval menu for pending red actions to reduce reply friction while preserving explicit consent.
- **Agent-scoped approval trust persistence**: Added durable per-agent trust state in `.hybridclaw/approval-trust.json` for `yes for agent` decisions.

### Changed

- **Approval policy location**: Moved policy configuration from `.claude/policy.yaml` to `.hybridclaw/policy.yaml` and updated workspace bootstrap seeding/docs accordingly.
- **Yellow-tier timing**: Increased yellow implicit approval countdown from 2s to 5s and simplified yellow narration text.
- **CI quality gates**: Updated CI to install container dependencies and enforce changed-file Biome checks plus root/container TypeScript lint before running unit tests.

### Fixed

- **Pinned red trust behavior**: Pinned-red actions now correctly reject session/agent trust promotion and fall back to one-time approval only.
- **Approval audit classification**: Approval audit events now mark `approved_agent` decisions as approved and include richer approval reason metadata.

## [0.2.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.4)

### Added

- **Dynamic Discord self-presence states**: Added health-aware presence management that maps runtime state to Discord status (`online`, `idle`, `dnd`) and applies maintenance `invisible` presence during shutdown.
- **Config-backed proactive scheduler jobs**: Added `scheduler.jobs[]` runtime jobs with `cron`/`every`/`at` schedules, `agent_turn`/`system_event` actions, and `channel`/`last-channel`/`webhook` delivery targets.
- **Scheduler metadata persistence for config jobs**: Added atomic persisted state at `data/scheduler-jobs-state.json` for per-job `lastRun`, `lastStatus`, `consecutiveErrors`, `disabled`, and one-shot completion tracking.
- **Discord humanization behaviors**: Added time-of-day/weekend pacing, conversation cooldown scaling after long back-and-forth, selective silence in active group channels, short-ack read-without-reply reactions, and reconnect startup staggering.

### Changed

- **Scheduler execution model**: Scheduler now co-schedules legacy DB tasks and config jobs in one timer loop with consistent due-time arming and persisted per-job error recovery behavior.
- **Discord inbound debounce behavior**: Debounce batching now skips immediate flush delays for commands/media and keeps per-channel debounce tuning for normal chat messages.
- **Documentation sync for Discord humanization/scheduler controls**: Updated README and site docs to cover health-driven presence, proactive job config, and human-like reply pacing behavior.

### Fixed

- **Uncanny Discord response timing**: Reduced robotic burst behavior by adding natural delay variation over long exchanges and reconnect bursts.
- **Over-eager group replies**: Free-mode channels now avoid unnecessary follow-up replies when another participant likely already answered.

## [0.2.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.3)

### Added

- **Discord channel policy config**: Added typed runtime config support for `discord.groupPolicy` (`open`/`allowlist`/`disabled`), `discord.freeResponseChannels`, and per-guild/per-channel mode overrides at `discord.guilds.<guildId>.channels.<channelId>.mode`.
- **Discord channel mode slash command**: Added `/channel-mode` with `off`, `mention`, and `free` options to set the active guild channel behavior directly from Discord.
- **Gateway channel control commands**: Added `channel mode` and `channel policy` command flows for inspecting/updating Discord channel response behavior via `!claw` commands.

### Changed

- **Discord trigger enforcement**: Guild message handling now applies channel mode + group policy before normal trigger checks, while still allowing prefixed commands in disabled channels.
- **Activation/status labeling**: Runtime status output now reflects `disabled`/`allowlist`/mixed free-channel activation modes instead of only legacy mention/all-messages labels.

## [0.2.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.2)

### Added

- **Discord image attachment ingest/cache**: Added receive-time image ingest with local cache under `data/discord-media-cache`, preserving attachment order and carrying `path`, `mimeType`, `sizeBytes`, and `originalUrl` per media item.
- **Structured media context pipeline**: Added typed media payload (`MediaPaths`/`MediaUrls`/`MediaTypes` equivalents) from Discord runtime through gateway/container request boundaries.
- **Attachment vision tools**: Added `vision_analyze` (and `image` alias) for Discord-uploaded image analysis using local cached paths first, with Discord CDN URL fallback.
- **Native multimodal injection**: Added direct image-part injection for vision-capable models, with automatic retry without image parts if the model rejects multimodal payloads.
- **Scoped Vitest test configs**: Added dedicated `vitest.{unit,integration,e2e,live}.config.ts` files and matching npm scripts (`test:unit`, `test:integration`, `test:e2e`, `test:live`, `test:watch`) for explicit suite boundaries.

### Changed

- **Discord channel module layout**: Completed migration of Discord runtime internals into `src/channels/discord/*`, including `runtime.ts` and `stream.ts`, and removed legacy root-level `src/discord.ts` shim.
- **Image-question tool routing**: Discord image questions now prioritize attachment vision (`vision_analyze`) and block `browser_vision` unless the user explicitly asks about the active browser tab/page.
- **Browser vision scope guidance**: Updated `browser_vision` tool description to clarify it is for browser-page tasks only, not Discord-uploaded files.
- **Test runner strategy**: Switched from compiled test artifacts (`dist-tests` + `tsconfig.tests.json`) to direct TypeScript execution via Vitest.
- **Test file location and conventions**: Moved basic test files from `src/*.test.ts` to `tests/` and aligned naming/scoping conventions for unit/integration/e2e/live suites.

### Fixed

- **Discord image analysis fallback behavior**: Added safer cache/CDN fallback handling and guardrails (Discord CDN allowlist, size/type limits, per-image success/failure logging) to avoid brittle image-analysis failures.
- **Regression coverage for wrong vision tool selection**: Added basic regression test coverage that Discord image questions should not route to browser screenshot vision.

## [0.2.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.1)

### Added

- **Discord `message` tool actions**: Added OpenClaw-style `message` tool support in the container with `read`, `member-info`, and `channel-info` actions, routed via the gateway API.
- **Gateway Discord action endpoint**: Added `POST /api/discord/action` to execute Discord context actions for tools and automated runs.

### Changed

- **Discord presence handling**: Switched from prompt-injected presence snapshots to cache-backed presence data returned by `member-info` (`status` + `activities`) when available.
- **Discord context guidance**: Updated safety prompt policy to explicitly route recap/member lookup questions through `message` tool actions instead of guessing.
- **Tool allowlists**: Enabled `message` in heartbeat and base subagent allowed tool sets for delegated and automated workflows.
- **Container gateway auth context**: Container input now carries gateway base URL/token and maps loopback hosts to `host.docker.internal` for in-container API reachability.
- **Gateway token fallback**: Runtime now generates an internal gateway API token when no explicit token is configured, while preserving env/config overrides.

## [0.2.0](https://github.com/HybridAIOne/hybridclaw/tree/v0.2.0)

### Added

- **Personality switcher skill**: Added `skills/personality/SKILL.md` with `/personality` command workflow (`list`, `set`, `reset`) and a 25-profile persona set (including expert, style, and role personas like `pirate`, `noir`, `german`, `coach`, `doctor`, `soldier`, and `lawyer`).
- **Ralph loop runtime mode**: Added configurable autonomous iteration (`proactive.ralph.maxIterations`) in the container tool loop. When enabled, turns continue automatically until the model emits `<choice>STOP</choice>` (or the configured loop budget is reached).
- **Ralph command controls**: Added gateway/TUI command support for `ralph on|off|set <n>|info`, with immediate current-session container restart to apply loop settings without waiting for idle recycle.
- **Skill creator authoring toolkit**: Added bundled `skills/skill-creator/` (invocable skill, references, and helper scripts) for initializing, validating, packaging, and generating `agents/openai.yaml` metadata for new skills.
- **Discord context enrichment pipeline**: Added pending guild-history context, participant alias memory, `@name` mention-to-ID rewrite support, and optional per-channel presence snapshots for better grounded Discord replies.

### Changed

- **Personality persistence contract**: Standardized the managed `SOUL.md` personality block to `Name`, `Definition`, and `Rules`, so active persona behavior is fully file-driven.
- **Personality style policy**: Updated persona rules so style signals are explicitly visible for the active personality (instead of only a subset).
- **Personality skill prompt mode**: Set personality switching to command-only behavior (`always: false`, `disable-model-invocation: true`) to avoid per-turn prompt overhead while keeping `/personality` invocations available.
- **Workspace AGENTS template behavior**: Updated `templates/AGENTS.md` group-chat guidance with explicit "Quality > quantity" speaking rules and emoji-reaction social-signal policy (`React Like a Human`, one reaction per message).
- **Runtime self-awareness hook**: Prompt assembly now always injects runtime metadata (`version`, UTC date, model/default model, chatbot/channel/guild IDs, node/OS/host/workspace) and keeps it active in `minimal` mode.
- **Discord runtime controls**: Added and hot-wired `discord.{guildMembersIntent,presenceIntent,respondToAllMessages,commandsOnly,commandUserId}` config behavior for intent selection, trigger policy, and command-user authorization.
- **Gateway status reporting**: `status` command output now includes the running HybridClaw version line.

## [0.1.24](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.24)

### Added

- **Discord edit-in-place streaming pipeline**: Added end-to-end assistant text delta streaming from container runtime to Discord delivery, including NDJSON `text` events and incremental Discord message edits.
- **Discord stream/chunk primitives**: Added `src/discord-stream.ts` (stream lifecycle manager with throttled edits and rollover) and `src/chunk.ts` (boundary-aware chunking with code-fence preservation and line limits).
- **Discord conversational event handling**: Added message debounce batching, in-flight run tracking, message edit/delete interruption handling, and thumbs-down reaction feedback capture for subsequent context.

### Changed

- **Discord reply delivery semantics**: Replaced fixed 2000-char truncation with complete multi-message delivery and chunk-safe send/edit behavior.
- **Discord responsiveness model**: Message handling now keeps typing indicators alive during long turns, updates presence while processing, and acknowledges queued work with processing reactions.
- **Discord context assembly**: Conversation turns now prepend reply-chain/thread context and include parsed attachment context (inline text/code where readable, metadata fallback for unsupported types).

### Fixed

- **Long response truncation**: Removed `.slice(0, 2000)` response truncation paths that dropped tail content and broke code blocks.
- **Perceived Discord stalls**: Fixed single-shot typing behavior by introducing a periodic typing loop for long-running turns.
- **Mid-turn user correction handling**: Edited/deleted source messages now cancel in-flight processing and clean up partial streamed output to prevent orphaned replies.
- **Screenshot reply verbosity in Discord**: Image-attachment responses now suppress workspace-path narration and default to concise delivery text (`Here it is.`/`Here they are.`).

## [0.1.23](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.23)

### Added

- **Token usage observability fields**: `model.usage` audit events now include prompt/completion/total token counts (API-reported when available, deterministic estimates as fallback), model-call counts, and char-level prompt/completion sizing.
- **Context optimization telemetry**: Added `context.optimization` audit events with history compression statistics (per-message truncation count, dropped chars/messages, and applied history budgets).

### Changed

- **Runtime-config migration logging clarity**: Startup schema normalization now logs a dedicated `normalized config schema vN` message when version is unchanged, instead of reporting a misleading `migrated ... from vN to vN`.
- **History prompt assembly**: Conversation history now applies per-message truncation plus head/tail-aware budget compression to reduce token load while preserving recent context.
- **Bootstrap file truncation strategy**: Oversized workspace context files now use head/tail truncation (70/20 split) instead of head-only clipping.
- **Prompt mode tiers**: Prompt hooks now support `full`/`minimal`/`none` modes; pre-compaction memory flush uses `minimal` mode to reduce static prompt overhead.

### Fixed

- **Local runtime-state git noise**: Added `.hybridclaw/` to `.gitignore` so container image fingerprint state files are no longer reported as untracked changes.

## [0.1.22](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.22)

### Added

- **Skills trust scanner**: Added `src/skills-guard.ts` with Hermes-derived regex threat detection (exfiltration, prompt injection, destructive ops, persistence, reverse shells, obfuscation, supply chain, credential exposure), structural checks (file count/size limits, binary blocking, symlink escape checks), and invisible-unicode detection.
- **Skill scan cache**: Added mtime-signature + content-hash scanner caching to skip re-scan on unchanged skills.
- **Extended SKILL frontmatter**: Added support for `always`, `requires.bins`, `requires.env`, and `metadata.hybridclaw.{tags,related_skills}` while preserving backward compatibility for existing fields.

### Changed

- **Skill discovery tiers**: Expanded skill discovery precedence to `extra < bundled < codex < claude < agents-personal < agents-project < workspace`, including `config.skills.extraDirs[]` and `.agents/skills` interop paths.
- **Skill prompt embedding modes**: Implemented Always/Summary/Hidden behavior via frontmatter flags (`always`, `disable-model-invocation`) with `maxAlwaysChars=10000`, `maxSkillsPromptChars=30000`, and `maxSkillsInPrompt=150`.
- **Skill eligibility gating**: Skills with unmet `requires` are now silently excluded from both prompt availability and slash-command resolution.
- **Skill slash commands**: Added command-name sanitization (32-char max), reserved built-in command blocking, and deterministic collision deduplication (`-2`, `-3`, ...), while keeping `/skill name`, `/skill:name`, and `/<name>` invocation compatibility.
- **Web tool routing guidance**: Tool descriptions and runtime prompt guidance now include explicit `web_fetch` vs browser decision rules, concrete SPA/auth/app categories, and quantified cost asymmetry.
- **web_fetch escalation signaling**: `web_fetch` now emits structured escalation hints (`javascript_required`, `spa_shell_only`, `empty_extraction`, `boilerplate_only`, `bot_blocked`) and surfaces them in tool output for browser fallback routing.
- **Browser extraction steering**: `browser_navigate` responses now include text preview metadata and explicit next-step hints (`browser_snapshot` with `mode="full"`), and docs/prompts now clarify that `browser_pdf` is export-only (not text extraction).

## [0.1.21](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.21)

### Added

- **Browser tool expansion**: Added `browser_vision`, `browser_get_images`, `browser_console`, and `browser_network` to the container browser toolset and subagent allowlists.
- **Frame-aware browser interactions**: Added optional `frame` targeting to browser interaction tools and exposed iframe metadata in browser snapshots.
- **Discord artifact delivery path**: Added proactive/delegation artifact propagation so generated screenshot/PDF outputs can be attached to Discord messages.

### Changed

- **Vision request payload policy**: Browser vision requests now always send a single-message payload with `enable_rag: false` and include required active request context (`baseUrl`, `apiKey`, `model`, `chatbot_id`).
- **Browser snapshot modes**: Added explicit snapshot `mode` support (`default`, `interactive`, `full`) for tighter interactive-only dumps.

### Fixed

- **Delegation attachment gap**: Resolved delegated/scheduled tool-result path that previously posted text-only proactive responses while omitting generated artifacts.
- **Bot-detection signaling**: Browser navigation responses now emit structured warning hints when known anti-bot/verification titles are detected.

## [0.1.20](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.20)

### Added

- **Browser auth policy clarification**: Added explicit runtime guidance that user-directed login/auth-flow testing is allowed with browser tools on the requested domain.

### Changed

- **Persistent browser login continuity**: Browser tooling now persists per-session profile/state by default (`AGENT_BROWSER_PROFILE` + `AGENT_BROWSER_SESSION_NAME`) with configurable overrides (`BROWSER_PERSIST_PROFILE`, `BROWSER_PERSIST_SESSION_STATE`, `BROWSER_PROFILE_ROOT`, `BROWSER_CDP_URL`).
- **Safety prompt alignment**: System safety hook now explicitly rejects fabricated “public-only/unauthenticated browser” limitations and prioritizes real tool/policy outcomes.
- **Documentation refresh**: Updated README and website docs (`docs/index.html`) with authenticated browser-flow support and browser session persistence behavior.

### Fixed

- **Audit secret leakage risk**: Structured audit tool-call arguments now redact sensitive fields (password/token/secret/etc.), including `browser_type.text`, to avoid credential plaintext in audit trails.

## [0.1.19](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.19)

### Added

- **Observability ingest exporter**: Added structured audit export to HybridAI via `POST /api/v1/agent-observability/events:batch` with cursor-based delivery, payload/event caps, and local runtime diagnostics in `GET /api/status`.
- **Observability token cache store**: Added persistent SQLite token cache (`observability_ingest_tokens`) for bot-scoped ingest tokens used by observability push.
- **Gateway admin shutdown endpoint**: Added `POST /api/admin/shutdown` for graceful local gateway termination and restart workflows.

### Changed

- **Token lifecycle flow**: Observability ingest token management now uses `POST /api/v1/agent-observability/ingest-token:ensure` (no legacy token-route compatibility paths).
- **Gateway lifecycle handling**: `hybridclaw gateway restart` and stop/restart behavior now handle managed and unmanaged gateway ownership paths more reliably.
- **Documentation refresh**: Updated README and website docs (`docs/index.html`) with observability push/token behavior, restart guidance, and operational visibility messaging.

### Fixed

- **Observability auth recovery**: Ingest auth failures now trigger token refresh attempts against the v1 ensure endpoint before pausing export.
- **Gateway status diagnostics**: Status responses now include richer observability state and PID-aware runtime diagnostics for easier troubleshooting.

## [0.1.18](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.18)

### Added

- **Forensic audit trail**: Added append-only wire logs at `data/audit/<session>/wire.jsonl` with SHA-256 hash chaining for tamper-evident immutability.
- **Structured audit storage**: Added normalized SQLite `audit_events` and `approvals` tables for searchable event history and denied-command reporting.
- **Audit verification and search CLI**: Added `hybridclaw audit recent|search|approvals|verify` command suite, including hash-chain integrity verification.
- **Instruction integrity CLI**: Added `hybridclaw audit instructions [--approve]` to verify and locally approve core instruction markdown hashes (`AGENTS.md`, `SECURITY.md`, `TRUST_MODEL.md`) via `data/audit/instruction-hashes.json`.
- **TUI instruction approval gate**: Added TUI startup enforcement that blocks on unapproved instruction changes and prompts the user for interactive approval.
- **Instruction approval audit events**: Added structured `approval.request` and `approval.response` events for instruction approvals (`action=instruction:approve`) so approvals/denials appear in the audit trail.

### Changed

- **Audit command routing**: Enforced audit operations as top-level CLI commands (`hybridclaw audit ...`) and removed gateway-audit passthrough ambiguity.
- **Policy document split**: Moved onboarding acceptance policy to `TRUST_MODEL.md` and repurposed `SECURITY.md` for technical agent/runtime security guidelines.
- **Runtime safety prompt source**: Runtime safety guardrails now include the `SECURITY.md` document content directly in the system prompt.

## [0.1.17](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.17)

### Added

- **Push-based delegation tool**: Added `delegate` side-effect orchestration so subagent tasks auto-announce on completion without parent polling.
- **Delegation runtime manager**: Added queue-backed delegation execution with configurable concurrency, depth, and per-turn limits.
- **Proactive active-hours policy**: Added configurable active-hours gating and optional off-hours queueing for proactive outbound messages.
- **Container extension hooks**: Added runtime lifecycle hook points around model/tool execution with a built-in proactive security hook.
- **Multi-mode delegation interface**: Added `delegate` modes for `single`, `parallel`, and `chain` (with `{previous}` step interpolation), plus per-task and per-run model overrides.
- **Delegation result metadata**: Added structured delegated completion transcripts with per-task status, duration, attempts, model, and tool usage, alongside concise user-facing summaries.
- **Automatic stale container rebuild detection**: Added startup fingerprint checks for container sources so `gateway`/`tui` can rebuild the runtime image automatically when stale.

### Changed

- **Prompt hook pipeline**: Added `proactivity` hook to explicitly guide autonomous memory capture, session recall, and delegation strategy.
- **Container resilience**: HybridAI requests now use bounded exponential retry for transient API/network failures.
- **Gateway status output**: `status` now reports live delegation queue activity.
- **LLM delegation guidance**: Parent system prompt now includes a full subagent delegation playbook (when to delegate, when not to, anti-patterns, context checklist, and decomposition heuristics).
- **Subagent prompt contract**: Delegated child sessions now receive explicit role/identity constraints and a required structured final output format (`Completed`, `Files Touched`, `Key Findings`, `Issues / Limits`).
- **Depth-aware delegation capability**: Non-leaf delegated sessions can orchestrate further delegation within max depth; leaf delegates are explicitly restricted.
- **Container startup policy**: Container readiness now defaults to `if-stale` rebuild behavior and supports env override via `HYBRIDCLAW_CONTAINER_REBUILD=if-stale|always|never`.

### Fixed

- **Delegation turn-budget accounting**: Depth-rejected delegations no longer consume per-turn delegation budget, preventing false limit exhaustion.

## [0.1.16](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.16)

### Added

- **Built-in browser toolset**: Added `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_press`, `browser_scroll`, `browser_back`, `browser_screenshot`, `browser_pdf`, and `browser_close` in the container runtime.
- **Browser runtime module**: Added a dedicated browser tooling layer with per-session socket isolation and normalized JSON responses for tool calls.

### Changed

- **Preinstalled browser stack in container image**: Container build now includes `agent-browser`, `playwright`, and preinstalled Chromium/headless-shell binaries for immediate browser tool availability.
- **Browser runtime hardening**: Browser subprocesses now use workspace-backed runtime/cache paths and explicit Playwright browser path wiring to avoid permission/cache issues across UID modes.
- **Docs updates**: Updated README and website docs tool catalog to include browser automation capabilities and preinstall behavior.

### Fixed

- **Browser tool startup failures**: Resolved `npm ENOENT/EACCES` and Playwright executable-missing errors observed during runtime tool execution in persistent containers.

## [0.1.15](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.15)

### Fixed

- **Program creation workflow enforcement**: Implementation requests now enforce file-first behavior (write/edit on disk before response), disallow shell-based file authoring shortcuts (`heredoc`, `echo` redirects, `sed`, `awk`), and require explicit run/offer-run behavior after file changes.

## [0.1.14](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.14)

### Fixed

- **Website build timeout regression**: Increased default container request timeout from `60s` to `300s` and upgraded `bash` tool execution timeouts (configurable per call) so longer build/test commands return actionable errors instead of premature timeout failures.

## [0.1.13](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.13)

### Changed

- **Release/version sync**: Bumped package and container versions to `0.1.13` after `0.1.12` npm publication.
- **Docs alignment**: Kept README/changelog aligned with the `config.json` runtime + `.env` secrets model.

## [0.1.12](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.12)

### Added

- **Website social metadata**: Added Open Graph and Twitter card metadata for `docs/index.html` so link previews render consistently.
- **Local favicon assets**: Added HybridAI favicon files under `docs/static/` and wired website favicon + Apple touch icon tags.

### Changed

- **Onboarding config persistence**: Default bot selection now persists to `config.json` (`hybridai.defaultChatbotId`) while `.env` is now treated as secrets-only.
- **Legacy bot-id migration**: Runtime now auto-migrates `HYBRIDAI_CHATBOT_ID` from `.env` into `config.json` when present and no configured default exists.
- **Onboarding/TUI color themes**: Added adaptive light/dark terminal palettes with readable high-contrast output on light backgrounds.

### Fixed

- **Default bot retention in onboarding**: Pressing Enter on bot selection now keeps the existing configured bot instead of silently switching to the first API bot.
- **Gateway bot guidance text**: Missing-bot errors now point to `hybridai.defaultChatbotId` in `config.json` instead of legacy env instructions.

## [0.1.11](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.11)

### Fixed

- **Missing API key startup crash**: Import-time `HYBRIDAI_API_KEY` validation was moved to runtime access so `hybridclaw tui` now prints onboarding guidance instead of a stack trace when credentials are missing.

## [0.1.10](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.10)

### Fixed

- **Postinstall hang during npm install**: Removed the root `postinstall` hook that could cause installs to stall.

## [0.1.9](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.9)

### Changed

- **Scoped npm install docs**: Updated docs install snippets and copy button text to use `npm install -g @hybridaione/hybridclaw`.
- **Postinstall setup flow**: Root `postinstall` now installs container dependencies and conditionally builds when source files are present.

## [0.1.8](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.8)

### Added

- **Live tool streaming in TUI**: Tool usage lines now stream with explicit tool names and emoji prefixes as they start, keeping operators informed during execution.

### Changed

- **TUI tool output formatting**: Tool usage output was restored with intentional indentation and compact summary replacement behavior.

### Fixed

- **Tool visibility regression**: Tool call logs are no longer swallowed into final output and are now shown at execution time.
- **Gateway startup messaging**: `hybridclaw tui` no longer prints verbose gateway logs during startup and now uses concise gateway presence/startup status messages.

## [0.1.7](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.7)

### Added

- **Live TUI tool progress streaming**: `hybridclaw tui` now displays tool execution starts as they happen via gateway streaming events.

### Changed

- **Tool output UX**: Tool lines now use a consistent jellyfish prefix and indentation, and interim tool lines are replaced with a final compact `tools` list after completion.

### Fixed

- **Tool usage visibility**: Tool calls are now shown during execution instead of only briefly at the end, so the operator sees `tool` usage flow in real time.

## [0.1.6](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.6)

### Added

- **Container image bootstrap in CLI**: `hybridclaw gateway` and `hybridclaw tui` now verify the `hybridclaw-agent` container image at startup and attempt `npm run build:container` automatically when missing.
- **User-friendly env var failures**: Startup now detects missing required environment variables and prints actionable hints instead of raw stack traces.
- **Simplified install flow**: Root `npm install` now drives container dependency setup through a dedicated setup script, so users no longer need a separate container install step in the quickstart.

### Changed

- **Onboarding runtime checks**: The CLI command flow now includes a shared container-readiness guard for startup paths, with non-interactive-friendly behavior.

## [0.1.5](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.5)

### Added

- **Explicit trust-model acceptance in onboarding**: Added a required security acceptance gate in onboarding before credentials are used, with operator confirmation token flow and policy metadata persistence.
- **Typed runtime config system**: Added `config.json` runtime configuration with schema-style normalization, safe defaults, validation, and first-run auto-generation (`config.example.json` as reference).
- **Runtime config hot reload**: Added file-watch based hot reload for runtime settings (including heartbeat/model/prompt-hook toggles) without full process restart for most knobs.
- **Security policy document**: Added `SECURITY.md` defining trust model boundaries, operator responsibilities, data handling expectations, and incident guidance.
- **Prompt hook pipeline**: Added formal prompt orchestration hooks (`bootstrap`, `memory`, `safety`) via `src/prompt-hooks.ts`.
- **MIT license**: Added a root `LICENSE` file with MIT license text.
- **HybridAI branding assets**: Added local HybridAI logo assets for landing page branding and navigation.

### Changed

- **Configuration model**: Shifted behavior/configuration defaults from env-only to typed `config.json`; `.env` now primarily carries secrets.
- **Prompt assembly architecture**: Replaced inline system-prompt composition in conversation/session-maintenance paths with the reusable hook pipeline.
- **Gateway heartbeat lifecycle**: Gateway now reacts to hot-reloaded config changes for heartbeat-relevant settings and restarts heartbeat accordingly.
- **Landing page positioning**: Refined site messaging toward enterprise value, security posture, digital coworker framing, and clearer USP comparison.
- **npm package scope**: Renamed the publish target from `hybridclaw` to `@hybridaione/hybridclaw` and set scoped publish access to public for npm organization publishing.

## [0.1.4](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.4)

### Added

- **Shared gateway protocol types**: Added `src/gateway-types.ts` to centralize gateway request/response types and command rendering helpers used by service/client layers.
- **Lint scripts**: Added `lint` scripts in both root and `container/` packages using strict TypeScript checks (`--noUnusedLocals --noUnusedParameters`).
- **HybridAI onboarding flow**: Added interactive `hybridclaw onboarding` and automatic startup onboarding when `HYBRIDAI_API_KEY` is missing, with browser-driven account creation/login guidance, API key validation, and `.env` persistence.
- **First-run env bootstrap**: Onboarding now auto-creates `.env` from `.env.example` when `.env` is missing.

### Changed

- **Gateway-only Discord runtime**: `gateway` now starts Discord integration automatically when `DISCORD_TOKEN` is set.
- **CLI simplification**: Removed standalone `serve` command; Discord is managed by `gateway`.
- **Gateway API contract simplification**: Removed compatibility aliases/fallbacks for command and chat payloads; APIs now use the current request schema only.
- **Onboarding endpoint configuration**: Onboarding now always uses fixed HybridAI paths under `HYBRIDAI_BASE_URL` (`/register`, `/verify_code`, `/admin_api_keys`) without separate endpoint env overrides.
- **Onboarding prompt UX polish**: Registration/login prompts are now single-line and non-indented, with clearer icon mapping by step (`⚙️` setup/meta, `👤` registration/account choice, `🔒` authentication, `🔑` API key input, `⌨️` bot selection, `🪼` bot list title).
- **Onboarding login flow cleanup**: Removed the redundant standalone API key page info line and kept the browser-driven auth/key retrieval flow focused on one prompt per action.

### Removed

- **Legacy workspace migration shim**: Removed old session-workspace migration path handling from IPC bootstrap code.
- **Unused health helper**: Removed unused `getUptime()` export from `src/health.ts`.

## [0.1.3](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.3)

### Added

- **Gateway-first runtime**: Added dedicated gateway entrypoint (`src/gateway.ts`) and shared gateway service layer (`src/gateway-service.ts`) to centralize chat handling, commands, persistence, scheduler, and heartbeat.
- **Gateway client module**: Added reusable HTTP client (`src/gateway-client.ts`) for thin adapters to call gateway APIs.
- **Web chat interface**: Added `/chat` UI (`site/chat.html`) with session history, new conversation flow, empty-state CTA, and in-chat thinking indicator.
- **Gateway HTTP API surface**: Added `/api/status`, `/api/history`, `/api/chat`, and `/api/command` endpoints with optional bearer auth and localhost-only fallback.

### Changed

- **Adapters simplified**: Discord (`serve`) and TUI now operate as thin gateway clients instead of hosting core runtime logic locally.
- **CLI and scripts**: Updated command descriptions and npm scripts so `gateway` is the primary runtime (`dev`/`start` now launch gateway).
- **Gateway HTTP server role**: `src/health.ts` now serves health, API routes, and static web assets.
- **Configuration and docs**: Added gateway-related env vars (`HEALTH_HOST`, `WEB_API_TOKEN`, `GATEWAY_BASE_URL`, `GATEWAY_API_TOKEN`) and updated `.env.example`/`README.md`.
- **Container runtime toolchain**: Agent container image now includes `python3`, `pip`, and `uv` in addition to existing `git`, `node`, and `npm` tooling

### Fixed

- **TUI startup branding**: Restored the ASCII art startup logo in the TUI banner.

## [0.1.2](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.2)

### Added

- **Memory tool**: Added a new `memory` container tool with actions (`read`, `append`, `write`, `replace`, `remove`, `list`, `search`) for durable workspace memory files: `MEMORY.md`, `USER.md`, and `memory/YYYY-MM-DD.md`
- **Session search summaries**: Added a `session_search` tool that searches historical transcript archives and returns ranked per-session summaries with key matching snippets
- **Automatic transcript archiving**: Host now mirrors conversation turns into `<agent workspace>/.session-transcripts/*.jsonl` for long-term search and summarization
- **Session compaction module**: Added automatic conversation compaction with persisted session summaries and DB metadata (`session_summary`, `summary_updated_at`, `compaction_count`, `memory_flush_at`)
- **Pre-compaction memory flush**: Added a pre-compaction flush turn that runs with `memory`-only tool access to persist durable notes before old turns are summarized/pruned

### Changed

- **Prompt context assembly**: Discord, TUI, and heartbeat sessions now inject persisted `session_summary` context into the system prompt alongside bootstrap files and skills
- **Compaction execution model**: Discord and TUI now run compaction in the background after sending the assistant reply, preserving responsive UX
- **Configuration surface**: Added new `.env` knobs for compaction and pre-compaction flush thresholds/limits (`SESSION_COMPACTION_*`, `PRE_COMPACTION_MEMORY_FLUSH_*`)

## [0.1.1](https://github.com/HybridAIOne/hybridclaw/tree/v0.1.1)

### Added

- **Skills system**: `SKILL.md`-compatible discovery with multi-source loading (managed `~/.codex/skills`, `~/.claude/skills`, project `skills/`, agent workspace `skills/`) and precedence-based resolution
- **Skill invocation**: Explicit `/skill <name>`, `/skill:<name>`, and `/<name>` slash-command support with automatic SKILL.md body expansion
- **Skill syncing**: Non-workspace skills are mirrored into the agent workspace so the container can read them via `/workspace/...` paths
- **Read tool pagination**: `offset` and `limit` parameters for reading large files, with line/byte truncation limits (2000 lines / 50KB) and continuation hints
- **TUI `/skill` command**: Help text and pass-through for skill invocations in the terminal UI
- **Example skills**: `repo-orientation` and `current-time` skills in `skills/`
- **Tool progress events**: Live tool execution updates streamed to Discord and TUI via stderr parsing, with a typed `ToolProgressEvent` pipeline from container runner to UI layers

### Changed

- **Container iteration limit**: Increased `MAX_ITERATIONS` from 12 to 20
- **Skills prompt format**: Switched from inline skill content to compact XML metadata; model now reads SKILL.md on demand via `read` tool
- **TUI unknown slash commands**: Unrecognized `/` commands now fall through to the message processor instead of printing an error, enabling direct `/<skill-name>` invocation
- **Read tool**: Replaced simple `abbreviate()` output with structured truncation including byte-size awareness and user-friendly continuation messages
- **Path safety**: `safeJoin` now throws on workspace-escape attempts instead of silently resolving
- **Tool progress UX**: Progress behavior is now built-in (no env toggles), Discord uses `🦞 running ...`, and TUI shows one transient line per tool invocation that is cleared after completion so only the final `🦞 tools: ...` summary remains
- **TUI interrupt UX**: `ESC`, `/stop`, and `/abort` now interrupt the active run and return control to the prompt; abort propagates through the host/container pipeline and stops the active container request promptly

### Fixed

- **Skill invocation in history**: Last user message in conversation history is now expanded for skill invocations, ensuring replayed context includes skill instructions
