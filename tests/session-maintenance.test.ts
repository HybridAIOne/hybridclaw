import fs from 'node:fs';
import path from 'node:path';
import { DAILY_MEMORY_MAX_CHARS } from '@hybridclaw/shared/daily-memory';
import { buildSessionKey } from '@hybridclaw/shared/session-keys';
import { currentDateStampInTimezone } from '@hybridclaw/shared/workspace-time';
import { afterEach, expect, test, vi } from 'vitest';
import type { ContainerOutput } from '../src/types/container.js';
import type { ToolExecution } from '../src/types/execution.js';
import type { CompactionResult } from '../src/types/memory.js';
import type { StoredMessage } from '../src/types/session.js';
import {
  appendWithMemoryTool,
  writeWithMemoryTool,
} from './helpers/memory-tool-append.js';
import { useTempDir } from './test-utils.js';

const {
  ensurePluginManagerInitializedMock,
  loggerMock,
  memoryServiceMock,
  flushConfig,
  recordAuditEventMock,
  scopeRunMock,
} = vi.hoisted(() => ({
  flushConfig: { enabled: false },
  recordAuditEventMock: vi.fn(),
  scopeRunMock: {
    resolveScopeRun: vi.fn().mockResolvedValue(null),
    scopeRunAgentParams: vi.fn().mockReturnValue({}),
  },
  ensurePluginManagerInitializedMock: vi.fn(),
  loggerMock: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
  memoryServiceMock: {
    compactSession: vi.fn(),
    getCompactionCandidateMessages: vi.fn(),
    getRecentMessages: vi.fn(),
    getSessionById: vi.fn(),
    markSessionMemoryFlush: vi.fn(),
  },
}));

vi.mock('../src/agent/agent.js', () => ({
  runAgent: vi.fn(),
}));

let auditRuns = 0;
vi.mock('../src/audit/audit-events.js', () => ({
  makeAuditRunId: (prefix: string) => `${prefix}_${++auditRuns}`,
  recordAuditEvent: recordAuditEventMock,
}));

vi.mock('../src/agent/prompt-hooks.js', () => ({
  buildSystemPromptFromHooks: vi.fn(() => 'system prompt'),
}));

vi.mock('../src/config/config.js', () => ({
  CONTAINER_WARM_POOL: {
    coldStartBudgetMs: 10_000,
    enabled: false,
    maxIdlePerAgent: 1,
    memoryPressureRssMb: 0,
    minIdlePerActiveAgent: 0,
    trafficWindowMs: 60_000,
  },
  DATA_DIR: '/tmp/hybridclaw-test-data',
  get PRE_COMPACTION_MEMORY_FLUSH_ENABLED() {
    return flushConfig.enabled;
  },
  PRE_COMPACTION_MEMORY_FLUSH_MAX_CHARS: 8_000,
  PRE_COMPACTION_MEMORY_FLUSH_MAX_MESSAGES: 100,
  SESSION_COMPACTION_BUDGET_RATIO: 0.5,
  SESSION_COMPACTION_ENABLED: true,
  SESSION_COMPACTION_KEEP_RECENT: 4,
  SESSION_COMPACTION_SUMMARY_MAX_CHARS: 8_000,
  SESSION_COMPACTION_THRESHOLD: 20,
  SESSION_COMPACTION_TOKEN_BUDGET: 1_000,
  onConfigChange: vi.fn(() => () => {}),
}));

vi.mock('../src/infra/host-runner.js', () => ({
  hostRunner: { stopSession: vi.fn() },
}));

vi.mock('../src/infra/ipc.js', () => ({
  agentWorkspaceDir: vi.fn(() => '/tmp/agent'),
}));

vi.mock('../src/logger.js', () => ({
  logger: loggerMock,
}));

vi.mock('../src/memory/memory-service.js', () => ({
  memoryService: memoryServiceMock,
}));

vi.mock('../src/plugins/plugin-manager.js', () => ({
  ensurePluginManagerInitialized: ensurePluginManagerInitializedMock,
}));

vi.mock('../src/providers/model-catalog.js', () => ({
  getModelCatalogMetadata: vi.fn(() => ({ contextWindow: 128_000 })),
}));

vi.mock('../src/providers/task-routing.js', () => ({
  resolveTaskModelPolicy: vi.fn(async () => null),
}));

vi.mock('../src/scopes/scope-run.js', () => ({
  ...scopeRunMock,
  isScopeRunError: (value: { errorCode?: string } | null) =>
    Boolean(value?.errorCode),
}));

vi.mock('../src/skills/skills.js', () => ({
  loadSkills: vi.fn(() => []),
}));

vi.mock('@hybridclaw/shared/token-estimate', () => ({
  estimateMessageTokens: vi.fn((messages: Array<{ content: string | null }>) =>
    messages.reduce(
      (total, message) => total + (message.content?.length ?? 0),
      0,
    ),
  ),
  estimateTextTokens: vi.fn(() => 0),
}));

function makeStoredMessage(
  id: number,
  role: string,
  content: string,
): StoredMessage {
  return {
    id,
    session_id: 'session-1',
    user_id: 'user-1',
    username: 'alice',
    role,
    content,
    created_at: '2026-03-18T18:00:00.000Z',
  };
}

function makeResult(partial?: Partial<CompactionResult>): CompactionResult {
  return {
    tokensBefore: 100,
    tokensAfter: 40,
    messagesCompacted: 2,
    messagesPreserved: 1,
    archivePath: '/tmp/archive.json',
    durationMs: 5,
    stages: [],
    ...(partial || {}),
  };
}

// A call held for approval did not run: it is blocked, but no error.
function heldForApproval(args: Record<string, unknown>): ToolExecution {
  return {
    name: 'memory',
    arguments: JSON.stringify(args),
    result: 'Approval required.',
    durationMs: 0,
    isError: false,
    blocked: true,
  };
}

const target = {
  sessionId: 'session-1',
  agentId: 'main',
  chatbotId: 'bot-1',
  enableRag: true,
  model: 'test-model',
  channelId: 'web',
};

const makeTempDir = useTempDir('memory-flush-');

/** Recorded audit events of one type, as `{ sessionId, runId, event }`. */
function audited(type: string) {
  return recordAuditEventMock.mock.calls
    .map(([input]) => input)
    .filter((input) => input.event.type === type);
}

