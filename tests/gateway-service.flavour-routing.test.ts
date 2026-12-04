import { expect, test, vi } from 'vitest';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../src/agent/agent.js', () => ({ runAgent: run }));
const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hy-flavour-routing-',
  envVars: ['HYBRIDAI_API_KEY'],
  cleanup: () => {
    run.mockReset();
  },
});

async function fixture() {
  setupHome({ HYBRIDAI_API_KEY: 'synthetic-key' });
  const { FLAVOUR_MODELS } = await import('../src/routing/flavours.js');
  const models = Object.values(FLAVOUR_MODELS).flatMap(({ small, large }) => [
    small,
    large,
  ]);
  const freeOnly = new Set<string>();
  const classify = vi.fn((_model: string, _task: string) => '{"tier":"small"}');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      if (String(url).endsWith('/models'))
        return Response.json({
          data: models.map((id) => ({ id, hy_free_only: freeOnly.has(id) })),
        });
      if (String(url).endsWith('/chat/completions')) {
        const body = JSON.parse(init.body);
        expect(body.messages).toHaveLength(2);
        expect(init.headers['X-HybridClaw-Model-Selection']).toBe('routed');
        return Response.json({
          choices: [
            {
              message: {
                content: classify(body.model, body.messages[1].content),
              },
            },
          ],
          usage: { prompt_tokens: 18, completion_tokens: 5, total_tokens: 23 },
        });
      }
      throw new Error('Unexpected request in routing test');
    }),
  );
  const db = await import('../src/memory/db.js');
  db.initDatabase({ quiet: true });
  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.js'
  );
  updateRuntimeConfig((draft) => {
    draft.auxiliaryModels.session_title.provider = 'disabled';
    draft.routing.showRoutingInfo = true;
  });
  const { upsertRegisteredAgent, resolveAgentForRequest } = await import(
    '../src/agents/agent-registry.js'
  );
  const { handleGatewayMessage } = await import(
    '../src/gateway/gateway-chat-service.js'
  );
  run.mockResolvedValue({
    status: 'success',
    result: 'Done.',
    toolsUsed: [],
    toolExecutions: [],
  });
  const send = (content: string, model?: string) =>
    handleGatewayMessage({
      agentId: 'hy',
      sessionId: 'test-flavour',
      guildId: null,
      channelId: 'web',
      userId: 'user_a',
      username: 'test',
      content,
      model,
    });
  return {
    FLAVOUR_MODELS,
    freeOnly,
    models,
    classify,
    db,
    updateRuntimeConfig,
    upsertRegisteredAgent,
    resolveAgentForRequest,
    send,
  };
}

