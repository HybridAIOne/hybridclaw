import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { judgeGoalCompletion } from '../src/goals/goal-judge.js';
import { getThreadGoal, setThreadGoal } from '../src/goals/goal-manager.js';
import {
  beginGoalContinuationRun,
  buildGoalContinuationPrompt,
  buildGoalInitialPrompt,
  clearScheduledGoalContinuation,
  finishGoalContinuationRun,
  GOAL_CONTINUATION_SOURCE,
  isGoalInitialPromptScheduled,
  maybeContinueGoalAfterTurn,
  pauseGoalForAgentBudgetHardStop,
  scheduleGoalContinuation,
  setGoalContinuationRunHandler,
} from '../src/goals/goal-runtime.js';
import {
  getOrCreateSession,
  initDatabase,
  storeMessage,
} from '../src/memory/db.js';
import type { ToolExecution } from '../src/types/execution.js';
import type { Session } from '../src/types/session.js';

vi.mock('../src/goals/goal-judge.js', () => ({
  judgeGoalCompletion: vi.fn(async () => ({
    done: false,
    reason: 'more work remains',
    parseFailure: false,
  })),
}));

function tempDbPath(): string {
  return path.join(
    os.tmpdir(),
    `hybridclaw-goal-runtime-${Date.now()}-${Math.random().toString(16).slice(2)}.db`,
  );
}

function makeSession(id: string): Session {
  return {
    id,
    session_key: `thread-${id}`,
    main_session_key: `thread-${id}`,
    is_current: 1,
    guild_id: null,
    channel_id: 'tui',
    agent_id: 'agent-a',
    chatbot_id: null,
    model: null,
    enable_rag: 1,
    message_count: 0,
    session_summary: null,
    summary_updated_at: null,
    compaction_count: 0,
    memory_flush_at: null,
    full_auto_enabled: 0,
    full_auto_prompt: null,
    full_auto_started_at: null,
    show_mode: 'all',
    created_at: new Date().toISOString(),
    last_active: new Date().toISOString(),
    reset_count: 0,
    reset_at: null,
    title: null,
    title_source: null,
  };
}

beforeEach(() => {
  initDatabase({ quiet: true, dbPath: tempDbPath() });
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

test('continuation preserves the objective and evaluator feedback as user-turn context', () => {
  const goal = 'Prepare a report.';
  const reason = 'A required source is missing.';
  expect(buildGoalInitialPrompt(goal)).toBe(goal);
  const prompt = buildGoalContinuationPrompt({ goalText: goal, reason });
  expect(prompt).toContain(goal);
  expect(prompt).toContain(reason);
  expect(buildGoalContinuationPrompt({ goalText: goal })).not.toContain(reason);
});

test('set can schedule the raw goal text as the first supervised turn', () => {
  const session = makeSession('initial');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'finish the report',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });

  scheduleGoalContinuation({
    session,
    initialPrompt: true,
    context: {
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
  });

  expect(isGoalInitialPromptScheduled(session.id)).toBe(true);
  clearScheduledGoalContinuation(session.id);
});

test('post-turn goal check pauses on pending approval without spending a turn', async () => {
  const session = makeSession('approval');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'finish the report',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });
  const requiredTool: ToolExecution = {
    name: 'exec_command',
    arguments: '{}',
    result: '',
    durationMs: 1,
    approvalDecision: 'required',
  };

  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
    result: {
      status: 'success',
      result: 'Waiting for approval.',
      toolsUsed: [],
      toolExecutions: [requiredTool],
    },
  });

  const goal = getThreadGoal(session.main_session_key);
  expect(goal?.status).toBe('paused');
  expect(goal?.turnsUsed).toBe(0);
  expect(goal?.pausedReason).toBe('pending approval');
  expect(judgeGoalCompletion).not.toHaveBeenCalled();
});

test('post-turn goal check pauses failed continuation turns', async () => {
  const session = makeSession('agent-error');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'finish the report',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });

  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
    result: {
      status: 'error',
      result: null,
      toolsUsed: [],
      error: 'agent failed',
    },
  });

  const goal = getThreadGoal(session.main_session_key);
  expect(goal?.status).toBe('paused');
  expect(goal?.turnsUsed).toBe(0);
  expect(goal?.pausedReason).toBe('agent failed');
  expect(judgeGoalCompletion).not.toHaveBeenCalled();
});

test('post-turn goal check hard-stops at max turns', async () => {
  const session = makeSession('budget');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'ship the patch',
    maxTurns: 1,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });

  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
    result: {
      status: 'success',
      result: 'I completed the first step.',
      toolsUsed: [],
    },
  });
  clearScheduledGoalContinuation(session.id);

  const goal = getThreadGoal(session.main_session_key);
  expect(goal?.status).toBe('paused');
  expect(goal?.turnsUsed).toBe(1);
  expect(goal?.pausedReason).toBe('turn budget reached');
  expect(judgeGoalCompletion).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: session.id,
      agentId: 'agent-a',
      threadId: session.main_session_key,
      goalText: 'ship the patch',
      assistantResponse: 'I completed the first step.',
    }),
  );
});