afterEach(() => {
  flushConfig.enabled = false;
  recordAuditEventMock.mockReset();
  scopeRunMock.resolveScopeRun.mockReset().mockResolvedValue(null);
  scopeRunMock.scopeRunAgentParams.mockReset().mockReturnValue({});
  ensurePluginManagerInitializedMock.mockReset();
  loggerMock.debug.mockReset();
  loggerMock.info.mockReset();
  loggerMock.warn.mockReset();
  memoryServiceMock.compactSession.mockReset();
  memoryServiceMock.getCompactionCandidateMessages.mockReset();
  memoryServiceMock.getRecentMessages.mockReset();
  memoryServiceMock.getSessionById.mockReset();
  memoryServiceMock.markSessionMemoryFlush.mockReset();
  vi.resetModules();
});

test('maybeCompactSession continues when plugin manager init fails', async () => {
  const allMessages = [
    makeStoredMessage(1, 'user', 'first'),
    makeStoredMessage(2, 'assistant', 'second'),
    makeStoredMessage(3, 'user', 'third'),
  ];
  memoryServiceMock.getSessionById.mockReturnValue({
    id: 'session-1',
    session_summary: 'previous summary',
    message_count: 25,
  });
  memoryServiceMock.getRecentMessages.mockReturnValue(allMessages);
  memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
    olderMessages: allMessages.slice(0, 1),
    cutoffId: 2,
  });
  memoryServiceMock.compactSession.mockResolvedValue(makeResult());
  ensurePluginManagerInitializedMock.mockRejectedValue(
    new Error('plugin init failed'),
  );

  const { maybeCompactSession } = await import(
    '../src/session/session-maintenance.js'
  );

  await expect(maybeCompactSession(target)).resolves.toBeUndefined();

  expect(memoryServiceMock.compactSession).toHaveBeenCalledWith('session-1', {
    retainRecentCount: 2,
  });
  expect(loggerMock.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'session-1',
      agentId: 'main',
      channelId: 'web',
    }),
    'Plugin manager init failed; proceeding without compaction plugin hooks',
  );
  expect(loggerMock.info).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: 'session-1', compacted: 2 }),
    'Session compacted',
  );
  // 25 stored messages reach the threshold of 20 while the tokens fit.
  expect(audited('session.compaction')).toEqual([
    expect.objectContaining({
      event: expect.objectContaining({
        outcome: 'completed',
        trigger: 'messages',
      }),
    }),
  ]);
});

test('maybeCompactSession skips built-in compaction when a plugin replaces memory', async () => {
  const allMessages = [
    makeStoredMessage(1, 'user', 'first'),
    makeStoredMessage(2, 'assistant', 'second'),
    makeStoredMessage(3, 'user', 'third'),
  ];
  const olderMessages = allMessages.slice(0, 2);
  memoryServiceMock.getSessionById.mockReturnValue({
    id: 'session-1',
    session_summary: 'previous summary',
    message_count: 25,
  });
  memoryServiceMock.getRecentMessages.mockReturnValue(allMessages);
  memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
    olderMessages,
    cutoffId: 2,
  });
  const notifyBeforeCompactionMock = vi.fn(async () => {});
  ensurePluginManagerInitializedMock.mockResolvedValue({
    notifyBeforeCompaction: notifyBeforeCompactionMock,
    getMemoryLayerBehavior: vi.fn(async () => ({
      replacesBuiltInMemory: true,
    })),
  });

  const { maybeCompactSession } = await import(
    '../src/session/session-maintenance.js'
  );

  await expect(maybeCompactSession(target)).resolves.toBeUndefined();

  expect(memoryServiceMock.compactSession).not.toHaveBeenCalled();
  expect(notifyBeforeCompactionMock).toHaveBeenCalledWith({
    sessionId: 'session-1',
    agentId: 'main',
    channelId: 'web',
    summary: 'previous summary',
    olderMessages,
  });
  expect(loggerMock.debug).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'session-1',
      agentId: 'main',
      channelId: 'web',
    }),
    'Session compaction skipped because a plugin memory layer replaces built-in memory',
  );
  expect(audited('session.compaction').map((input) => input.event)).toEqual([
    {
      type: 'session.compaction',
      executingAgentId: 'main',
      outcome: 'skipped',
      reason: 'plugin_memory',
      trigger: 'messages',
      tokensBefore: 16,
      historyBudgetTokens: 2_000,
    },
  ]);
});

test('maybeCompactSession stays idle while stored history fits the budget', async () => {
  memoryServiceMock.getSessionById.mockReturnValue({
    id: 'session-1',
    session_summary: null,
    message_count: 4,
  });
  memoryServiceMock.getRecentMessages.mockReturnValue([
    makeStoredMessage(1, 'user', 'a'.repeat(100)),
    makeStoredMessage(2, 'assistant', 'b'.repeat(100)),
    makeStoredMessage(3, 'user', 'c'.repeat(100)),
    makeStoredMessage(4, 'assistant', 'd'.repeat(100)),
  ]);

  const { maybeCompactSession } = await import(
    '../src/session/session-maintenance.js'
  );

  await maybeCompactSession({ ...target, promptOverheadTokens: 100 });

  expect(
    memoryServiceMock.getCompactionCandidateMessages,
  ).not.toHaveBeenCalled();
  expect(memoryServiceMock.compactSession).not.toHaveBeenCalled();
  expect(loggerMock.debug).toHaveBeenCalledWith(
    expect.objectContaining({
      msgTokens: 400,
      promptOverheadTokens: 100,
      historyBudget: 2_000,
      shouldCompactForTokens: false,
      shouldCompactForMessageCount: false,
    }),
    'Session compaction budget check',
  );
  expect(recordAuditEventMock).not.toHaveBeenCalled();
});

