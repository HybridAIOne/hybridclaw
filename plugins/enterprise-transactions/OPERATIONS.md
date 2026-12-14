# Invoice operations and offline evidence

## Assign ownership before enabling writes

Use a dedicated gateway with one tenant, private storage, and a trusted
adapter. Keep the data directory, CI artifacts and vault outside worker
mounts. Run this plugin only with its matching gateway build. Keep
`writesEnabled` false during setup and recovery.

Assign a named business owner (`reviewOwner`) for [the queue](REVIEW.md)
and an on-call rotation (`responder`) for the operator log. Record their
contact methods, incident lead, service hours and escalation deadline in
the deployment's paging directory. Test that a structured error tagged
with that responder reaches a human before rollout. The gateway logs
alerts locally. It does not configure or test an external pager.

Example plugin settings to combine with [the adapter](README.md) and
[rule settings](REVIEW.md) in the trusted plugin configuration follow.
Choose retention and thresholds with the business owner.

```json
{
  "submissionMode": "manual",
  "reviewOwner": "reviewer-a",
  "responder": "finance-oncall",
  "traceDays": 7,
  "metricDays": 30,
  "thresholds": {
    "exceptionRate": 0.05,
    "overrideRate": 0.02,
    "autonomousSuccessRate": 0.98,
    "costMicrosUsd": 25000
  }
}
```

- In the encrypted gateway credential store provision
  `TOOL_ONLY__ENTERPRISE_TRANSACTIONS__SERVICE` as described in the
  adapter contract. Store a separate randomly generated 32-byte key as
  64 lowercase hex characters under
  `TOOL_ONLY__ENTERPRISE_TRANSACTIONS__EVIDENCE`. Use the admin credential
  form. Keep these out of environment variables, command lines and chats.
  Restrict credential overwrite, plugin installation and config access to
  trusted operators. Installed gateway plugins run as trusted host code.
- Back up the evidence key separately from the ledger. Rotate the service
  token independently. For a planned evidence key change, disable writes,
  drain claims, keep a verified archive with its key and wait out the
  metric window before switching. Never mix keys in one active window.
- Use individual hosted MFA sessions with explicit tenant and action grants.
  The gateway verifies the assigned review owner. The adapter verifies the
  human's current access to the precise object and operation. A shared
  gateway token cannot submit, review or reverse an invoice.
- Keep real invoices in the privileged admin client. The model preview
  accepts only arithmetic inputs. Never place confidential values in chat.
  Disable request and response body logging at the proxy, runner and adapter.
  Core conversations, audit, operational claims and review records have
  separate lifecycles. Include those stores and backups in site retention policy.

## Admit an autonomous submission

Mode is operator-controlled for the whole deployment. Manual installations
must omit `release` and grant approval only to human operators. Do not mix
automation credentials into that deployment. Both modes require the same
named MFA operator, downstream grant, exact reviewed digest and write switch.
The autonomous setting requires signed proposal evidence for draft creation
and handoff staging. The operator still submits each request. Voids carry
their own current authorization and count as manual operations.
A protected change still requires verified completion in the business system.

1. In protected CI run the companion shadow harness with independent
   profile and signature verification. Preserve the exact stdout bytes of
   `npm run --silent eval -- shadow gate PROFILE.json EVIDENCE.json` only
   on exit 0, including the final LF. Install the file (at most 8 MiB) as `enterprise-shadow-decision.json` in the
   gateway data directory, owned by the operator. Pin its lowercase SHA-256
   and the independently approved profile SHA-256 via a separate trusted
   config channel. Never take either pin from the submission.
2. Set `submissionMode` to `autonomous` and add a `release` object with
   `decisionSha256`, `profileSha256`, `expiresAt` (absolute Unix milliseconds),
   `maxAgeMs` (positive maximum runner age) and `runnerPublicKey` (base64
   DER SPKI, Ed25519). Use a dedicated runner key per environment. Deploy
   and reload with writes disabled. A new model or either prompt change
   requires new CI evidence and pins.
3. Have the trusted runner verify the actual model snapshot, prompt
   bytes, retrieved source versions and invoice before signing. Keep the
   signing key inaccessible to model code. POST the ordinary approval body
   with one additional property, `run`. To produce it, construct `facts`
   with **exactly** the fields below in JS, then preserve their insertion
   order in transit. Hash exact input and retrieved bytes. Each reference
   is `{refSha256, sha256}`, with a digest of a stable protected reference
   and a digest of its contents. Retain the lookup in the source system.
   Use at least one retrieval. Report cost in integer micro-US dollars or
   explicit null if unavailable.