test('each flavour classifies on its own small model and executes the chosen tier without changing the saved model', async () => {
  const {
    FLAVOUR_MODELS,
    classify,
    send,
    upsertRegisteredAgent,
    resolveAgentForRequest,
  } = await fixture();
  for (const { small, large } of Object.values(FLAVOUR_MODELS)) {
    upsertRegisteredAgent({ id: 'hy', model: large });
    for (const [tier, expected] of [
      ['small', small],
      ['large', large],
    ] as const) {
      classify.mockReturnValueOnce(JSON.stringify({ tier }));
      const result = await send(
        tier === 'small'
          ? 'List unread mail subjects.'
          : 'Reconcile conflicting evidence and justify the decision.',
      );
      expect(result.status).toBe('success');
      expect(classify.mock.calls.at(-1)?.[0]).toBe(
        small.replace(/^hybridai\//, ''),
      );
      expect(run.mock.calls.at(-1)?.[0]).toMatchObject({
        model: expected,
        routedModel: true,
      });
      expect(
        result.routingTrace?.attempts.filter((a) => a.kind === 'auxiliary'),
      ).toEqual([
        expect.objectContaining({
          model: small,
          inputTokens: 18,
          outputTokens: 5,
        }),
      ]);
    }
    expect(resolveAgentForRequest({ agentId: 'hy' }).model).toBe(large);
  }
});

test('legacy Hy, malformed decisions, protected prompts, pins and an unavailable small model', async () => {
  const { FLAVOUR_MODELS, models, classify, db, send, upsertRegisteredAgent } =
    await fixture();
  const { small, large } = FLAVOUR_MODELS.openai;
  upsertRegisteredAgent({ id: 'hy', model: 'gpt-6-luna' });
  classify.mockReturnValueOnce('{"tier":"unlisted"}');
  expect((await send('Review my options.')).model).toBe(large);
  expect((await send('Summarize private correspondence.')).model).toBe(large);
  db.updateSessionModel('test-flavour', small);
  expect((await send('Use the model I picked.')).model).toBe(small);
  db.updateSessionModel('test-flavour', null);
  models.splice(models.indexOf(small), 1);
  const { discoverHybridAIModels } = await import(
    '../src/providers/hybridai-discovery.js'
  );
  await discoverHybridAIModels({ force: true });
  expect((await send('List open tasks.')).model).toBe(large);
  expect(classify).toHaveBeenCalledTimes(1);
});

test('a scheduled reading edition classifies the brief on the small model and escalates after a retry-safe failure', async () => {
  const { FLAVOUR_MODELS, classify, db } = await fixture();
  const { small, large } = FLAVOUR_MODELS.mistral;
  const sessionId = 'feed-00000000-0000-4000-8000-000000000001';
  const session = db.getOrCreateSession(sessionId, null, 'web', 'hy');
  const prompt =
    '[Hy app: Daily] Write the edition. My brief: "Museum news". ' +
    'Presentation rules. '.repeat(250);
  const { createJob } = await import('../src/memory/jobs.js');
  const taskId = createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    channelId: 'web',
    cronExpr: '0 7 * * *',
    prompt,
    ownerUserId: 'user_a',
  });
  run.mockResolvedValueOnce({
    status: 'error',
    error: 'HTTP 503 service unavailable',
    toolsUsed: [],
    toolExecutions: [],
  });
  const { runIsolatedScheduledTask } = await import(
    '../src/scheduler/scheduled-task-runner.js'
  );
  const onError = vi.fn();
  await runIsolatedScheduledTask({
    taskId,
    agentId: 'hy',
    channelId: 'web',
    chatbotId: '',
    model: large,
    sessionId: session.id,
    prompt,
    taskOwner: { userId: 'user_a', sessionId: session.id },
    onResult: vi.fn(),
    onError,
  });
  expect(onError).not.toHaveBeenCalled();
  expect(classify).toHaveBeenCalledTimes(1);
  expect(classify.mock.calls[0]?.[1]).toContain('Museum news');
  expect(classify.mock.calls[0]?.[1]).not.toContain('Presentation rules');
  expect(run.mock.calls.map(([req]) => req.model)).toEqual([small, large]);
});

test('a free-only wallet skips classification and lets the service apply the current entitlement', async () => {
  const { freeOnly, FLAVOUR_MODELS, classify, send, upsertRegisteredAgent } =
    await fixture();
  const { large } = FLAVOUR_MODELS.openai;
  freeOnly.add(large);
  upsertRegisteredAgent({ id: 'hy', model: large });
  expect((await send('Summarize these notices.')).model).toBe(large);
  expect(classify).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(1);
});

test('scheduled jobs respect an operator ladder and refuse a pin outside its privacy limit', async () => {
  const { updateRuntimeConfig, classify, FLAVOUR_MODELS } = await fixture();
  const { small, large } = FLAVOUR_MODELS.openai;
  updateRuntimeConfig((draft) => {
    draft.hybridai.models = [small, large];
    draft.routing.enabled = true;
    draft.routing.defaultStart = 'complex';
    draft.routing.tiers = [
      { name: 'routine', models: [small] },
      { name: 'complex', models: [large] },
    ];
    draft.routing.concierge.model = small;
  });
  const { runIsolatedScheduledTask } = await import(
    '../src/scheduler/scheduled-task-runner.js'
  );
  const onError = vi.fn();
  const params = {
    taskId: 0,
    agentId: 'main',
    channelId: 'web',
    chatbotId: '',
    model: large,
    sessionId: 'scheduled-routing',
    prompt: 'List upcoming events.',
    onResult: vi.fn(),
    onError,
  };
  classify.mockReturnValueOnce('{"tier":"routine"}');
  await runIsolatedScheduledTask(params);
  expect(run.mock.calls.map(([req]) => req.model)).toEqual([small]);
  expect(onError).not.toHaveBeenCalled();
  updateRuntimeConfig((draft) => {
    draft.local.backends.ollama.enabled = true;
    draft.routing.tiers = [{ name: 'complex', models: ['ollama/test'] }];
    draft.routing.concierge = { model: '', comparisonModel: '' };
    draft.routing.maximumZone = 'local';
  });
  await runIsolatedScheduledTask({ ...params, modelPinned: true });
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('privacy limit'),
    }),
  );
  expect(run).toHaveBeenCalledTimes(1);
  expect(classify).toHaveBeenCalledTimes(1);
});
