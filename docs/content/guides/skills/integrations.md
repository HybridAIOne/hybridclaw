---
title: Integrations & Utilities
description: Business app integrations, SecretRef-backed API skills, MCP-backed workflows, and utility skills.
sidebar_position: 9
---

# Integrations & Utilities

## 1password

Install and use 1Password CLI (`op`) to sign in, inspect vault items, read
secrets safely, and inject secrets into commands.

**Prerequisites**

| Dependency | Purpose | Install |
|---|---|---|
| `op` (1Password CLI) | Vault access | `hybridclaw skill install 1password op` |

You must also have a 1Password account and be signed in (`op signin`).

> 💡 **Tips & Tricks**
>
> The skill prefers read-only operations and secret references (`op://`) over direct reads.
>
> Secrets are injected into commands via `op run` — they never appear in chat or shell history.
>
> Use `op item list` to browse, `op item get` to inspect fields.
>
> Never paste secrets into chat — use `op read` or `op inject` instead.

> 🎯 **Try it yourself**
>
> `List all items in my "Development" vault`
>
> `Read the API key from the "Stripe" item and inject it into: curl -H "Authorization: Bearer {key}" https://api.stripe.com/v1/customers`
>
> `Show me the login details for the "staging-db" item (without the password)`
>
> `List all items in the "Infrastructure" vault, find any that haven't been rotated in 90+ days, and create a summary of credentials that need rotation`
>
> **Conversation flow:**
>
> `1. List all items in my "Development" vault`
> `2. Show me the fields on the "Staging Database" item without revealing the password`
> `3. Inject the database URL from that item into: psql "<connection_string>" -c "SELECT version()"`

**Troubleshooting**

- **"not signed in"** — run `op signin` or `eval $(op signin)` to start a
  session.
- **Item not found** — item names are case-sensitive. Use `op item list` to
  verify the exact name.

---

## stripe

Investigate Stripe customers, subscriptions, payments, webhooks, dashboard
state, and CLI or API workflows.

**Prerequisites** — `stripe` CLI (optional but recommended), or Stripe API
keys as environment variables.

> 💡 **Tips & Tricks**
>
> The skill defaults to **test mode** — always confirm before touching live data.
>
> Prefer read-only inspection first: `stripe customers list`, `stripe subscriptions list`.
>
> For webhook debugging: `stripe listen --forward-to localhost:3000/webhook` + `stripe trigger payment_intent.succeeded`.
>
> Never paste secret keys into chat. Use environment variables or `stripe login`.

> 🎯 **Try it yourself**
>
> `Look up the Stripe customer with email "user@example.com" and show their subscriptions`
>
> `List the last 10 failed payment attempts`
>
> `Debug why webhooks aren't reaching our endpoint — check delivery logs`
>
> `Look up customer "acme-corp@example.com", list their active subscriptions, check the last 5 invoices for failed payments, and summarize the account health`
>
> **Conversation flow:**
>
> `1. List the last 10 failed payment attempts in test mode`
> `2. Pick the most recent failure and show me the full event details — error code, customer email, and amount`
> `3. Check if that customer has any active subscriptions and whether their payment method is still valid`

**Troubleshooting**

- **CLI not authenticated** — run `stripe login` to connect your account.
- **"No such customer"** — you may be looking in test mode while the customer
  is in live mode (or vice versa). Confirm with `stripe config --list`.

---

## mailchimp

Operate Mailchimp Marketing audiences, campaigns, reports, automations,
journeys, and Mailchimp Transactional/Mandrill email through SecretRef-backed
gateway requests.

**Prerequisites** — Mailchimp Marketing API credentials and data-center prefix
for Marketing API work; a Transactional/Mandrill API key for transactional
email workflows.

```bash
hybridclaw secret set MAILCHIMP_MARKETING_BASIC_AUTH "<base64-user-colon-api-key>"
hybridclaw env set MAILCHIMP_SERVER_PREFIX us21
hybridclaw secret set MANDRILL_API_KEY "<mandrill-api-key>"
```

> 💡 **Tips & Tricks**
>
> Start with credential checks and read-only audience, campaign, report, automation, or journey queries before planning writes.
>
> Use OAuth metadata when setup uses `MAILCHIMP_MARKETING_OAUTH_TOKEN`; it returns the account-specific API endpoint and data-center prefix.
>
> Audience mutations, bulk plans, campaign schedule/send, and Mandrill sends require an approval plan and explicit operator approval.
>
> Keep subscriber PII out of summaries where possible; use subscriber hashes for lookup and archive/tag operations when practical.

> 🎯 **Try it yourself**
>
> `Check whether Mailchimp Marketing credentials are configured and list my audiences`
>
> `Summarize the last campaign report and call out opens, clicks, unsubscribes, and bounces`
>
> `Prepare an approval plan to tag these subscribers as newsletter:active without executing it`
>
> `Review the journey configuration for our onboarding automation`

**Troubleshooting**

- **401 or 403** — verify the API token, user role, Transactional
  provisioning, and `MAILCHIMP_SERVER_PREFIX`.
