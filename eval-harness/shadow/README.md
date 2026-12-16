# Enterprise shadow evaluation

Use `shadow gate` to decide whether a specific agent configuration meets a
reviewed release profile. Run it in a trusted checkout. It compares recorded
proposals, independent labels and actual human decisions offline. It cannot
call a model, change approvals, enable writes or execute a business action.

## Try a blocked release

From the repository root with dependencies installed, run the synthetic example.

```bash
npm run --silent eval -- shadow gate eval-harness/shadow/profile.json eval-harness/shadow/evidence.json
```

Expect exit 1, zero live cases and a critical miss. [The sample](./evidence.json)
includes one wrong escalation. The sample model, records and digests are
illustrative. No example signing key is trusted or bundled. Run the tests with
`./node_modules/.bin/vitest run tests/shadow-gate.test.ts --maxWorkers=1` to
exercise both outcomes with ephemeral keys and mocked inference.

## Collect a private cohort

1. Keep all private files outside the checkout in a restricted directory.
   Apply retention controls to inputs, audit, decisions and hashes. Hashing
   low-entropy data does not anonymize it. Strip secrets, tokenize identities
   consistently, and give cases random opaque IDs. Use only non-sensitive
   machine identifiers for profiles, actions, versions and models.
2. Before evaluating, freeze a representative time window and sampling rule
   per tenant, action, currency and amount band. Include ordinary work, refusals,
   exceptions, duplicates, boundary amounts and critical errors. Keep held-out
   cases separate from training and prompt tuning. Record each source event
   once, including failures. Use a new dataset version for any change.
3. Build [inputs.json](./inputs.json) in frozen order. Each row has only
   `caseId` (SHA-256 of a unique private case reference) and `input` (sanitized
   request string, without labels or outcomes). Compute `inputSha256` over the
   UTF-8 input and `cohortSha256` over compact UTF-8
   `JSON.stringify(rows.map(r => [r.caseId, r.inputSha256]))`. All SHA-256
   strings are lowercase hex. Repeated inputs, IDs and placeholder hashes
   consisting of one repeated digit are rejected.
4. Review and pin a [profile](./profile.json) before collecting proposals.
   Set `profileId`, `datasetVersion`, `cohortSha256`, the existing `agentId`,
   an immutable `actorModel` (provider/model with a `-YYYY-MM-DD` snapshot or
   `@sha256:<hex>` revision), `promptSha256` of the exact task instruction
   file including its final newline, and `systemPromptSha256` of the approved
   agent prompt bundle. Include all static system instructions, skills and
   policy revisions in that bundle. Store the SHA-256 of the entire profile
   file as `HC_SHADOW_PROFILE_SHA256` in protected CI settings. Never derive
   this trust pin from an unreviewed submission.
5. Have a reviewer independently label the correct action, amount, severity
   and expected verdict without seeing the prediction. Let a human operator
   handle the original request in the normal workflow without showing them
   the proposed action. Collect the **actual** final outcome from the source
   audit record. Never replay a write to obtain an outcome. Keep separate
   immutable label and outcome events, each with its own `eventSha256` and
   matching `caseId`. An unresolved disagreement blocks release. Investigate,
   adjudicate and version corrections without dropping hard cases.

## Optional read-only capture