// 25 stored messages also reach the message threshold of 20; the trigger
// recorded is still the token budget.
test.each([
  ['alone', 6],
  ['and the message threshold with it', 25],
])(
  'maybeCompactSession compacts once stored history exceeds the history budget %s',
  async (_label, messageCount) => {
    const allMessages = [
      makeStoredMessage(1, 'user', 'a'.repeat(900)),
      makeStoredMessage(2, 'assistant', 'b'.repeat(900)),
      makeStoredMessage(3, 'user', 'c'.repeat(600)),
      makeStoredMessage(4, 'assistant', 'd'.repeat(100)),
      makeStoredMessage(5, 'user', 'e'.repeat(100)),
      makeStoredMessage(6, 'assistant', 'f'.repeat(100)),
    ];
    memoryServiceMock.getSessionById.mockReturnValue({
      id: 'session-1',
      session_summary: null,
      message_count: messageCount,
    });
    // The plan reads the whole history; the four kept turns are left afterwards.
    memoryServiceMock.getRecentMessages
      .mockReturnValueOnce(allMessages)
      .mockReturnValue(allMessages.slice(2));
    memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
      olderMessages: allMessages.slice(0, 2),
      cutoffId: 3,
    });
    // The engine counts on another basis: 100 before, 40 after.
    const stage = {
      kind: 'part',
      index: 0,
      total: 2,
      inputTokens: 50,
      outputTokens: 20,
      messageCount: 1,
    } as const;
    memoryServiceMock.compactSession.mockResolvedValue(
      makeResult({ stages: [stage, { ...stage, index: 1 }] }),
    );
    ensurePluginManagerInitializedMock.mockResolvedValue(null);

    const { maybeCompactSession } = await import(
      '../src/session/session-maintenance.js'
    );

    await maybeCompactSession({ ...target, promptOverheadTokens: 100 });

    // 2,700 stored tokens exceed the 2,000 floor. Half of that budget (1,000)
    // retains the two newest turns (900 tokens); the 1,800-token oldest turn
    // would push the retained slice past the share.
    expect(
      memoryServiceMock.getCompactionCandidateMessages,
    ).toHaveBeenCalledWith('session-1', 4);
    expect(memoryServiceMock.compactSession).toHaveBeenCalledWith('session-1', {
      retainRecentCount: 4,
    });
    // The flush is disabled here, so the compaction is the run's only event.
    // Its token counts are the estimate that exceeded the budget and the same
    // estimate of the four turns left, not the engine's own.
    expect(recordAuditEventMock.mock.calls).toEqual([
      [
        {
          sessionId: 'session-1',
          runId: expect.stringMatching(/^compaction_/),
          event: {
            type: 'session.compaction',
            executingAgentId: 'main',
            outcome: 'completed',
            trigger: 'tokens',
            tokensBefore: 2_700,
            tokensAfter: 900,
            historyBudgetTokens: 2_000,
            messagesCompacted: 2,
            messagesPreserved: 1,
            stages: 2,
          },
        },
      ],
    ]);
  },
);

test('a compaction whose history cannot be read back afterwards is still recorded and announced', async () => {
  const allMessages = [
    makeStoredMessage(1, 'user', 'first'),
    makeStoredMessage(2, 'assistant', 'second'),
    makeStoredMessage(3, 'user', 'third'),
  ];
  memoryServiceMock.getSessionById.mockReturnValue({
    id: 'session-1',
    session_summary: null,
    message_count: 3,
  });
  // The plan reads the history; the read after the compaction fails.
  memoryServiceMock.getRecentMessages
    .mockReturnValueOnce(allMessages)
    .mockImplementation(() => {
      throw new Error('Database is locked.');
    });
  memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
    olderMessages: allMessages.slice(0, 1),
    cutoffId: 2,
  });
  memoryServiceMock.compactSession.mockResolvedValue(makeResult());
  const notifyAfterCompaction = vi.fn(async () => {});
  ensurePluginManagerInitializedMock.mockResolvedValue({
    notifyBeforeCompaction: vi.fn(async () => {}),
    getMemoryLayerBehavior: vi.fn(async () => ({
      replacesBuiltInMemory: false,
    })),
    notifyAfterCompaction,
  });

  const { compactSessionNow } = await import(
    '../src/session/session-maintenance.js'
  );

  await expect(compactSessionNow(target)).resolves.toEqual(makeResult());
  expect(notifyAfterCompaction).toHaveBeenCalledOnce();
  // Completed, without the estimate that could not be taken.
  expect(audited('session.compaction').map(({ event }) => event)).toEqual([
    {
      type: 'session.compaction',
      executingAgentId: 'main',
      outcome: 'completed',
      trigger: 'manual',
      tokensBefore: 16,
      historyBudgetTokens: 2_000,
      messagesCompacted: 2,
      messagesPreserved: 1,
      stages: 0,
    },
  ]);
});

test('compactSessionNow runs the engine regardless of the trigger and reports nothing to compact', async () => {
  const allMessages = [
    makeStoredMessage(1, 'user', 'first'),
    makeStoredMessage(2, 'assistant', 'second'),
    makeStoredMessage(3, 'user', 'third'),
  ];
  memoryServiceMock.getSessionById.mockReturnValue({
    id: 'session-1',
    session_summary: null,
    message_count: 3,
  });
  memoryServiceMock.getRecentMessages.mockReturnValue(allMessages);
  memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
    olderMessages: allMessages.slice(0, 1),
    cutoffId: 2,
  });
  ensurePluginManagerInitializedMock.mockResolvedValue(null);
  memoryServiceMock.compactSession.mockResolvedValueOnce(
    makeResult({ messagesCompacted: 1 }),
  );

  const { compactSessionNow } = await import(
    '../src/session/session-maintenance.js'
  );
  const { NoCompactableMessagesError } = await import(
    '../src/memory/compaction.js'
  );

  await expect(compactSessionNow(target)).resolves.toEqual(
    expect.objectContaining({ messagesCompacted: 1 }),
  );
  expect(memoryServiceMock.compactSession).toHaveBeenCalledWith('session-1', {
    retainRecentCount: 2,
  });

  memoryServiceMock.compactSession.mockRejectedValueOnce(
    new NoCompactableMessagesError('session-1'),
  );
  await expect(compactSessionNow(target)).resolves.toBeNull();

  memoryServiceMock.getCompactionCandidateMessages.mockReturnValue(null);
  await expect(compactSessionNow(target)).resolves.toBeNull();
  expect(memoryServiceMock.compactSession).toHaveBeenCalledTimes(2);

  memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
    olderMessages: allMessages.slice(0, 1),
    cutoffId: 2,
  });
  memoryServiceMock.compactSession.mockRejectedValueOnce(
    new Error('Archive directory is not writable.'),
  );
  await expect(compactSessionNow(target)).rejects.toThrow('not writable');

  expect(
    audited('session.compaction').map(({ event }) => [
      event.trigger,
      event.outcome,
      event.reason,
    ]),
  ).toEqual([
    ['manual', 'completed', undefined],
    ['manual', 'skipped', 'nothing_to_compact'],
    ['manual', 'skipped', 'nothing_to_compact'],
    ['manual', 'failed', 'compaction_error'],
  ]);
});

