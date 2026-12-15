import fs from 'node:fs';
import path from 'node:path';
import { modePath } from '@hybridclaw/shared/dispatch-mode';
import { expect, test, vi } from 'vitest';
import { useContainerAgentHarness } from './helpers/container-agent.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const run = useContainerAgentHarness();
const temp = useTempDir();
useCleanMocks({ unstubAllEnvs: true });

test.each(['full', 'learning'] as const)(
  'operator stop reaches a live %s worker, permits reads and blocks writes',
  async (approvalMode) => {
    const dir = temp();
    vi.stubEnv('HYBRIDCLAW_DISPATCH_DIR', dir);
    fs.writeFileSync(modePath(dir), 'off');
    const result = await run(
      async () => {
        fs.writeFileSync(modePath(dir), 'on');
        return {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'read',
              type: 'function',
              function: {
                name: 'read',
                arguments: JSON.stringify({ path: 'notes.txt' }),
              },
            },
            {
              id: 'delete',
              type: 'function',
              function: {
                name: 'delete',
                arguments: JSON.stringify({ path: 'notes.txt' }),
              },
            },
          ],
        };
      },
      { approvalMode },
      { 'notes.txt': 'unchanged' },
    );
    expect(result.output.toolExecutions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'read', result: 'unchanged' }),
        expect.objectContaining({
          name: 'delete',
          approvalDecision: 'denied',
          escalationRoute: 'policy_denial',
        }),
      ]),
    );
    expect(fs.readFileSync(path.join(result.dir, 'notes.txt'), 'utf8')).toBe(
      'unchanged',
    );
  },
);

test('one-time approval cannot replay a write after the switch is set', async () => {
  const dir = temp();
  vi.stubEnv('HYBRIDCLAW_DISPATCH_DIR', dir);
  fs.writeFileSync(modePath(dir), 'off');
  const worker = await run(
    [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'run',
            type: 'function',
            function: {
              name: 'bash',
              arguments: JSON.stringify({ command: 'bash ./task.sh' }),
            },
          },
        ],
      },
    ],
    { approvalUserId: 'user-a', approvalUserText: 'Run the script.' },
    { 'task.sh': 'echo ran > marker.txt\n' },
  );
  expect(worker.output.pendingApproval).toBeDefined();
  fs.writeFileSync(modePath(dir), 'on');
  const answer = `yes ${worker.output.pendingApproval!.approvalId}`;
  const reply = await worker.followup({
    approvalUserText: answer,
    messages: [{ role: 'user', content: answer }],
  });
  expect(reply.status).toBe('error');
  expect(reply.error).toMatch(/read-only/);
  expect(fs.existsSync(path.join(worker.dir, 'marker.txt'))).toBe(false);
});
