import fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { seedBoardCard } from './helpers/board-card-fixtures.js';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const { runAgentMock } = vi.hoisted(() => ({
  runAgentMock: vi.fn(),
}));

vi.mock('../src/agent/agent.js', () => ({
  runAgent: runAgentMock,
}));

const ORIGINAL_HOME = process.env.HOME;

const makeTempHome = useTempDir('hybridclaw-gateway-scheduler-');

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

useCleanMocks({
  restoreAllMocks: true,
  cleanup: async () => {
    await cleanupGatewayRuntime();
    runAgentMock.mockReset();
    restoreEnvVar('HOME', ORIGINAL_HOME);
  },
  resetModules: true,
});

test('admin scheduler includes db-backed tasks and can pause, resume, and delete them', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase, withMemoryDatabase } = await import(
    '../src/memory/db.ts'
  );
  const { createJob } = await import('../src/memory/jobs.ts');
  const {
    getGatewayAdminScheduler,
    moveGatewayAdminSchedulerJob,
    removeGatewayAdminSchedulerJob,
    setGatewayAdminSchedulerJobPaused,
    upsertGatewayAdminSchedulerJob,
  } = await import('../src/gateway/gateway-scheduled-task-service.ts');

  initDatabase({ quiet: true });

  const runAt = new Date(Date.now() + 6 * 60_000).toISOString();
  const taskId = createJob({
    kind: 'scheduled_task',
    sessionId: 'dm:439508376087560193',
    channelId: '1475079601968648386',
    cronExpr: '',
    prompt: 'Reply exactly with: Drink water',
    runAt,
  });

  const beforePause = getGatewayAdminScheduler().jobs.find(
    (job) => job.id === `task:${taskId}`,
  );
  expect(
    withMemoryDatabase((db) =>
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM jobs WHERE kind = 'scheduled_task' AND legacy_task_id = ?",
        )
        .get(taskId),
    ),
  ).toMatchObject({ count: 1 });
  expect(beforePause).toMatchObject({
    id: `task:${taskId}`,
    source: 'task',
    taskId,
    sessionId: 'dm:439508376087560193',
    channelId: '1475079601968648386',
    enabled: true,
    disabled: false,
    schedule: {
      kind: 'at',
      at: runAt,
    },
    action: {
      kind: 'agent_turn',
      message: 'Reply exactly with: Drink water',
    },
  });
  expect(beforePause?.nextRunAt).not.toBeNull();

  setGatewayAdminSchedulerJobPaused({
    jobId: String(taskId),
    paused: true,
    source: 'task',
  });
  expect(
    getGatewayAdminScheduler().jobs.find((job) => job.id === `task:${taskId}`),
  ).toMatchObject({
    enabled: false,
    disabled: true,
    nextRunAt: null,
  });

  setGatewayAdminSchedulerJobPaused({
    jobId: String(taskId),
    paused: false,
    source: 'task',
  });
  expect(
    getGatewayAdminScheduler().jobs.find((job) => job.id === `task:${taskId}`),
  ).toMatchObject({
    enabled: true,
    disabled: false,
  });

  removeGatewayAdminSchedulerJob(String(taskId), 'task');
  expect(
    getGatewayAdminScheduler().jobs.find((job) => job.id === `task:${taskId}`),
  ).toBeUndefined();

  expect(() =>
    upsertGatewayAdminSchedulerJob({
      job: {
        id: 'invalid-board-status',
        schedule: {
          kind: 'at',
          at: runAt,
          everyMs: null,
          expr: null,
          tz: 'UTC',
        },
        action: {
          kind: 'agent_turn',
          message: 'Reply exactly with: Drink water',
        },
        delivery: {
          kind: 'channel',
          channel: '1475079601968648386',
          to: '',
          webhookUrl: '',
        },
        enabled: true,
        boardStatus: 'bogus',
      },
    }),
  ).toThrow(
    'Scheduler board status must be `backlog`, `in_progress`, `review`, `done`, or `cancelled`.',
  );

  expect(() =>
    upsertGatewayAdminSchedulerJob({
      job: {
        id: 'a2a-target',
        schedule: { kind: 'every', everyMs: 60_000, at: null, expr: null },
        action: { kind: 'agent_turn', message: 'Ping' },
        delivery: { kind: 'channel', channel: 'a2a', to: 'a2a:peer-1' },
      },
    }),
  ).toThrow('A2A targets do not support proactive scheduled delivery.');

  upsertGatewayAdminSchedulerJob({
    job: {
      id: 'board-status-job',
      schedule: {
        kind: 'every',
        everyMs: 60_000,
        at: null,
        expr: null,
        tz: 'UTC',
      },
      action: {
        kind: 'agent_turn',
        message: 'Ping',
      },
      delivery: {
        kind: 'channel',
        channel: '1475079601968648386',
        to: '1475079601968648386',
        webhookUrl: '',
      },
      enabled: true,
      boardStatus: 'review',
    },
  });

  moveGatewayAdminSchedulerJob({
    jobId: 'board-status-job',
    beforeJobId: null,
  });
  expect(
    getGatewayAdminScheduler().jobs.find(
      (job) => job.id === 'board-status-job',
    ),
  ).toMatchObject({
    boardStatus: 'review',
  });

  moveGatewayAdminSchedulerJob({
    jobId: 'board-status-job',
    beforeJobId: null,
    boardStatus: null,
  });
  expect(
    getGatewayAdminScheduler().jobs.find(
      (job) => job.id === 'board-status-job',
    ),
  ).toMatchObject({
    boardStatus: null,
  });
});

