import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { SchedulerDispatchRequest } from '../src/scheduler/scheduler.js';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { runAgent } = vi.hoisted(() => ({ runAgent: vi.fn() }));
vi.mock('../src/agent/agent.js', () => ({ runAgent }));
vi.mock('../src/gateway/flavour-routing.js', () => ({
  resolveScheduledRoute: async () => null,
}));
vi.mock('../src/gateway/gateway-service.js', () => ({
  prepareSessionAutoReset: vi.fn(async () => undefined),
  resolveSessionAutoResetPolicy: () => ({ mode: 'none' }),
}));
const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hy-personal-check-',
  cleanup: () => {
    runAgent.mockReset();
  },
});

const marker = '[personal-follow-up]';
const prompt = `Class availability\n${marker}\nCheck the evening class for an opening before enrollment closes.`;

test('only interactive mobile turns with the necessary tools offer a personal check', async () => {
  setupHome();
  const { buildSystemPromptFromHooks: build } = await import(
    '../src/agent/prompt-hooks.js'
  );
  const runtimeInfo = { client: 'mobile' as const };
  const base = { agentId: 'hy', skills: [], runtimeInfo };
  expect(build(base)).toContain('personal_check');
  expect(build({ ...base, runtimeInfo: {} })).not.toContain('personal_check');
  expect(build({ ...base, purpose: 'memory-flush' })).not.toContain(
    'personal_check',
  );
  expect(build({ ...base, omitPromptParts: ['proactivity'] })).not.toContain(
    'personal_check',
  );
  for (const tool of ['cron', 'track', 'session_search']) {
    expect(build({ ...base, blockedTools: [tool] })).not.toContain(
      'personal_check',
    );
  }
  for (const sessionKey of ['ideas-test', 'feed-test']) {
    const sessionContext = {
      sessionKey,
      sessionId: sessionKey,
      agentId: 'hy',
      source: { chatId: sessionKey, chatType: 'dm' as const },
    };
    expect(
      build({ ...base, runtimeInfo: { ...runtimeInfo, sessionContext } }),
    ).not.toContain('personal_check');
  }
});

async function setup() {
  setupHome();
  const db = await import('../src/memory/db.js');
  const jobs = await import('../src/memory/jobs.js');
  const { runScheduledTaskToolAction } = await import(
    '../src/gateway/scheduled-task-tool-service.js'
  );
  const { beginTurnUser } = await import('../src/session/turn-user.js');
  const { fireDbTask } = await import('../src/scheduler/db-task-runner.js');
  const { listTaskRuns } = await import('../src/scheduler/task-runs.js');
  const { runScheduledTask } = await import(
    '../src/gateway/gateway-scheduled-dispatch.js'
  );
  const { workspacePath } = (
    await import('../src/workspace.js')
  ).ensureBootstrapFiles('hy');
  db.initDatabase({ quiet: true });
  const chat = db.getOrCreateSession('app-owned', null, 'web', 'hy');
  function schedule(fields: Record<string, unknown>) {
    const end = beginTurnUser(chat.id, 'alice');
    try {
      return runScheduledTaskToolAction({ sessionId: chat.id, ...fields });
    } finally {
      end();
    }
  }
  const due = Date.now() + 60_000;
  const saved = schedule({
    action: 'add',
    prompt,
    runAt: new Date(due).toISOString(),
  });
  if (saved.action !== 'add') throw new Error('Missing scheduled check');
  const taskId = saved.taskId;
  const task = () => jobs.getJob(taskId, { kind: 'scheduled_task' });
  async function fire(beforeRun?: (request: SchedulerDispatchRequest) => void) {
    const dispatch = vi.fn((request: SchedulerDispatchRequest) => {
      beforeRun?.(request);
      return runScheduledTask(request, {
        deliverProactiveMessage: vi.fn(),
        deliverWebhookMessage: vi.fn(),
        resolveLastUsedDeliverableChannelId: () => null,
      });
    });
    fireDbTask(task()!, due, 'One-shot', {}, dispatch);
    expect(dispatch.mock.calls[0][0].replyOnly).toBe(true);
    await dispatch.mock.results[0].value;
    // Removing a one-shot also removes its run history.
    await vi.waitFor(() => {
      if (task()) expect(listTaskRuns(taskId, 1)[0]?.outcome).toBe('skipped');
    });
  }
  return {
    task,
    taskId,
    schedule,
    fire,
    workspacePath,
    messages: () => db.getRecentMessages(chat.id).map((m) => m.content),
  };
}

