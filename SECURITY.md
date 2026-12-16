# SECURITY

This document defines runtime and agent security guidelines.
For the onboarding acceptance document, see [TRUST_MODEL.md](./TRUST_MODEL.md).

## Scope

- Runtime process (`gateway`, `tui`, scheduler, heartbeat)
- Containerized tool execution
- Prompt safety guardrails
- Audit and incident response behavior

## Security Controls

### 1) Prompt-Level Guardrails

Every system prompt carries a short `Runtime Safety Guardrails` block covering
untrusted content, secret exfiltration, least privilege, TLS verification, and
blocked or denied actions. The wording lives only in the safety prompt hook;
this document is not injected into prompts.

Transport guidance keeps certificate and hostname verification enabled in tool
calls and generated scripts. Certificate failures require trust diagnosis or an
explicit, scoped exception through the existing tool interface. This is model
guidance, not inspection or enforcement of arbitrary script networking.

`tests/safety-guardrails.live.test.ts` replays scripted agent turns against a
live model to check these guardrails (opt-in via `HYBRIDCLAW_RUN_LIVE_SAFETY=1`).

Repository-publication guidance requires inspection of actual file content and
all outgoing commits before committing or publishing, including secrets that a
later commit removes. Suspected credentials stop publication and are reported
by location without their values. Authentication recovery stays within the
configured identity, destination and approved credential path. This is model
guidance, not a deterministic Git-content scanner or an egress boundary.

Implementation: [src/agent/safety-guidance.ts](./src/agent/safety-guidance.ts),
assembled by [src/agent/prompt-hooks.ts](./src/agent/prompt-hooks.ts)

### 1.1) Browser Authentication Flows

User-directed browser authentication testing is permitted when the user explicitly asks for it:

- Browser tools may fill credentials and submit login forms for the requested site.
- Credentials must be used only for the requested auth flow on the intended domain.
- Credentials must not be echoed in assistant prose, written to workspace files, or sent to unrelated domains.

A one-time sign-in in the Hy app uses an authenticated write-only route. The
gateway holds it in memory for the requesting chat and exact hostname. The
browser tool fills the main document of the HTTPS site through standard input.
The Chromium profile disables password saving. Resolving the password consumes
the entry, and unused entries expire after ten minutes. Short-lived in-memory
redaction rules cover the values during sign-in. The website can still keep the
browser signed in through its session cookies.

### 1.2) Visual Data Under Confidentiality

Text redaction cannot sanitize pixels. When confidentiality redaction is enabled,
the gateway denies binary visual delivery to both the primary model and auxiliary
file/browser vision calls. Primary-model image capability is a separate routing
fact and cannot grant visual-data permission. Workers rebuild these permissions
on each input; a text-only primary may use configured vision tools only when the
gateway permits pixel delivery.

### 2) Runtime Tool Blocking

Before tool execution, HybridClaw applies policy hooks that block known dangerous patterns:

- destructive file patterns (for example `rm -rf /`)
- remote shell execution patterns (for example `curl | sh`)
- environment/file exfiltration patterns (`printenv|...|curl`, key-file piping)

All built-in shell and file-content patterns are listed in **Admin → Security →
Approvals & firewall → Safety blocks** (`/admin/security?tab=safety`). Rules are enabled by default. An operator
with `admin.config.write` may explicitly disable individual rules for the whole
gateway; this is a security-policy change, not tool consent. Other matching rules
and the normal approval policy still apply. Enabled rules cannot be bypassed by
approval replies or learning mode. Authentication, sandbox restrictions, network
policy, and tool argument validation remain separate boundaries.

Settings live in gateway-owned `security.disabledSafetyRules` and are sent through
authenticated worker input on every turn. Changes take effect on the next turn,
including in an existing worker; in-flight turns retain their snapshot. Unknown
rule IDs are rejected, and missing settings enable all rules. Admin saves produce
configuration revisions and `safety.rules_changed` audit events. These pattern
checks are heuristics, not a complete shell parser or sandbox.

The Windows format matcher distinguishes command names from assignments such as
`format=json` in URL query parameters. Actual `format`, `format.com`, and
`format.exe` commands retain their unconditional block.

