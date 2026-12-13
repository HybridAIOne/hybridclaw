# Enterprise invoice drafts

This optional gateway plugin supports a single operation against an operator-run
adapter. It creates a draft. It cannot issue, send, finalize or pay an invoice.
The model tool `enterprise_invoice_preview` validates fields and computes line
totals locally. Failed checks create private review cases. The tool has no
access to service credentials or remote writes.

Before preview or approval, [deploy the pinned rule table and assign a
review owner](REVIEW.md). The same guide covers exception handling,
reconciliation and export of reviewed regression cases.

## Install from a trusted checkout

Use a gateway built from this revision with Node 22.23.4 or newer in the 22
series. Install on one gateway with a persistent, private data directory.

```sh
hybridclaw plugin install ./plugins/enterprise-transactions
hybridclaw plugin config enterprise-transactions tenantId tenant-a
hybridclaw plugin config enterprise-transactions origin https://billing.example.com
hybridclaw plugin config enterprise-transactions servicePrincipalId svc-a
hybridclaw plugin config enterprise-transactions humanIds '["user_a"]'
```

Follow the [delegation and handoff contract](DELEGATION.md) to provision the
service account, individual MFA sign-in, row permissions and adapter.
Set the gateway secret `ENTERPRISE_TRANSACTIONS_SERVICE` in the admin credential
store. Its JSON value contains `tenantId`, `origin`, `servicePrincipalId` and
`token`. Use a dedicated bearer for one tenant. The first three values must match
the plugin config. Use a canonical public HTTPS origin without a trailing slash,
path, user info, query or fragment. Keep the token and administrator credentials
out of workers, model inputs and generic HTTP secret routes.

Writes default to disabled. After checking the adapter contract and access
controls, an operator can run
`hybridclaw plugin config enterprise-transactions writesEnabled true`.
Apply registration changes with `hybridclaw gateway plugin reload`. Set the
flag to false and reload to stop new writes. In-flight requests may complete.

## Review and approve

Use a hosted individual session with explicit
`admin.enterprise-transactions.approve` permission. All routes take same-origin
POST requests with `Content-Type: application/json` (128 KiB limit). Every
request requires fresh downstream authorization for the source and customer.

1. POST the original document below to
   `/api/admin/enterprise-transactions/preview`. Compare every field, line total,
   tenant and origin in the response with the source record. Verify the customer
   belongs to the tenant and the source ID is the original business identifier.
2. For mode `draft`, POST an object containing exactly `invoice` (the original input
   below, without derived fields) and `approvalDigest` (from that preview) to
   `/api/admin/enterprise-transactions/approve`. The digest binds the reviewed
   data, destination, rule revision and hash, human, principal, version and mode.
3. For mode `human-only`, use the same body at `/api/admin/enterprise-transactions/handoff`.
   Follow the link to complete the change in the business system. Use
   `/api/admin/enterprise-transactions/verify` to check the downstream receipt.
   See [the review flow](DELEGATION.md#review-flow) for failure handling.

```json
{
  "sourceDocumentId": "order-1",
  "customerId": "customer-1",
  "currency": "EUR",
  "issueDate": "2026-12-01",
  "dueDate": "2026-12-31",
  "lines": [{ "description": "Service", "quantity": 2, "unitPriceMinor": 500 }],
  "totalMinor": 1000
}
```

IDs are case-sensitive ASCII letters, digits, hyphens or underscores, starting
with a letter or digit (1–64 characters). Use EUR, GBP or USD, calendar dates
in ascending order (same day allowed), and 1–100 lines with a description
of up to 200 characters. Quantities and amounts are positive safe integers.
Prices include all charges in minor units. No tax calculation, discount,
fractional quantity or currency conversion is provided. Total must equal the
sum of quantity times unit price. Extra fields are rejected.

## Adapter and recovery contract

Implement the [required adapter contract](DELEGATION.md#required-adapter-contract).
Each line includes the computed `lineTotalMinor`. The idempotency key is
hex SHA-256 of the UTF-8 JSON array `["invoice-draft",tenantId,sourceDocumentId]`
without whitespace. Validate amounts against the source, enforce uniqueness
atomically and retain the key and result. Public DNS checks apply both before
and during connection. Redirects fail.

The gateway commits a unique claim to `enterprise-transactions.sqlite` in
its data directory before dispatch. The `invoice_writes` table stores hashes,
state, draft ID and millisecond timestamps. Protect and back up this file.
Tool arguments and previews may still appear in ordinary conversation and
audit history. Use only approved data there.

- HTTP 200 and `confirmed` return the draft ID. Identical approvals read the
  receipt. A changed payload or destination for an existing key returns 409.
- HTTP 409 with `claimed` indicates an active or interrupted operation.
  `uncertain` includes timeouts, redirects, failures and unusable receipts.
  Neither state permits another dispatch. A ledger failure returns 503 and
  may have occurred after the service committed.
- Stop and reconcile by idempotency key with the adapter operator. Never
  change the source ID or delete claims to force a retry. There is no automatic
  recovery. A single local ledger cannot coordinate independent deployments,
  a rollback to an older backup or a missing database. The adapter's own
  duplicate protection remains essential.
