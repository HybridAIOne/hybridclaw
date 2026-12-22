---
title: Email
description: Configure mailbox polling, SMTP replies, allowlists, and threaded email behavior.
sidebar_position: 6
---

# Email

Email works well when HybridClaw should watch a mailbox, ingest incoming
messages, and reply into the same thread. Start with one mailbox and a narrow
sender allowlist.

For shared browser and local config surfaces, also see
[Admin Console](./admin-console.md), [Local Config And Secrets](./local-config-and-secrets.md),
and [Policies And Allowlists](./policies-and-allowlists.md).

## Step 1: Run The Setup Command

You can pass everything inline:

```bash
hybridclaw channels email setup \
  --address bot@example.com \
  --password <mail-password> \
  --imap-host imap.example.com \
  --imap-port 993 \
  --imap-secure \
  --smtp-host smtp.example.com \
  --smtp-port 587 \
  --no-smtp-secure \
  --folder INBOX \
  --allow-from you@example.com
```

Or run the command without flags in an interactive terminal and let HybridClaw
prompt for any missing address, IMAP or SMTP host, port, password, and
allowlist values:

```bash
hybridclaw channels email setup
```

Notes:

- `EMAIL_PASSWORD` is saved only when you pass `--password` or paste it
  interactively
- when `EMAIL_PASSWORD` is already stored, CLI setup keeps `email.password`
  pointed at that encrypted secret instead of writing the password into config
- IMAP secure mode defaults to `true`
- SMTP secure mode defaults to `false` on port `587`; use `--smtp-secure` for
  implicit TLS on port `465`
- `--no-smtp-secure` is the expected setting for STARTTLS on port `587`
- if `allowFrom` is empty, email stays outbound-only
- outbound replies preserve thread context automatically, and tool or API
  callers can pass explicit `inReplyTo` and `references` Message-ID headers
  when they need to reply into an existing external thread
- the built-in mailbox sends the agent's output files with its reply. For
  long replies split into parts, the first part carries all attachments
- on the first successful poll with no saved cursor, HybridClaw seeds each
  folder cursor from the current mailbox head so older messages are not
  replayed as new inbound mail; later restarts still process mail that arrived
  while the gateway was offline

The same settings can also be edited from `/admin/channels`.

Local config equivalent:

```text
/secret set EMAIL_PASSWORD <mail-password>
/config set email.enabled true
/config set email.address "bot@example.com"
/config set email.imapHost "imap.example.com"
/config set email.imapPort 993
/config set email.imapSecure true
/config set email.smtpHost "smtp.example.com"
/config set email.smtpPort 587
/config set email.smtpSecure false
/config set email.folders ["INBOX"]
/config set email.allowFrom ["you@example.com"]
```

Optional tuning:

```text
/config set email.pollIntervalMs 30000
/config set email.textChunkLimit 50000
/config set email.mediaMaxMb 20
```

## Multiple Mailboxes And Agents

The top-level **Default mailbox address** and **Default mailbox password**
fields configure the default mailbox for the main agent. In the web admin
console, open **Channels > Email**, use **Add additional mailbox**, select the
target agent, enter that mailbox address, and set the password SecretRef id for
a secret stored in **Secrets**. Inbound mail received by the default mailbox is
handled by the main agent. Outbound mail from agents without an additional
mailbox uses the default mailbox as its fallback sender. Each agent's prompt
names its own address or says it has none, and a `message` send result reports
the `from` address it used. The top-level IMAP/SMTP
fields act as shared defaults; each additional mailbox row can override them.

When an agent can send from more than one account (its mailbox here plus the
user's Google or Microsoft 365 account connected through HybridAI), it asks
which one before it sends, unless the user named the account or the request
settles it, such as a reply in an existing thread. The Hy app shows the
question as a card with one button per account; other clients ask in
words. A connected account shows as `Gmail` or `Outlook` when the platform
does not report its address.

When you ask Hy to send from its mailbox, the approval card shows the sending
address, recipients, subject, body, and any attachments. Approving sends that
email once. The `message` tool takes the subject in `subject` and the body in
`content`.

When HybridAI credentials are configured, **Fetch HybridAI mailbox** on an
additional mailbox row loads the preconfigured HybridAI postbox for that row's
agent, using the agent `chatbotId` when set and the agent id otherwise.

For separate mailbox credentials per agent, set `email.accounts`. HybridClaw
keeps polling the top-level `email.address` account as the email channel's
agent (`agents.channels.email`, else the default agent) and also polls the
`email.accounts` entries. An `email.accounts` entry for that agent or for the
same mailbox address overrides the top-level mailbox to avoid polling it twice.

`channels email setup --agent <agent-id>` writes that agent's `email.accounts`
entry instead of the top-level mailbox and stores its password as
`EMAIL_PASSWORD_<AGENT_ID>`:

```bash
hybridclaw channels email setup --agent sales --address sales@example.com \
  --imap-host imap.example.com --smtp-host smtp.example.com \
  --allow-from '*@customer.example'
```

Each account can inherit shared IMAP/SMTP defaults from the top-level
`email.*` fields and override only the mailbox, password, folders, allowlist,
and target agent:

```text
/secret set SALES_EMAIL_PASSWORD <sales-mail-password>
/secret set SUPPORT_EMAIL_PASSWORD <support-mail-password>
/config set email.enabled true
/config set email.imapHost "imap.example.com"
/config set email.imapPort 993
/config set email.imapSecure true
/config set email.smtpHost "smtp.example.com"
/config set email.smtpPort 587
/config set email.smtpSecure false
/config set email.accounts [
  {
    "agentId": "sales",
    "address": "sales@example.com",
    "password": { "source": "store", "id": "SALES_EMAIL_PASSWORD" },
    "folders": ["INBOX"],
    "allowFrom": ["*@customer.example"]
  },
  {
    "agentId": "support",
    "address": "support@example.com",
    "password": { "source": "store", "id": "SUPPORT_EMAIL_PASSWORD" },
    "folders": ["INBOX"],
    "allowFrom": ["*"]
  }
]
```

Inbound mail to each account starts a session for that account's `agentId`.
Replies use the same mailbox that received the message. Agent-initiated email
sends through the `message` tool prefer the account mapped to the active agent
and fall back to the first configured account.

## Reading Mailboxes From The Message Tool

Agents can use the `message` tool with `action: "read"` to inspect configured
email mailboxes, not only already-ingested email threads. Use these `channelId`
values:

- `mailbox` or `email:mailbox` searches the active agent's mailbox
- `email:inbox` searches `INBOX`
- `email:folder:<folder-name>` searches a specific folder
- `email:customer@example.com` still refers to an ingested thread with that
  sender instead of a mailbox-wide search

Supported read filters include `query`, `folder`, `folders`, `unreadOnly`,
`from`, `subject`, `since`, `beforeDate`, `limit`, and `uid`. When `uid` is
set with a folder, HybridClaw returns that message plus its mailbox thread
snapshot. Mailbox reads use the same configured account resolution as outbound
email: the active agent's `email.accounts[]` mailbox first, then the default
mailbox.

## Step 2: Start Or Restart The Gateway

```bash
hybridclaw gateway restart --foreground
hybridclaw gateway status
```

If the gateway is already running and you have the admin UI open, you can also
go to `/admin/gateway` and click `Reload Gateway`.

## Step 3: Verify The Setup

1. If you configured `--allow-from`, send a message from an allowlisted sender
   to the configured mailbox.
2. If you left `allowFrom` empty, treat email as outbound-only until you add
   one or more inbound senders.
