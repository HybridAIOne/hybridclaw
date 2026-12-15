# Delegated invoices and human review

This plugin trusts one operator-controlled business adapter and one hosted
login issuer. It cannot provision either system or determine that two humans
share an account. Leave writes disabled until the following are enforced in
the tenant and verified in a test environment.

1. Provision a dedicated, non-interactive service principal in the business
   system. Restrict its role to `invoice-drafter` for one tenant. Permit only
   scoped authorization reads, permitted draft creation, staging a review and
   reading its status. Deny protected execution, issuance, payment, posting
   and administrative access at the downstream permission boundary.
2. Use stable, tenant-local, opaque IDs for people and the service account.
   Configure `servicePrincipalId` and an explicit `humanIds` allowlist in
   plugin config. Pin that same service ID alongside `tenantId`, `origin`
   and `token` in the gateway credential `TOOL_ONLY__ENTERPRISE_TRANSACTIONS__SERVICE`.
   Keep the bearer out of plugin config and agent environments.
3. Provision each person separately with the downstream `invoice-operator`
   role and row permissions. Configure the trusted hosted launch issuer to
   attest individual MFA sign-in. Its signed claims must include `sub`
   equal to that person's downstream ID, `tenantId`, `accountType: "human"`,
   `shared: false`, an `amr` array containing `mfa` and an `actions` array
   explicitly containing `admin.enterprise-transactions.approve`. Use a
   short session lifetime and revoke access downstream when roles change.
   Shared, local, bearer-only and mixed bearer/cookie requests cannot act.
4. Keep hosted login, operator configuration, the SQLite data directory and
   service credentials outside worker access. Never share a downstream
   human session with an agent browser. Require interactive human sign-in
   and fresh MFA in the actual business system before protected completion.
   Test revocation, stale versions and uncertain writes before enabling.

## Review flow

Use same-origin JSON POSTs under `/api/admin/enterprise-transactions`.
The chat tool only checks arithmetic and input shape. It cannot read business
records, issue a review digest, submit a change or verify completion.

- `/preview` accepts a raw invoice. Check the returned invoice, destination,
  human, service principal, source version and mode. Every following call
  takes exactly `{invoice, approvalDigest}` using that same raw invoice.
- For `draft`, use `/approve`. For `human-only`, use `/handoff`. Both require
  writes enabled. The latter returns a pending link on the configured origin
  at `/invoice-reviews/<handoffId>`. The ID must be a non-secret locator.
  Opening the link must never perform a mutation. Review and complete the
  exact change in the downstream UI. Chat approval has no effect.
- `/verify` reads the downstream completion event and requires current
  access even after a successful verification. It works with writes disabled.
  Treat any error or pending result as unverified. A lost staging response
  can be reconciled by the same human with the same review against an
  idempotent adapter. Never bypass a conflicting claim by changing IDs.

## Required adapter contract

Use authenticated JSON POSTs relative to `/v1/invoice-drafts`. Successful
reads return HTTP 200. Creation, voiding and staging also accept 201. Responses
must fit in 4096 bytes. IDs and source versions use the invoice identifier
format. Reject unknown operations and fail closed on inaccessible records.

- `/authorize` is read-only. Receive `tenantId`, `humanId`, `action`
  (`invoice.draft`), `sourceDocumentId`, `customerId`, and `changeDigest`.
  Derive the service identity from the bearer. Check both accounts, the
  tenant, current roles, the human's rights on both rows and their actual
  relationship. Read the source version and applicable protection policy.
  Return those request fields with `allowed: true`, `principalType: "service"`,
  the authenticated `servicePrincipalId`, `serviceRole: "invoice-drafter"`,
  `humanRole: "invoice-operator"`, `sourceVersion` and either `mode: "draft"`
  or `mode: "human-only"`. When `verificationDigest` is present, check
  current access to that historical review, return its **original** version
  and mode and include the same verification digest.
- For a void, `/authorize` receives `action: "invoice.void"`, `draftId`,
  `draftVersion` and `originalKey` in place of the draft action and source
  and customer IDs. Require explicit permission on the draft. Return the
  same fields and grant attributes with `sourceVersion` equal to the original
  draft version. Deny protected changes. Require the exact version, grant and
  [period checks](README.md#adapter-and-recovery-contract) at dispatch.
- The base path creates only a permitted draft. `/handoffs` only stages a
  review. Both receive `Idempotency-Key` plus `tenantId`, normalized `invoice`,
  `delegation` and `approvalDigest`. Bind the key across both operations.
  Atomically recheck identity, row access, policy, content and version at
  mutation time. Refuse mismatches, including a protected API draft. Return
  `status: "draft"` with `draftId` and `version` or `status: "pending"` with `handoffId`.
- `/handoffs/status` receives `handoffId` in place of the invoice. Read the
  immutable completion event under fresh access checks. Report completion
  with `status: "completed"`, `actorType: "human"`, actual `completedBy`,
  `sourceDocumentId`, `customerId`, `handoffId` and unique `receiptId`.
  All three operations must return the actual stored `tenantId`,
  `delegation` and `approvalDigest`. Never simply reflect the request.

The draft change digest binds the normalized review to the pinned rules.
For a void, hash the JSON array `["void",originalKey,draftId,draftVersion]`. The
approval digest hashes JSON `[changeDigest, delegation]` with SHA-256, using
the ordered fields `servicePrincipalId`, `humanId`, `action`, `sourceVersion`,
`mode`. Neither digest is a bearer credential. A compromised adapter or
issuer can lie about access or completion. Independent downstream audit and
operator-controlled access logs remain essential.

The SQLite `invoice_delegations` row binds one source key to one review
before dispatch, even if a response is lost. It records mode, binding time,
tenant-scoped human and service hashes, version hash and any handoff ID.
Verification preserves the first receipt hash and verification time. For
reconciliation hash the JSON array `[origin, tenantId, receiptId]` with
SHA-256 and compare lowercase hex. Protect these pseudonymous records
like the write ledger. A conflicting review or storage error requires
operator reconciliation against the downstream audit trail.
