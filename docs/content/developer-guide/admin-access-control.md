---
title: Admin Access Control
description: Admin RBAC role bundles, session claims, and ISO/IEC 27001:2022 access-review evidence.
sidebar_position: 9
---

# Admin Access Control

HybridClaw admin access has two compatibility modes:

- Legacy bearer tokens (`WEB_API_TOKEN` and `GATEWAY_API_TOKEN`) are treated as
  broad admin credentials.
- HybridAI-launched sessions without RBAC claims are treated as full admin
  sessions for compatibility.
- Scoped admin sessions are restricted only when the signed session payload
  includes `actions`, `scope`, `role`, or `roles` claims. A scoped session is
  then held to the same rule as a scoped API token on every `/api` route,
  not only under `/api/admin`.

`/auth/callback` exchanges only a launch token (`"typ": "launch"` in the signed
payload) for a session cookie; a session cookie or any other signed token is
refused there.

Scoped gateway API tokens use the same action and role vocabulary. Operators
can create them from `hybridclaw token create` or `/admin/credentials?tab=api-tokens`; HybridClaw
shows the token value only once, stores a salted verifier, and keeps later
lists metadata-only. A scoped session can mint only a token whose claims it
holds itself: no action it lacks, no `*` unless it has `*`, and no `owner`
claim. The same applies to approving a device. Token expiry must fall between
the years 0000 and 9999.

Agent runtimes (host workers, agent containers, and the shells and skill
helpers they start) never receive `WEB_API_TOKEN` or `GATEWAY_API_TOKEN`. They
get `HYBRIDCLAW_GATEWAY_TOKEN`, an HMAC-SHA256 of `GATEWAY_API_TOKEN`. Every
process that can authenticate as the operator derives the same value, nothing
extra is stored, the runtime cannot recover `GATEWAY_API_TOKEN` from it, and
rotating `GATEWAY_API_TOKEN` rotates it. It holds only the `agent.runtime`
action, which maps to the `POST` routes agent tools call back into (the
`AGENT_RUNTIME_ROUTES` list in `admin-rbac.ts`) plus tool-less decision
completions on `POST /v1/chat/completions`. Admin routes, agent turns over
`/v1`, and every other route answer `403`. A skill helper that needs an
operator route, such as `warehouse-sql schedule-refresh` on
`/api/admin/scheduler`, needs an explicit operator-issued token. The routes
that resolve stored secrets (`http/request`, `secret/inject`, browser fills)
refuse the gateway's own credentials whatever the workspace secret policy
says, so the runtime cannot recover an operator token through them.

A device such as the HybridClaw phone app can get its own token without
anyone typing a secret into it, using the OAuth device authorization grant
shape (RFC 8628):

1. The device calls `POST /api/device/code` with `{"client_name": "…"}` and
   shows the returned `user_code` (for example `bcdf-ghjk`).
2. An admin who may create tokens opens `verification_uri`
   (`/admin/credentials?tab=devices`), enters the code, checks the device name
   and source address, and approves or denies it.
3. The device polls `POST /api/device/token` with `{"device_code": "…"}`. It
   gets `authorization_pending`, `slow_down`, `access_denied` or
   `expired_token` as a 400 until it is approved, then
   `{"access_token": "hck_…", "token_type": "Bearer"}` exactly once.