test('admin scheduler migrates legacy scheduler job session ids through scheduler keys', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { getGatewayAdminScheduler, migrateConfigSchedulerJobsToDatabase } =
    await import('../src/gateway/gateway-scheduled-task-service.ts');
  const { runtimeConfigPath } = await import('../src/config/runtime-config.ts');

  initDatabase({ quiet: true });

  const configPath = runtimeConfigPath();
  const rawConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<
    string,
    unknown
  >;
  rawConfig.scheduler = {
    jobs: [
      {
        id: 'release-notes',
        schedule: {
          kind: 'at',
          at: '2026-04-07T20:00:00.000Z',
          everyMs: null,
          expr: null,
          tz: 'UTC',
        },
        action: {
          kind: 'agent_turn',
          message: 'Draft release notes',
        },
        delivery: {
          kind: 'channel',
          channel: 'tui',
          to: 'tui',
          webhookUrl: '',
        },
        enabled: true,
        boardStatus: 'review',
        agentId: 'main',
      },
    ],
  };
  fs.writeFileSync(configPath, `${JSON.stringify(rawConfig, null, 2)}\n`);
  migrateConfigSchedulerJobsToDatabase();
  const migratedConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
    scheduler?: { jobs?: unknown[] };
  };
  expect(migratedConfig.scheduler?.jobs).toBeUndefined();

  const session = getOrCreateSession(
    'scheduler:release-notes',
    null,
    'tui',
    'main',
  );

  expect(
    getGatewayAdminScheduler().jobs.find((job) => job.id === 'release-notes'),
  ).toMatchObject({
    id: 'release-notes',
    source: 'job',
    createdAt: session.created_at,
    sessionId: session.id,
    channelId: 'tui',
  });
});

test('admin scheduler saves one-shot scheduler jobs with retry settings', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { getGatewayAdminScheduler, upsertGatewayAdminSchedulerJob } =
    await import('../src/gateway/gateway-scheduled-task-service.ts');

  initDatabase({ quiet: true });

  upsertGatewayAdminSchedulerJob({
    job: {
      id: 'release-brief',
      name: 'Release brief',
      maxRetries: 2,
      schedule: {
        kind: 'one_shot',
        at: null,
        everyMs: null,
        expr: null,
        tz: 'UTC',
      },
      action: {
        kind: 'agent_turn',
        message: 'Draft the release brief.',
      },
      delivery: {
        kind: 'channel',
        channel: 'tui',
        to: 'tui',
        webhookUrl: '',
      },
      enabled: true,
    },
  });

  expect(
    getGatewayAdminScheduler().jobs.find((job) => job.id === 'release-brief'),
  ).toMatchObject({
    id: 'release-brief',
    source: 'job',
    boardStatus: 'backlog',
    maxRetries: 2,
    schedule: {
      kind: 'one_shot',
      at: null,
      everyMs: null,
      expr: null,
      tz: 'UTC',
    },
  });
});