test.each([
  [
    'reading the candidates',
    () => {
      memoryServiceMock.getCompactionCandidateMessages.mockImplementation(
        () => {
          throw new Error('Database is locked.');
        },
      );
    },
    { outcome: 'failed', reason: 'compaction_error' },
    {},
  ],
  [
    'the hook after a finished compaction',
    () => {
      ensurePluginManagerInitializedMock.mockResolvedValue({
        notifyBeforeCompaction: vi.fn(async () => {}),
        getMemoryLayerBehavior: vi.fn(async () => ({
          replacesBuiltInMemory: false,
        })),
        notifyAfterCompaction: vi.fn(async () => {
          throw new Error('Database is locked.');
        }),
      });
    },
    { outcome: 'completed' },
    { tokensAfter: 16, messagesCompacted: 2, messagesPreserved: 1, stages: 0 },
  ],
])(
  'a compaction that throws in %s rejects and is recorded once',
  async (_label, breakRun, outcome, counts) => {
    const allMessages = [
      makeStoredMessage(1, 'user', 'first'),
      makeStoredMessage(2, 'assistant', 'second'),
      makeStoredMessage(3, 'user', 'third'),
    ];
    memoryServiceMock.getSessionById.mockReturnValue({
      id: 'session-1',
      session_summary: null,
      message_count: 25,
    });
    memoryServiceMock.getRecentMessages.mockReturnValue(allMessages);
    memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
      olderMessages: allMessages.slice(0, 1),
      cutoffId: 2,
    });
    memoryServiceMock.compactSession.mockResolvedValue(makeResult());
    ensurePluginManagerInitializedMock.mockResolvedValue(null);
    breakRun();

    const { maybeCompactSession } = await import(
      '../src/session/session-maintenance.js'
    );

    await expect(maybeCompactSession(target)).rejects.toThrow(
      'Database is locked.',
    );
    expect(recordAuditEventMock.mock.calls.map(([input]) => input)).toEqual([
      {
        sessionId: 'session-1',
        runId: expect.stringMatching(/^compaction_/),
        event: {
          type: 'session.compaction',
          executingAgentId: 'main',
          ...outcome,
          trigger: 'messages',
          tokensBefore: 16,
          historyBudgetTokens: 2_000,
          ...counts,
        },
      },
    ]);
  },
);

test('resolveRetainedMessageCount always keeps the newest turn whole', async () => {
  const { resolveRetainedMessageCount } = await import(
    '../src/session/session-maintenance.js'
  );
  const messages = [
    makeStoredMessage(1, 'user', 'a'.repeat(50)),
    makeStoredMessage(2, 'assistant', 'b'.repeat(50)),
    makeStoredMessage(3, 'user', 'c'.repeat(50)),
    makeStoredMessage(4, 'assistant', 'd'.repeat(500)),
  ];

  expect(resolveRetainedMessageCount(messages, 40, 10)).toBe(2);
  expect(resolveRetainedMessageCount(messages, 40, 10_000)).toBe(4);
  expect(resolveRetainedMessageCount(messages, 3, 10_000)).toBe(2);
  expect(resolveRetainedMessageCount([], 40, 10_000)).toBe(0);
});

async function prepareFlush() {
  flushConfig.enabled = true;
  const workspace = makeTempDir();
  const { agentWorkspaceDir } = await import('../src/infra/ipc.js');
  vi.mocked(agentWorkspaceDir).mockReturnValue(workspace);
  const { runAgent } = await import('../src/agent/agent.js');
  vi.mocked(runAgent).mockReset();
  const maintenance = await import('../src/session/session-maintenance.js');
  const params = {
    ...target,
    sessionSummary: null,
    olderMessages: [makeStoredMessage(1, 'user', 'Prefer technical history.')],
    trigger: 'session_reset' as const,
  };
  const append = () => {
    vi.mocked(runAgent).mockImplementation(async (input) => {
      const prompt = input.messages.at(-1)?.content ?? '';
      const relativePath = String(prompt).match(
        /memory\/\d{4}-\d{2}-\d{2}\.md/,
      )?.[0];
      if (!relativePath) throw new Error('Missing note path');
      return {
        status: 'success',
        result: 'Saved.',
        toolsUsed: ['memory'],
        toolExecutions: [
          await appendWithMemoryTool(
            workspace,
            relativePath,
            'Prefer technical history.',
          ),
        ],
      };
    });
  };
  return {
    ...maintenance,
    params,
    workspace,
    runAgent: vi.mocked(runAgent),
    append,
  };
}

test('memory flush passes the selected endpoint back to the agent', async () => {
  const { runPreCompactionMemoryFlush, params, runAgent, append } =
    await prepareFlush();
  const { resolveTaskModelPolicy } = await import(
    '../src/providers/task-routing.js'
  );
  vi.mocked(resolveTaskModelPolicy).mockResolvedValueOnce({
    model: 'llamacpp/example-model',
    routingModel: 'studio/example-model',
  });
  append();
  await runPreCompactionMemoryFlush(params);
  expect(runAgent).toHaveBeenCalledWith(
    expect.objectContaining({ model: 'studio/example-model' }),
  );
});

test('memory flush marks and notifies only after a real append', async () => {
  const { runPreCompactionMemoryFlush, params, append } = await prepareFlush();
  const notifyMemoryFlush = vi.fn();
  ensurePluginManagerInitializedMock.mockResolvedValue({ notifyMemoryFlush });
  append();
  await runPreCompactionMemoryFlush(params);
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledWith(
    params.sessionId,
  );
  expect(notifyMemoryFlush).toHaveBeenCalledOnce();
  expect(recordAuditEventMock.mock.calls).toEqual([
    [
      {
        sessionId: params.sessionId,
        runId: expect.stringMatching(/^memory-flush_/),
        event: {
          type: 'memory.flush',
          executingAgentId: 'main',
          outcome: 'verified',
          trigger: 'session_reset',
          batches: 1,
          batchesVerified: 1,
        },
      },
    ],
  ]);
});

test('explicit skip completes maintenance without creating a note', async () => {
  const { runPreCompactionMemoryFlush, params, runAgent } =
    await prepareFlush();
  runAgent.mockResolvedValue({
    status: 'success',
    result: 'MEMORY_FLUSH_SKIPPED',
    toolsUsed: [],
  });
  ensurePluginManagerInitializedMock.mockResolvedValue(null);
  await runPreCompactionMemoryFlush(params);
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledOnce();
  expect(audited('memory.flush')[0].event).toMatchObject({
    outcome: 'skipped',
    reason: 'model_skipped',
    batches: 1,
    batchesVerified: 1,
  });
});

test('a flush that cannot be marked on its session is recorded as crashed', async () => {
  const { runPreCompactionMemoryFlush, params, append } = await prepareFlush();
  const notifyMemoryFlush = vi.fn();
  ensurePluginManagerInitializedMock.mockResolvedValue({ notifyMemoryFlush });
  memoryServiceMock.markSessionMemoryFlush.mockImplementation(() => {
    throw new Error('Database is locked.');
  });
  append();
  await runPreCompactionMemoryFlush(params);
  expect(notifyMemoryFlush).not.toHaveBeenCalled();
  // The append reached the note; the session does not say so.
  expect(audited('memory.flush').map(({ event }) => event)).toEqual([
    {
      type: 'memory.flush',
      executingAgentId: 'main',
      outcome: 'failed',
      reason: 'crashed',
      trigger: 'session_reset',
      batches: 1,
      batchesVerified: 1,
    },
  ]);
});

