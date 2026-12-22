import http from 'node:http';
import type { ReasoningEffort } from '@hybridclaw/contracts/reasoning-effort';
import { buildHybridAIRequestBody } from '@hybridclaw/shared/provider-wire/hybridai-body';
import { expect, test, vi } from 'vitest';
import type { ExecutorRequest } from '../src/agent/executor-types.js';
import {
  createHttpDriver,
  DEFAULT_TEST_GATEWAY_API_TOKEN,
  makeRequest,
} from './helpers/gateway-http.js';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hy-agent-effort-',
  envVars: ['HYBRIDAI_API_KEY', 'WEB_API_TOKEN'],
});
const model = 'hybridai/anthropic/claude-sonnet-5-5';

async function fixture() {
  setupHome({
    HYBRIDAI_API_KEY: 'test-key',
    WEB_API_TOKEN: DEFAULT_TEST_GATEWAY_API_TOKEN,
  });
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).endsWith('/memory/sync'))
      return Response.json({ enabled: false });
    if (!String(url).endsWith('/models')) throw new Error('Unexpected request');
    return Response.json({
      data: [
        {
          id: 'claude-sonnet-5-5',
          owned_by: 'anthropic',
          reasoning_efforts: ['low', 'medium', 'high'],
          adaptive_thinking: true,
        },
        {
          id: 'qwen3.8-27b',
          owned_by: 'qwen',
          reasoning_efforts: ['none', 'medium'],
        },
        { id: 'gpt-4.1', owned_by: 'openai' },
      ],
    });
  });
  const db = await import('../src/memory/db.js');
  db.initDatabase({ quiet: true });
  const config = await import('../src/config/runtime-config.js');
  config.updateRuntimeConfig((draft) => {
    draft.auxiliaryModels.session_title.provider = 'disabled';
    draft.agents.list = [
      { id: 'main', model },
      { id: 'support', model, reasoningEffort: 'medium' },
      { id: 'personal', extends: 'support' },
    ];
  });
  const registry = await import('../src/agents/agent-registry.js');
  registry.initAgentRegistry(config.getRuntimeConfig().agents);
  return { db, config, registry };
}

// Keep channel and task dispatch, provider discovery, worker input and the
// HybridAI codec real. Stop before launching a process or calling a model.
async function captureRequests() {
  const { getExecutor } = await import('../src/agent/executor.js');
  const { resolveModelRuntimeCredentials } = await import(
    '../src/providers/factory.js'
  );
  const { buildWorkerInput } = await import('../src/infra/worker-input.js');
  const calls: Array<{ agentId?: string; effort: unknown; thinking: unknown }> =
    [];
  const execute = async (request: ExecutorRequest) => {
    const { input } = buildWorkerInput(request, {
      modelRuntime: await resolveModelRuntimeCredentials({
        model: request.model ?? '',
        agentId: request.agentId,
        chatbotId: request.chatbotId,
        enableRag: request.enableRag,
      }),
      requestId: 'test-request',
      taskModels: undefined,
      mcpServers: {},
      runtimeEnv: {},
      runtimeEnvAtSpawn: true,
      mapHostUrl: (url) => url,
    });
    const body = buildHybridAIRequestBody({
      model: input.model,
      messages: input.messages,
      tools: [],
      reasoningEffort: input.reasoningEffort,
      adaptiveThinking: input.modelBehavior?.adaptiveThinking,
    });
    calls.push({
      agentId: input.agentId,
      effort: body.reasoning_effort,
      thinking: body.thinking,
    });
    return {
      status: 'success' as const,
      result: 'Done.',
      toolsUsed: [],
      toolExecutions: [],
    };
  };
  for (const mode of ['host', 'container'] as const) {
    vi.spyOn(getExecutor(mode), 'exec').mockImplementation(execute);
  }
  return calls;
}

