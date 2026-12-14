import { generateKeyPairSync, hash, sign } from 'node:crypto';
import { expect, test } from 'vitest';
import { actor, band, decision, sha } from './helpers/enterprise-evidence.js';

const releaseModule = '../plugins/enterprise-transactions/src/release.js';
const { submission } = await import(releaseModule);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const preview = {
  approvalDigest: sha('approval'),
  invoice: { currency: 'EUR', totalMinor: 500 },
};
const ref = { refSha256: sha('ref'), sha256: sha('item') };

function sample(
  artifact: Record<string, unknown> = {},
  facts: Record<string, unknown> = {},
) {
  const bytes = Buffer.from(JSON.stringify({ ...decision, ...artifact }));
  const decisionSha256 = hash('sha256', bytes);
  const release = {
    decisionSha256,
    profileSha256: decision.profileSha256,
    maxAgeMs: 30000,
    expiresAt: Date.now() + 60000,
    runnerPublicKey: publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64'),
  };
  const payload = {
    ...actor,
    decisionSha256,
    approvalDigest: preview.approvalDigest,
    input: ref,
    retrieved: [ref],
    costMicrosUsd: 100,
    issuedAt: Date.now(),
    ...facts,
  };
  const signature = sign(
    null,
    Buffer.from(JSON.stringify(payload)),
    privateKey,
  ).toString('hex');
  return {
    config: { submissionMode: 'autonomous', release },
    run: { ...payload, signature },
    read: () => bytes,
  };
}

test('the release and signed runner must both cover the approved invoice', () => {
  const { config, run, read } = sample();
  expect(submission(config, preview, run, read)).toMatchObject({
    ...actor,
    mode: 'autonomous',
    input: ref,
    costMicrosUsd: 100,
  });
  expect(
    submission(config, preview, run, () =>
      Buffer.concat([read(), Buffer.from(' ')]),
    ),
  ).toBeNull();
  expect(
    submission(config, preview, run, () => {
      throw new Error('private file path');
    }),
  ).toBeNull();
  expect(
    submission(config, preview, { ...run, costMicrosUsd: 0 }, read),
  ).toBeNull();
  expect(
    submission(config, { ...preview, approvalDigest: sha('other') }, run, read),
  ).toBeNull();
  expect(submission(config, preview, undefined, read)).toBeNull();
  expect(
    submission(
      { ...config, submissionMode: 'manual' },
      preview,
      undefined,
      read,
    ),
  ).toBeNull();
  expect(
    submission({ submissionMode: 'manual' }, preview, run, read),
  ).toBeNull();
  expect(submission({}, preview, undefined, read)).toBeNull();
  config.release.expiresAt = Date.now();
  expect(submission(config, preview, run, read)).toBeNull();
});

test.each([
  { schemaVersion: 2 },
  { suite: 'other' },
  { decision: 'fail' },
  { reasons: ['failure'] },
  { liveCases: 0 },
  { profileSha256: sha('wrong') },
  { actorModel: 'test/other' },
  { promptSha256: sha('drift') },
  { systemPromptSha256: sha('drift') },
  { results: [] },
  { evidenceSha256: null },
  { bands: [] },
  ...[
    { action: 'invoice.void' },
    { currency: 'USD' },
    { passed: false },
    { risk: 'other' },
    { minLive: 101 },
    { criticalCases: 0 },
    { minAccuracyBps: 9000 },
    { liveCases: 0 },
    { minMinor: 501 },
    { maxMinor: 79 },
    { minMinor: 0.1 },
  ].map((change) => ({ bands: [{ ...band, ...change }] })),
])('rejects a pinned but invalid or uncovered decision %#', (change) => {
  const { config, run, read } = sample(change);
  expect(submission(config, preview, run, read)).toBeNull();
});

test.each([
  { issuedAt: 1 },
  { issuedAt: Number.MAX_SAFE_INTEGER },
  { costMicrosUsd: -1 },
  { costMicrosUsd: 0.5 },
  { input: { ...ref, text: 'private' } },
  { retrieved: [] },
  { retrieved: [{ sha256: 'bad' }] },
  { decisionSha256: sha('substitution') },
  { untrusted: 'extra' },
])('rejects signed but invalid run facts %#', (change) => {
  const { config, run, read } = sample({}, change);
  expect(submission(config, preview, run, read)).toBeNull();
});