- **429** — report the upstream rate-limit guidance and avoid retry loops.
- **Credential uncertainty** — use the helper's `credential-check` path rather
  than inspecting local files or environment variables from the agent sandbox.

---

## download-platform-invoices

Harvest monthly SaaS billing invoices into normalized records and official PDF
files for bookkeeping or DATEV handoff.

**Prerequisites** — provider credentials in the encrypted HybridClaw secret
store. API-backed providers use their own service credentials; browser-backed
providers need a reusable billing-portal login profile.

> 💡 **Tips & Tricks**
>
> Keep provider credentials as SecretRefs such as `{ "source": "store", "id": "STRIPE_INVOICE_API_KEY" }` instead of plaintext config.
>
> The skill writes one normalized JSON record per invoice plus the official PDF, then deduplicates reruns by vendor, invoice number, and checksum.
>
> Google Ads uses `hybridclaw auth login google --scopes "https://www.googleapis.com/auth/adwords"` plus `/secret route` entries for OAuth and the developer token.
>
> DATEV handoff runs after invoice harvesting and prefers an injected DATEV API/MCP client before browser upload.

> 🎯 **Try it yourself**
>
> `Collect last month's SaaS invoices for Stripe and Google Ads, save the official PDFs, and produce a manifest for bookkeeping`
>
> `Run the monthly invoice workflow fixture with recorded providers and summarize which invoices were fetched`
>
> `Prepare a DATEV handoff from the harvested invoice manifest`

**Troubleshooting**

- **Provider asks for MFA or captcha** — stop and route to an operator; the
  skill must not solve captchas silently.
- **Google Ads returns auth errors** — verify the Google OAuth login, the
  `https://googleads.googleapis.com/` secret routes, and the
  `GOOGLEADS_DEVELOPER_TOKEN` stored secret.
- **Duplicate invoices** — reruns reuse the manifest and should skip already
  fetched vendor/invoice/checksum combinations.

---

## hubspot

Read HubSpot CRM contacts, companies, deals, and properties; plan guarded deal
stage, lifecycle stage, note, and task writes through gateway-managed bearer
tokens.

**Prerequisites** — a HubSpot Service Key, legacy private app token, or OAuth
credential stored in HybridClaw runtime secrets. For normal single-account
REST API use, prefer a Service Key from HubSpot **Development > Keys > Service
keys**.

```bash
hybridclaw secret set HUBSPOT_ACCESS_TOKEN
```

or store it explicitly:

```bash
hybridclaw auth login hubspot \
  --access-token "<hubspot-service-key>" \
  --account sales@example.com
```

OAuth client credentials are also supported when the HubSpot account is
installed through a public app:

```bash
hybridclaw auth login hubspot \
  --client-id "<hubspot-oauth-client-id>" \
  --client-secret "<hubspot-oauth-client-secret>" \
  --refresh-token "<refresh-token>"
```

> 💡 **Tips & Tricks**
>
> Start with read-only object searches and property inspection before planning
> writes.
>
> The helper uses `bearerSecretName: "HUBSPOT_ACCESS_TOKEN"` so the gateway
> injects the bearer token server-side.
>
> Deal-stage updates, lifecycle-stage updates, notes, and tasks require
> explicit operator approval.

> 🎯 **Try it yourself**
>
> `Find HubSpot deals closing this month and group them by stage`
>
> `Look up the HubSpot contact for alex@example.com and show associated company and deals`
>
> `Plan a HubSpot note on this deal without executing it`

**Troubleshooting**

- **401 or 403** — verify the Service Key or token scopes include the target
  CRM object operations.
- **Invalid stage value** — inspect deal or lifecycle properties first and use
  HubSpot's internal option value, not the display label.
- **Rate limits** — narrow the search and avoid broad polling loops.

---

## lexware-office

Work with Lexware Office contacts, invoice articles, invoices, quotations,
bookkeeping vouchers, receipt files, posting categories, payment status, and
guarded invoice, quotation, or expense writes through the Lexware Public API.

**Prerequisites** — a Lexware Office plan with Public API access and an API key
stored in the encrypted HybridClaw runtime secret store.

```bash
hybridclaw secret set LEXWARE_OFFICE_API_KEY "<api-key>"
```

> 💡 **Tips & Tricks**
>
> The helper emits `bearerSecretName: "LEXWARE_OFFICE_API_KEY"` so the gateway injects the API key server-side.
>
> Start with read-only calls such as `profile`, `list-contacts`, `list-invoices`, `list-quotations`, `list-expenses`, `get-payment`, and `posting-categories`.
>
> Invoice creation, quotation creation, contact creation, voucher updates, receipt uploads, and expense logging require explicit operator grant.
>
> Create invoices and quotations as drafts unless the user clearly asks to finalize or send the document. If intent is ambiguous, ask first.
>
> Public API payment reads show payment items. The skill can score bank transactions against open invoices and write an operator-approved reconciliation note, while making clear that the public docs do not expose a direct banking-module assignment mutation.

> 🎯 **Try it yourself**
>
> `Show the open invoices in Lexware Office`
>
> `Generate a draft invoice for Acme GmbH for last month's consulting hours`
>
> `Create a draft quotation for Acme GmbH`
>
> `Sync this receipt as a Reisekosten expense in Lexware Office`
>
> `Export a Q4 income statement plan from Lexware Office data`

