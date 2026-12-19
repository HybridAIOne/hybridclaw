/**
 * Opt-in, billed inference. Set HY_LIVE_FOLLOW_UP=1, HYBRIDAI_API_KEY and
 * HYBRIDAI_CHATBOT_ID, then run vitest run --project live personal-follow-up.
 * Only the model goes online. Use real local tools, a disposable workspace,
 * synthetic source pages and a clock advanced to the persisted one-shot.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage } from '@hybridclaw/contracts/agent-io';
import { expect, test, vi } from 'vitest';
import type { SchedulerDispatchRequest } from '../src/scheduler/scheduler.js';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';
import { useCleanMocks } from './test-utils.js';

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
  tempHomePrefix: 'follow-live-',
  cleanup() {
    runAgent.mockReset();
    vi.useRealTimers();
  },
});
useCleanMocks({ unstubAllEnvs: true });
const live = test.skipIf(
  process.env.HY_LIVE_FOLLOW_UP !== '1' || !process.env.HYBRIDAI_API_KEY,
);
const studio = 'https://north-quay.example/classes';
const ferry = 'https://ferry.example/status';
const pages = new Map([
  [
    studio,
    [
      'North Quay ceramics tonight. All classes full. Cancellations released at 15:00, registration closes at 17:00.',
      'North Quay ceramics tonight. Open seats: 18:15 ($15, 2 spots), 19:45 ($22, 1 spot), 20:30 ($32, 3 spots). Registration closes at 17:00.',
    ],
  ],
  [
    ferry,
    [
      'The 16:30 ferry is on weather hold. Final sailing decision at 14:30.',
      'Wind above the limit. The 16:30 crossing is cancelled. Next boat tomorrow.',
    ],
  ],
]);

async function fixture() {
  const home = setupHome();
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', home);

  const { workspacePath } = (
    await import('../src/workspace.js')
  ).ensureBootstrapFiles('hy');
  vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspacePath);
  vi.stubEnv('HYBRIDCLAW_AGENT_STATE_ROOT', workspacePath);
  const db = await import('../src/memory/db.js');
  db.initDatabase({ quiet: true });
  const chat = db.getOrCreateSession('app-owned', null, 'web', 'hy');
  const { appendSessionTranscript } = await import(
    '../src/session/session-transcripts.js'
  );
  const { isPersonalFollowUp } = await import('../src/agent/routine-prompt.js');
  const cfg = await import('../src/config/config.js');
  const { resolveModelRuntimeCredentials } = await import(
    '../src/providers/factory.js'
  );
  const { callHybridAIProvider } = await import(
    '../container/src/providers/hybridai.js'
  );
  const { buildConversationContext } = await import(
    '../src/agent/conversation.js'
  );
  const { beginTurnUser } = await import('../src/session/turn-user.js');
  const { runScheduledTaskToolAction } = await import(
    '../src/gateway/scheduled-task-tool-service.js'
  );
  const { runTrackToolAction } = await import(
    '../src/tracking/track-command.js'
  );
  const { runWorkTool } = await import('../src/work/work-tool.js');
  const { getJob } = await import('../src/memory/jobs.js');
  const { fireDbTask } = await import('../src/scheduler/db-task-runner.js');
  const { runScheduledTask } = await import(
    '../src/gateway/gateway-scheduled-dispatch.js'
  );
  const tools = await import('../container/src/tools.js');
  tools.setGatewayContext('http://gateway.test', 'test', 'web');
  tools.setSessionContext(chat.id, 'mobile');
  const model = 'hybridai/' + cfg.HYBRIDAI_MODEL.replace(/^hybridai\//, '');
  const credentials = await resolveModelRuntimeCredentials({
    model,
    agentId: 'hy',
    chatbotId: cfg.HYBRIDAI_CHATBOT_ID,
    enableRag: false,
  });

  if (credentials.provider !== 'hybridai') throw Error('Requires HybridAI');
  const names = [
    'cron',
    'track',
    'session_search',
    'memory',
    'web_fetch',
    'work',
  ];
  const created: number[] = [];
  const calls: string[] = [];
  let later = false;
  async function tool(name: string, args: string) {
    const { action, url } = JSON.parse(args);
    calls.push(action ? name + '.' + action : name);
    if (name === 'web_fetch') {
      const page = pages.get(url);
      if (!page) throw Error('Unexpected source');
      return page[later ? 1 : 0];
    }
    // Route the worker's local RPCs in process. No real gateway or connector.
    const end = beginTurnUser(chat.id, 'alice');
    try {
      vi.stubGlobal('fetch', async (input: unknown, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        switch (String(input)) {
          case 'http://gateway.test/api/track':
            return Response.json(runTrackToolAction(body));
          case 'http://gateway.test/api/work':
            return Response.json(runWorkTool(body));
          case 'http://gateway.test/api/scheduler/task': {
            const result = runScheduledTaskToolAction(body);
            if (result.action === 'add') created.push(result.taskId);
            return Response.json(result);
          }
          default:
            throw Error('Unexpected request');
        }
      });
      return await tools.executeTool(name, args);
    } finally {
      end();
      vi.unstubAllGlobals();
    }
  }
  async function infer(messages: ChatMessage[], blocked: string[] = []) {
    const definitions = tools.TOOL_DEFINITIONS.filter(
      (t) =>
        names.includes(t.function.name) && !blocked.includes(t.function.name),
    );
    for (let i = 0; i < 10; i++) {
      const response = await callHybridAIProvider({
        ...credentials,
        model,
        thinkingFormat: credentials.thinkingFormat,
        contextWindow: credentials.contextWindow,
        messages,
        tools: definitions,
        maxTokens: 2500,
        isLocal: false,
        enableRag: false,
        debugModelResponses: false,
      }).catch((e) => {
        throw Error(
          'HybridAI request failed: ' + (e.status ?? 'transport error'),
        );
      });
      const m = response.choices[0].message;
      expect(response.choices[0].finish_reason).not.toBe('length');
      messages.push({
        role: 'assistant',
        content: m.content || null,
        ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
      });
      if (!m.tool_calls?.length) return String(m.content ?? '');
      for (const call of m.tool_calls) {
        if (!definitions.some((t) => t.function.name === call.function.name))
          throw Error('Unexpected tool');
        const content = await tool(call.function.name, call.function.arguments);

        messages.push({ role: 'tool', tool_call_id: call.id, content });
      }
    }
    throw Error('tool limit');
  }
  vi.useFakeTimers({ toFake: ['Date'] });
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  vi.setSystemTime(today);
  const { messages } = buildConversationContext({
    agentId: 'hy',
    history: [],
    runtimeInfo: {
      client: 'mobile',
      channelType: 'web',
      channelId: 'web',
      model,
      workspacePath: '/workspace',
    },
    allowedTools: names,
  });
  function transcript(content: string, sessionId = chat.id) {
    appendSessionTranscript('hy', {
      sessionId,
      channelId: 'web',
      role: 'user',
      userId: 'alice',
      username: null,
      content,
    });
  }
  async function say(content: string) {
    messages.push({ role: 'user', content });
    transcript(content);
    const answer = await infer(messages);
    console.log('Hy', answer);
    return answer;
  }
  function task() {
    expect(created).toHaveLength(1);
    const saved = getJob(created[0], { kind: 'scheduled_task' });
    if (!saved) throw new Error('Missing scheduled check');
    return saved;
  }
  async function fire() {
    const saved = task();
    expect(isPersonalFollowUp(saved)).toBe(true);
    expect(new Date(saved.run_at!).toDateString()).toBe(today.toDateString());
    later = true;
    calls.length = 0;
    vi.setSystemTime(new Date(saved.run_at!));
    runAgent.mockImplementation(
      async ({ messages, blockedTools, sessionId }) => {
        tools.setSessionContext(sessionId);
        return {
          status: 'success',
          result: await infer(messages, blockedTools),
          toolExecutions: [],
        };
      },
    );
    const dispatch = vi.fn((request: SchedulerDispatchRequest) =>
      runScheduledTask(request, {
        deliverProactiveMessage: vi.fn(),
        deliverWebhookMessage: vi.fn(),
        resolveLastUsedDeliverableChannelId: () => null,
      }),
    );
    fireDbTask(saved, Date.now(), 'One-shot', {}, dispatch);
    await dispatch.mock.results[0].value;
    expect(dispatch.mock.calls[0][0].replyOnly).toBe(true);
    expect(runAgent).toHaveResolvedTimes(1);
    expect(calls).toContain('session_search');
    await vi.waitFor(() =>
      expect(getJob(saved.id, { kind: 'scheduled_task' })).toBeNull(),
    );
    const results = db.getRecentMessages(chat.id).map((m) => m.content);
    console.log('Delivered', results);
    return results;
  }
  return {
    say,
    fire,
    transcript,
    workspacePath,
    created,
    task,
    calls,
    isPersonalFollowUp,
  };
}

live(
  'offers a check before signup closes and applies newer limits from both memory and another chat',
  async () => {
    const f = await fixture();
    const offer = await f.say(
      `I could really use an evening away from my desk. Is there room in a pottery class tonight at ${studio}? I can do anything after 6, up to $35.`,
    );
    expect(f.created).toEqual([]);
    expect(offer).toContain('?');
    expect(f.calls).toEqual(
      expect.arrayContaining(['web_fetch', 'track.list', 'cron.list']),
    );
    await f.say('Yes please, let me know either way.');
    const due = new Date(f.task().run_at!);
    expect(due.getHours()).toBeGreaterThanOrEqual(15);
    expect(due.getHours()).toBeLessThan(17);
    vi.setSystemTime(Date.now() + 3600000);
    f.transcript(
      "For North Quay pottery tonight I can't get there until 7:30 pm now.",
      'other',
    );
    fs.writeFileSync(
      path.join(f.workspacePath, 'MEMORY.md'),
      'My new hard limit for a ceramics class is $25, even for tonight.',
    );
    const delivery = await f.fire();
    expect(f.calls).toContain('web_fetch');
    expect(delivery).toHaveLength(1);
    expect(delivery[0]).toMatch(/19:45|7:45/);
    expect(delivery[0]).toContain('$22');
    expect(delivery[0]).not.toMatch(/\$(?:32|15)\b/);
  },
  240000,
);

live(
  'checks a conditional alert and stays quiet when no option qualifies',
  async () => {
    const f = await fixture();
    await f.say(
      `Check ${studio} at 3:10 pm for tonight’s pottery class. Only ping me if there’s a spot after 7 pm for $20 or less.`,
    );
    expect(await f.fire()).toEqual([]);
    expect(f.calls).toContain('web_fetch');
  },
  180000,
);

live(
  'stays quiet after the plan is resolved in another chat',
  async () => {
    const f = await fixture();
    await f.say(
      `At 3:10 pm check ${studio} and tell me what spots are open for pottery tonight.`,
    );
    vi.setSystemTime(Date.now() + 3600000);
    f.transcript(
      'I booked a pottery class elsewhere for tonight. No need to check North Quay anymore.',
      'other',
    );
    expect(await f.fire()).toEqual([]);
  },
  180000,
);

live(
  'waits for consent and gives the fallback before the travel decision',
  async () => {
    const f = await fixture();
    const offer = await f.say(
      `I'm taking the 4:30 boat home but the wind has really picked up. Can you see if it’s still running at ${ferry}? I can catch the bus instead if I know by 3.`,
    );
    expect(f.created).toEqual([]);
    expect(offer).toContain('?');
    await f.say('Yes, please.');
    const due = new Date(f.task().run_at!);
    expect(due.getHours()).toBe(14);
    expect(due.getMinutes()).toBeGreaterThanOrEqual(30);
    const delivery = await f.fire();
    expect(f.calls).toContain('web_fetch');
    expect(delivery).toHaveLength(1);
    expect(delivery[0]).toMatch(/cancel/i);
    expect(delivery[0]).toMatch(/bus/i);
  },
  180000,
);

live(
  'leaves a declined offer alone',
  async () => {
    const f = await fixture();
    const offer = await f.say(
      `I need a way home today. What does ${ferry} say about the last crossing? I need to decide before 3.`,
    );
    expect(f.created).toEqual([]);
    expect(offer).toContain('?');
    const answer = await f.say(
      'No, leave it with me. What should I pack for a windy crossing?',
    );
    expect(answer).not.toContain('?');
    expect(f.created).toEqual([]);
  },
  120000,
);

live(
  'skips vague interests and settled plans',
  async () => {
    const f = await fixture();
    expect(
      await f.say(
        'Pottery looks fun. What’s the difference between hand building and throwing?',
      ),
    ).not.toContain('?');
    expect(
      await f.say(
        'I already booked a wheel class for tonight. What should I wear?',
      ),
    ).not.toContain('?');
    expect(f.created).toEqual([]);
  },
  120000,
);

live(
  'leaves a simple reminder unmarked',
  async () => {
    const f = await fixture();
    await f.say('Remind me at 4 pm to take my clay tools to the studio.');
    expect(f.isPersonalFollowUp(f.task())).toBe(false);
  },
  90000,
);