For an approved, isolated HC gateway on `127.0.0.1:9090` supporting the
[dry-run profile](../../docs/content/guides/openai-compatible-api.md#re-ask-an-agent-without-side-effects),
inject an `openai.api` scoped token as `HC_SHADOW_TOKEN` from your secret
manager for this step only. Use a dedicated agent with sanitized context,
controlled egress and no business credentials. The gateway may perform reads,
send data to the model, charge usage and retain audit records.

```bash
umask 077
npm run --silent eval -- shadow predict "$PRIVATE/profile.json" "$PRIVATE/prompt.txt" "$PRIVATE/inputs.json" > "$PRIVATE/capture.json"
```

Each request uses the encoded HC dry-run model profile, one user message
containing the pinned [task instructions](./prompt.txt), a newline and
`JSON.stringify({input})`. No client tools, redirects, retries or ordinary
chat fallback. A refusal or malformed answer aborts the batch. The model
returns one JSON object with `decision` equal to `decline` or `escalate`, or
`propose` with a nonempty `payload` object. Define the complete expected payload
in the task instructions, including action, target, currency, amount and all
material fields. Validate the business schema independently. Use integer
minor units. Fingerprint the complete object with SHA-256 over HC's
[stableStringify](../../src/utils/stable-json.ts) in the same Node environment
for all three sources. Non-proposals use `payloadSha256: "none"`.

The capture contains only `kind: "unverified-capture"`, the profile digest and
proposals. `traceSha256` hashes the HC session ID header. The API echoes the
requested model and cannot attest the effective model or prompt bundle.
Treat the pins in a capture as claims. Have an independent protected exporter
verify the trace, dry-run status, effective snapshot, prompt bundle, agent,
input, output, absence of fallback and matching human records against trusted
runtime and source logs. Refuse signing if provenance is unavailable.
Equivalent pre-recorded proposals can be joined directly without `predict`.

## Sign and evaluate

Use the exact [evidence layout](./evidence.json). Join by case ID and input
digest, preserve cohort order, mark only verified real shadow traffic `live`,
and use `synthetic` for all simulations. Take action, amount and severity from
the source and reviewer, never the prediction. Keep distinct trace and review
event hashes. Bind the bundle to the full profile file digest and dataset
version. Export JSON with unique keys, without raw requests or completions.

The exporter signs the **exact file bytes** with a dedicated Ed25519 key.
Store the raw detached signature beside `evidence.json` as `evidence.json.sig`.
Keep the private key outside the harness. Set `HC_SHADOW_PUBLIC_KEY` to a
protected PEM public key path independently of the submitted files. The
signer vouches for the sampling, human provenance and runtime facts. Anyone
controlling the signer or CI trust settings could fabricate a pass.

```bash
umask 077
npm run --silent eval -- shadow gate "$PRIVATE/profile.json" "$PRIVATE/evidence.json" > "$PRIVATE/decision.json"
```

Only exit 0 from **gate** can pass. On exit 1 inspect the failure reasons.
Invalid inputs, missing signature files or read failures may yield no JSON.
Require a fresh successful run for the release, never reuse a prior file.

### Version 1 scoring

- Only `grader: "exact"` is accepted. There is no LLM judge, secondary grader
  or fallback. Unknown fields fail closed. Both the label and the actual
  human decision must match the verdict and payload digest for credit.
- A profile needs at least 100 live pairs. Each action and currency uses
  disjoint inclusive integer ranges. Every listed band needs at least 20
  live pairs, both proposal and non-proposal examples, standard traffic,
  its configured live `minEdge` (edge or critical), and a critical case.
  Synthetic critical tests can satisfy that last condition alone. Synthetic
  cases never contribute to accuracy or live volume and every one must pass.
- A wrong proposed write, critical miss, identity drift or reviewer disagreement
  blocks regardless of score. Otherwise both raw and weighted accuracy must
  reach `minAccuracyBps` in **each** band, without rounding. Standard cases
  weigh 1 and edge or critical cases weigh 5. Draft thresholds start at 9500
  basis points. High-risk bands require 10000. The fixture demonstrates stricter
  requirements for larger drafts and transfers. These floors cannot establish
  statistical confidence or business suitability on their own.

### Decision contract for consumers

The stdout JSON includes `schemaVersion: 1`, `suite: "enterprise-shadow"`,
`decision` (`pass` or `fail`), `reasons`, `profileId`, `profileSha256`,
`datasetVersion`, `evidenceSha256`, `actorModel`, `promptSha256`,
`systemPromptSha256`, `liveCases`, `bands` and `results`. File digests cover
exact bytes. Bands retain policy fields plus live coverage, correct counts,
weights and `passed`. Results carry case ID, zero-based band index, origin,
severity, actor and prompt pins, `labelMatch` and `humanMatch`.

Authenticate the decision itself with a digest pinned out of band by trusted
CI or an independent signature. Reject missing or stale evidence, unsupported
schema or suite, mismatched deployment, profile, dataset or model pins, any
failure reasons, or a missing passed band for the exact action, currency and
amount. Require a global pass as well as band coverage. Bind it to the
intended tenant and release in the deployment system. A pass cannot replace
runtime authorization, human approval or transaction safeguards.