**Troubleshooting**

- **401 or 403** — verify the key belongs to the active Lexware Office
  organization and that Public API access is enabled.
- **429** — reduce request rate; Lexware documents a 2-request-per-second
  resource endpoint limit.
- **voucher update conflict** — read the voucher again and include the current
  `version` value before retrying with operator approval.

---

## google-ads

Use the Google Ads skill for GAQL performance reporting, MCC account
inspection, recommendation review/apply/dismiss, guarded campaign, ad group,
ad, keyword, budget, audience, conversion operations, and ad-copy preflight.

**Prerequisites** — a Google OAuth desktop client authorized with
`https://www.googleapis.com/auth/adwords`, Google Ads API enabled in the Google
Cloud project, and a Google Ads developer token stored in HybridClaw encrypted
runtime secrets.

**Install and authorize**

```bash
hybridclaw auth login google \
  --client-id "<client-id>" \
  --client-secret "<client-secret>" \
  --account you@example.com \
  --scopes "https://www.googleapis.com/auth/adwords"

hybridclaw secret set GOOGLEADS_DEVELOPER_TOKEN "<developer-token>"
hybridclaw secret route add https://googleads.googleapis.com/ google-oauth Authorization Bearer
hybridclaw secret route add https://googleads.googleapis.com/ GOOGLEADS_DEVELOPER_TOKEN developer-token none
```

Store customer defaults when useful:

```bash
hybridclaw secret set GOOGLEADS_CUSTOMER_ID "<client-customer-id-without-hyphens>"
hybridclaw secret set GOOGLEADS_LOGIN_CUSTOMER_ID "<manager-customer-id-without-hyphens>"
```

> 💡 **Tips & Tricks**
>
> Start with `report-plan` or `review-gaql`; run live `gaql` only after the
> query is scoped to an account and date range.
>
> The helper sends live API calls through the gateway proxy with OAuth and
> developer-token handles, so the model never sees cleartext credentials.
>
> Budget, campaign create/remove/state, bid strategy, ad creative submission,
> conversion-action create/edit, and customer-match uploads are red-tier
> operations and require explicit operator approval.
>
> Generated ad-copy fields must pass the `brand-voice` gate before submission.
>
> Mutation commands support `--validate-only` for Google Ads API validation
> without execution. Live mutations require exact `--grant` strings emitted by
> the `plan` command.

> 🎯 **Try it yourself**
>
> `Show campaign performance for the last 7 days`
>
> `Show the worst-performing ad groups in the German campaigns this week below 1% CTR`
>
> `Draft three RSA headlines for the new product line`
>
> `Plan a 20% budget increase for the capped-out campaign without executing it`

**Troubleshooting**

- **401 or insufficient scopes** — rerun `hybridclaw auth login google` with the Ads scope and restart the agent runtime.
- **developer-token missing** — store `GOOGLEADS_DEVELOPER_TOKEN` and confirm the `developer-token` route exists.
- **manager-account access errors** — pass `--login-customer-id` or store `GOOGLEADS_LOGIN_CUSTOMER_ID` without hyphens.
- **customer-match request contains raw PII** — stop at a plan; the executable
  flow only accepts pre-hashed SHA-256 email, phone, and address-info values
  from a controlled source and splits list creation, offline job creation, hash
  add, and job run into separately approved commands.

---

## ga4

Run production Google Analytics 4 Data API reports with reviewable request
planning and gateway-injected bearer auth.

**Prerequisites** — authorize Google OAuth with
`https://www.googleapis.com/auth/analytics.readonly` and enable the Google
Analytics Admin API and Google Analytics Data API in the same Google Cloud
project. For unattended jobs, store service-account email/private-key secrets
and use the service-account options documented in the skill.

```bash
hybridclaw auth login google \
  --client-id "<client-id>" \
  --client-secret "<client-secret>" \
  --account you@example.com \
  --scopes "https://www.googleapis.com/auth/analytics.readonly"

hybridclaw secret route add https://analyticsadmin.googleapis.com/ google-oauth Authorization Bearer
hybridclaw secret route add https://analyticsdata.googleapis.com/ google-oauth Authorization Bearer
hybridclaw secret set GA4_PROPERTY_ID "<numeric-property-id>"
```

> 💡 **Tips & Tricks**
>
> Start with `report-plan` for natural-language analyst questions, then review
> the emitted Data API request JSON before live execution.
>
> Keep GA4 reporting read-only. Property access changes, admin mutations,
> key-event edits, and tag changes are outside this skill.
>
> Use stored defaults such as `GA4_PROPERTY_ID` for recurring reports so
> scheduled jobs stay self-contained.

> 🎯 **Try it yourself**
>
> `Show sessions, users, key events, and revenue for the last 7 days by default channel group`
>
> `Compare organic landing pages this week against the prior week and flag pages with falling conversions`
>
> `Build a GA4 runReport request for daily sessions and revenue over the last 30 days, then review it before execution`

**Troubleshooting**