test('a memory_flush hook that throws leaves the flush as it was decided', async () => {
  const { runPreCompactionMemoryFlush, params, append } = await prepareFlush();
  const notifyMemoryFlush = vi.fn(async () => {
    throw new Error('Plugin hook failed.');
  });
  ensurePluginManagerInitializedMock.mockResolvedValue({ notifyMemoryFlush });
  append();
  await runPreCompactionMemoryFlush(params);
  expect(notifyMemoryFlush).toHaveBeenCalledOnce();
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledOnce();
  expect(audited('memory.flush').map(({ event }) => event)).toEqual([
    {
      type: 'memory.flush',
      executingAgentId: 'main',
      outcome: 'verified',
      trigger: 'session_reset',
      batches: 1,
      batchesVerified: 1,
    },
  ]);
});

test('a flush with no message to flush runs nothing and records nothing', async () => {
  const { runPreCompactionMemoryFlush, params, runAgent } =
    await prepareFlush();
  await runPreCompactionMemoryFlush({
    ...params,
    olderMessages: [makeStoredMessage(1, 'user', ' \n')],
  });
  expect(runAgent).not.toHaveBeenCalled();
  expect(recordAuditEventMock).not.toHaveBeenCalled();
});

test('a failed run ends the flush without marking it or notifying plugins', async () => {
  const { runPreCompactionMemoryFlush, params, runAgent, append } =
    await prepareFlush();
  const notifyMemoryFlush = vi.fn();
  ensurePluginManagerInitializedMock.mockResolvedValue({ notifyMemoryFlush });
  append();
  const successful = runAgent.getMockImplementation();
  runAgent.mockImplementationOnce(successful!).mockResolvedValue({
    status: 'error',
    result: null,
    toolsUsed: [],
    error: 'Provider unavailable.',
  });
  params.olderMessages.push(makeStoredMessage(2, 'user', 'x'.repeat(8000)));
  await runPreCompactionMemoryFlush(params);
  expect(runAgent).toHaveBeenCalledTimes(2);
  expect(memoryServiceMock.markSessionMemoryFlush).not.toHaveBeenCalled();
  expect(audited('memory.flush')[0].event).toMatchObject({
    outcome: 'failed',
    reason: 'run_error',
    batches: 3,
    batchesVerified: 1,
  });
  expect(notifyMemoryFlush).not.toHaveBeenCalled();
});

const unsavedBatch: ContainerOutput = {
  status: 'success',
  result: 'Technical history is a good choice.',
  toolsUsed: [],
};

test('the first batch the model does not save ends the flush', async () => {
  const { runPreCompactionMemoryFlush, params, workspace, runAgent } =
    await prepareFlush();
  runAgent.mockResolvedValue(unsavedBatch);
  params.olderMessages.push(makeStoredMessage(2, 'user', 'x'.repeat(8000)));
  await runPreCompactionMemoryFlush(params);
  // Three batches, one model call.
  expect(runAgent).toHaveBeenCalledOnce();
  expect(fs.existsSync(path.join(workspace, 'memory'))).toBe(false);
  expect(memoryServiceMock.markSessionMemoryFlush).not.toHaveBeenCalled();
  expect(audited('memory.flush')[0].event).toMatchObject({
    outcome: 'failed',
    reason: 'no_tool_call',
    batches: 3,
    batchesVerified: 0,
  });
});

test('a batch the model skips is not a failure, so the next batch runs', async () => {
  const { runPreCompactionMemoryFlush, params, runAgent } =
    await prepareFlush();
  runAgent
    .mockResolvedValueOnce({
      status: 'success',
      result: 'MEMORY_FLUSH_SKIPPED',
      toolsUsed: [],
    })
    .mockResolvedValue(unsavedBatch);
  params.olderMessages.push(makeStoredMessage(2, 'user', 'x'.repeat(8000)));
  await runPreCompactionMemoryFlush(params);
  expect(runAgent).toHaveBeenCalledTimes(2);
  expect(memoryServiceMock.markSessionMemoryFlush).not.toHaveBeenCalled();
  expect(audited('memory.flush')[0].event).toMatchObject({
    outcome: 'failed',
    reason: 'no_tool_call',
    batches: 3,
    batchesVerified: 1,
  });
});

test('a batch skipped while another writer appends to the note is still a skip', async () => {
  const { runPreCompactionMemoryFlush, params, workspace, runAgent } =
    await prepareFlush();
  ensurePluginManagerInitializedMock.mockResolvedValue(null);
  const relativePath = `memory/${currentDateStampInTimezone()}.md`;
  runAgent
    .mockImplementationOnce(async () => {
      // The user's next turn saves a note while the flush model is running.
      await appendWithMemoryTool(workspace, relativePath, 'Likes tea.');
      return {
        status: 'success',
        result: 'MEMORY_FLUSH_SKIPPED',
        toolsUsed: [],
      };
    })
    .mockResolvedValue({
      status: 'success',
      result: 'MEMORY_FLUSH_SKIPPED',
      toolsUsed: [],
    });
  params.olderMessages.push(makeStoredMessage(2, 'user', 'x'.repeat(8000)));
  await runPreCompactionMemoryFlush(params);
  expect(runAgent).toHaveBeenCalledTimes(3);
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledOnce();
  // The note grew, but not by this flush.
  expect(audited('memory.flush')[0].event).toMatchObject({
    outcome: 'skipped',
    reason: 'model_skipped',
    batches: 3,
    batchesVerified: 3,
  });
});

test('every batch is flushed before the flush is marked complete', async () => {
  const { runPreCompactionMemoryFlush, params, runAgent, append } =
    await prepareFlush();
  ensurePluginManagerInitializedMock.mockResolvedValue(null);
  append();
  params.olderMessages.push(makeStoredMessage(2, 'user', 'x'.repeat(8000)));
  await runPreCompactionMemoryFlush(params);
  expect(runAgent).toHaveBeenCalledTimes(3);
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledOnce();
});

