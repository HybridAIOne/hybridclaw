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
  const decide = vi.fn((_model: string) => 0.96);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      if (String(url).endsWith('/models'))
        return Response.json({
          data: models.map((id) => ({
            id,
            hy_free_only: freeOnly.has(id),
            reasoning_efforts: id.endsWith('qwen3.8-27b')
              ? ['none', 'high']
              : [],
          })),
        });
      if (String(url).endsWith('/v1/decisions')) {
        const { model, questions, input } = JSON.parse(init.body);
        expect(init.headers.Authorization).toBe('Bearer synthetic-key');
        expect(
          questions[0].choices.map((choice: { value: string }) => choice.value),
        ).toEqual(['small', 'large']);
        expect(input).toBe('List public events.');
        const confidence = decide(model);
        return Response.json({
          model,
          answers: [
            {
              name: 'tier',
              type: 'choice',
              choice: 'small',
              confidence,
              probabilities: [
                { value: 'small', probability: confidence },
                { value: 'large', probability: 1 - confidence },
              ],
            },
          ],
          usage: { input_tokens: 77, output_tokens: 0, total_tokens: 77 },
        });
      }
      if (String(url).endsWith('/chat/completions')) {
        const body = JSON.parse(init.body);
        expect(body.messages).toHaveLength(2);
        expect(body.reasoning_effort).toBe(
          body.model.endsWith('qwen3.8-27b')
            ? 'none'
            : body.model.endsWith('mistral-5-nano')
              ? 'low'
              : undefined,
        );
        if (body.model.endsWith('mistral-5-nano'))
          expect(body.temperature).toBeUndefined();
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
  const send = (
    content: string,
    model?: string,
    onTextDelta?: (delta: string) => void,
  ) =>
    handleGatewayMessage({
      agentId: 'hy',
      sessionId: 'test-flavour',
      guildId: null,
      channelId: 'web',
      userId: 'user_a',
      username: 'test',
      content,
      onTextDelta,
      model,
    });
  return {
    FLAVOUR_MODELS,
    freeOnly,
    decide,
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

test('Hy’s OpenAI schedules start on the small model, unless pinned, and escalate after a retry-safe failure', async () => {
  const { FLAVOUR_MODELS, classify, updateRuntimeConfig } =
    await fixture();
  const { small, large } = FLAVOUR_MODELS.openai;
  const { runIsolatedScheduledTask } = await import(
    '../src/scheduler/scheduled-task-runner.js'
  );
  const onError = vi.fn();
  const schedule = (
    options: { agentId?: string; modelPinned?: boolean; taskId?: number } = {},
  ) =>
    runIsolatedScheduledTask({
      taskId: 0,
      agentId: 'hy',
      channelId: 'web',
      chatbotId: '',
      model: large,
      sessionId: 'scheduled-hy',
      prompt: 'Reconcile conflicting evidence and justify the decision.',
      onResult: vi.fn(),
      onError,
      ...options,
    });
  const models = () => run.mock.calls.map(([request]) => request.model);

  await schedule();
  expect(models()).toEqual([small]);
  run.mockResolvedValueOnce({
    status: 'error',
    error: 'HTTP 503 service unavailable',
    toolsUsed: [],
    toolExecutions: [],
  });
  await schedule();
  expect(models()).toEqual([small, small, large]);
  await schedule({ modelPinned: true });
  expect(models().at(-1)).toBe(large);
  expect(classify).not.toHaveBeenCalled();

  // Another agent on the same flavour still has its task classified.
  classify.mockReturnValueOnce('{"tier":"large"}');
  await schedule({ agentId: 'main' });
  expect(models().at(-1)).toBe(large);
  expect(classify).toHaveBeenCalledTimes(1);

  // So does a run an event started, which cannot be pinned.
  const { createJob } = await import('../src/memory/jobs.js');
  const { getOrCreateSession } = await import('../src/memory/db.js');
  const session = getOrCreateSession('scheduled-hy', null, 'web', 'hy');
  classify.mockReturnValueOnce('{"tier":"large"}');
  await schedule({
    taskId: createJob({
      kind: 'scheduled_task',
      sessionId: session.id,
      channelId: 'web',
      cronExpr: '',
      runAt: new Date().toISOString(),
      prompt: 'Look at the new mail.',
      triggerEvent: { at: new Date().toISOString() },
    }),
  });
  expect(models().at(-1)).toBe(large);
  expect(classify).toHaveBeenCalledTimes(2);

  expect(onError).not.toHaveBeenCalled();

  // One model for both tiers leaves nothing to escalate to.
  updateRuntimeConfig((draft) => {
    draft.routing.flavours.openai.small = large;
  });
  run.mockClear();
  run.mockResolvedValueOnce({
    status: 'error',
    error: 'HTTP 503 service unavailable',
    toolsUsed: [],
    toolExecutions: [],
  });
  await schedule();
  expect(models()).toEqual([large]);
  expect(classify).toHaveBeenCalledTimes(2);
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

  const { runIsolatedScheduledTask } = await import(
    '../src/scheduler/scheduled-task-runner.js'
  );
  await runIsolatedScheduledTask({
    taskId: 0,
    agentId: 'hy',
    channelId: 'web',
    chatbotId: '',
    model: large,
    sessionId: 'scheduled-free',
    prompt: 'Summarize these notices.',
    onResult: vi.fn(),
    onError: vi.fn(),
  });
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.lastCall?.[0].model).toBe(large);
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

test('a saved EU preference uses configured models, accounts for Clef and preserves quality on uncertainty', async () => {
  const {
    updateRuntimeConfig,
    upsertRegisteredAgent,
    models,
    decide,
    classify,
    send,
  } = await fixture();
  const routine = 'hybridai/melious/gemma-4-31b';
  const difficult = 'hybridai/melious/qwen3.8-27b';
  models.push(routine, difficult);
  upsertRegisteredAgent({ id: 'hy', model: 'hybridai/melious/glm-5.3-flash' });
  for (const classifier of ['melious/clef', 'melious/clef-flash'] as const) {
    updateRuntimeConfig((draft) => {
      draft.routing.flavours.eu = {
        small: routine,
        large: difficult,
        classifier,
      };
    });
    const result = await send('List public events.');
    expect(result.model).toBe(routine);
    expect(decide).toHaveBeenLastCalledWith(classifier);
    expect(result.routingTrace?.attempts).toContainEqual(
      expect.objectContaining({
        model: classifier,
        kind: 'auxiliary',
        inputTokens: 77,
        outputTokens: 0,
      }),
    );
    decide.mockReturnValueOnce(0.55);
    expect((await send('List public events.')).model).toBe(difficult);
    expect((await send('Summarize private correspondence.')).model).toBe(
      difficult,
    );
  }
  updateRuntimeConfig((draft) => {
    draft.routing.flavours.eu.small = difficult;
  });
  expect((await send('List public events.')).model).toBe(difficult);
  expect(decide).toHaveBeenCalledTimes(4);
  expect(classify).not.toHaveBeenCalled();
});

test('Qwen can classify and execute routine EU work using its advertised non-reasoning mode for the decision', async () => {
  const { updateRuntimeConfig, upsertRegisteredAgent, send, classify, models } =
    await fixture();
  const qwen = 'hybridai/melious/qwen3.8-27b';
  models.push(qwen, 'hybridai/melious/glm-5.3-flash');
  upsertRegisteredAgent({ id: 'hy', model: 'hybridai/melious/glm-5.3-flash' });
  updateRuntimeConfig((draft) => {
    draft.routing.flavours.eu = {
      small: qwen,
      large: 'hybridai/melious/glm-5.3-flash',
      classifier: 'small',
    };
  });
  expect((await send('List public events.')).model).toBe(qwen);
  expect(classify).toHaveBeenCalledOnce();
});

test('the EU flavour rejects out-of-family execution models and decision-only models on save', async () => {
  const { updateRuntimeConfig } = await fixture();
  for (const id of ['hybridai/gpt-6-luna', 'hybridai/melious/clef']) {
    expect(() =>
      updateRuntimeConfig((draft) => {
        draft.routing.flavours.eu.small = id;
      }),
    ).toThrow('routing.flavours.eu.small');
  }
});

test.each([
  ['small', 'mistral-5-nano', 'glm-5.3-flash'],
  ['large', 'mistral-5-flash', 'qwen3.8-27b'],
])(
  'EU %s retries an outage on the matching Melious model',
  async (tier, primary, backup) => {
    const { models, classify, upsertRegisteredAgent, send } = await fixture();
    const fallback = 'hybridai/melious/' + backup;
    models.push(fallback);
    upsertRegisteredAgent({
      id: 'hy',
      model: 'hybridai/melious/glm-5.3-flash',
    });
    classify.mockReturnValueOnce(JSON.stringify({ tier }));
    run.mockResolvedValueOnce({
      status: 'error',
      error: 'HTTP 503 service unavailable',
      toolsUsed: [],
      toolExecutions: [],
    });
    const result = await send('List public events.');
    expect(classify).toHaveBeenCalledOnce();
    expect(run.mock.calls.map(([req]) => req.model)).toEqual([
      'hybridai/mistral/' + primary,
      fallback,
    ]);
    expect(result.model).toBe(fallback);
  },
);

test('EU can still run when the catalog only offers Melious', async () => {
  const { models, upsertRegisteredAgent, send } = await fixture();
  const glm = 'hybridai/melious/glm-5.3-flash';
  models.splice(0, models.length, glm, 'hybridai/melious/qwen3.8-27b');
  upsertRegisteredAgent({ id: 'hy', model: glm });
  expect((await send('List public events.')).model).toBe(glm);
  expect((await send('Review private documents.')).model).toBe(
    'hybridai/melious/qwen3.8-27b',
  );
});

test('EU Flash never replays a partially streamed answer on Melious', async () => {
  const { models, classify, upsertRegisteredAgent, send, FLAVOUR_MODELS } =
    await fixture();
  models.push('hybridai/melious/qwen3.8-27b');
  upsertRegisteredAgent({ id: 'hy', model: FLAVOUR_MODELS.eu.large });
  classify.mockReturnValueOnce('{"tier":"large"}');
  run.mockImplementationOnce(async (request) => {
    request.onTextDelta('This is a partial answer.');
    return {
      status: 'error',
      error: 'HTTP 503 service unavailable',
      toolsUsed: [],
      toolExecutions: [],
    };
  });
  const result = await send('List public events.', undefined, vi.fn());
  expect(run).toHaveBeenCalledOnce();
  expect(result.status).toBe('error');
});
