# Invoice rules and exception review

## Deploy the rule table

Copy [the example](enterprise-invoice-rules.example.json) to
`enterprise-invoice-rules.json` in a private, reviewed Git repository.
Adapt its tenant, revision and limits to your deployment. Never take policy, paths, owner IDs or hashes from invoices.
Use a gateway data directory outside worker mounts. Give only operators write
access to the table and plugin configuration.

Version 1 accepts exactly the fields in the example. Use a tenant matching
the plugin config and a new revision ID for each change. Both IDs follow the
[invoice identifier rules](README.md#review-and-approve). Include one row
per permitted invoice currency. Each row sets an inclusive positive
`maxTotalMinor` and an inclusive nonnegative `maxTermDays` measured in UTC
calendar days. Use safe integers. Currency lookup precedes the amount check,
then the term check. Missing rows deny the invoice.

Use UTF-8 JSON with two-space indentation and a final LF, as produced by
`JSON.stringify(table, null, 2)` plus a newline. The gateway rejects
noncanonical bytes, duplicate keys, unknown fields, ambiguous rows, symlinks,
files over 16 KiB and unpinned edits. A malformed table blocks the entire
tenant. There is no embedded default.

With writes disabled, set `DATA_DIR` in your shell to the directory containing
the gateway database. Run these commands from the reviewed policy checkout.

```sh
install -m 600 enterprise-invoice-rules.json "${DATA_DIR:?}/enterprise-invoice-rules.json"
pin=$(node -p "require('node:crypto').hash('sha256',require('node:fs').readFileSync('enterprise-invoice-rules.json'))")
hybridclaw plugin config enterprise-transactions rulesSha256 "$pin"
hybridclaw plugin config enterprise-transactions reviewOwner reviewer-a
hybridclaw gateway plugin reload
```

Replace the example owner with one named human's operator ID using the same
identifier syntax as the tenant. Without a
valid tenant and owner, the plugin cannot accept proposals or route cases.
Test a preview before enabling writes. Compare the returned `rules.revision`
and `rules.sha256` with the reviewed file. Approval checks the table again.
The digest binds the exact table bytes, so a change requires fresh review.
A previously claimed source remains protected across policy changes.

## Work the queue

Grant `admin.enterprise-transactions.review` only to the reviewer. Approval
alone grants no review access. Full admins and wildcard grants retain access.
The reviewer field acknowledges the owner recorded at failure time. The
gateway enforces the capability, but cannot independently attest that a
particular person controls a shared admin credential. Use individual accounts
and protect session and access logs.

Use a trusted authenticated client under
`/api/admin/enterprise-transactions/exceptions`. POSTs require JSON.

1. GET the collection for up to 100 open cases. Page with `?after=<case_id>`
   and refresh from the beginning for new arrivals. Filter closed cases with
   `?state=dismissed` or `?state=overridden`. Each case includes the named
   owner, reason, code, rule reference when applied, and a proposed draft
   summary. Match `idempotency_key` to a protected source using the
   [document key](README.md#adapter-and-recovery-contract). Invalid or absent
   source IDs have no key. Never guess a replacement.
2. Check the original document outside the queue. POST to
   `/<case_id>/review` with `{"reviewer":"reviewer-a","action":"dismiss"}`
   to close a rejected proposal. To record a correction, use `"action":"override"`
   and add `invoice` with a complete, structurally valid raw invoice for
   the same source. At least one sanitized fact must change. Only the first
   review can close the case. A correction supplies an evaluation target.
   It cannot authorize, execute or retry a draft. Submit any corrected
   proposal separately through ordinary rules and approval.
3. For `write_unconfirmed`, first check whether dispatch is still active.
   Wait for completion and reconcile interrupted or uncertain writes by
   document key with the adapter. Only after independent reconciliation,
   POST `{"reviewer":"reviewer-a","action":"reconciled"}`. This closes the
   case without changing the claim. Never retry by changing the source ID.

The gateway commits the case and claim together before network I/O.
Confirmed receipts retire the provisional case atomically. Claims missing
receipts remain visible across restarts. Repeated identical invoice failures share
one case, including after closure. Unparseable requests have no document
to correlate and get a case per request. A storage failure can prevent recording a
case. Stop and investigate any 503 before resuming. Protect the SQLite file
and backups as sensitive data. Limit access and monitor disk usage, since
distinct failures accumulate. The plugin stores no raw proposal text, service
responses or customer IDs in the queue.

## Turn a correction into a regression

GET `/<case_id>/regression` for an overridden case. Save `inputs` as the input
array for the companion shadow harness's `shadow predict PROFILE PROMPT INPUTS`
command. The input contains the failure code and prior facts. Use a prompt
that requests a proposed payload with exactly `currency`, `lineCount`,
`termDays` and `totalMinor`. Only include cases where the sanitized facts
provide enough context to determine the target. Review amounts and terms
for sensitivity before exporting to an approved evaluation environment.

The `outcome` object supplies the matching case and input hashes, action,
band values and human verdict. Pair it with a separately adjudicated
`label` and matching captured `proposal` for the frozen cohort. The expected
payload digest uses the corrected facts in sorted key order. These derived
cases are synthetic edge cases, never live coverage. The queue supplies
neither independent labels nor signatures. No export grants write authority.