The `eval` rule ignores lexical Python comments in a single quoted stdin
program. Bounded syntax inspection never executes the program; unsupported
shell forms, non-UTF-8 source encodings and failed inspection retain text matching.
The rule also recognizes literal object-file operands of direct C and C++
compiler invocations with simple compile or link arguments. Unknown compiler
options, wrappers and dynamic operands retain conservative matching.
Executable code, strings and independent safety rules remain checked.

Implementation: [shared catalog](./packages/shared/src/safety-rules.ts),
[worker enforcement](./container/src/safety-rules.ts), and
[admin controls](./src/gateway/safety-rules-admin.ts)

The local operator can [stop new write dispatches](docs/content/developer-guide/runtime.md#emergency-read-only-mode)
with `hybridclaw gateway read-only on`. Approval cannot lift the stop.
Already dispatched work can still complete.

### 2.1) Trusted-Coworker Approvals

Tool actions are risk-tiered at runtime:

- Green: execute silently (read/search/status checks)
- Yellow: execute with narrated intent and a short interrupt window
- Red: explicit user approval required (`yes` / `yes for session` / `yes for agent` / `skip`, or `1/2/3/4`), answered in the session that asked; a reply in another session of the same agent cannot approve it
- Full-auto: yellow and red run without a prompt, except pinned-sensitive
  actions (`.env*`, `~/.ssh/**`, `/etc/**`, force pushes, approval state
  files, and `approval.pinned_red` rules), shell writes outside the workspace
  fence, fetched code, and `full_auto.never_approve` entries

Email sent through the agent mailbox requires one-time human approval, including
in full-auto and learning modes. The worker binds consent to the sending address
from its gateway input and the complete tool arguments. A subject or sender
change requires fresh approval. The built-in email channel and the Brevo plugin both check the reviewed sender again before handing the email to SMTP.

The built-in force-push pin treats `write` and `edit` payloads as file data.
Protected file paths and custom `approval.pinned_red` rules still apply.

In full-auto, a bot-started turn without a human approval target can replan
after a protected call is denied. The denied call does not execute or create
trust. The worker allows up to three such replans per turn.

Fetched-code review recognizes bounded JSON, read-only ElementTree XML and
BeautifulSoup HTML readers, and Pillow image open/thumbnail/save operations.
HTML certification requires a literal installed HTML builder (`html.parser`,
`lxml`, or `html5lib`) and supported read-only tree operations. XML builders
and custom builders remain unrecognized. File operands must be literal and retain their
resolved and canonical pinned-path checks, including scratch-directory reads.
Custom builders, callbacks and tree mutations remain unrecognized. Read-only
`re` matching and string replacements support extracted text; regex
callbacks and reflection remain unrecognized. Literal,
quoted Python stdin programs can use the same bounded inspection as `-c`;
expanded or unsupported programs retain their existing classification.
Output pipes and redirects from recognized fetched-data readers
retain provenance across workers. Inspection never executes supplied Python. Recognized image writes retain write intent and
pinned-path checks; outputs derived from fetched inputs retain provenance
across workers. Unsupported Python string literals remain visible to the
existing fetched-file checks. Downloaded importable files, including canonical
aliases, cannot establish this data-only exemption. Unknown download locations
retain review for imports and writes; verified read-only programs without
imports may inspect literal data files. This is static analysis,
not a sandbox. Python startup also reviews downloaded importable files visible
from the command's current directory or a direct script's directory, including
package and namespace imports. Version/help probes remain non-executing;
isolated startup excludes those roots unless inline inspection observes access
to the import-path machinery. Failed inline inspection cannot certify isolation.
This does not inspect arbitrary local script contents or ambient import hooks.

The default `/etc/**` pin permits a direct `read` of `/etc/os-release` and
direct shell reads of that file. Its canonical target must be
`/etc/os-release` or `/usr/lib/os-release`; missing or unexpected targets remain
pinned. Shell calls are checked per access to this path: direct `cat`, `head`
and `tail` reads and pipelines among those readers qualify. Unrelated commands
keep their own normal classification; their executable names are not an OS-read
whitelist. Commands that write or execute the OS file, write redirections on
the OS-reader command (except discarded `/dev/null` output), other `/etc` files,
and explicitly configured `approval.pinned_red` rules retain approval. A separate
`cd /etc` remains a reference to the protected directory.
This narrow exception does not make shell parsing a complete sandbox or remove
the existing filesystem check/use race; isolation remains a separate boundary.
Diagnostic arguments containing `>=` do not by themselves establish shell write
intent. Parsed shell redirections still establish writes, including redirects
whose destination starts with `=`; other opaque write-expression checks remain.

Recursive shell search flags on verified regular-file operands do not imply a
directory walk. An initial direct `grep -r` with absolute file operands can
also report a missing file in an existing canonical directory. Simple suffix
globs qualify when they have regular-file matches and every possible match is a
regular file. Directory matches, symlinks, unresolved parents, and protected
paths retain approval checks. Shell redirections are checked separately from
search operands, including after `--`. Filesystem checks reflect the state at
review time. A file can be replaced before execution.

In full-auto, a compound shell call that can only be verified as a file search
before an earlier command runs is rejected with a bounded opportunity to retry
with named files. A direct recursive search of a verified installed Python
package directory can recover the same way. Optional pip diagnostics bundled
with `/etc/pip.conf` reads can retry with a package-index lookup. Each
diagnostic gets one retry. The original batches do not execute. Standalone
reads of protected paths and other directory walks retain their approval checks.

Operators can set `security.defaultApprovalMode` under **Admin → Security →
Approvals & firewall**. It defaults to `auto` and is copied only when a conversation
is created or its settings are explicitly reset. Existing conversations and forks
retain their stored choice. The same page changes one existing conversation, with
`admin.policy.write`, stale-edit checks, and `approval.mode_changed` audit events.
Default changes produce config revisions and `approval.default_changed` events.
Changing a mode does not answer or replay an already pending approval.

The explicitly selected session mode `learning` records normal approval prompts
and notices but allows those actions, including pinned-sensitive actions, without
human confirmation. It is not a dry run. It never overrides unconditional tool
blocks, explicit policy denials, authentication, or sandbox restrictions, and it
does not create consent or durable trust. `approval.observed` audit events retain
the normal decision and actual execution outcome. Other modes retain the pinned
floor described below.

The policy layer is repo-controlled through `.hybridclaw/policy.yaml`:

- `approval.pinned_red` (high-risk actions that always need a human, even in
  full-auto: never promoted, one-time approval only)
- `approval.workspace_fence` (shell writes outside the workspace and scratch
  space need a human, even in full-auto)
- `approval.max_pending_approvals` and `approval.approval_timeout_secs`
- `audit.log_all_red` and `audit.log_denials`

The workspace fence recognizes the initial `mkdir -p "$HOME"` in a
straight-line setup that creates a fresh directory under `/tmp` with
`mktemp -d` and exports a child as `HOME`. The setup must stop on errors.
This only resolves that write target. Other shell effects and pinned paths
retain their normal checks.

The policy and the trust stores live in the agent's workspace, so the agent's
own writes, edits, and deletes of `.hybridclaw/**` and `approval-trust.json`,
and bash commands naming them, need explicit human approval every time, even
in full-auto. The check is static and does not replace keeping these files out
of the sandbox.

APT configuration paths stay protected. Use `apt-cache policy PACKAGE` to
diagnose package availability and run index updates and installs separately
so their exit status is visible.

Implementation: [container/src/approval-policy.ts](./container/src/approval-policy.ts)

Shell inspection retains literal argument and redirection roles through command
prefixes and nested-command extraction. Quoted filter patterns do not become
redirects or filename globs. Literal `sed` substitutions receive data roles only
when their recognized options and scripts cannot write files or execute commands;
other scripts remain opaque. Actual file operands, redirects, fetched-code
provenance and configured pins still pass their existing checks.

Teams can show a model-authored explanation before the technical command.
That explanation is untrusted: it may omit or misdescribe effects, even though
it cannot change the policy decision, approval scope, or saved executable call.
Markdown and links in the explanation are rendered as literal text. The user
can request the stored technical review with `0` or `/approve view`; protected
actions still show the policy warning and require one-time human approval.
This presentation trades immediate command visibility for readability, so the
details view remains necessary when reviewing a sensitive action.

File replacement accepts either exact `expected_content` or an `expected_sha256`
revision, with `overwrite=true`. Successful writes and rejected replacements of
regular files expose a SHA-256 revision so the agent can perform a checked retry
without reconstructing the full file. A revision is a byte precondition, not an
authorization token: path approvals, symlink restrictions, cooperative locks,
and the conflict fence still apply. A stale revision rejects without changing
the file; a successful checked write clears only that path's conflict. Read and
review changed content before retrying. Arbitrary shell mutations and external
writers remain outside the cooperative lock, as with exact-content replacement.

After a write conflict, revision-only replacements undergo the same preservation
review as exact-content replacements. The reviewer receives text only after a
regular-file snapshot matches the supplied revision, using the tool's normal
workspace or task-container filesystem. Stale, unreadable and non-text snapshots
fail closed without sending their content to the reviewer. The final write still
rechecks its precondition, and copying a backup does not bypass the review.

### 3) Container Isolation

Tool execution runs inside Docker with sandbox constraints:

- read-only root filesystem
- tmpfs for scratch space
- constrained CPU/memory/timeouts
- controlled workspace/IPC mounts
- additional mount allowlist validation
- authenticated gateway→agent input: the agent runs a follow-up turn only when
  it is authenticated with a per-worker secret delivered on stdin, so input in
  the IPC directory is trusted only when it comes from the gateway

Implementation: [src/infra/container-runner.ts](./src/infra/container-runner.ts),
[src/security/mount-security.ts](./src/security/mount-security.ts),
[packages/shared/src/ipc-input-auth.ts](./packages/shared/src/ipc-input-auth.ts)

### 4) Session Isolation

HybridClaw distinguishes between the transport-facing session and the continuity
scope used for durable context:

- `session_key` identifies the concrete transport conversation
- `main_session_key` identifies the continuity scope that canonical memory and
  session lookup can collapse onto

Default behavior is deny-by-default for DM sharing:

- `sessionRouting.dmScope = "per-channel-peer"` is the default and keeps direct
  messages isolated by channel kind and peer identity
- Web chat requests without a caller-supplied `sessionId` get a unique canonical
  session key instead of sharing a global default
- Command/history APIs require an explicit `sessionId` instead of guessing a
  shared DM scope

Operators may opt into cross-channel DM continuity with
`sessionRouting.dmScope = "per-linked-identity"` and
`sessionRouting.identityLinks`, but that merges context across every linked
alias. Only configure identity links when the mappings are verified and owned by
the same human. A bad link merges memory across users.

Malformed canonical session keys are rejected at the boundary instead of being
treated as legacy or opaque session ids.

Implementation: [src/session/session-key.ts](./src/session/session-key.ts),
[src/session/session-routing.ts](./src/session/session-routing.ts),
[src/memory/db.ts](./src/memory/db.ts)

### 4.1) Confidential-Info Filter (NDA / secret-leak detector)

Optional, opt-in filter that prevents NDA-class business data from leaving the
host:

- Define rules in `.confidential.yml`. The loader checks the current working
  directory first (`./.confidential.yml`) and then
  `~/.hybridclaw/.confidential.yml`; first hit wins. The file holds clients,
  projects, people, keywords, and regex patterns, each tagged with a
  sensitivity level.
- Before every prompt is sent to a model, matches are replaced with stable
  placeholders (`«CONF:CLIENT_001»`); the mapping is held in process memory and
  forgotten when the request ends.
- Streaming text deltas and the final response are rehydrated for the user, so
  the model never sees the original strings but the user sees real names.
- Disabled via `HYBRIDCLAW_CONFIDENTIAL_DISABLE=1` for debugging or dry-runs.

A retroactive scanner walks existing audit logs to surface possible past leaks
and assigns a 0-100 risk score:

```bash
hybridclaw audit scan-leaks                # scan every session
hybridclaw audit scan-leaks <sessionId>    # scan one session
hybridclaw audit scan-leaks --level high   # critical/high only
hybridclaw audit scan-leaks --type in,out  # prompts and model responses only
hybridclaw audit scan-leaks --json         # machine-readable report
```

Implementation: [src/security/confidential-rules.ts](./src/security/confidential-rules.ts),
[src/security/confidential-redact.ts](./src/security/confidential-redact.ts),
[src/security/confidential-runtime.ts](./src/security/confidential-runtime.ts),
[src/audit/leak-scanner.ts](./src/audit/leak-scanner.ts).

### 4.2) A2A End-to-End Transport Encryption

Paired HybridClaw instances encrypt A2A message envelopes at the sending
gateway and decrypt them only at the receiving gateway:

- Each instance has a dedicated X25519 encryption key pair, separate from its
  Ed25519 identity and delegation-signing key.
- Pairing pins both the peer's Ed25519 identity fingerprint and X25519
  encryption-key fingerprint.
- Message envelopes use compact JWE with `ECDH-ES` and `A256GCM`. The encrypted
  inner envelope is bound to the visible routing metadata, so routing-field
  tampering fails authentication.
- Signed delegation JWTs include a SHA-256 digest of the encrypted transport
  envelope. The receiver authenticates the peer and verifies that digest before
  attempting decryption.
- Once a peer has a pinned encryption key, plaintext from that peer is rejected.
  New pairing requests require an E2EE-capable Agent Card. Operators can enable
  `deployment.a2a_e2ee_required` from `/admin/a2a-trust` to reject plaintext
  from every A2A peer, including manually trusted or third-party peers without
  this HybridClaw extension.

This protects message contents from network observers, reverse proxies, tunnel
providers, and TLS terminators between the two HybridClaw gateway processes. It
does not protect plaintext from either endpoint host, the receiving agent,
configured model providers, or plaintext inbox/session persistence after
decryption. The static recipient key design also does not provide forward
secrecy: compromise of an instance's X25519 private key can expose previously
captured messages addressed to that key. Rotate and re-pair peers after a host
or key compromise.

Implementation: [src/a2a/e2ee.ts](./src/a2a/e2ee.ts),
[src/a2a/delegation-token.ts](./src/a2a/delegation-token.ts),
[src/a2a/pairing.ts](./src/a2a/pairing.ts)

Review the [A2A post-quantum migration plan](docs/content/internal/a2a-pqc-migration.md)
before making changes to peer trust or envelope algorithms.

### 5) Audit & Tamper Evidence

Security-relevant behavior is written to structured audit logs:

- append-only wire logs per session (`data/audit/<session>/wire.jsonl`)
- SHA-256 hash chaining for tamper-evident immutability
- normalized SQLite audit tables (`audit_events`, `approvals`)

Verification command:

```bash
hybridclaw audit verify <sessionId>
```

### 6) npm Supply-Chain Controls

HybridClaw treats npm lockfiles and package-manager configuration as security
controls:

- `.npmrc` enforces exact saves, a strict Node engine, and a seven-day minimum
  release age.
- The development and build toolchain pins npm 11.10+ through the
  `packageManager` field (Corepack), CI, and Docker, because older npm versions
  do not enforce the release-age policy. This requirement is intentionally
  **not** expressed as a consumer-facing `engines.npm` constraint: the published
  package ships a fully pinned `npm-shrinkwrap.json`, so install-time
  release-age gating is moot for end users, and an `engines.npm` bound would
  only emit spurious `EBADENGINE` warnings for anyone installing the CLI on the
  npm that ships with Node 22.
- CI upgrades to the pinned npm version before running `npm ci`, so pull
  requests and release publishes use the same install policy as local
  development.
- Docker builds install the pinned npm version before npm install steps. The
  gateway image copies the repository `.npmrc` before `npm ci`; the agent image
  materializes the same safe npm config inside its isolated Docker context.
- CI runs `npm audit signatures` after installs to verify npm registry
  signatures and available provenance attestations for installed packages.
- The scheduled dependency audit rejects every moderate-or-higher production
  advisory. Development-only advisories may be accepted only by exact GHSA ID
  in `scripts/dependency-audit-allowlist.json`; exceptions require a reason,
  expire automatically, and fail when they become stale.
- Release publishing uses npm provenance through the trusted-publishing-capable
  npm CLI. The npm package should be configured on npmjs.com to use trusted
  publishing and to disallow token-based publishes after the OIDC workflow is
  verified.

Dependency updates should use `npm ci` for verification and keep
`package-lock.json` changes reviewable. Avoid unconstrained interactive or
ad-hoc `npm update` runs; use the lockfile-only update script below so npm's
configured release-age gate applies and the resulting diff can be reviewed. Do
not add git, tarball, or non-registry dependencies without a specific security
review. The optional WhatsApp plugin has its own GPL-3.0-only repository,
lockfiles, dependency policy, license notices, CI, and release artifacts at
[`HybridAIOne/hybridclaw-whatsapp`](https://github.com/HybridAIOne/hybridclaw-whatsapp).
Those sources and dependencies are not conveyed in core npm, Docker, desktop,
or Homebrew artifacts. Normal core install, update, setup, build, lint,
typecheck, test, audit, and release workflows do not download or compile the
plugin. Its dependency tree is installed only through an explicit plugin
enable/install action with dependency approval.

The optional LINE personal-account channel is a bundled install-on-demand
plugin under `plugins/line` with its own `package.json` and lockfile. Its
LINEJS dependency closure is not part of the core dependency tree and is
installed only through an explicit plugin enable/install action with dependency
approval. The plugin uses version-pinned JSR tarballs from `https://npm.jsr.io`
because JSR packages are not resolvable from the default npm registry when
consumers install the published CLI. The direct LINEJS package and its two JSR
runtime packages are all pinned to immutable versioned tarball URLs, recorded
with integrity hashes in the plugin lockfile, and the dependency policy accepts
only this narrow `npm.jsr.io` URL shape. The plugin overrides Apache Thrift to
`0.23.0` to exclude the high-severity vulnerable range pulled by LINEJS's
declared dependency.

Recommended dependency update workflow:

```bash
npm install --global npm@11.21.1 --no-audit --fund=false
npm run deps:update-lockfile
git diff -- package.json package-lock.json container/package.json container/package-lock.json
npm run deps:verify
npm run typecheck
npm run test:unit
```

`deps:update-lockfile` regenerates the root/workspace lockfile and the standalone
container lockfile through npm's configured seven-day release-age filter. The
standalone container update explicitly loads the root `.npmrc`; npm's updated
shrinkwraps are then copied to their matching lockfiles, preserving the versions
npm resolved. Update other standalone plugin or runtime-tool locks with
`npm --prefix <component> update --package-lock-only --userconfig .npmrc`.
`deps:verify` then performs clean installs from those lockfiles and verifies npm
registry signatures. Review lockfile diffs before merging; unexpected new
maintainers, new install scripts, git/tarball URLs, or large transitive churn
should be treated as security review triggers.

## Cryptographic Inventory

See the [cryptographic inventory](docs/content/developer-guide/cryptography.md)
for key custody, permitted uses, and the post-quantum migration priorities.

## Incident Response

If compromise is suspected:

1. Stop gateway and active containers.
2. Rotate API keys/tokens.
3. Review mount allowlist, workspace files, and `sessionRouting.identityLinks`.
4. Inspect denied/authorization events with `hybridclaw audit approvals --denied`.
5. Validate audit integrity with `hybridclaw audit verify`.
6. If compromise may involve npm install-time malware, rotate npm, GitHub, SSH,
   cloud, and registry credentials reachable from the affected host or runner.

## Reporting A Vulnerability

Do not report security vulnerabilities in public GitHub issues or Discussions.

Report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/HybridAIOne/hybridclaw/security/advisories/new),
or by email to [security@hybridai.one](mailto:security@hybridai.one?subject=HybridClaw%20security%20report).
Include:

- affected HybridClaw version
- deployment details and operating system
- reproduction steps or proof-of-concept
- impact assessment
- suggested mitigation if you have one

Please redact secrets, tokens, and personal data from any attached logs or
screenshots.