test('admin jobs context exposes full recent assistant outputs for scheduler sessions', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const { getGatewayAdminJobsContext } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });

  const session = getOrCreateSession(
    'scheduler:release-notes',
    null,
    'tui',
    'main',
  );
  const resultText = [
    'HybridClaw 0.10.0 Release Notes',
    '',
    'Release: v0.10.0',
    'Status: Released',
    '',
    '**Highlights**',
    '- Added migration support for scheduler metadata and board reconciliation.',
  ].join('\n');

  memoryService.storeMessage({
    sessionId: session.id,
    userId: 'scheduler',
    username: 'scheduler',
    role: 'user',
    content: 'Draft the release notes.',
  });
  memoryService.storeMessage({
    sessionId: session.id,
    userId: 'assistant',
    username: null,
    role: 'assistant',
    content: resultText,
  });

  expect(
    getGatewayAdminJobsContext().sessions.find(
      (entry) => entry.sessionId === session.id,
    ),
  ).toMatchObject({
    sessionId: session.id,
    output: [resultText],
  });
});

test('admin jobs context marks only sessions with a turn in flight as running', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  vi.doMock('../src/agent/executor.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/agent/executor.js')>()),
    getActiveExecutorSessionIds: () => ['session-finished', 'session-running'],
    getInFlightExecutorSessionIds: () => ['session-running'],
  }));

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { getGatewayAdminJobsContext } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  getOrCreateSession('session-finished', null, 'web', 'main');
  getOrCreateSession('session-running', null, 'web', 'main');

  const sessions = getGatewayAdminJobsContext().sessions;
  // A warm worker outlives the turn; that must not read as a running job.
  expect(
    sessions.find((entry) => entry.sessionId === 'session-finished'),
  ).toMatchObject({ status: 'active', running: false });
  expect(
    sessions.find((entry) => entry.sessionId === 'session-running'),
  ).toMatchObject({ status: 'active', running: true });
});

test('admin jobs context includes suspended sessions for the jobs board', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { createSuspendedSession } = await import(
    '../src/gateway/interactive-escalation.ts'
  );
  const { getGatewayAdminJobsContext } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  createSuspendedSession({
    sessionId: 'session-2fa',
    approvalId: 'approval-2fa',
    prompt: 'Enter the SMS verification code.',
    userId: 'operator-1',
    agentId: 'main',
    modality: 'sms',
    ttlMs: 600_000,
    frameSnapshot: {
      url: 'https://sap.example/login',
    },
    context: {
      host: 'sap.example',
    },
  });

  expect(getGatewayAdminJobsContext().suspendedSessions).toEqual([
    expect.objectContaining({
      sessionId: 'session-2fa',
      agentId: 'main',
      modality: 'sms',
      blockedLabel: 'blocked: needs sms',
    }),
  ]);
});

test('admin jobs context includes board cards and dependency edges', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const dbModule = await import('../src/memory/db.ts');
  const { initDatabase } = dbModule;
  const { addEdge } = await import('../src/board/card-store.ts');
  const { getGatewayAdminJobsContext } = await import(
    '../src/gateway/gateway-service.ts'
  );

  initDatabase({ quiet: true });
  seedBoardCard(dbModule, {
    id: 'edge-blocker',
    title: 'Edge blocker',
    owner: { agentId: 'main' },
    createdAt: '2026-05-22T10:00:00.000Z',
  });
  seedBoardCard(dbModule, {
    id: 'edge-blocked',
    title: 'Edge blocked',
    body: 'Waiting on another card.',
    owner: { agentId: 'main' },
    column: 'in_review',
    createdAt: '2026-05-22T10:00:01.000Z',
  });
  addEdge('edge-blocker', 'edge-blocked', 'blocks');

  expect(getGatewayAdminJobsContext().cards).toEqual([
    expect.objectContaining({
      id: 'edge-blocker',
      title: 'Edge blocker',
      blocked: false,
      edges: [
        expect.objectContaining({
          fromCardId: 'edge-blocker',
          toCardId: 'edge-blocked',
          kind: 'blocks',
        }),
      ],
    }),
    expect.objectContaining({
      id: 'edge-blocked',
      title: 'Edge blocked',
      blocked: true,
      edges: [
        expect.objectContaining({
          fromCardId: 'edge-blocked',
          toCardId: 'edge-blocker',
          kind: 'blocked_by',
        }),
      ],
    }),
  ]);
});