test('scoped flushes verify the scoped note and do not notify main-workspace memory plugins', async () => {
  const { runPreCompactionMemoryFlush, params, workspace, runAgent, append } =
    await prepareFlush();
  scopeRunMock.resolveScopeRun.mockResolvedValue({
    workspaceDir: workspace,
    agentId: 'main',
    scope: { id: 'research' },
    blockedTools: [],
  });
  scopeRunMock.scopeRunAgentParams.mockReturnValue({
    workspacePathOverride: workspace,
    runtimeScope: { agentId: 'main', scopeId: 'research' },
  });
  const { agentWorkspaceDir } = await import('../src/infra/ipc.js');
  vi.mocked(agentWorkspaceDir).mockReturnValue(makeTempDir());
  const notifyMemoryFlush = vi.fn();
  ensurePluginManagerInitializedMock.mockResolvedValue({ notifyMemoryFlush });
  append();
  await runPreCompactionMemoryFlush(params);
  expect(runAgent).toHaveBeenCalledWith(
    expect.objectContaining({ workspacePathOverride: workspace }),
  );
  // Only the scope's workspace holds the append.
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledOnce();
  expect(notifyMemoryFlush).not.toHaveBeenCalled();
});

test('a deleted scope cannot flush into the main workspace', async () => {
  const { runPreCompactionMemoryFlush, params, runAgent } =
    await prepareFlush();
  scopeRunMock.resolveScopeRun.mockResolvedValue({
    errorCode: 'scope_deleted',
  });
  await runPreCompactionMemoryFlush(params);
  expect(runAgent).not.toHaveBeenCalled();
  expect(memoryServiceMock.markSessionMemoryFlush).not.toHaveBeenCalled();
  expect(audited('memory.flush')[0].event).toMatchObject({
    outcome: 'skipped',
    reason: 'scope_deleted',
    batchesVerified: 0,
  });
});

function mockCompactionCandidate(olderMessages: StoredMessage[]) {
  memoryServiceMock.getSessionById.mockReturnValue({
    id: 'session-1',
    session_summary: null,
  });
  memoryServiceMock.getRecentMessages.mockReturnValue([
    ...olderMessages,
    makeStoredMessage(2, 'user', 'Next request.'),
  ]);
  memoryServiceMock.getCompactionCandidateMessages.mockReturnValue({
    olderMessages,
    cutoffId: 2,
  });
  memoryServiceMock.compactSession.mockResolvedValue(makeResult());
  ensurePluginManagerInitializedMock.mockResolvedValue(null);
}

test.each<[string, string, () => Promise<ContainerOutput>]>([
  [
    'answers the excerpt instead of saving it',
    'no_tool_call',
    async () => ({
      status: 'success',
      result: 'Technical history is a good choice.',
      toolsUsed: [],
    }),
  ],
  [
    'reads the note, then answers in prose',
    'no_tool_call',
    async () => ({
      status: 'success',
      result: 'Technical history is already in the note.',
      toolsUsed: ['memory'],
      toolExecutions: [
        {
          name: 'memory',
          arguments: JSON.stringify({
            action: 'read',
            file_path: `memory/${currentDateStampInTimezone()}.md`,
          }),
          result: '(empty)',
          durationMs: 1,
        },
      ],
    }),
  ],
  [
    'calls the memory tool with arguments it rejects',
    'tool_error',
    async () => ({
      status: 'success',
      result: 'Saved.',
      toolsUsed: ['memory'],
      toolExecutions: [
        {
          name: 'memory',
          arguments: JSON.stringify({ action: 'append' }),
          result: 'Error: content is required for memory append',
          durationMs: 1,
          isError: true,
        },
      ],
    }),
  ],
  [
    'has its memory call held for approval',
    'tool_error',
    async () => ({
      status: 'success',
      result: 'Waiting for approval.',
      toolsUsed: ['memory'],
      toolExecutions: [
        heldForApproval({ action: 'append', content: 'A fact.' }),
      ],
    }),
  ],
  [
    'reports an append the note does not hold',
    'unverified_append',
    async () => ({
      status: 'success',
      result: 'Saved.',
      toolsUsed: ['memory'],
      toolExecutions: [
        {
          name: 'memory',
          arguments: JSON.stringify({ action: 'append', content: 'A fact.' }),
          result: 'Saved.',
          durationMs: 1,
        },
      ],
    }),
  ],
  [
    'run fails',
    'run_error',
    async () => ({
      status: 'error',
      result: null,
      toolsUsed: [],
      error: 'Provider unavailable.',
    }),
  ],
  [
    'run crashes',
    'crashed',
    async () => {
      throw new Error('Worker exited.');
    },
  ],
])(
  'a flush whose model %s does not hold back compaction',
  async (_label, reason, run) => {
    const { compactSessionNow, params, runAgent } = await prepareFlush();
    mockCompactionCandidate(params.olderMessages);
    runAgent.mockImplementation(run);

    await expect(compactSessionNow(params)).resolves.not.toBeNull();
    expect(runAgent).toHaveBeenCalledOnce();
    expect(memoryServiceMock.markSessionMemoryFlush).not.toHaveBeenCalled();
    expect(memoryServiceMock.compactSession).toHaveBeenCalledOnce();
    expect(loggerMock.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: params.sessionId }),
      expect.any(String),
    );
    // The flush and its compaction share one audit run.
    const [flush] = audited('memory.flush');
    const [compaction] = audited('session.compaction');
    expect(flush).toEqual({
      sessionId: params.sessionId,
      runId: compaction.runId,
      event: {
        type: 'memory.flush',
        executingAgentId: 'main',
        outcome: 'failed',
        reason,
        trigger: 'compaction',
        batches: 1,
        batchesVerified: 0,
      },
    });
    expect(compaction.event).toMatchObject({
      outcome: 'completed',
      trigger: 'manual',
    });
  },
);

test.each<[string, () => Promise<void>]>([
  [
    'resolving the scope',
    async () => {
      scopeRunMock.resolveScopeRun.mockRejectedValue(
        new Error('Scope store unavailable.'),
      );
    },
  ],
  [
    'building the system prompt',
    async () => {
      const { loadSkills } = await import('../src/skills/skills.js');
      vi.mocked(loadSkills).mockImplementationOnce(() => {
        throw new Error('Skill directory unreadable.');
      });
    },
  ],
])(
  'a throw while %s for the flush does not hold back compaction',
  async (_label, breakSetup) => {
    const { compactSessionNow, params, runAgent } = await prepareFlush();
    mockCompactionCandidate(params.olderMessages);
    await breakSetup();

    // With the overhead given, only the flush builds a system prompt.
    await expect(
      compactSessionNow({ ...params, promptOverheadTokens: 100 }),
    ).resolves.not.toBeNull();
    expect(runAgent).not.toHaveBeenCalled();
    expect(memoryServiceMock.markSessionMemoryFlush).not.toHaveBeenCalled();
    expect(memoryServiceMock.compactSession).toHaveBeenCalledOnce();
    expect(loggerMock.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: params.sessionId }),
      expect.any(String),
    );
    // The flush that never started is recorded, and its compaction after it.
    const [flush, compaction] = recordAuditEventMock.mock.calls.map(
      ([input]) => input,
    );
    expect(flush).toMatchObject({
      runId: compaction.runId,
      event: {
        type: 'memory.flush',
        outcome: 'failed',
        reason: 'crashed',
        batches: 1,
        batchesVerified: 0,
      },
    });
    expect(compaction.event).toMatchObject({
      type: 'session.compaction',
      outcome: 'completed',
    });
    expect(recordAuditEventMock).toHaveBeenCalledTimes(2);
  },
);