test('post-turn goal check sends conversation context to judge', async () => {
  const session = makeSession('judge-context');
  getOrCreateSession(session.id, null, 'tui', 'agent-a');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'all auth tests pass',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });
  storeMessage(
    session.id,
    'user_a',
    'User A',
    'user',
    '/goal all auth tests pass',
    'agent-a',
  );
  storeMessage(
    session.id,
    'assistant',
    null,
    'assistant',
    'I ran npm test and one auth test failed.',
    'agent-a',
  );

  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
    result: {
      status: 'success',
      result: 'I fixed the failing assertion and reran npm test.',
      toolsUsed: [],
    },
  });
  clearScheduledGoalContinuation(session.id);

  expect(judgeGoalCompletion).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationContext: expect.stringContaining(
        'User: /goal all auth tests pass',
      ),
      assistantResponse: 'I fixed the failing assertion and reran npm test.',
    }),
  );
  expect(judgeGoalCompletion).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationContext: expect.stringContaining(
        'Assistant: I fixed the failing assertion and reran npm test.',
      ),
    }),
  );
});

test('post-turn goal check completes without scheduling another continuation', async () => {
  const session = makeSession('complete');
  const runHandler = vi.fn(async () => undefined);
  setGoalContinuationRunHandler(runHandler);
  vi.mocked(judgeGoalCompletion).mockResolvedValueOnce({
    done: true,
    reason: 'assistant explicitly completed the goal',
    parseFailure: false,
  });
  setThreadGoal({
    threadId: session.main_session_key,
    goalText:
      'Count from 1 to 4, one number per turn. When you reach 4, state that the goal is complete.',
    maxTurns: 20,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });

  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
    result: {
      status: 'success',
      result: '4\n\nGoal complete.',
      toolsUsed: [],
    },
  });

  const goal = getThreadGoal(session.main_session_key);
  expect(goal?.status).toBe('done');
  expect(goal?.turnsUsed).toBe(1);
  expect(goal?.lastVerdict).toBe('done');
  expect(runHandler).not.toHaveBeenCalled();
});

test('post-turn goal check caps assistant response sent to the judge', async () => {
  const session = makeSession('judge-cap');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'ship the patch',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });

  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
    result: {
      status: 'success',
      result: 'x'.repeat(8_100),
      toolsUsed: [],
    },
  });

  expect(judgeGoalCompletion).toHaveBeenCalledWith(
    expect.objectContaining({
      assistantResponse: 'x'.repeat(8_000),
    }),
  );
  clearScheduledGoalContinuation(session.id);
});

test('scheduled continuation queues a direct rerun while runner is active', () => {
  const session = makeSession('rearm');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'ship the patch',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });
  const runHandler = vi.fn(async () => undefined);
  setGoalContinuationRunHandler(runHandler);

  scheduleGoalContinuation({
    session,
    context: {
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
  });
  expect(runHandler).toHaveBeenCalledWith(session.id);

  runHandler.mockClear();
  const token = beginGoalContinuationRun(session.id)!;
  scheduleGoalContinuation({
    session,
    context: {
      guildId: null,
      userId: 'user_a',
      username: 'User A',
    },
  });
  expect(runHandler).not.toHaveBeenCalled();

  finishGoalContinuationRun(session.id, token);

  expect(runHandler).toHaveBeenCalledWith(session.id);
  clearScheduledGoalContinuation(session.id);
});

test('post-turn goal check pauses if a goal continuation was interrupted', async () => {
  const session = makeSession('interrupted');
  const controller = new AbortController();
  controller.abort();
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'ship the patch',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });

  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: 'User A',
      abortSignal: controller.signal,
    },
    result: {
      status: 'success',
      result: 'This was interrupted while finishing.',
      toolsUsed: [],
    },
  });

  const goal = getThreadGoal(session.main_session_key);
  expect(goal?.status).toBe('paused');
  expect(goal?.turnsUsed).toBe(0);
  expect(goal?.pausedReason).toBe('user-interrupted');
  expect(judgeGoalCompletion).not.toHaveBeenCalled();
});

test('budget hard-stop hook pauses active goals for R5.3 integration', () => {
  const session = makeSession('budget-hook');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'ship the patch',
    maxTurns: 5,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });

  pauseGoalForAgentBudgetHardStop(session);

  const goal = getThreadGoal(session.main_session_key);
  expect(goal?.status).toBe('paused');
  expect(goal?.pausedReason).toBe('agent budget hard-stop');
});

test('independent goal evaluation receives bounded recorded failures separately from completion prose', async () => {
  const session = makeSession('execution-evidence');
  setThreadGoal({
    threadId: session.main_session_key,
    goalText: 'Prepare the report and verify it.',
    maxTurns: 1,
    setterActor: { type: 'user', id: 'user_a' },
    targetAgentId: 'agent-a',
  });
  await maybeContinueGoalAfterTurn({
    session,
    req: {
      source: GOAL_CONTINUATION_SOURCE,
      guildId: null,
      userId: 'user_a',
      username: null,
    },
    result: {
      status: 'success',
      result: 'Goal complete.',
      toolsUsed: ['check'],
      toolExecutions: [
        {
          name: 'check',
          arguments: '{}',
          result: 'A required field is missing.' + 'x'.repeat(2000),
          isError: true,
          durationMs: 1,
        },
      ],
    },
  });
  const request = vi.mocked(judgeGoalCompletion).mock.calls.at(-1)?.[0];
  const evidence = JSON.parse(request?.executionEvidence ?? '{}');
  expect(request?.assistantResponse).toBe('Goal complete.');
  expect(evidence.tools[0]).toMatchObject({
    name: 'check',
    failed: true,
    truncated: true,
  });
  expect(evidence.tools[0].result.length).toBeLessThanOrEqual(1000);
});