- **`SERVICE_DISABLED`** — enable Google Analytics Admin API and Google
  Analytics Data API in the OAuth client project, then retry after a few
  minutes.
- **`PERMISSION_DENIED`** — grant the authorized Google account Viewer or
  Analyst access to the GA4 property.
- **`insufficient authentication scopes`** — rerun `hybridclaw auth login
  google` with the analytics readonly scope.

---

## airtable

Search Airtable bases and tables, read records and computed fields, and prepare
guarded record CRUD requests with schema-based field validation.

**Prerequisites** — an Airtable personal access token or OAuth bearer token
stored in HybridClaw encrypted runtime secrets.

```bash
hybridclaw secret set AIRTABLE_PAT "<pat-or-oauth-access-token>"
```

> 💡 **Tips & Tricks**
>
> Start with base and table discovery before reading or writing records.
>
> Read the schema before writes so field ids, field types, select choices, and
> computed fields are known.
>
> Creates, updates, attachments, and deletes require explicit operator grant;
> computed fields are read-only.

> 🎯 **Try it yourself**
>
> `List my accessible Airtable bases and show the tables in the CRM base`
>
> `Find overdue records in the Projects table and summarize them by owner`
>
> `Plan an Airtable update that sets Status to "In Review" for record rec123, but do not execute it yet`

---

## fastbill

Work with FastBill invoices, customers, payment state, reminders, and
e-invoice handoff data through the FastBill XML API.

**Prerequisites** — FastBill account email and API key stored as encrypted
runtime secrets, plus a Basic-auth secret route for the FastBill API.

```bash
hybridclaw secret set FASTBILL_EMAIL you@example.com
hybridclaw secret set FASTBILL_API_KEY "<fastbill-api-key>"
hybridclaw secret set FASTBILL_BASIC_AUTH "<base64-email-colon-api-key>"
hybridclaw secret route add https://my.fastbill.com/api/1.0/ FASTBILL_BASIC_AUTH Authorization Basic
```

> 💡 **Tips & Tricks**
>
> Start with read-only invoice and customer inspection.
>
> Use dry runs before creating customers or invoices from natural-language
> source data.
>
> Complete, cancel, lock, delete, send, or mark-paid operations require exact
> operator approval.

> 🎯 **Try it yourself**
>
> `Show unpaid FastBill invoices due before the end of this month`
>
> `Draft a customer-create request for Acme GmbH without executing it`
>
> `Prepare the XRechnung/ZUGFeRD handoff information for invoice 12345`

---

## firecrawl

Scrape pages, crawl public sites, map URLs, and run JSON-schema extraction
through managed or self-hosted Firecrawl.

**Prerequisites** — managed mode uses a Firecrawl API key stored in
HybridClaw encrypted runtime secrets.

```bash
hybridclaw secret set FIRECRAWL_API_KEY "<fc-api-key>"
```

Self-host mode uses a gateway-reachable Firecrawl origin:

```bash
export FIRECRAWL_SELF_HOST_BASE_URL="http://firecrawl:3002"
```

If the self-hosted instance has API authentication enabled, store
`FIRECRAWL_SELF_HOST_API_KEY` and pass `--self-host-auth` when building the
request.

> 💡 **Tips & Tricks**
>
> Use Firecrawl for public unauthenticated web ingestion.
>
> Use self-host mode when crawled content must stay on your own Firecrawl
> infrastructure. Keep the self-host base URL reachable by the gateway, not
> only by the agent container.
>
> Use browser automation instead when a task needs login, interaction, form
> filling, visual inspection, or client-side state.
>
> Crawls and maps use explicit bounded limits and do not ignore robots.txt.

> 🎯 **Try it yourself**
>
> `Scrape https://example.com/docs and return markdown`
>
> `Map the public URLs under https://example.com/docs with a limit of 100`
>
> `Extract product names and prices from a public pricing page into JSON`

---

## search.web, search.news, and search.images

Search through the configured self-hosted SearXNG instance for current
information, source discovery, news, or image result discovery.

**Prerequisites** — a reachable SearXNG instance configured with
`web.search.searxngBaseUrl` or `SEARXNG_BASE_URL`. Authenticated SearXNG
instances must use store-backed bearer SecretRefs; plaintext bearer tokens are
rejected.

> 💡 **Tips & Tricks**
>
> Use these skills when sovereignty-sensitive research should avoid hosted
> search APIs.
>
> Search result snippets are not page evidence. Fetch the best result before
> relying on page-level facts.
>
> Use hosted search providers only when the user explicitly asks to leave the
> self-hosted SearXNG path.
>
> Configure `agents.list[].webSearch.searxngBaseUrl` and
> `agents.list[].webSearch.searxngBearerTokenRef` when one agent should use a
> tenant-specific SearXNG instance.

> 🎯 **Try it yourself**
>
> `Search the web for current HybridClaw documentation links`
>
> `Find recent news about European AI regulation and list the source URLs`
>
> `Search images for product-dashboard UI references`

---

## heygen

Prepare guarded HeyGen Direct API requests for avatar video generation, video
translation, asset discovery, and status polling.

**Prerequisites** — a HeyGen API key stored in HybridClaw encrypted runtime
secrets.