Requests live in memory for ten minutes, at most 20 at a time, and a gateway
restart drops them. The token is minted when the device collects it, labelled
`Device: <client_name>`, audited like any created token, and limited to
`chat.send`, `agents.read`, `artifacts.read` (`GET /api/artifact`, and
`POST /api/artifact/checklist`, which ticks one `- [ ]` item of a Markdown
list in an agent workspace), `voice.session`, so the phone can also call the
agent, and `sign_ins.manage`, so it can save the website sign-ins the agent's
browser asks for (see [Website sign-ins](../getting-started/authentication.md#website-sign-ins)). With
`chat.send` it also reads the notifications of its own chats under
`/api/push/`, and fetches one reply the gateway stored there on its own, such
as a reminder, with `GET /api/chat/message?sessionId=…&id=…` (the id is the
last part of a `reminder` notification id). That route answers only for chats
the same token started and never returns user turns. In those chats it also
puts one emoji on a reply, or takes it off with `null`, with
`POST /api/chat/reaction` (`sessionId`, `messageId`, `emoji`, and the `userId`
of its chat turns); that runs no turn, and a 👍 or 👎 also rates the reply.
While a turn of its own runs, it adds to it with `POST /api/chat/steer`
(`sessionId`, `content`): `{ "accepted": true }` means the running turn shows
the text to the model at its next step and stores it as a user message;
`{ "accepted": false }` means nothing happened (no turn of its own runs there,
the turn is finishing, or the text is a `/` command), and the phone sends it
as a turn of its own afterwards. When its stream of a turn breaks off, it
sends the same request body to `POST /api/chat/rejoin`: while that turn runs,
the answer is the turn's stream from its first line, as a resend to
`/api/chat` would get; once it has ended, a 404, and no new turn starts. The
reply is then in `GET /api/history`. It manages the user's scopes under
`/api/scopes` (see [Scopes](./runtime.md#scopes)). `chat.send` also covers
`POST /api/media/upload`, so a phone can send a photo or document with a
message: the file lands in the uploaded-media cache for a day, and the turn
names it in `media`. Chatting is not administration: a slash command such as
`/secret`, `/env` or `/config` sent with this token is refused (see
[Local-Only Slash Commands](#local-only-slash-commands)). Revoke the token
under API tokens. The two device routes need no credentials; approving needs
`admin.tokens.create` from a session, never from an API token.

A hosted gateway's owner skips the code. The hosting service, which holds the
gateway's auth secret, signs the owner's phone a one-time pass shaped like a
launch token with `"typ": "device-handoff"`, the owner as `sub`, a `jti` and a
short `exp`. The phone sends `POST /api/device/handoff` with
`{"handoff": "…", "client_name": "…"}` and gets
`{"access_token": "hck_…", "token_type": "Bearer"}`, or `invalid_grant` for a
bad, expired or already used pass. That token also holds `chat.history`
(`GET /api/history`), `openai.api`, so a phone without a language model of its
own can ask the agent's model a short question on the
[OpenAI-compatible API](../guides/openai-compatible-api.md) without an agent
turn, and the claim `"owner": true`: its notifications and chats
are the owner's, the same ones the master token reaches, so chats the hosting
service relayed before stay readable. A browser launch token is never accepted
as a pass, and a pass never opens the console.

A hosting service whose own web app shows the chat lets the browser send a
file straight to the gateway instead of relaying its bytes. It signs an upload
grant: the claims `sub` (the person uploading), `maxBytes` (the largest file
that person may send) and a short `exp`, as base64url JSON, a dot, and the
base64url HMAC-SHA256 of that segment. The HMAC key is not the auth secret but
the hex HMAC-SHA256 of the text `hybridclaw-media-upload-grant` keyed with it,
so a grant is never accepted as a launch token, a session or a device pass,
and none of those is accepted as a grant. The browser sends
`POST /api/media/upload` with the grant as `X-Hybridclaw-Upload-Grant` and no
other credential; the route answers cross-origin requests
(`Access-Control-Allow-Origin: *`) and takes neither a cookie nor a bearer
token from another origin. A
grant allows nothing but uploads, as often as the upload quota allows until it
expires. The body is written to disk as it arrives, `maxBytes` replaces the
1 GiB limit for authenticated media uploads, and the upload quota counts per `sub`.

A device signs out with `DELETE /api/device/token` and its own token as
`Authorization: Bearer hck_…`. That revokes the calling token and nothing else.

Browser admin surfaces prefer HttpOnly session cookies. If a bearer token must
be entered manually, the console stores it in `sessionStorage` for the current
browser tab only and deletes any legacy `localStorage` copy. Live admin event
streams do not put bearer tokens in query strings.

The route-level action catalog and role bundle source of truth is
[`src/security/admin-rbac.ts`](../../../src/security/admin-rbac.ts). An `/api`
route with no action mapping there is denied to scoped sessions and scoped API
tokens unless they hold the `*` wildcard, so every new route needs an entry. Plugin admin routes (`api.registerAdminRoute`) carry their action in
the registration instead and must name one from this catalog; the
`admin.distill.*` actions belong to the `distill` plugin's routes under
`/api/admin/distill`.

## Local-Only Slash Commands

Some slash commands read or change this machine's secrets, env, config or
memory, so they run only in a local TUI, CLI or web chat session. A web chat
turn can also arrive over `POST /api/chat` or `POST /api/command` with a scoped
credential: an API token (such as a paired phone's) or a session with role
claims. Such a caller also needs the action the matching admin route asks for.
The local operator (TUI, CLI, the master token, the local web session) carries
no claims and may run them all.

| Command | Action |
| --- | --- |
| `/secret list`, `/secret status`, `/secret route list` | `secret.list_metadata` |
| `/secret set`, `/secret route add` | `secret.overwrite` |
| `/secret unset`, `/secret route remove` | `secret.unset` |
| `/env ...` (values are plaintext) | `admin.config.write` |
| `/config`, `/config check`, `/config get` | `admin.config.read` |
| `/config set` | `admin.config.write` |
| `/config reload` | `admin.config.reload` |
| `/speech` (status) | `admin.config.read` |
| `/speech provider\|model\|voice` | `admin.config.write` |
| `/voice` (info) | `admin.config.read` |
| `/voice call` | `admin.channels.write` |
| `/plugin config <id> <key> <value>`, `/plugin enable\|disable\|install\|check` | `admin.config.write` |
| `/policy ...` | `admin.policy.write` |
| `/memory inspect\|query` | `admin.sessions.read` |
| `/auth status <provider>` | `admin.models.read` |
| `/skill unblock` | `admin.skills.unblock` |
| `/skill install\|setup\|upgrade\|uninstall\|rollback` | `admin.skills.write` |
| `/agent create`, `/agent model <name>` | `admin.agents.write` |
| `/model default <name>` | `admin.models.write` |

These commands also run in chat channels, where nobody carries claims. A scoped
caller needs:

| Command | Action |
| --- | --- |
| `/mcp list`, `/mcp status` | `admin.mcp.read` |
| `/mcp add\|toggle\|reconnect\|login\|logout` | `admin.mcp.write` |
| `/mcp remove` | `admin.mcp.delete` |
| `/sessions`, `/sessions active` | `admin.sessions.read` |
| `/sessions prune`, `/sessions clear-active` | `admin.sessions.delete` |
| `/export session\|trace` of the current chat | `chat.history` or `admin.sessions.read` |
| `/export session\|trace` of another chat, `/export trace all` | `admin.sessions.read` |
| `/ralph on\|off\|set`, `/dream on\|off\|now`, `/bot clear` | `admin.config.write` |
| `/channel mode <mode>`, `/channel policy <policy>` | `admin.channels.write` |
| `/agent install` | `admin.agents.write` |
| `/reset`, which deletes the agent's workspace | `admin.agents.delete` |
| `/plugin`, `/plugin list` | `admin.plugins.read` |
| `/plugin config <id> [key]` | `admin.config.read` |
| `/plugin uninstall\|reload` | `admin.config.write` |
| `/skill inspect\|runs\|history\|revisions` | `admin.skills.read` |
| `/skill enable\|disable\|learn\|import\|sync` | `admin.skills.write` |
| `/usage daily\|monthly\|model`, which cover every agent | `admin.statistics.read` |

`/sessions list`, `/sessions switch`, `/clear`, `/new`, `/skill list` and
`/usage` need no admin action. `/status` names the chats at work only to a caller
with `admin.sessions.read`.

The gateway takes these actions from the verified credential, never from the
request body. A device token holds none of them.

## Agent-Scoped Tokens

An API token with an `agentIds` claim can only talk to those agents. Create
one with `hybridclaw token create --label <label> --agents <a,b>`, or send
`agentIds` to `POST /api/admin/tokens`. Without explicit actions the token gets
`chat.send` and `agents.read`; any other action, role, or wildcard is rejected
at creation, and unknown agent ids are rejected too.

An agent-scoped token works on two routes only:

- `POST /api/chat` (and `POST /api/chat/rejoin`): `agentId` may be omitted when the token names a single
  agent. A different `agentId`, a `sessionId` that belongs to another agent,
  and slash commands other than `/approve` get `403`. The chat service also
  refuses `@agent` addressing outside the scope, `@team` fan-out, and remote
  A2A addresses.
- `GET /api/agents/list`: the list contains only the scoped agents and no
  remote peers.

Every other route returns `403`, including `/api/command`, `/api/agents`,
`/v1/*`, voice token minting, media, and artifact downloads.

Config reads hide secrets, whatever the caller's role: the admin API and
`/config` show the tokens, passwords, API keys, webhook URLs, and MCP `env` and
`headers` values of the config as a marker (see
[Configuration](../reference/configuration.md)). Plugin settings, and the URLs
and arguments of MCP servers, are shown as they are.

## Role Bundles

These bundles are least-privilege defaults for scoped admin sessions. Operators
can still issue narrower sessions by using explicit `actions` or `scope` claims.

| Role | Intended holder | Included capability groups | Excluded by default |
| --- | --- | --- | --- |
| `admin.viewer` | Read-only operator or auditor | Admin overview, statistics, logs, team, agents, models, sessions, email, scheduler, channels, MCP, config read, browser pool health, A2A, fleet, signal, email config fetch, audit, approvals, tools, plugins, output guard read, distill read, skills read, jobs read | Mutations, secrets, terminal streams, gateway lifecycle |
| `admin.operator` | Day-to-day runtime operator | `admin.viewer` plus tunnel reconnect, session deletion, scheduler writes/deletes, browser pool start, distill writes/deletes, job writes/deletes | Secrets, policy changes, config reload/write, terminal streams, gateway lifecycle |
| `admin.integrations_manager` | Integration owner | `admin.viewer` plus team/agent writes, model writes, channel writes, MCP writes and deletes, webhook target writes, A2A writes and deletes, signal writes | Secrets, policy changes, terminal streams, gateway lifecycle |
| `admin.config_manager` | Runtime configuration owner | `admin.viewer` plus config write/reload, model writes, channel writes, MCP writes and deletes, webhook target writes, email config fetch | Secrets, policy changes, terminal streams, gateway lifecycle |
| `admin.security_manager` | Security owner | `admin.viewer` plus runtime secret metadata/write/unset, policy writes/deletes, output guard writes/previews, skills write/unblock/upload | Terminal streams, gateway lifecycle |
| `admin.terminal_operator` | Break-glass runtime maintainer | Terminal start, stop, stream, overview read, jobs read | General admin mutations, secrets, policy, config |
| `admin.full` | Break-glass administrator | Entire admin action catalog | Nothing |

Connector credential changes are secret mutations. Saving the HybridAI API key
and starting a connector OAuth flow require `secret.overwrite`, and logging a
connector out requires `secret.unset`. Only `admin.security_manager` and
`admin.full` include them, or `admin:owner` and `admin:secret-manager` among
the [ISO role bundles](./iso27001/access-control-matrix.md). Viewing connector
status and running a connector test need only `admin.connectors.read`. The
console Connectors page shows Connect, Rotate key, Reconnect, and Disconnect
only to callers holding the matching action; other callers keep Test and, for
connected GitHub and Microsoft 365, the Manage link to HybridAI, which applies
its own permissions.

## Session Claim Examples

Role-based session:

```json
{
  "typ": "session",
  "actor": "admin@example.com",
  "roles": ["admin.config_manager"],
  "exp": 1780000000
}
```

Narrow action-based session:

```json
{
  "typ": "session",
  "actor": "auditor@example.com",
  "actions": ["admin.audit.read", "admin.approvals.read"],
  "exp": 1780000000
}
```

Wildcard scope session:

```json
{
  "typ": "session",
  "actor": "operator@example.com",
  "scope": "admin.jobs:* admin.scheduler:*",
  "exp": 1780000000
}
```

Unknown role names are ignored. They do not broaden access.

## Issuance Requirements

Before issuing a scoped admin session, record:

- Requester and human owner.
- Business reason and expected duration.
- Granted roles, explicit actions, or scopes.
- Token label and expiry, when issuing a scoped API token.
- Approver.
- Expiration time.
- Ticket or review record link.

Use explicit `actions` for one-off duties. Use a role only when the holder has a
recurring operational responsibility matching the bundle.

## Access Review Evidence

Access reviews should run at least quarterly and after personnel or role
changes. Record each review in the organization ISMS evidence store.

| Review period | Reviewer | Subject | Current grants | Evidence checked | Decision | Follow-up |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-Q3 | Security owner | admin@example.com | `admin.config_manager` | Ticket, session issue log, audit events | Keep | Re-review next quarter |
| 2026-Q3 | Security owner | contractor@example.com | `admin.terminal_operator` | Ticket closed, no active duty | Revoke | Remove session and record revocation |

Reviewers should verify:

- Each grant maps to a current role or explicit approved action.
- Expired sessions and stale bearer tokens are removed.
- Expired, stale, or overbroad scoped API tokens are revoked.
- `admin.full` and `admin.terminal_operator` grants have break-glass or
  time-bound justification.
- Secret and policy grants are held only by security owners.
- Review decisions link to audit events or token/session issuance records.

## Developer system files

`GET /api/system/files?agentId=<id>&path=<relative>&offset=<number>` browses the
registered agent's home (workspace), resolved through its configured workspace
mapping. Omitting `agentId` selects `main`; unknown or archived agents fail closed.
The response is `{scope: "agent-home", agentId, path, entries, nextOffset}` with up
to 500 folder-first entries per page. Filtering happens before pagination.
`download=true` returns regular file bytes, limited to 25 MB, with the header
`X-HybridClaw-File-Scope: agent-home`. Paths are relative to the agent home.

Both listings and direct downloads exclude hidden paths, credentials/tokens/
passwords, keys and certificates, scratch/editor/backup files, caches,
dependencies and build output. Supported document, media and text/source types
are allowed; archives, databases, executables and unknown formats are excluded.
Symlinks and special files cannot be listed or opened. Every path component is
checked, so a direct request cannot enter an excluded folder. The API disables caching and rejects absolute paths and traversal.

The separate `system_files.read` action is granted to owner phone tokens and
full administrators, not chat-only paired devices or viewer roles. The action
allows browsing registered agents on that instance; it is not a per-agent ACL.
Existing tokens keep their original permissions; replace them to receive this
capability. Root access to runtime configuration and credentials is not provided.

Migration: phone clients must send the runtime agent ID and use home-relative
paths. Updated iOS clients require the scope marker and reject older, unscoped
runtimes rather than exposing runtime-root files. Deploy both changes together.

Boundary notes: extension/name filtering is not a content secret scanner;
credentials embedded in ordinary documents are not detected. Supported office
and media files are intentionally retained even though their encoding is binary.
Keep sensitive data out of working documents. Tests cover traversal, links,
excluded ancestors, direct downloads, custom homes and filtered pagination.

### Markdown editing and reset

`GET /api/system/files?agentId=<id>&path=<relative>&edit=true` opens a visible
UTF-8 `.md` or `.markdown` file, up to 1 MB. It returns `{scope: "agent-home",
agentId, path, content, revision, canReset}`. `revision` is the SHA-256 of the
file bytes. `canReset` is true only for root bootstrap files with a shipped
workspace template; nested or user-created Markdown files have no default.

`PUT` to the same path with `{content, revision}` saves Markdown. `POST` with
`{revision}` resets that file to the runtime's shipped template. Both require
`system_files.write`, separately from read access. New owner phone tokens receive
it; paired chat-only devices and viewer roles do not. Existing owner phones can
renew their handoff token. This action does not permit creating files, editing
other formats, or entering hidden/excluded paths.

Updates compare the revision, prepare a same-directory temporary file, revalidate
the path and revision, then atomically replace the original. A changed file
returns 409; missing files are not recreated. Reset without a default returns
422. Invalid text returns 415 and oversized content returns 413. The editor keeps
unsaved text on errors and requires confirmation before discarding edits or
resetting the stored file. This is optimistic conflict detection, not a lock
against other processes writing the workspace.

Deploy the runtime editor endpoints and write grant before the companion phone
update. Older runtimes remain usable for browsing but cannot save or reset files.

### What the agents remember

`GET /api/data-controls` lists the phone's chats and what the instance's agents
remember, for the phone's Privacy & data screen: `{version: 1, chats, memories,
memoryRevision, deletedChats, deletions}`. Each memory is `{id, agent, kind,
title, content, revision}`:

- `note`: `USER.md`, `MEMORY.md` and daily notes `memory/YYYY-MM-DD.md` of each
  agent workspace. An untouched `USER.md` or `MEMORY.md` template is left out.
- `summary`: a chat's compaction summary (`title` is the session id).
- `shared`: installation or company memory synced from HybridAI. It is read-only
  here and is changed in the connected workspace.

`revision` is a short SHA-256 of the content; `memoryRevision` covers every
memory except shared ones. `POST /api/data-controls/memories/update` with
`{id, revision, content}` replaces one memory's text, and
`POST /api/data-controls/memories/delete` with `{id, revision, confirmation:
"delete"}` removes it. `POST /api/data-controls/memories/delete-all` with
`{revision: memoryRevision, confirmation: "delete"}` removes all of them. A
deleted `USER.md` or `MEMORY.md` goes back to its shipped template; a deleted
daily note is removed. Editing or deleting a summary also changes the copy
compaction filed as a recallable memory, and drops that copy's embedding.
Every answer is the new inventory.

A changed revision, or a turn running on an agent that uses the workspace,
returns 409. Shared memory returns 403, empty text 400 and text over 1 MB 413.
Note writes take the same file lock as the agent's memory tool and schedule a
cloud memory sync. Reading needs `data_controls.read` and changing needs
`data_controls.write`; new owner phone tokens receive both, paired chat-only
devices do not.

### The phone's chats and the data export

A phone chat is everything stored under the id the phone sends to `/api/chat`
(`main-…` for Hy's main chat, `ios-…` or `android-…` for side chats), across
the session rows `/clear` or `/new` start under it. Each entry in `chats` is
`{id, title, agent, updatedAt, messageCount, archived, revision}`; chats
without messages and other channels (scheduled tasks, heartbeat, email,
console chats) are not listed.

- `POST /api/data-controls/chats/archive` with `{id, revision, archived}`
  archives or restores a side chat. The main chat can't be archived (400).
- `POST /api/data-controls/chats/delete` with `{id, revision, confirmation:
  "delete"}` deletes every session row of the chat with its messages,
  summaries, recallable memories, prompt logs, ratings, compaction archives,
  the transcripts the agent's session search reads, and the cross-chat context
  built from it. Notes in the workspace stay. A running turn in the chat
  returns 409. The deletion is recorded in `deletions` as `{id, deletedAt,
  lastMessageID}` (and its id in `deletedChats`), so other phones drop their
  copy unless they hold a newer message under the same id.

Archive flags and deletion records are kept in `kv_store` under the scope
`data-controls`.

`GET /api/data-controls/export` answers with `Hy-data.zip`: `README.txt`,
`chats/` (every stored chat of every channel, as JSON and Markdown),
`memories.json`, `files/<agent>/` (the documents the phone's file browser
shows, without hidden, credential or runtime files) and, when the instance is
signed in to HybridAI, `account.json` with the account profile and
product-improvement choice. Above 100 MB it returns 413.
