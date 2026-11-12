import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { SILENT_REPLY_TOKEN } from '../src/agent/silent-reply.ts';
import { useCleanMocks, useTempDir } from './test-utils.ts';

vi.mock('../src/agent/agent.js', () => ({
  runAgent: vi.fn(async () => ({ status: 'success', result: 'Child result', toolsUsed: [] })),
}));
const home = useTempDir('hybridclaw-web-delegation-');
useCleanMocks({ resetModules: true, unstubAllEnvs: true });

test.each(['success', 'error', 'silent'] as const)('web delegation %s sends only visible completion alerts', async (outcome) => {
  const dir = home();
  vi.stubEnv('HOME', dir);
  const { initDatabase, getOrCreateSession, getDelegationJob } = await import('../src/memory/db.ts');
  const { enqueueDelegationBatchFromSideEffects } = await import('../src/gateway/gateway-delegation.ts');
  const { bindWebNotificationSession, notificationOperatorId, readWebNotificationState } = await import('../src/gateway/web-notification-store.ts');
  initDatabase({ quiet: true, dbPath: path.join(dir, 'hybridclaw.db') });
  const session = getOrCreateSession('web-delegation-parent', null, 'web', 'main');
  const operator = notificationOperatorId('user-a');
  bindWebNotificationSession(session.id, operator);
  const proactive = vi.fn();
  const job = enqueueDelegationBatchFromSideEffects({
    plans: [{ mode: 'single', tasks: [{ prompt: 'Do the task', model: 'test-model' }] }],
    parentSessionId: session.id,
    channelId: 'web',
    chatbotId: 'test-bot',
    enableRag: false,
    agentId: 'main',
    parentDepth: 0,
    onProactiveMessage: proactive,
    runParentTurn: async () => outcome === 'error'
      ? { status: 'error', result: null }
      : { status: 'success', result: outcome === 'silent' ? SILENT_REPLY_TOKEN : 'Parent reply' },
  });
  expect(job).not.toBeNull();
  await vi.waitFor(() => expect(getDelegationJob(job!.publicId)?.status).toBe('completed'));
  const alerts = readWebNotificationState(operator).notifications;
  expect(alerts).toHaveLength(outcome === 'silent' ? 0 : 1);
  if (outcome !== 'silent') expect(alerts[0]).toMatchObject({ sessionId: session.id, kind: 'turn' });
  expect(proactive.mock.calls.some(([message]) => message.text === getDelegationJob(job!.publicId)?.result_text)).toBe(false);
});

test('web delegation streams live job progress to the owning operator and clears it when done', async () => {
  const dir = home();
  vi.stubEnv('HOME', dir);
  const { runAgent } = await import('../src/agent/agent.js');
  let release = () => {};
  vi.mocked(runAgent).mockImplementationOnce(async (params) => {
    const progress = (params as { onToolProgress?: (event: unknown) => void }).onToolProgress;
    progress?.({ sessionId: 'child', toolName: 'bash', phase: 'start', preview: '{"command":"ls"}' });
    progress?.({ sessionId: 'child', toolName: 'bash', phase: 'finish' });
    progress?.({ sessionId: 'child', toolName: 'read', phase: 'start', preview: '{"path":"notes.md"}' });
    await new Promise<void>((resolve) => { release = resolve; });
    return { status: 'success', result: 'Child result', toolsUsed: ['bash', 'read'] } as never;
  });
  const { initDatabase, getOrCreateSession, getDelegationJob, claimQueuedProactiveMessages } = await import('../src/memory/db.ts');
  const { enqueueDelegationBatchFromSideEffects } = await import('../src/gateway/gateway-delegation.ts');
  const { bindWebNotificationSession, notificationOperatorId } = await import('../src/gateway/web-notification-store.ts');
  const { streamWebNotifications } = await import('../src/gateway/web-notifications.ts');
  initDatabase({ quiet: true, dbPath: path.join(dir, 'hybridclaw.db') });
  const session = getOrCreateSession('web-delegation-progress', null, 'web', 'main');
  bindWebNotificationSession(session.id, notificationOperatorId('user-a'));

  const open = (operator: string) => {
    const frames: Array<{ jobs: Array<Record<string, unknown>> }> = [];
    const response = {
      writeHead: vi.fn(),
      on: vi.fn(),
      write: (chunk: string) => {
        if (chunk.startsWith('event: delegations\n')) frames.push(JSON.parse(chunk.split('\n')[1].slice(6)));
        return true;
      },
    };
    streamWebNotifications(notificationOperatorId(operator), response as never);
    return frames;
  };
  const owner = open('user-a');
  const stranger = open('user-b');

  const job = enqueueDelegationBatchFromSideEffects({
    plans: [{ mode: 'single', tasks: [{ prompt: 'Do the task', label: 'Poster', model: 'test-model' }] }],
    parentSessionId: session.id,
    channelId: 'web',
    chatbotId: 'test-bot',
    enableRag: false,
    agentId: 'main',
    parentDepth: 0,
    runParentTurn: async () => ({ status: 'success', result: 'Parent reply' }),
  });
  await vi.waitFor(() => expect(owner.at(-1)?.jobs[0]?.entries).toMatchObject([
    { status: 'running', model: 'test-model', toolUses: 1, currentTool: 'read', recentTools: [{ tool: 'bash', detail: 'ls' }] },
  ]));
  expect(owner.at(-1)?.jobs[0]).toMatchObject({ sessionId: session.id, jobId: job!.publicId });
  // A page that connects mid-job gets the running job replayed.
  expect(open('user-a').at(-1)?.jobs).toHaveLength(1);

  release();
  await vi.waitFor(() => expect(getDelegationJob(job!.publicId)?.status).toBe('completed'));
  expect(owner.at(-1)?.jobs).toEqual([]);
  expect(stranger.every((frame) => frame.jobs.length === 0)).toBe(true);
  expect(claimQueuedProactiveMessages('web', 10)).toEqual([]);
});