test('scheduled agent turns persist outputs for admin jobs detail', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  runAgentMock.mockResolvedValue({
    status: 'success',
    result:
      'HybridClaw.io focuses on a personal AI assistant with a gateway, TUI, and sandboxed container runtime.',
    toolExecutions: [],
    artifacts: [],
  });

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const { getGatewayAdminJobsContext } = await import(
    '../src/gateway/gateway-service.ts'
  );
  const { runIsolatedScheduledTask } = await import(
    '../src/scheduler/scheduled-task-runner.ts'
  );

  initDatabase({ quiet: true });

  const session = getOrCreateSession(
    'scheduler:web-summary',
    null,
    'tui',
    'main',
  );
  const onResult = vi.fn(async () => {});
  const onError = vi.fn();

  await runIsolatedScheduledTask({
    taskId: 249,
    prompt: 'summarize the HybridClaw docs page',
    channelId: 'tui',
    chatbotId: 'test-chatbot',
    model: 'gpt-4o-mini',
    agentId: 'main',
    sessionId: session.id,
    sessionKey: 'scheduler:web-summary',
    mainSessionKey: session.main_session_key,
    onResult,
    onError,
  });

  expect(onError).not.toHaveBeenCalled();
  expect(onResult).toHaveBeenCalledWith({
    text: 'HybridClaw.io focuses on a personal AI assistant with a gateway, TUI, and sandboxed container runtime.',
    artifacts: [],
    storedMessage: { sessionId: session.id, id: expect.any(Number) },
    workId: expect.any(String),
  });
  expect(
    memoryService.getRecentMessages(session.id).map((message) => ({
      role: message.role,
      content: message.content,
    })),
  ).toEqual([
    {
      role: 'user',
      content: expect.stringContaining('summarize the HybridClaw docs page'),
    },
    {
      role: 'assistant',
      content:
        'HybridClaw.io focuses on a personal AI assistant with a gateway, TUI, and sandboxed container runtime.',
    },
  ]);
  expect(
    getGatewayAdminJobsContext().sessions.find(
      (entry) => entry.sessionId === session.id,
    ),
  ).toMatchObject({
    sessionId: session.id,
    output: [
      'HybridClaw.io focuses on a personal AI assistant with a gateway, TUI, and sandboxed container runtime.',
    ],
  });
});

test('scheduled silent replies are recorded without delivery', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  runAgentMock.mockResolvedValue({
    status: 'success',
    result: '__MESSAGE_SEND_HANDLED__',
    toolExecutions: [],
    artifacts: [],
  });

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const { runIsolatedScheduledTask } = await import(
    '../src/scheduler/scheduled-task-runner.ts'
  );
  initDatabase({ quiet: true });
  const session = getOrCreateSession('scheduler:silent', null, 'tui', 'main');
  const onResult = vi.fn(async () => {});
  const onError = vi.fn();

  await runIsolatedScheduledTask({
    taskId: 250,
    prompt: 'Check for new findings.',
    channelId: 'tui',
    chatbotId: 'test-chatbot',
    model: 'gpt-4o-mini',
    agentId: 'main',
    sessionId: session.id,
    onResult,
    onError,
  });

  expect(onError).not.toHaveBeenCalled();
  expect(onResult).not.toHaveBeenCalled();
  expect(memoryService.getRecentMessages(session.id).at(-1)).toMatchObject({
    role: 'assistant',
    content: '__MESSAGE_SEND_HANDLED__',
  });
});

