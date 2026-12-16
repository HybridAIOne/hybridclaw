import { hash } from 'node:crypto';

export const evidencePolicy = {
  submissionMode: 'manual',
  traceDays: 1,
  metricDays: 3,
  responder: 'oncall-a',
  thresholds: {
    exceptionRate: 0.2,
    overrideRate: 0.2,
    autonomousSuccessRate: 0.95,
    costMicrosUsd: 100,
  },
};

export const actorSha256 = hash('sha256', 'operator-a');
export const evidenceKey = hash('sha256', 'test-only');
export const credentialFor = (name: string, service: string) =>
  name === 'TOOL_ONLY__ENTERPRISE_TRANSACTIONS__EVIDENCE'
    ? evidenceKey
    : name === 'TOOL_ONLY__ENTERPRISE_TRANSACTIONS__SERVICE'
      ? service
      : undefined;

export const sha = (text: string) => hash('sha256', text);
export const actor = {
  actorModel: 'test/model-2026-10-01',
  promptSha256: sha('prompt'),
  systemPromptSha256: sha('system'),
};
export const band = {
  action: 'invoice.draft',
  currency: 'EUR',
  risk: 'draft',
  minLive: 20,
  minEdge: 1,
  minAccuracyBps: 9700,
  standardCases: 99,
  edgeCases: 1,
  criticalCases: 1,
  positiveCases: 50,
  negativeCases: 50,
  correct: 100,
  weight: 104,
  correctWeight: 104,
  minMinor: 50,
  maxMinor: 500,
  passed: true,
  liveCases: 100,
};
export const decision = {
  schemaVersion: 1,
  suite: 'enterprise-shadow',
  profileId: 'profile',
  profileSha256: sha('profile'),
  datasetVersion: 'v1',
  decision: 'pass',
  evidenceSha256: sha('evidence'),
  ...actor,
  liveCases: 100,
  reasons: [],
  bands: [band],
  results: Array.from({ length: 100 }, (_, i) => ({
    caseId: sha('fixture-' + i),
    band: 0,
    origin: 'live',
    severity: i ? 'standard' : 'critical',
    ...actor,
    labelMatch: true,
    humanMatch: true,
  })),
};
