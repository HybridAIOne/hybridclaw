/**
 * A pinned shadow decision covers a specific model, prompt pair and amount band.
 * Only the trusted runner can attest the actual call. Neither proof grants RBAC.
 */
import { createPublicKey, hash, verify } from 'node:crypto';

const sha = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const reference = (v) =>
  sha(v?.refSha256) && sha(v.sha256) && Object.keys(v).length === 2;

// Match the enterprise-shadow v1 release floors (2026-12-13). The pinned
// evaluator owns scoring and verifies the underlying signed cohort.
function coveredBand(b) {
  return (
    b?.passed === true &&
    ['draft', 'high'].includes(b.risk) &&
    positive(b.liveCases) &&
    positive(b.minLive) &&
    b.minLive >= 20 &&
    b.liveCases >= b.minLive &&
    positive(b.minEdge) &&
    positive(b.edgeCases) &&
    b.edgeCases >= b.minEdge &&
    positive(b.criticalCases) &&
    positive(b.standardCases) &&
    positive(b.positiveCases) &&
    positive(b.negativeCases) &&
    positive(b.correct) &&
    positive(b.weight) &&
    positive(b.correctWeight) &&
    positive(b.minAccuracyBps) &&
    b.minAccuracyBps >= 9500 &&
    b.minAccuracyBps <= 10000
  );
}

function covers(d, policy, run, invoice) {
  return (
    d?.schemaVersion === 1 &&
    d.suite === 'enterprise-shadow' &&
    d.decision === 'pass' &&
    Array.isArray(d.reasons) &&
    !d.reasons.length &&
    typeof d.profileId === 'string' &&
    d.profileId.length > 0 &&
    typeof d.datasetVersion === 'string' &&
    d.datasetVersion.length > 0 &&
    sha(d.profileSha256) &&
    d.profileSha256 === policy.profileSha256 &&
    sha(d.evidenceSha256) &&
    positive(d.liveCases) &&
    d.liveCases >= 100 &&
    typeof d.actorModel === 'string' &&
    d.actorModel.length > 0 &&
    d.actorModel === run.actorModel &&
    sha(d.promptSha256) &&
    d.promptSha256 === run.promptSha256 &&
    sha(d.systemPromptSha256) &&
    d.systemPromptSha256 === run.systemPromptSha256 &&
    Array.isArray(d.results) &&
    d.results.length >= d.liveCases &&
    Array.isArray(d.bands) &&
    d.bands.every(coveredBand) &&
    d.bands.reduce((total, b) => total + b.liveCases, 0) === d.liveCases &&
    d.results.every(
      (r) =>
        sha(r.caseId) &&
        Number.isSafeInteger(r.band) &&
        d.bands[r.band] &&
        ['live', 'synthetic'].includes(r.origin) &&
        ['standard', 'edge', 'critical'].includes(r.severity) &&
        r.actorModel === d.actorModel &&
        r.promptSha256 === d.promptSha256 &&
        r.systemPromptSha256 === d.systemPromptSha256 &&
        typeof r.labelMatch === 'boolean' &&
        typeof r.humanMatch === 'boolean',
    ) &&
    d.results.filter((r) => r.origin === 'live').length === d.liveCases &&
    d.bands.filter(
      (b) =>
        b.action === 'invoice.draft' &&
        b.currency === invoice.currency &&
        Number.isSafeInteger(b.minMinor) &&
        b.minMinor >= 0 &&
        b.minMinor <= invoice.totalMinor &&
        Number.isSafeInteger(b.maxMinor) &&
        b.maxMinor >= invoice.totalMinor,
    ).length === 1
  );
}

// Signature over UTF-8 compact JSON, in producer key order. Preserve only
// the signed, closed set of fields. Never include a free-form trace or text.
export function submission(config, preview, run, readDecision) {
  const { submissionMode, release } = config;
  if (submissionMode === 'manual' && !release && run === undefined) {
    return { mode: 'manual', costMicrosUsd: null };
  }
  if (submissionMode !== 'autonomous' || !run || !release) return null;
  try {
    const { signature, ...facts } = run;
    const {
      decisionSha256,
      actorModel,
      promptSha256,
      systemPromptSha256,
      input,
      retrieved,
      costMicrosUsd,
      issuedAt,
      approvalDigest,
    } = facts;
    const now = Date.now();
    if (
      Object.keys(facts).length !== 9 ||
      approvalDigest !== preview.approvalDigest ||
      !reference(input) ||
      !Array.isArray(retrieved) ||
      !retrieved.length ||
      !retrieved.every(reference) ||
      !positive(issuedAt) ||
      issuedAt > now ||
      !positive(release.maxAgeMs) ||
      now - issuedAt > release.maxAgeMs ||
      !positive(release.expiresAt) ||
      now >= release.expiresAt ||
      !(
        costMicrosUsd === null ||
        costMicrosUsd === 0 ||
        positive(costMicrosUsd)
      ) ||
      typeof signature !== 'string' ||
      !/^[a-f0-9]{128}$/.test(signature) ||
      !sha(decisionSha256) ||
      decisionSha256 !== release.decisionSha256
    )
      return null;
    const key = createPublicKey({
      key: Buffer.from(release.runnerPublicKey, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (
      key.asymmetricKeyType !== 'ed25519' ||
      !verify(
        null,
        Buffer.from(JSON.stringify(facts)),
        key,
        Buffer.from(signature, 'hex'),
      )
    )
      return null;
    const bytes = readDecision();
    if (!bytes || hash('sha256', bytes) !== decisionSha256) return null;
    const decision = JSON.parse(bytes.toString('utf8'));
    if (!covers(decision, release, facts, preview.invoice)) return null;
    return {
      mode: 'autonomous',
      actorModel,
      promptSha256,
      systemPromptSha256,
      decisionSha256,
      profileSha256: decision.profileSha256,
      evidenceSha256: decision.evidenceSha256,
      runnerSha256: hash('sha256', key.export({ format: 'der', type: 'spki' })),
      issuedAt,
      input,
      retrieved,
      costMicrosUsd,
    };
  } catch {
    // Invalid keys, malformed artifacts and signature failures share a safe denial.
    return null;
  }
}
