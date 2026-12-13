# Enterprise invoice drafts

This optional gateway plugin can create and void its own drafts through an
operator-run adapter. It cannot issue, send, finalize or pay an invoice.
The model tool `enterprise_invoice_preview` validates fields and computes line
totals locally. It has no write or credential access.

## Install from a trusted checkout

Use a gateway built from this revision with Node 22.23.4 or newer in the 22
series. Install on one gateway with a persistent, private data directory.

```sh
hybridclaw plugin install ./plugins/enterprise-transactions
hybridclaw plugin config enterprise-transactions tenantId tenant-a
hybridclaw plugin config enterprise-transactions origin https://billing.example.com
```

Set the gateway secret `ENTERPRISE_TRANSACTIONS_SERVICE` in the admin credential
store. Its value is a JSON object with `tenantId`, `origin` and `token`. Use a
bearer token scoped to period reads, draft creation and voids for one tenant.
The first two values must exactly match the plugin config. Use a canonical
public HTTPS origin without a trailing slash,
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

Every new create or void reserves the full gross amount and one operation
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

Use a trusted client authenticated to the gateway with
`admin.enterprise-transactions.approve`. All routes take POST requests with
`Content-Type: application/json` (128 KiB limit). Full administrators, wildcard
grants and unscoped admin sessions retain gateway-wide access. Keep those
identities away from automation. This is a privileged operator action with
no separate second signer or proof of human presence.

1. POST the original document below to
   `/api/admin/enterprise-transactions/preview`. Compare every field, line total,
   tenant and origin in the response with the source record. Verify the customer
   belongs to the tenant and the source ID is the original business identifier.
2. To approve, POST an object containing exactly `invoice` (the original input
   below, without derived fields) and `approvalDigest` (from that preview) to
   `/api/admin/enterprise-transactions/approve`. The digest binds the reviewed
   data and destination. The admin permission authorizes the operation.
   Withhold this request to reject a proposal.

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
dispatch with 503. On each POST the adapter must atomically recheck open
status, freezes and the exact `If-Period-Version` header before committing.
A preflight alone cannot close this race. Do not enable an adapter that
ignores preconditions.

The gateway sends `POST /v1/invoice-drafts` with bearer authorization,
`Idempotency-Key` and JSON `{tenantId, invoice}`. Each line includes the
computed `lineTotalMinor`. The key is hex SHA-256 of the UTF-8 JSON array
`["invoice-draft",tenantId,sourceDocumentId]` without whitespace. The service
must enforce tenant, source and customer ownership, validate amounts against
the source, enforce uniqueness atomically, and retain the key and result.
Return HTTP 200 or 201 with JSON `{"status":"draft","draftId":"draft-1","version":"v1"}`
within 4096 bytes. Use ID syntax for versions. Public DNS checks apply
both before and during connection. Redirects fail.

To void a confirmed draft, review its original receipt and POST exactly
`{idempotencyKey, draftId, version}` from that receipt to
`/api/admin/enterprise-transactions/void` under the same admin permission.
The gateway matches all three fields, tenant and origin against a confirmed
creation. It sends `POST /v1/invoice-drafts/{draftId}/void` with
`{tenantId, originalKey}`, a distinct deterministic idempotency key and
`If-Match: "v1"` for the stored version. Require a still-unissued draft from
that original key at that exact version. Atomically void it and return
`{"status":"void","draftId":"draft-1","version":"v2"}` with a different
version. A changed or finalized object needs manual reconciliation. Never
retarget it or retry with a different version. Replaying a creation returns
its historical receipt, even after a void.

For an emergency stop, use `hybridclaw gateway read-only on` on the gateway
host. Preview remains available through the admin route. See
[dispatch limits](../../docs/content/developer-guide/runtime.md#emergency-read-only-mode).

The gateway commits a unique claim to `enterprise-transactions.sqlite` in
its data directory before dispatch. The `invoice_writes` table stores hashes,
state, draft ID, version, operation, tenant, origin, currency, amount, issue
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
