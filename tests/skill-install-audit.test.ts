import path from 'node:path';
import { expect, test } from 'vitest';
import { TrustedAgentApprovalRuntime } from '../container/src/approval-policy.js';
import { turnToolSummary } from '../src/audit/audit-events.js';
import { buildTraceOutcome } from '../src/session/trace-outcome.js';
import { traceSkillImportOutcome } from '../src/skills/skill-import-outcome.js';
import { useTempDir } from './test-utils.js';

const tempDir = useTempDir();
const listing = 'https://clawhub.ai/example/skills/weather';
test.each([
  ['hybridclaw skill install clawhub/weather', true],
  ["hybridclaw skill import 'clawhub/@example/weather'", true],
  [`hybridclaw skill install ${listing}`, true],
  ['hybridclaw skill list', false],
  ["echo 'hybridclaw skill install clawhub/weather'", false],
])('classifies the command actually run: %s', (command, writeIntent) => {
  const dir = tempDir();
  const runtime = new TrustedAgentApprovalRuntime(
    path.join(dir, 'policy'),
    path.join(dir, 'agent'),
    path.join(dir, 'all'),
    path.join(dir, 'legacy'),
    undefined,
    path.join(dir, 'pending'),
  );
  expect(
    runtime.evaluateToolCall({
      toolName: 'bash',
      argsJson: JSON.stringify({ command }),
      latestUserPrompt: 'Install the supplied skill.',
    }),
  ).toMatchObject({ writeIntent });
});

function bash(command: string, result: string, isError = false) {
  return {
    name: 'bash',
    arguments: JSON.stringify({ command }),
    result,
    isError,
  };
}

const failed = bash(`hybridclaw skill install ${listing}`, 'exit 1', true);
const verified = bash(
  "hybridclaw skill import 'clawhub/@example/weather'",
  'Imported weather\nCatalog: weather [enabled]',
);
test('records importer evidence independently of reads and turn completion', () => {
  expect(
    turnToolSummary([bash('pwd', '/workspace'), failed]).skillImportOutcome,
  ).toBe('failed');
  expect(turnToolSummary([failed, verified]).skillImportOutcome).toBe(
    'verified',
  );
  expect(
    turnToolSummary([{ ...verified, result: 'Catalog: weather [disabled]' }])
      .skillImportOutcome,
  ).toBe('unverified');
  expect(
    turnToolSummary([
      { ...verified, result: 'Installed to /tmp/skills/weather' },
    ]).skillImportOutcome,
  ).toBe('unverified');
  expect(
    turnToolSummary([
      bash('echo "Catalog: weather [enabled]"', verified.result),
    ]),
  ).not.toHaveProperty('skillImportOutcome');
});

test('legacy traces retain failed, missing and successful importer evidence separately', () => {
  const call = {
    tool_call_id: 'a',
    tool_name: 'bash',
    input: JSON.parse(failed.arguments),
  };
  const step = { role: 'agent', tool_calls: [call], observations: [] };
  const completed = { completedTurns: 1, errorTurns: 0 };
  expect(buildTraceOutcome([step], completed)).toMatchObject({
    success: false,
    skill_import: 'unverified',
  });
  expect(
    buildTraceOutcome([{ ...step, skill_import: 'failed' }], completed),
  ).toMatchObject({
    success: false,
    skill_import: 'failed',
  });
  expect(
    buildTraceOutcome([{ ...step, skill_import: 'verified' }], completed),
  ).toMatchObject({
    success: true,
    skill_import: 'verified',
  });
  expect(traceSkillImportOutcome([step])).toBe('unverified');
  expect(
    traceSkillImportOutcome([
      {
        ...step,
        observations: [
          { source_call_id: 'a', error: 'exit 1', content: 'failed' },
        ],
      },
    ]),
  ).toBe('failed');
  expect(traceSkillImportOutcome([{ ...step, skill_import: 'verified' }])).toBe(
    'verified',
  );
});
