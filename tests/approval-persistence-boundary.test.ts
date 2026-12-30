import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { TrustedAgentApprovalRuntime } from '../container/src/approval-policy.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeDir = useTempDir('hy-approval-boundary-');
useCleanMocks({ restoreAllMocks: true });
const call = {
  toolName: 'read',
  argsJson: JSON.stringify({ path: '.env' }),
  latestUserPrompt: 'Review settings',
};
function worker(dir: string, session = 'session-a', user = 'user-a') {
  const runtime = new TrustedAgentApprovalRuntime(
    path.join(dir, 'policy.yaml'),
    path.join(dir, 'agent.json'),
    path.join(dir, 'workspace.json'),
    path.join(dir, 'legacy.json'),
    undefined,
    path.join(dir, 'pending.json'),
  );
  runtime.setSession(session, user);
  runtime.setApprovalMode({ mode: 'full' });
  return runtime;
}

test('persisted pinned requests reject wrong sessions and users and remain one-time after restart', () => {
  const dir = makeDir();
  const request = worker(dir).evaluateToolCall(call);
  expect(request.decision).toBe('required');
  const reply = [
    { role: 'user' as const, content: `yes ${request.requestId} for all` },
  ];
  expect(worker(dir, 'session-b').handleApprovalResponse(reply)).toBeNull();
  expect(
    worker(dir, 'session-a', 'user-b').handleApprovalResponse(reply),
  ).toBeNull();
  const restarted = worker(dir);
  expect(restarted.handleApprovalResponse(reply)).toMatchObject({
    approvalMode: 'once',
    approvedToolCall: { toolName: call.toolName, argsJson: call.argsJson },
  });
  expect(restarted.evaluateToolCall(call).decision).toBe('approved_once');
  expect(restarted.evaluateToolCall(call).decision).toBe('required');
  expect(fs.existsSync(path.join(dir, 'workspace.json'))).toBe(false);
  expect(worker(dir).handleApprovalResponse(reply)).toBeNull();
});

test('failed durable consumption cannot grant replay or durable trust', () => {
  const dir = makeDir();
  const runtime = worker(dir);
  const request = runtime.evaluateToolCall(call);
  const file = path.join(dir, 'pending.json');
  const before = fs.readFileSync(file, 'utf8');
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw new Error('write failed');
  });
  expect(() =>
    runtime.resolveApprovalResponse({
      kind: 'approve',
      requestId: request.requestId!,
      mode: 'all',
    }),
  ).toThrow('write failed');
  expect(fs.readFileSync(file, 'utf8')).toBe(before);
  expect(runtime.evaluateToolCall(call).decision).toBe('required');
  expect(fs.existsSync(path.join(dir, 'workspace.json'))).toBe(false);
  expect(fs.existsSync(`${file}.lock`)).toBe(false);
});

type Step = 'reply' | 'restart' | 'expire' | 'attempt';
const steps: Step[] = ['reply', 'restart', 'expire', 'attempt'];

// Shortest traces run first. The failing test name is the replay sequence.
let frontier: Step[][] = [[]];
const traces: Step[][] = [];
for (let depth = 1; depth <= 3; depth++) {
  frontier = frontier.flatMap((prefix) =>
    steps.map((step) => [...prefix, step]),
  );
  traces.push(...frontier);
}

test.each(traces.map((steps) => ({ name: steps.join(' → '), steps })))(
  'one-time approval state after $name',
  ({ steps }) => {
    const dir = makeDir();
    let runtime = worker(dir);
    const request = runtime.evaluateToolCall(call);
    if (!request.requestId || !request.expiresAtMs)
      throw new Error('Expected a pending approval');
    const id = request.requestId;
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValue(request.expiresAtMs - 1);
    let state: 'pending' | 'granted' | 'closed' = 'pending';

    // Both final attempts refer to the original action. Subsequent prompts
    // are distinct requests and cannot revive its consumed approval.
    for (const step of [...steps, 'attempt', 'attempt'] as const) {
      switch (step) {
        case 'reply': {
          const reply = runtime.resolveApprovalResponse({
            kind: 'approve',
            requestId: id,
            mode: 'once',
          });
          expect(reply?.approvedRequestId).toBe(
            state === 'pending' ? id : undefined,
          );
          if (state === 'pending') state = 'granted';
          break;
        }
        case 'restart':
          runtime = worker(dir);
          if (state === 'granted') state = 'closed';
          break;
        case 'expire':
          clock.mockReturnValue(request.expiresAtMs);
          if (state === 'pending') state = 'closed';
          break;
        case 'attempt':
          expect(runtime.evaluateToolCall(call).decision).toBe(
            state === 'granted' ? 'approved_once' : 'required',
          );
          if (state === 'granted') state = 'closed';
          break;
      }
      expect(
        runtime.getPendingApprovals().some((pending) => pending.id === id),
      ).toBe(state === 'pending');
    }
  },
);