```bash
hybridclaw secret set HEYGEN_API_KEY "<api-key>"
```

> 💡 **Tips & Tricks**
>
> Start with avatar, voice, or translation-language discovery.
>
> Run marketing, sales, training, and public scripts through the brand-voice
> gate before spending credits.
>
> Video generation and translation require explicit operator grant; public
> publishing is a red-tier action.

> 🎯 **Try it yourself**
>
> `List available HeyGen avatars and voices for an English onboarding video`
>
> `Plan an avatar video from this approved script without generating it yet`
>
> `Check the status of HeyGen video id abc123`

---

## sokosumi

Use Sokosumi for API-key auth, direct agent hires, coworker tasks, job
monitoring, and result retrieval.

**Prerequisites**

| Dependency | Purpose | Install |
|---|---|---|
| Sokosumi API key | Authentication | Sign up at `https://sokosumi.com` |

Set `SOKOSUMI_API_KEY` as an environment variable or provide when prompted.

> 💡 **Tips & Tricks**
>
> The skill is API-first — it never launches the interactive Ink TUI in agentic environments.
>
> Two execution paths: **direct agent hire** (one specialist) vs. **coworker task** (orchestrated multi-step).
>
> Jobs typically take 10-20 minutes. The skill polls at 30-60 second intervals.
>
> Prefer Sokosumi agents before reaching for third-party APIs.

> 🎯 **Try it yourself**
>
> `Hire a Sokosumi agent to research competitor pricing for our SaaS product in the project management space`
>
> `Check the status of my running Sokosumi job`
>
> `Show me the results from the last completed agent job`
>
> `Create a coworker task to research the top 5 competitors in our space, monitor the job until complete, and summarize the findings with a comparison table`
>
> **Conversation flow:**
>
> `1. Hire a Sokosumi agent to research the latest trends in AI-powered developer tools`
> `2. Check the status of that job — is it still running?`
> `3. Show me the results and create a one-page summary with the top 5 takeaways`

---

## gog

Use the `gog` CLI for API-backed Google Workspace access: Gmail, Google
Calendar, Drive, Contacts, Sheets, and Docs.

**Prerequisites** — a Google account, a Google Cloud OAuth desktop client, and
the APIs you plan to use enabled in that Google Cloud project.

**Install and authorize**