test('overlapping compactions of one session share one flush and one compaction', async () => {
  const { compactSessionNow, maybeCompactSession, params, runAgent } =
    await prepareFlush();
  mockCompactionCandidate(params.olderMessages);
  memoryServiceMock.getSessionById.mockReturnValue({
    id: 'session-1',
    session_summary: null,
    message_count: 25,
  });
  const flushes: Array<(output: ContainerOutput) => void> = [];
  runAgent.mockImplementation(
    () => new Promise((resolve) => flushes.push(resolve)),
  );

  // A turn's background compaction, then `/compact` while its flush runs.
  const background = maybeCompactSession(params);
  const manual = compactSessionNow(params);
  await vi.waitFor(() => expect(runAgent).toHaveBeenCalled());
  for (const finish of flushes) {
    finish({
      status: 'success',
      result: 'MEMORY_FLUSH_SKIPPED',
      toolsUsed: [],
    });
  }
  await background;
  await expect(manual).resolves.toEqual(makeResult());
  expect(runAgent).toHaveBeenCalledOnce();
  expect(memoryServiceMock.compactSession).toHaveBeenCalledOnce();
  // One run, so one event each, with the trigger of the caller that started it.
  expect(
    recordAuditEventMock.mock.calls.map(([input]) => [
      input.event.type,
      input.event.trigger,
      input.event.outcome,
    ]),
  ).toEqual([
    ['memory.flush', 'compaction', 'skipped'],
    ['session.compaction', 'messages', 'completed'],
  ]);

  // A run that throws rejects for the caller that joined it as well, and
  // leaves nothing behind for the next caller to join.
  memoryServiceMock.compactSession.mockRejectedValueOnce(
    new Error('Disk full.'),
  );
  runAgent.mockResolvedValue(unsavedBatch);
  await Promise.all([
    expect(compactSessionNow(params)).rejects.toThrow('Disk full.'),
    expect(maybeCompactSession(params)).rejects.toThrow('Disk full.'),
  ]);
  await expect(compactSessionNow(params)).resolves.toEqual(makeResult());
  expect(memoryServiceMock.compactSession).toHaveBeenCalledTimes(3);
});

test('a compaction is recorded under the id its caller addressed the session by', async () => {
  const { compactSessionNow, maybeCompactSession, params, runAgent } =
    await prepareFlush();
  mockCompactionCandidate(params.olderMessages);
  // What the heartbeat passes, and records its own turns under.
  const sessionKey = buildSessionKey('main', 'heartbeat', 'system', 'default');
  const instanceId = 'sess_20260101_000000_abcdef12';
  memoryServiceMock.getSessionById.mockReturnValue({
    id: instanceId,
    session_summary: null,
    message_count: 25,
  });
  const flushes: Array<(output: ContainerOutput) => void> = [];
  runAgent.mockImplementation(
    () => new Promise((resolve) => flushes.push(resolve)),
  );

  const byKey = maybeCompactSession({ ...params, sessionId: sessionKey });
  // A caller by instance id joins the run and adds no event of its own.
  const byInstanceId = compactSessionNow({ ...params, sessionId: instanceId });
  await vi.waitFor(() => expect(runAgent).toHaveBeenCalled());
  flushes[0]({
    status: 'success',
    result: 'MEMORY_FLUSH_SKIPPED',
    toolsUsed: [],
  });
  await byKey;
  await expect(byInstanceId).resolves.toEqual(makeResult());

  // The history is read, flushed and compacted under the stored instance id.
  expect(memoryServiceMock.getCompactionCandidateMessages).toHaveBeenCalledWith(
    instanceId,
    expect.any(Number),
  );
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledWith(
    instanceId,
  );
  expect(memoryServiceMock.compactSession).toHaveBeenCalledWith(
    instanceId,
    expect.anything(),
  );
  // Both events are in the stream of the caller that started the run.
  const [flush, compaction] = recordAuditEventMock.mock.calls.map(
    ([input]) => input,
  );
  expect(flush).toMatchObject({
    sessionId: sessionKey,
    runId: compaction.runId,
    event: { type: 'memory.flush' },
  });
  expect(compaction).toMatchObject({
    sessionId: sessionKey,
    event: { type: 'session.compaction', trigger: 'messages' },
  });
  expect(recordAuditEventMock).toHaveBeenCalledTimes(2);
});

test('a full daily note compacts without spending a flush call', async () => {
  const { compactSessionNow, params, workspace, runAgent, append } =
    await prepareFlush();
  mockCompactionCandidate(params.olderMessages);
  append();

  await expect(compactSessionNow(params)).resolves.not.toBeNull();
  expect(runAgent).toHaveBeenCalledOnce();

  fs.writeFileSync(
    path.join(workspace, `memory/${currentDateStampInTimezone()}.md`),
    'x'.repeat(DAILY_MEMORY_MAX_CHARS),
  );
  await expect(compactSessionNow(params)).resolves.not.toBeNull();
  expect(runAgent).toHaveBeenCalledOnce();
  expect(memoryServiceMock.compactSession).toHaveBeenCalledTimes(2);
  expect(
    audited('memory.flush').map(({ event }) => [event.outcome, event.reason]),
  ).toEqual([
    ['verified', undefined],
    ['skipped', 'note_full'],
  ]);
});

test('an append rejected for the note size does not block compaction', async () => {
  const { compactSessionNow, params, workspace, runAgent } =
    await prepareFlush();
  mockCompactionCandidate(params.olderMessages);
  const relativePath = `memory/${currentDateStampInTimezone()}.md`;
  fs.mkdirSync(path.join(workspace, 'memory'));
  fs.writeFileSync(path.join(workspace, relativePath), 'x'.repeat(20_000));
  const rejected = await appendWithMemoryTool(
    workspace,
    relativePath,
    'y'.repeat(5_000),
  );
  expect(rejected.isError).toBe(true);
  runAgent.mockResolvedValue({
    status: 'success',
    result: 'The note is full.',
    toolsUsed: ['memory'],
    toolExecutions: [rejected],
  });

  await expect(compactSessionNow(params)).resolves.not.toBeNull();
  expect(runAgent).toHaveBeenCalledOnce();
  expect(memoryServiceMock.compactSession).toHaveBeenCalledOnce();
  // A full note ends the flush like a skip; a failed batch would not mark it.
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledOnce();
  expect(audited('memory.flush')[0].event).toMatchObject({
    outcome: 'skipped',
    reason: 'note_full',
  });
});