test('the gateway marks a personal check and preserves it when editing the instructions', async () => {
  const { schedule, task, taskId } = await setup();
  const added = schedule({
    action: 'add',
    runAt: new Date(Date.now() + 60_000).toISOString(),
    personalCheck: true,
    prompt: 'Check the forecast\nLook up the wind before the crossing.',
  });
  if (added.action !== 'add') throw new Error('Missing scheduled check');
  expect(added.prompt.split('\n')[1]).toBe(marker);
  schedule({
    action: 'update',
    taskId,
    prompt: 'New title\nCheck the later class.',
  });
  expect(task()?.prompt).toBe(`New title\n${marker}\nCheck the later class.`);
  schedule({
    action: 'update',
    taskId,
    prompt: task()?.prompt,
    personalCheck: true,
  });
  expect(task()?.prompt.split(marker)).toHaveLength(2);
  schedule({
    action: 'update',
    taskId,
    prompt: 'Bring the bag.',
    personalCheck: false,
  });
  expect(task()?.prompt).toBe('Bring the bag.');
});

test('an accepted check reads fresh memory and delivers only the result once', async () => {
  const { task, fire, workspacePath, messages } = await setup();
  const constraint = 'Only classes after 18:00 fit.';
  fs.writeFileSync(path.join(workspacePath, 'MEMORY.md'), constraint);
  const result = 'The 19:00 class has a seat.';
  runAgent.mockResolvedValue({ status: 'success', result, toolExecutions: [] });
  await fire();
  expect(runAgent).toHaveBeenCalledOnce();
  const input = runAgent.mock.calls[0][0];
  expect(JSON.stringify(input.messages)).toContain(constraint);
  expect(input.messages.at(-1).content).toContain(prompt);
  expect(input.messages.at(-1).content).toContain('session_search');
  expect(input.blockedTools).toEqual(
    expect.arrayContaining(['cron', 'trigger', 'message']),
  );
  expect(messages()).toEqual([result]);
  expect(task()).toBeNull();
});

test('ordinary reminders, repeating watches and non-web tasks keep normal dispatch', async () => {
  const { task } = await setup();
  const { isPersonalFollowUp } = await import('../src/agent/routine-prompt.js');
  const check = task()!;
  expect(isPersonalFollowUp(check)).toBe(true);
  for (const patch of [
    { prompt: 'Remind me about the class' },
    { prompt: `Class\nRead a note mentioning ${marker}` },
    { run_at: null, cron_expr: '0 9 * * *' },
    { channel_id: 'tui' },
    { event_parent_id: 3 },
    { managed_key: 'daily-brief' },
  ])
    expect(isPersonalFollowUp({ ...check, ...patch })).toBe(false);
});

test.each(['owner mismatch', 'cancelled before start', 'moved before start'])(
  'skips model execution when the check is invalid at dispatch (%s)',
  async (mode) => {
    const { fire, messages, schedule, taskId } = await setup();
    await fire((request) => {
      if (mode === 'owner mismatch') request.taskOwner!.userId = 'bob';
      if (mode === 'cancelled before start')
        schedule({ action: 'remove', taskId });
      if (mode === 'moved before start')
        schedule({
          action: 'update',
          taskId,
          runAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
    });
    expect(runAgent).not.toHaveBeenCalled();
    expect(messages()).toEqual([]);
  },
);

test.each(['quiet', 'cancel', 'move'] as const)(
  'suppresses a stale or unnecessary result during research (%s)',
  async (mode) => {
    const { task, taskId, fire, schedule, messages } = await setup();
    const { SILENT_REPLY_TOKEN } = await import('../src/agent/silent-reply.js');
    const runAt = new Date(Date.now() + 3_600_000).toISOString();
    runAgent.mockImplementationOnce(async () => {
      if (mode === 'cancel') schedule({ action: 'remove', taskId });
      if (mode === 'move') schedule({ action: 'update', taskId, runAt });
      return {
        status: 'success',
        result: mode === 'quiet' ? SILENT_REPLY_TOKEN : 'Stale result',
        toolExecutions: [],
      };
    });
    await fire();
    expect(runAgent).toHaveBeenCalledOnce();
    expect(messages()).toEqual([]);
    if (mode === 'move')
      expect(task()).toMatchObject({
        run_at: runAt,
        last_run: null,
        enabled: 1,
      });
    else expect(task()).toBeNull();
  },
);