test('runGatewayScheduledTask keeps the origin web chat bound to web so other web chats can still manage the task', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  vi.doMock('../src/providers/hybridai-bots.js', () => ({
    fetchHybridAIBots: vi.fn(async () => []),
    HybridAIBotFetchError: class extends Error {},
  }));

  const { initDatabase } = await import('../src/memory/db.ts');
  const { createJob } = await import('../src/memory/jobs.ts');
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const { listManageableScheduledTasks } = await import(
    '../src/gateway/scheduled-task-access.ts'
  );
  const { runGatewayScheduledTask } = await import(
    '../src/gateway/gateway-scheduled-task-service.ts'
  );

  initDatabase({ quiet: true });

  const origin = memoryService.getOrCreateSession(
    'web-origin',
    null,
    'web',
    'main',
  );
  const taskId = createJob({
    kind: 'scheduled_task',
    sessionId: origin.id,
    channelId: 'user@example.com',
    cronExpr: '15 9 * * *',
    prompt: 'Summarize the watched pages.',
  });

  await runGatewayScheduledTask(
    origin.id,
    'user@example.com',
    'Summarize the watched pages.',
    taskId,
    vi.fn(async () => {}),
    vi.fn(),
    undefined,
    'main',
  );

  expect(memoryService.getSessionById(origin.id)?.channel_id).toBe('web');
  const otherWebChat = memoryService.getOrCreateSession(
    'web-other',
    null,
    'web',
    'main',
  );
  expect(
    listManageableScheduledTasks(otherWebChat).tasks.map((t) => t.id),
  ).toEqual([taskId]);
});

test('a task added with --model runs on that model, not the agent’s', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();
  vi.doMock('../src/providers/hybridai-bots.js', () => ({
    fetchHybridAIBots: vi.fn(async () => []),
    HybridAIBotFetchError: class extends Error {},
  }));
  vi.doMock(
    '../src/providers/hybridai-discovery.js',
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      getDiscoveredHybridAIModelNames: () => [
        'hybridai/gpt-6-luna',
        'hybridai/gpt-6.1-sol',
      ],
    }),
  );
  vi.doMock('../src/providers/model-catalog.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    refreshAvailableModelCatalogs: async () => ({}),
  }));
  runAgentMock.mockResolvedValue({
    status: 'success',
    result: '__MESSAGE_SEND_HANDLED__',
    toolExecutions: [],
    artifacts: [],
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );
  const { runGatewayScheduledTask } = await import(
    '../src/gateway/gateway-scheduled-task-service.ts'
  );
  initDatabase({ quiet: true });
  const chat = memoryService.getOrCreateSession(
    'app-check',
    null,
    'web',
    'main',
  );
  const add = (...args: string[]) =>
    handleGatewayCommand({
      sessionId: chat.id,
      guildId: null,
      channelId: 'web',
      args: ['schedule', 'add', '--json', ...args],
    });

  const refused = await add(
    '--model',
    'hybridai/nope',
    '"*/30 * * * *"',
    'Check.',
  );
  expect(refused.kind).toBe('error');
  expect(
    (await add('--on', 'mail', '--model', 'hybridai/gpt-6-luna', 'Check.'))
      .kind,
  ).toBe('error');

  const added = await add(
    '--reply-only',
    '--model',
    'hybridai/gpt-6-luna',
    '"*/30 * * * *"',
    'Check what needs my attention.',
  );
  const task = JSON.parse(added.text).task as { id: number; model: string };
  expect(task.model).toBe('hybridai/gpt-6-luna');

  await runGatewayScheduledTask(
    chat.id,
    'web',
    'Check what needs my attention.',
    task.id,
    vi.fn(async () => {}),
    vi.fn(),
    undefined,
    'main',
  );
  expect(runAgentMock).toHaveBeenCalledWith(
    expect.objectContaining({ model: 'hybridai/gpt-6-luna' }),
  );
});