test('channel turns use the agent setting after routing, with one-turn overrides and model-specific filtering', async () => {
  await fixture();
  const calls = await captureRequests();
  const { handleGatewayMessage } = await import(
    '../src/gateway/gateway-chat-service.js'
  );
  const send = async (
    agentId: string,
    channelId: string,
    reasoningEffort?: ReasoningEffort,
    selected?: string,
  ) => {
    await handleGatewayMessage({
      sessionId: `${agentId}-${channelId}`,
      source: channelId === 'web' ? 'web' : 'msteams',
      agentId,
      channelId,
      guildId: null,
      userId: 'user_a',
      username: 'test',
      content: 'List the open tickets.',
      reasoningEffort,
      model: selected,
    });
    return calls.at(-1);
  };
  expect(await send('support', 'web')).toMatchObject({
    effort: 'medium',
    thinking: undefined,
  });
  expect(await send('personal', '19:group-a')).toMatchObject({
    agentId: 'personal',
    effort: 'medium',
  });
  expect(await send('support', 'web', 'high')).toMatchObject({
    effort: 'high',
  });
  expect(await send('support', 'web')).toMatchObject({ effort: 'medium' });
  expect(await send('main', 'web')).toMatchObject({
    effort: undefined,
    thinking: { type: 'adaptive' },
  });
  // Unsupported explicit values must not silently fall back to the agent.
  expect(await send('support', 'web', 'none')).toMatchObject({
    effort: undefined,
    thinking: { type: 'adaptive' },
  });
  expect(
    await send('support', 'web', 'none', 'hybridai/qwen/qwen3.8-27b'),
  ).toMatchObject({ effort: 'none' });
  expect(
    await send('support', 'web', undefined, 'hybridai/openai/gpt-4.1'),
  ).toMatchObject({ effort: undefined });
  expect(calls).toHaveLength(8);
});

test('a scheduled task inherits the current effort unless the task sets its own', async () => {
  const { db, config } = await fixture();
  const calls = await captureRequests();
  const jobs = await import('../src/memory/jobs.js');
  const { runGatewayScheduledTask } = await import(
    '../src/gateway/gateway-scheduled-task-service.js'
  );
  const session = db.getOrCreateSession('test-chat', null, 'web', 'support');
  const schedule = {
    channelId: 'web',
    cronExpr: '0 * * * *',
    prompt: 'List open tickets.',
  };
  const id = jobs.createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    ...schedule,
  });
  const run = async () => {
    await runGatewayScheduledTask(
      session.id,
      'web',
      schedule.prompt,
      id,
      vi.fn(),
      (err) => {
        throw err;
      },
    );
  };
  await run();
  jobs.updateScheduledTask(id, {
    ...schedule,
    model: 'hybridai/qwen/qwen3.8-27b',
    effort: 'none',
    freshSession: true,
  });
  await run();
  config.updateRuntimeConfig((draft) => {
    const agent = draft.agents.list?.find((entry) => entry.id === 'support');
    if (agent) agent.reasoningEffort = 'high';
  });
  jobs.updateScheduledTask(id, {
    ...schedule,
    model: null,
    effort: null,
    freshSession: false,
  });
  await run();
  expect(calls.map((call) => [call.agentId, call.effort])).toEqual([
    ['support', 'medium'],
    ['support', 'none'],
    ['support', 'high'],
  ]);
});

test('admin and CLI edits persist local effort without pinning a child to an inherited value', async () => {
  const { registry, config } = await fixture();
  const { updateGatewayAdminAgent } = await import(
    '../src/gateway/gateway-service.js'
  );
  const { applyAgentConfigJson } = await import(
    '../src/agents/agent-config-command.js'
  );
  const reload = () =>
    registry.initAgentRegistry(config.getRuntimeConfig().agents);
  expect(
    updateGatewayAdminAgent('personal', { reasoningEffort: 'high' }).agent
      .reasoningEffort,
  ).toBe('high');
  reload();
  expect(registry.resolveAgentConfig('personal').reasoningEffort).toBe('high');
  expect(
    updateGatewayAdminAgent('personal', { reasoningEffort: null }).agent
      .reasoningEffort,
  ).toBeNull();
  await applyAgentConfigJson('{"id":"personal","reasoningEffort":"low"}');
  reload();
  expect(registry.resolveAgentConfig('personal').reasoningEffort).toBe('low');
  await applyAgentConfigJson('{"id":"personal","reasoningEffort":null}');
  updateGatewayAdminAgent('support', { reasoningEffort: 'none' });
  reload();
  expect(
    registry.getStoredAgentConfig('personal')?.reasoningEffort,
  ).toBeUndefined();
  expect(registry.getStoredAgentConfig('personal')?.model).toBeUndefined();
  expect(registry.resolveAgentConfig('personal').reasoningEffort).toBe('none');
  await expect(
    applyAgentConfigJson('{"id":"support","reasoningEffort":"invalid"}'),
  ).rejects.toThrow(/reasoningEffort/);
  expect(registry.resolveAgentConfig('support').reasoningEffort).toBe('none');
});