```js
import { sign } from 'node:crypto';

const facts = {
  approvalDigest, decisionSha256, actorModel, promptSha256, systemPromptSha256,
  input, retrieved, issuedAt: Date.now(), costMicrosUsd
};
const signature = sign(null, Buffer.from(JSON.stringify(facts)), runnerPrivateKey).toString('hex');
const run = { ...facts, signature };
```

A passing decision must cover `invoice.draft` in the exact currency and
inclusive minor-unit band with live coverage. The service relies on the
trusted runner's attestations. It cannot establish that an external model
actually saw those bytes. A signed run provides no permission by itself.
Keep autonomous submissions disabled until the release, runner and adapter
controls have been validated together in the target environment.

## Monitor and investigate

Run these commands as the gateway owner on the host or an isolated restored
copy with the same plugin, policy, key and ledger. No running gateway,
network or model is required for the transaction evidence commands.

```sh
hybridclaw transaction-evidence metrics
hybridclaw transaction-evidence replay "$CASE_ID"
hybridclaw transaction-evidence replay "$INVOICE_KEY"
```

Replay opens the ledger read-only and verifies the HMAC and receipt link.
It reconstructs the recorded decision and call from digests. It never calls
the adapter or re-runs inference. Compare the returned invoice digest against
the compact UTF-8 JSON of the normalized invoice in preview and the receipt
digest against SHA-256 of the UTF-8 draft ID or handoff ID. Match
the recorded call, receipt version and period version digests to the
adapter journal. Use the runner's protected
index to check input and retrieved references. A missing or altered trace,
wrong key or expired record cannot be replayed. A host compromise, deletion
of both case and evidence, or a full database rollback requires independently
protected backups or external checkpoints for detection.

A confirmed handoff records successful staging. Verify the human completion
receipt separately. A void records the original draft at a new version.
Metrics cover cases created within `metricDays`. Identical repeated
document failures count once. Malformed envelopes count separately. Pending claims are separate and trigger an alert if
sampled. All other cases form the denominator for exceptions (anything
except a confirmed dispatch) and overrides. Autonomous success divides confirmed
autonomous submissions by completed autonomous cases, including rejected proposals
in that mode. A zero denominator yields null. The complete mean cost is
null if any cost is unknown. The report also shows known cost, mean among
known cases, and missing counts. Cost alerts compare the known mean to the
ceiling. Missing autonomous cost triggers its own alert.

The gateway samples at startup and once a minute. It logs new breaches
above each ceiling or below the success floor and rearms after a healthy
sample. Review the CLI's `active` array after restart. A transient crossing
between samples can be missed. Alert separately on absent gateway logs or
monitor errors. Trace detail expires at `traceDays`, and the protected
metric row expires at `metricDays`. Both windows start at case creation
in UTC, use whole days, and apply on reads even before the next purge.
Physical cleanup runs during gateway maintenance. Stopped gateways and
missing keys or invalid configuration require operator intervention.
Shortening a window discards data irreversibly. Extending one cannot recover
expired evidence. Never purge the write ledger to clear a metric alert.

## Recovery drill

1. In a disposable environment run the focused Vitest suites below with
   synthetic fixtures. Confirm the lost-receipt case remains uncertain,
   thresholds fire once across restart and replay leaves the ledger unchanged.
2. Restore an encrypted, consistent SQLite backup with its matching key and
   policy to an isolated host, block adapter egress, and leave writes off.
   Replay a known confirmed draft and compare its receipt digest against the
   independent adapter register. Check open cases and every claim created
   since the backup against the authoritative register.
3. For an alert, pause writes and log the case ID, timestamps and responder
   in the protected incident record. Escalate unresolved claims or integrity
   failures to the incident lead and business owner. Reconcile by document
   key with the adapter. Never re-send or delete a claim as a diagnostic.
   Record the review disposition, verify a healthy sample and require owner
   sign-off before resuming. Record time to restore and evidence gaps.

```sh
./node_modules/.bin/vitest run --maxWorkers=1 tests/enterprise-evidence.test.ts tests/enterprise-release.test.ts
```

These tests exercise local controls with synthetic data. They provide no
evidence of live coverage, page delivery, adapter guarantees or recovery
time in a deployed system.