1. Open [Google Cloud Console Credentials](https://console.cloud.google.com/apis/credentials).
2. Select or create the project you want HybridClaw to use.
3. Open **OAuth consent screen** and finish the required app setup. If the app
   is in testing mode, add your Google account as a test user.
4. Open **Library** and enable the APIs you need, such as Gmail API, Google
   Calendar API, Google Drive API, Google Docs API, Google Sheets API, and
   People API.
5. Open **Credentials**.
6. Click **Create credentials**.
7. Choose **OAuth client ID**.
8. Choose application type **Desktop app**.
9. Name it, for example `HybridClaw local auth`.
10. Click **Create**.
11. Copy the generated **Client ID** and **Client secret**.
12. Install the `gog` CLI dependency:

```bash
hybridclaw skill install gog gog
```

13. Store the OAuth material in HybridClaw and complete the consent link:

```bash
hybridclaw auth login google --client-id "<client-id>" --client-secret "<client-secret>" --account you@example.com
hybridclaw auth status google
```

Use **OAuth client ID**, not **API key** or **Service account**, for normal
personal Gmail, Calendar, Drive, Docs, and Sheets access.

For Google APIs that are not exposed by `gog` commands, such as Google
Analytics Admin, Google Analytics Data, or Google Ads, configure direct
`http_request` auth routes with the same OAuth login. See
[Google OAuth For Direct Google APIs](../../getting-started/authentication.md#google-oauth-for-direct-google-apis).

HybridClaw stores the OAuth client secret and refresh token in encrypted
runtime secrets. At run time it mints a short-lived access token on the host
and injects only Google Workspace CLI access-token environment variables plus
`GOG_ACCOUNT` into the agent runtime.

> 💡 **Tips & Tricks**
>
> Prefer `gog` for direct API-backed Gmail, Calendar, Drive, Contacts, Sheets,
> and Docs tasks.
>
> Use `gog <command> --help` to inspect the current flags for a subcommand.
>
> For scripting, prefer `--json` and `--no-input`.
>
> For Google Calendar invites, use `--attendees a@b.com,c@d.com` and
> `--send-updates all` when guests should receive email notifications.
>
> Always confirm before sending emails or creating calendar events.

> 🎯 **Try it yourself**
>
> `Use gog to list all Google Calendar events tomorrow`
>
> `Create a Google Calendar meeting "Product Sync" next Tuesday from 10:00 to 10:30 and invite alex@example.com`
>
> `Search Gmail for unread messages from finance@example.com from the last 7 days`
>
> `Export the Google Doc with id DOC_ID as text and summarize it`

---

## microsoft-365

Read Microsoft 365 data through Microsoft Graph: Outlook mail, calendar events,
OneDrive and SharePoint-backed files, Teams, chats, and profile details.

**Prerequisites** — a Microsoft 365 work or school account, a Microsoft Entra
app registration, and delegated Microsoft Graph read scopes consented for the
tenant/user.

**Install and authorize**

1. Open Microsoft Entra admin center.
2. Open **App registrations** and create or select the app HybridClaw should use.
3. Add a **Mobile and desktop applications** redirect URI matching the localhost
   callback URL printed by `hybridclaw auth login microsoft365`.
4. Add delegated Microsoft Graph permissions for the data you want HybridClaw
   to read. The default setup requests `User.Read`, `Mail.Read`,
   `Calendars.Read`, `Files.Read.All`, `Sites.Read.All`,
   `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`, `Chat.Read`, and
   `offline_access`.
5. Have a tenant admin grant consent when your organization requires admin
   consent for those read scopes.
6. Store the OAuth material in HybridClaw and complete the consent link:

```bash
hybridclaw auth login microsoft365 \
  --client-id "<client-id>" \
  --tenant-id organizations \
  --account you@example.com
hybridclaw auth status microsoft365
```

HybridClaw stores the refresh token in encrypted runtime secrets. At run time,
the gateway mints a short-lived access token on the host and injects it only
into `graph.microsoft.com` requests as `MICROSOFT_365_ACCESS_TOKEN`.

For direct Microsoft Graph calls outside the helper:

```bash
hybridclaw secret route add https://graph.microsoft.com/v1.0/ microsoft-oauth Authorization Bearer
```

> 💡 **Tips & Tricks**
>
> Use the bundled helper rather than handcrafting Graph URLs:
>
> ```bash
> node skills/microsoft-365/m365.cjs --format json run mail recent --top 10
> node skills/microsoft-365/m365.cjs --format json run calendar events --start 2026-06-26T00:00:00Z --end 2026-06-27T00:00:00Z
> node skills/microsoft-365/m365.cjs --format json run drive search --query "quarterly plan"
> ```
>
> This bundled connector is read-only. If Graph returns 401 or 403, check
> `hybridclaw auth status microsoft365` and tenant admin consent before retrying.

> 🎯 **Try it yourself**
>
> `Summarize my latest unread Outlook messages`
>
> `List my Microsoft 365 calendar meetings tomorrow`
>
> `Find OneDrive files about the quarterly plan`
>
> `Show my joined Teams and the channels in the product team`

---

## zoho

Use the configured Zoho MCP server for Zoho CRM, Desk, Mail, Calendar, Books,
Projects, WorkDrive, Cliq, Campaigns, and related Zoho business workflows.

**Prerequisites** — a Zoho MCP server configured in HybridClaw, normally under
the `zoho` MCP namespace. The MCP server owns the Zoho app connections, OAuth
scopes, tool schemas, and allowed actions.

```text
/mcp add zoho {"transport":"http","url":"<zoho-mcp-server-url>","auth":"oauth","enabled":true}
/mcp login zoho
/mcp status zoho
```

Use `sse` instead of `http` only when Zoho's connection details specify SSE.

> 💡 **Tips & Tricks**
>
> Prefer visible MCP tools named `zoho__<tool>` and follow each tool's schema.
>
> Start with reads or searches to resolve exact IDs and current state before
> creating, updating, sending, scheduling, or invoicing.
>
> Confirm each write step separately. Stop after the first failed step and
> report what did and did not run.
>
> Do not ask for Zoho OAuth tokens, passwords, cookies, or refresh tokens in
> chat.

> 🎯 **Try it yourself**
>
> `Search Zoho CRM for open deals owned by Maya`
>
> `Summarize recent Zoho Desk tickets for Acme GmbH`
>
> `Prepare a Zoho Books invoice draft for this approved line-item list`
>
> `Find WorkDrive files related to the Q4 launch plan`

**Troubleshooting**

- **No Zoho tools are visible** — run `/mcp list`, `/mcp status zoho`, or
  `/mcp login zoho`.
- **OAuth, scope, or permission errors** — reconnect the Zoho MCP server or
  adjust the Zoho scopes in the MCP provider; do not retry unrelated tools.
- **Unexpected namespace** — confirm the visible MCP server is actually Zoho
  before using non-`zoho__...` tool names.

---

## google-workspace

Work with Gmail, Calendar, Drive, Docs, and Sheets via browser automation or
APIs.

**Prerequisites** — a Google account.

For browser automation, run `hybridclaw browser login` once to set up a
persistent browser profile.

For API access, prefer the bundled [`gog`](#gog) skill when it is installed and
authenticated. It provides CLI-backed access to Gmail, Google Calendar, Drive,
Contacts, Sheets, and Docs from both host and container sessions.

If you need to set up `gog` access:

1. Open [Google Cloud Console Credentials](https://console.cloud.google.com/apis/credentials).
2. Select or create a project.
3. Open **OAuth consent screen** and finish the required app setup. If the app
   is in testing mode, add your Google account as a test user.
4. Open **Library** and enable the APIs you need, such as Gmail API, Google
   Calendar API, Google Drive API, Google Docs API, Google Sheets API, and
   People API.
5. Open **Credentials**.
6. Click **Create credentials**.
7. Choose **OAuth client ID**.
8. Choose application type **Desktop app**.
9. Name it, for example `HybridClaw local auth`.
10. Click **Create**.
11. Copy the generated **Client ID** and **Client secret**.
12. Save them in HybridClaw:

```bash
hybridclaw auth login google --client-id "<client-id>" --client-secret "<client-secret>" --account you@example.com
```

13. Install the `gog` dependency:

```bash
hybridclaw skill install gog gog
```

Use **OAuth client ID**, not **API key** or **Service account**, for normal
personal Gmail, Calendar, Drive, Docs, and Sheets access.

> 💡 **Tips & Tricks**
>
> Browser automation does not need OAuth setup. API access through `gog` or
> `gws` needs the Google OAuth client setup above.
>
> If a Google login page appears, it directs you to run `hybridclaw browser login` rather than entering credentials.
>
> Always confirm before sending emails or creating calendar events.
>
> Prefer structured intermediate data before pushing to Docs/Sheets.

> 🎯 **Try it yourself**
>
> `Search my Gmail for emails from "finance@company.com" this month`
>
> `Check my Google Calendar for conflicts next Tuesday afternoon`
>
> `Create a Google Sheet with columns "Employee", "Department", "Salary" and 5 sample rows, formatted as a table with bold headers`
>
> `Search Gmail for all emails from the legal team this month, summarize the key action items, and create a Google Doc with a checklist of things to follow up on`
>
> **Conversation flow:**
>
> `1. Check my Google Calendar for tomorrow and list all meetings`
> `2. Search Gmail for any threads with attendees from my 10am meeting`
> `3. Create a Google Doc with prep notes for that meeting — include the agenda items from the calendar event and key points from the email threads`

---

## current-time

Answer the current date, time, and timezone from the time HybridClaw adds to
every turn (the `USER.md` timezone, else the host's), without a tool call.

**Prerequisites** — none.

> 🎯 **Try it yourself**
>
> `What time is it?`
>
> `What timezone am I in?`
>
> `What's the current date and time in UTC, PST, and JST?`
>
> **Conversation flow:**
>
> `1. What time is it right now?`
> `2. What time is that in Tokyo?`
> `3. How many hours until midnight UTC?`

---

## distil-pii-redactor

Redact or anonymize PII locally with Distil-PII and `llama.cpp`, keeping
personal data out of external model calls, logs, and chat.

**Prerequisites** — `python3`, `bash`, `curl`, and `llama-server`.

```bash
hybridclaw skill install distil-pii-redactor llama-server
bash skills/distil-pii-redactor/scripts/setup.sh
```

The setup script stores the model under `~/.hybridclaw/distil-pii` by default,
downloads the public Distil-PII 1B GGUF model if missing, and starts
`llama-server` on `127.0.0.1:8712`.

Stop the local server when you are done:

```bash
bash skills/distil-pii-redactor/scripts/stop.sh
```

> 💡 **Tips & Tricks**
>
> Prefer file input and output for sensitive text so raw PII does not get
> repeated in chat.
>
> The skill has no credentials because local inference does not need API
> keys. Any downstream authenticated tool should use that tool's SecretRefs.
>
> Do not use `--show-entities` in normal workflows; it includes original
> sensitive values for debugging.

> 🎯 **Try it yourself**
>
> `Redact PII from sensitive.txt and write the result to redacted.txt`
>
> `Anonymize this customer-support transcript before I send it to another model`
>
> `Sanitize this CSV export and replace emails, phones, IBANs, and addresses with placeholders`

**Troubleshooting**

- **`llama-server` missing** — run
  `hybridclaw skill install distil-pii-redactor llama-server`.
- **Server not reachable** — rerun the setup script and confirm the local
  server is listening on `127.0.0.1:8712`.
- **Remote endpoint blocked** — the redactor refuses non-loopback server URLs
  unless the operator explicitly accepts `--unsafe-allow-remote`.

---

## handoff-links

Hand food delivery, grocery shopping, train trips and hotel stays to
Lieferando, Wolt, Uber Eats, Knuspr, Gurkerl, DB Navigator or Booking.com. The
agent can't order or book there itself, so it writes a link that opens the
user's app, or the website, with the search or shopping list prefilled
when the service supports it. The user picks, pays and confirms there.

**Prerequisites** — none.

> 💡 **Tips & Tricks**
>
> Links use the postcode, city and home station the agent already knows.
> When the link needs something it doesn't know, it asks once.
>
> Train links open bahn.de's `buchung/start` entry, which DB Navigator handles
> and which resolves station names itself. Travellers and BahnCard come from
> the profile saved in DB Navigator.
>
> Grocery links hand the agent's shopping list to Maia, the shopping assistant
> in the Knuspr and Gurkerl apps, which puts matching products into the
> user's cart.
>
> For Uber Eats in Germany, Hy can find a restaurant or store page and prepare
> a grocery list in chat. The shopper chooses items, reviews the total and
> confirms payment in Uber Eats. Coverage depends on the delivery address.
> [German storefront](https://www.ubereats.com/de) · [Grocery delivery](https://www.ubereats.com/de/near-me/grocery)
>
> In-app carts, ordering and tracking require Uber Consumer Delivery partner
> access. Ask Uber to confirm German restaurant and grocery coverage for Hy
> and provide the partner specifications and test credentials. Ordering
> requires a linked shopper account and explicit approval of the final total.
> As of December 9, 2026, the intake form linked from the API overview is closed.
> [Consumer Delivery API and partner intake](https://developer.uber.com/docs/consumer-delivery/introduction)

> 🎯 **Try it yourself**
>
> `I feel like sushi tonight, I live in 80331 Munich`
>
> `Find me a train from Munich to Berlin on Friday morning`
>
> `Find a hotel in Hamburg for two from October 10 to 12`
>
> `Put the ingredients for tacos for four into my Knuspr cart, I live in Munich`
>
> **Conversation flow:**
>
> `1. I need to be in Cologne on Monday at 10 am, I'm leaving from Frankfurt`
> `2. And back on Tuesday evening`
> `3. Also find me a hotel near the cathedral for that night`

---

## hybridclaw-help

Primary skill for product questions about HybridClaw setup, configuration,
commands, runtime behavior, and release notes.

**Prerequisites** — none.

> 💡 **Tips & Tricks**
>
> The skill consults public docs at `hybridaione.github.io/hybridclaw/docs` first, then falls back to GitHub source files.
>
> It checks the CHANGELOG for recent changes when relevant.
>
> Answers include exact config keys, command names, and file paths.

> 🎯 **Try it yourself**
>
> `How do I configure a custom model provider?`
>
> `What does the "adaptiveSkills" config section do?`
>
> `What changed in the latest release?`
>
> `Check what changed in the last 3 releases, find any breaking changes that affect Discord channel config, and show me the exact config keys I need to update`
>
> **Conversation flow:**
>
> `1. How do I set up a custom skill with dependencies?`
> `2. What config key controls whether skills auto-install their dependencies?`
> `3. What changed in the latest release — did anything affect skill installation?`

---

## iss-position

Fetch the current ISS latitude and longitude from the WhereTheISS API.

**Prerequisites** — network access (calls `api.wheretheiss.at`).

> 🎯 **Try it yourself**
>
> `Where is the ISS right now?`
>
> `Get the current ISS position as JSON`
>
> `Where is the ISS right now, and what country or ocean is it currently flying over?`
>
> **Conversation flow:**
>
> `1. Where is the ISS right now?`
> `2. What country or ocean is that over?`
> `3. Check again — has it moved significantly since the last check?`

---

## money-saving

Compare prices before the user buys, find subscriptions and contracts in
their mail and bank transactions, cancel contracts through the cancel button German law requires (§ 312k BGB),
compare and switch electricity, gas, mobile, internet and car insurance, and
claim compensation for delayed or cancelled flights (EU 261) and trains.

**Prerequisites** — none. A mail connector finds contracts, bills and flights;
a bank connector finds recurring payments.

> 💡 **Tips & Tricks**
>
> The agent keeps what it found in `money/subscriptions.md` and
> `money/claims.md` in its workspace.
>
> Pressing "jetzt kündigen" or a "zahlungspflichtig bestellen" button always
> asks the user first, in every approval mode. So does sending a cancellation
> or a claim by mail.
>
> Comparison sites block automated browsers, so tariffs come from web search
> and the suppliers' own calculators. The agent hands the switch to the user
> with a link unless asked to fill in the form.

> 🎯 **Try it yourself**
>
> `Where do I get the Sony WH-1000XM6 cheapest?`
>
> `Which subscriptions am I paying for?`
>
> `Cancel my gym membership`
>
> `My flight from Munich to Lisbon was four hours late last month. Can I get money back?`
>
> `Is my electricity too expensive?`

---

## portfolio-analysis

Analyze the investments you list in one currency. For ETFs, the skill uses public
issuer or index sources to interpret market coverage and diversification. Supply
cash when you want to model a purchase or sale. The skill compares portfolio
exposures with a benchmark, estimates annual fund costs and shows hypothetical
market shocks in your reporting currency. A full review combines country and
sector weights across the funds. It can replay the allocation on historical
total-return data and compare recent returns and peak-to-trough losses with a
benchmark. Aligned historical returns let it
estimate how much the portfolio would have lost in the worst 5% of those periods.
The calculation runs locally and requires no brokerage credentials.

> 🎯 **Try it yourself**
>
> `/portfolio-analysis Analysiere zwei ETFs: EUR 900 in einem US-Large-Cap-ETF auf den S+P 500 und EUR 600 in einem ETF auf den EURO STOXX 50.`
>
> `/portfolio-analysis I have EUR 200 in cash, EUR 500 in fund A and EUR 300 in fund B. How would buying another EUR 100 of A change my allocation?`
>
> **Multi-step flow:**
>
> `1. /portfolio-analysis Analysiere mein Beispieldepot: 800 EUR in einem globalen Aktien-ETF und 400 EUR in einem US-Aktien-ETF. Zeige Branchen, Länder, laufende Kosten und einen historischen Backtest in EUR mit Benchmark, Trend und größtem Rückgang.`
> `2. Die ISINs in derselben Reihenfolge sind IE00B4L5Y983 und IE00B3XXRP09.`