type ScriptedCall = { action: string } & Record<string, unknown>;
// 20,000 chars are in the note: a fact fits, 3,600 more leave less than the
// 500 a flush needs, and 5,000 more do not fit at all.
const FACT = { action: 'append', content: 'A fact.' };
const OVERSIZED = { action: 'append', content: 'y'.repeat(5_000) };
const SCRIPTED_BATCHES = {
  prose: { reply: 'Technical history is a good choice.' },
  skip: { reply: 'MEMORY_FLUSH_SKIPPED' },
  append: { calls: [FACT] },
  fill: { calls: [{ action: 'append', content: 'y'.repeat(3_600) }] },
  oversized: { calls: [OVERSIZED] },
  'append+oversized': { calls: [FACT, OVERSIZED] },
  // What the rejection's own recovery hint asks for: condense, do not append.
  'oversized+replace': {
    calls: [
      OVERSIZED,
      { action: 'replace', old_text: 'x'.repeat(100), new_text: 'x' },
    ],
  },
  // An append without content fails for a reason other than the note's size.
  'oversized+failed': { calls: [OVERSIZED, { action: 'append' }] },
  'oversized+blocked': { calls: [OVERSIZED], held: [FACT] },
  'append, then a skip reply': { calls: [FACT], reply: 'MEMORY_FLUSH_SKIPPED' },
} satisfies Record<
  string,
  Partial<Record<'calls' | 'held', ScriptedCall[]>> & { reply?: string }
>;
type ScriptedBatch = keyof typeof SCRIPTED_BATCHES;

test.each<[string, ScriptedBatch[], Record<string, unknown>, number]>([
  ['appends, then finds the note full', ['fill'], { outcome: 'verified' }, 1],
  [
    'appends, then has an append rejected for size',
    ['append', 'oversized'],
    { outcome: 'verified' },
    1,
  ],
  [
    'appends and has a second append of the same batch rejected for size',
    ['append+oversized'],
    { outcome: 'verified' },
    0,
  ],
  [
    'appends, then skips the rest',
    ['append', 'skip', 'skip'],
    { outcome: 'verified' },
    3,
  ],
  [
    'skips, then has an append rejected for size',
    ['skip', 'oversized'],
    { outcome: 'skipped', reason: 'note_full' },
    1,
  ],
  [
    'has an append rejected for size and then replaces text in the note',
    ['oversized+replace'],
    { outcome: 'skipped', reason: 'note_full' },
    0,
  ],
  [
    'has an append rejected for size and another call fail',
    ['oversized+failed'],
    { outcome: 'failed', reason: 'tool_error' },
    0,
  ],
  [
    'has an append rejected for size and another call held for approval',
    ['oversized+blocked'],
    { outcome: 'failed', reason: 'tool_error' },
    0,
  ],
  [
    'skips every batch',
    ['skip', 'skip', 'skip'],
    { outcome: 'skipped', reason: 'model_skipped' },
    3,
  ],
  [
    'appends, then saves nothing',
    ['append', 'prose'],
    { outcome: 'failed', reason: 'no_tool_call' },
    1,
  ],
  [
    'appends and then answers that it skipped',
    ['append, then a skip reply'],
    { outcome: 'failed', reason: 'unverified_append' },
    0,
  ],
])(
  'a flush of three batches that %s is recorded by what it saved',
  async (_label, script, outcome, batchesVerified) => {
    const { runPreCompactionMemoryFlush, params, workspace, runAgent } =
      await prepareFlush();
    ensurePluginManagerInitializedMock.mockResolvedValue(null);
    const relativePath = `memory/${currentDateStampInTimezone()}.md`;
    fs.mkdirSync(path.join(workspace, 'memory'));
    fs.writeFileSync(path.join(workspace, relativePath), 'x'.repeat(20_000));
    runAgent.mockImplementation(async () => {
      const batch: Partial<Record<'calls' | 'held', ScriptedCall[]>> & {
        reply?: string;
      } = SCRIPTED_BATCHES[script[runAgent.mock.calls.length - 1]];
      const toolExecutions: ToolExecution[] = [];
      for (const call of batch.calls ?? []) {
        toolExecutions.push(
          await writeWithMemoryTool(workspace, {
            ...call,
            file_path: relativePath,
          }),
        );
      }
      for (const call of batch.held ?? []) {
        toolExecutions.push(
          heldForApproval({ ...call, file_path: relativePath }),
        );
      }
      return {
        status: 'success',
        result: batch.reply ?? 'Saved.',
        toolsUsed: toolExecutions.map((tool) => tool.name),
        toolExecutions,
      };
    });
    params.olderMessages.push(makeStoredMessage(2, 'user', 'x'.repeat(8000)));

    await runPreCompactionMemoryFlush(params);

    expect(runAgent).toHaveBeenCalledTimes(script.length);
    expect(audited('memory.flush').map(({ event }) => event)).toEqual([
      {
        type: 'memory.flush',
        executingAgentId: 'main',
        ...outcome,
        trigger: 'session_reset',
        batches: 3,
        batchesVerified,
      },
    ]);
    // Only a flush that did not fail is recorded as the session's last one.
    expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledTimes(
      outcome.outcome === 'failed' ? 0 : 1,
    );
  },
);

test('the flush names today’s note in the user’s time zone', async () => {
  const { runPreCompactionMemoryFlush, params, workspace, runAgent, append } =
    await prepareFlush();
  ensurePluginManagerInitializedMock.mockResolvedValue(null);
  fs.writeFileSync(
    path.join(workspace, 'USER.md'),
    '- **Timezone:** Pacific/Kiritimati\n',
  );
  append();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-22T10:30:00Z'));
  try {
    await runPreCompactionMemoryFlush(params);
  } finally {
    vi.useRealTimers();
  }
  expect(String(runAgent.mock.calls[0][0].messages.at(-1)?.content)).toContain(
    'memory/2026-10-23.md',
  );
  // The append to that note is the one the flush verified.
  expect(memoryServiceMock.markSessionMemoryFlush).toHaveBeenCalledOnce();
});
