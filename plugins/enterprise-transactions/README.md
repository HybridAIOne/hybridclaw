# Enterprise invoice drafts

This optional gateway plugin can create and void its own drafts through an
operator-run adapter. It cannot issue, send, finalize or pay an invoice.
The model tool `enterprise_invoice_preview` checks arithmetic on
`{lines: [{quantity, unitPriceMinor}], totalMinor}`. It accepts no document
IDs, customer details or line descriptions. Use the admin client for complete
invoice validation and the review queue.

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

[Set up the evidence key, retention, responder and submission mode](OPERATIONS.md)
before processing invoices.

Follow the [delegation and handoff contract](DELEGATION.md) to provision the
service account, individual MFA sign-in, row permissions and adapter.
Set the gateway secret `TOOL_ONLY__ENTERPRISE_TRANSACTIONS__SERVICE` in the admin credential
store. Its JSON value contains `tenantId`, `origin`, `servicePrincipalId` and
`token`. Use a dedicated bearer for one tenant. The first three values must match
the plugin config. Use a canonical public HTTPS origin without a trailing slash,
path, user info, query or fragment. Keep the token and administrator credentials
out of workers, model inputs and generic HTTP secret routes.

Set positive integer limits before enabling writes. These example values allow
four EUR operations totaling at most 10,000 minor units per UTC day for the
credential-bound account (`tenantId`). Currencies without a limit are denied.

```sh
hybridclaw plugin config enterprise-transactions dailyLimits '{"EUR":{"amountMinor":10000,"writes":4}}'
hybridclaw plugin config enterprise-transactions maxConcurrent 2
hybridclaw plugin config enterprise-transactions writesPerMinute 4
```

Each new draft, handoff or void reserves the full gross amount and one operation
before sending. Voids do not refund capacity. Changing origins does not reset
the account budget. All workers using this SQLite file share the per-origin
concurrency limit and rolling 60-second write limit across currencies and
accounts. These limits cover write admissions. Status reads are separate.
Exhaustion returns HTTP 429. Uncertain and interrupted operations continue to
occupy concurrency slots, even on the next day. Reconcile them with the
adapter before considering further action. Keep clocks synchronized.

Writes default to disabled. After checking the adapter contract and access
controls, an operator can run
`hybridclaw plugin config enterprise-transactions writesEnabled true`.
Apply registration changes with `hybridclaw gateway plugin reload`. Set the
flag to false and reload to stop new writes. In-flight requests may complete.

## Review and approve

The two-field approval and staging requests below apply to manual submissions.
In autonomous submission mode, include the [signed run](OPERATIONS.md#admit-an-autonomous-submission)
as a third field on approval and staging. Verification always uses two fields.
Voids are manual reversals. Every mode requires an individual operator and
a downstream grant.


Use a hosted individual session with explicit
`admin.enterprise-transactions.approve` permission. All routes take same-origin
POST requests with `Content-Type: application/json` (128 KiB limit). Every
request requires fresh downstream authorization for the source and customer.

1. POST the original document below to
   `/api/admin/enterprise-transactions/preview`. Compare every field, line total,
   tenant and origin in the response with the source record. Verify the customer
   belongs to the tenant and the source ID is the original business identifier.
2. For mode `draft`, in manual mode POST an object containing exactly `invoice` (the original input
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

Before every new write the gateway sends an authenticated
`GET /v1/write-period?tenantId=tenant-a&issueDate=2026-12-01` to the configured
origin. Return HTTP 200 with JSON containing the requested `tenantId` and
`issueDate`, `open: true`, `frozen: false`, an ID-shaped `version` and
`checkedAt` (Unix milliseconds). The service must verify the current accounting
period and the requested issue date and apply all applicable freezes. A stale
(over 30 seconds), future, unavailable, closed or mismatched response blocks
dispatch with 503. On each mutation the adapter must atomically recheck open
status, freezes and the exact `If-Period-Version` header before committing.
A preflight alone cannot close this race. Do not enable an adapter that
ignores preconditions.

Implement the [required adapter contract](DELEGATION.md#required-adapter-contract).
Each line includes the computed `lineTotalMinor`. The idempotency key is
hex SHA-256 of the UTF-8 JSON array `["invoice-draft",tenantId,sourceDocumentId]`
without whitespace. Validate amounts against the source, enforce uniqueness
atomically and retain the key and result. Public DNS checks apply both before
and during connection. Redirects fail.

To void a confirmed draft, review its original receipt and POST exactly
`{idempotencyKey, draftId, version}` from that receipt to
`/api/admin/enterprise-transactions/void` under the same admin permission.
The adapter must first authorize the `invoice.void` action for that operator.
The gateway matches all three fields, tenant and origin against a confirmed
creation. It sends `POST /v1/invoice-drafts/{draftId}/void` with
`{tenantId, originalKey, delegation, approvalDigest}`, a distinct deterministic idempotency key and
`If-Match: "v1"` for the stored version. Require a still-unissued draft from
that original key at that exact version. Atomically void it and return
`{"status":"void","draftId":"draft-1","version":"v2"}` with a different
version, the bound tenant, delegation and approval digest. A changed or finalized object needs manual reconciliation. Never
retarget it or retry with a different version. Replaying a creation returns
its historical receipt, even after a void.

For an emergency stop, use `hybridclaw gateway read-only on` on the gateway
host. Preview remains available through the admin route. See
[dispatch limits](../../docs/content/developer-guide/runtime.md#emergency-read-only-mode).

Handoff staging also consumes one reservation and carries the period header.
A confirmed staging receipt records only creation of the handoff. A human
must still complete the change and the adapter must attest completion.

The gateway commits a unique claim to `enterprise-transactions.sqlite` in
its data directory before dispatch. The `invoice_writes` table stores hashes,
state, draft or handoff ID, version, operation, tenant, origin, currency, amount, issue
date and millisecond timestamps. Protect and back up this file.
Tool arguments and previews may still appear in ordinary conversation and
audit history. Use only approved data there.

- HTTP 200 and `confirmed` return the draft ID and version. Identical approvals
  read the receipt. A changed payload or destination for an existing key
  returns 409.
- HTTP 409 with `claimed` indicates an active or interrupted operation.
  `uncertain` includes timeouts, redirects, failures and unusable receipts.
  Neither state permits another dispatch. A ledger failure returns 503 and
  may have occurred after the service committed.
- Stop and reconcile by idempotency key with the adapter operator. Never
  change the source ID or delete claims to force a retry. There is no automatic
  recovery. A single local ledger cannot coordinate independent deployments,
  a rollback to an older backup or a missing database. The adapter's own
  duplicate protection remains essential.