test('activating a child agent keeps its reasoning effort inherited', async () => {
  const { config, registry } = await fixture();
  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.js'
  );
  expect(registry.resolveAgentConfig('personal').reasoningEffort).toBe(
    'medium',
  );

  await handleAgentPackageCommand(['activate', 'personal']);
  const { agents } = config.getRuntimeConfig();
  expect(agents.defaultAgentId).toBe('personal');
  expect(
    agents.list?.find((agent) => agent.id === 'personal'),
  ).not.toHaveProperty('reasoningEffort');

  config.updateRuntimeConfig((draft) => {
    const parent = draft.agents.list?.find((agent) => agent.id === 'support');
    if (parent) parent.reasoningEffort = 'high';
  });
  expect(registry.resolveAgentConfig('personal').reasoningEffort).toBe('high');
});

test('a config reset clears the stored default and restores inheritance', async () => {
  const { config, registry } = await fixture();
  const configure = (reasoningEffort: ReasoningEffort | null) => {
    config.updateRuntimeConfig((draft) => {
      const child = draft.agents.list?.find((entry) => entry.id === 'personal');
      if (child) child.reasoningEffort = reasoningEffort;
    });
    return registry.resolveAgentConfig('personal').reasoningEffort;
  };
  expect(configure('none')).toBe('none');
  expect(configure(null)).toBe('medium');
  expect(
    registry.getStoredAgentConfig('personal')?.reasoningEffort,
  ).toBeUndefined();
});

test('admin HTTP validates effort before saving, persists DB-only agents and distinguishes omission from null', async () => {
  const { config, registry } = await fixture();
  const { startGatewayHttpServer } = await import(
    '../src/gateway/gateway-http-server.js'
  );
  const listen = vi.spyOn(http.Server.prototype, 'listen').mockReturnThis();
  const gateway = startGatewayHttpServer();
  gateway.setReady();
  const server = listen.mock.instances[0];
  if (!(server instanceof http.Server)) throw new Error('Missing test server');
  const send = createHttpDriver((req, res) => server.emit('request', req, res));
  const edit = async (method: 'POST' | 'PUT', body: unknown, status = 200) => {
    const url =
      method === 'POST' ? '/api/admin/agents' : '/api/admin/agents/review';
    const response = send(
      makeRequest({
        method,
        url,
        body,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await vi.waitFor(() => expect(response.writableEnded).toBe(true));
    expect(response.statusCode).toBe(status);
    return JSON.parse(response.body).agent;
  };
  try {
    expect(
      await edit('POST', { id: 'review', reasoningEffort: 'low' }),
    ).toMatchObject({ reasoningEffort: 'low' });
    await edit('PUT', { reasoningEffort: 'invalid' }, 400);
    expect(await edit('PUT', { name: 'Reviewer' })).toMatchObject({
      reasoningEffort: 'low',
    });
    expect(await edit('PUT', { reasoningEffort: 'none' })).toMatchObject({
      reasoningEffort: 'none',
    });
    registry.initAgentRegistry(config.getRuntimeConfig().agents);
    expect(registry.resolveAgentConfig('review').reasoningEffort).toBe('none');
    expect(await edit('PUT', { reasoningEffort: null })).toMatchObject({
      reasoningEffort: null,
    });
  } finally {
    gateway.broadcastShutdown();
  }
});
